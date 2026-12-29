"""Read-only cross-check of the frozen H1 study with NumPy and scikit-learn.

Run from the repository root after verifying research-data. No JavaScript
feature vectors, selected names, or fitted coefficients are used as inputs
to the independent predictions.
"""
import json
from pathlib import Path

import numpy as np
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def panel(dates, tickers):
    index = {day: i for i, day in enumerate(dates)}
    data = np.full((5, len(dates), len(tickers)), np.nan)
    for col, ticker in enumerate(tickers):
        bars = read(f"research-data/daily/{ticker}.json")
        rows = [index[b["date"]] for b in bars]
        for field, name in enumerate(("open", "high", "low", "close", "volume")):
            data[field, rows, col] = [b[name] for b in bars]
    return data


def observe(data, t, lookback, fast, slow, average):
    # SPY occupies column zero. All inputs, including the availability mask,
    # end at this close. Rows with missing sessions are never compressed.
    _, high, low, close, volume = data[:, t + 1 - lookback:t + 1]
    valid = np.isfinite(close).all(axis=0)
    ids = np.flatnonzero(valid)[1:]
    r = close[1:] / close[:-1] - 1
    centered = r - r.mean(axis=0)
    norm = np.linalg.norm(centered, axis=0)
    denom = norm * norm[0]
    corr = np.divide(centered.T @ centered[:, 0], denom,
                     out=np.zeros_like(denom), where=denom > 0)
    true_range = (np.maximum(high[-14:], close[-15:-1])
                  - np.minimum(low[-14:], close[-15:-1]))
    a, b = (close[-1] / close[-1-k] - 1 for k in (fast, slow))
    features = np.column_stack([
        a, b, a-a[0], b-b[0], close[-1]/close[-average:].mean(axis=0)-1,
        r.std(axis=0), (1-close/np.maximum.accumulate(close, axis=0)).max(axis=0),
        volume[-1]/volume[-21:-1].mean(axis=0), true_range.mean(axis=0)/close[-1], corr,
    ])
    return ids, features[ids], close[-1, ids]/close[-21, ids]-1


def refit(data, dates, spec, saved, results):
    days, *windows = spec
    samples = []
    for t in range(0, len(dates)-days, 5):
        if t < windows[0]-1:
            continue
        ids, x, _ = observe(data, t, *windows)
        complete = np.isfinite(data[3, t+1:t+days+1, ids]).all(axis=1)
        returns = data[3, t+days] / data[0, t+1]
        samples.append((t, x[complete], 100 * (returns[ids[complete]] - returns[0])))
    fits = {}
    max_delta = 0.
    for year in ("2023", "2024", "2025", "2026"):
        start = next(i for i, d in enumerate(dates) if d.startswith(year))
        train = [(x, y) for t, x, y in samples if t + days < start]
        x, y = (np.concatenate(batch) for batch in zip(*train))
        scaler = StandardScaler().fit(x)
        model = Ridge(alpha=4000).fit(scaler.transform(x).clip(-4, 4), y)
        check = saved[year]
        if len(y) != check["n"]:
            raise ValueError(f"{year} training count mismatch")
        for actual, key in [(scaler.mean_, "mean"), (scaler.scale_, "scale"),
                            (model.coef_, "weights"), (model.intercept_, "intercept")]:
            np.testing.assert_allclose(actual, check[key], rtol=0, atol=1e-8)
            max_delta = max(max_delta, float(np.max(np.abs(actual - np.asarray(check[key])))))
        fits[year] = (scaler, model)
        test = [(x, y) for t, x, y in samples if dates[t].startswith(year)]
        fold = results["folds"][year]
        if sum(len(y) for _, y in test) != fold["n"]:
            raise ValueError(f"{year} evaluation count mismatch")
        if test:
            x, y = (np.concatenate(batch) for batch in zip(*test))
            p = model.predict(scaler.transform(x).clip(-4, 4))
            actual = [abs(p-y).mean(), abs(y).mean(), 100*(np.sign(p) == np.sign(y)).mean()]
            np.testing.assert_allclose(actual, [fold[k] for k in ("mae", "baselineMae", "hitRate")],
                                       rtol=0, atol=5.1e-7)
    return fits, max_delta


def replay(data, dates, tickers, spec, fits, portfolio):
    days, *windows = spec
    orders = []
    for t in range(dates.index("2023-01-03"), len(dates)-days, days):
        ids, x, momentum = observe(data, t, *windows)
        scaler, model = fits[dates[t][:4]]
        pred = model.predict(scaler.transform(x).clip(-4, 4))
        def top(values):
            ranked = sorted((-v, tickers[i], i) for v, i in zip(values, ids) if v > 0)
            return [i for _, _, i in ranked[:10]]
        orders.append((t, {"ridge": top(pred), "momentum": top(momentum), "spy": [0]}))

    for bps in (10, 20):
        fee = bps / 10000
        for method in ("ridge", "momentum", "spy"):
            report = portfolio[str(bps)][method]
            slots = 1 if method == "spy" else 10
            path = [100000.]
            for (t, picks), row in zip(orders, report["rounds"], strict=True):
                ids = picks[method]
                if row["chosen"] != [tickers[i] for i in ids] or row["signal"] != dates[t]:
                    raise ValueError(f"{method} selection mismatch on {dates[t]}")
                prices = data[3, t+1:t+days+1][:, ids]
                gross = prices / data[0, t+1, ids] / (1+fee)
                gross[-1] *= 1-fee
                path.extend(path[-1] * (1 + (gross-1).sum(axis=1)/slots))
                np.testing.assert_allclose(path[-1], row["equity"], rtol=0, atol=.005001)
            dd = (1-np.asarray(path)/np.maximum.accumulate(path)).max()
            np.testing.assert_allclose([100*(path[-1]/path[0]-1), 100*dd],
                                       [report["netPct"], report["maxDrawdownPct"]],
                                       rtol=0, atol=5.1e-7)
    return len(orders)


def main():
    universe = read("research/universe.json")
    dates = universe["dates"]
    tickers = ["SPY", *universe["symbols"]]
    data = panel(dates, tickers)
    models = read("research/horizons/models.json")["weights"]
    results = read("research/horizons/results.json")["results"]
    for period, spec in {"short": (15, 100, 5, 20, 20), "medium": (63, 150, 21, 63, 50),
                         "long": (252, 253, 63, 252, 200)}.items():
        fits, delta = refit(data, dates, spec, models[period], results[period])
        rounds = replay(data, dates, tickers, spec, fits, results[period]["portfolio"])
        print(f"{period}: 4 fits, max parameter delta {delta:.3g}, {rounds} rounds x 3 strategies x 2 fees OK")


if __name__ == "__main__":
    with threadpool_limits(limits=1):
        main()
