"""Independent H2/S2 temporal replay. Run python -m research.challenger.audit.

Only read raw private inputs, the preselected designs and original H1
weights. Never import JS feature vectors, chosen stocks, labels, candidate
weights or daily equity. Compare published aggregates at the end.
"""
import math
from collections import Counter
from datetime import date

import numpy as np
from scipy.stats import rankdata, spearmanr
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler
from threadpoolctl import threadpool_limits

from research.horizons.audit import read, panel, observe
from research.performance.audit import cents, history, slot

SPECS = {"short": (15, 100, 5, 20, 20), "medium": (63, 150, 21, 63, 50),
         "long": (252, 253, 63, 252, 200)}
COSTS = {"standard": (.001, 0), "double": (.002, 0), "slippage": (.001, .002)}


def require(value, label):
    if not value:
        raise ValueError(label)


def point_in_time(data, t, spec):
    _, look, *windows = spec
    ids, x, _ = observe(data, t, look, *windows)
    op, hi, lo, close, volume = data[:, t+1-look:t+1]
    ret = close[-20:]/close[-21:-1]-1
    end = close[-1]
    high, low = hi[-20:].max(axis=0), lo[-20:].min(axis=0)
    rel = close[-6]/close[0]
    vol = ret.std(axis=0)
    vol_full = (close[1:]/close[:-1]-1).std(axis=0)
    more = np.column_stack([
        rel-rel[0], np.divide(end-low, high-low, out=np.full_like(end, .5), where=high > low),
        np.divide(vol, vol_full, out=np.ones_like(end), where=vol_full > 0),
        (close[-20:]/op[-20:]-1).mean(axis=0), (op[-20:]/close[-21:-1]-1).mean(axis=0),
        np.sqrt((np.minimum(ret, 0)**2).mean(axis=0)),
        np.log((volume[-20:]*close[-20:]).mean(axis=0)),
        np.sqrt(((ret-ret[:, :1])**2).mean(axis=0)),
    ])[ids]
    ranks = rankdata(np.column_stack([x, more]), axis=0, method="average")
    return ids, {"A": x, "B": (2*ranks-1-len(ids))/max(1, len(ids)-1)}


def swing_labels(bars, reference, vol):
    """Vectorized first-passage times for two independent half positions."""
    op, hi, lo, close, _ = bars
    h, n = close.shape
    movement = np.clip(vol*math.sqrt(252)*math.sqrt(h/252), .01, .25)
    levels = np.array([[cents(v) for v in reference*(1+k*movement)]
                       for k in (-1.5, -.5, 0, 1, 2)])
    stop, lower, upper, goal1, goal2 = levels
    seen = lo[:3] <= upper
    first = np.argmax(seen, axis=0)
    opening = op[first, np.arange(n)]
    fill = np.minimum(upper, opening)
    ok = seen.any(axis=0) & (opening >= lower) & (stop > 0) & (np.diff(levels, axis=0) > 0).all(axis=0)
    shares = 100/1.001/np.where(ok, fill, 1)/2
    days = np.arange(h)[:, None]
    subsequent = days > first
    held = days >= first
    touch = (days == first) & (opening > upper)
    takes = np.where(touch, close, hi)
    # Sum both cash proceeds before subtracting the budget. Changing the
    # order breaks exact ties in the ranks of equal-return plans.
    proceeds = np.zeros(n)
    for limit in (goal1, goal2):
        stop_open = subsequent & (op <= stop)
        tp_open = subsequent & (op >= limit)
        stop_now = held & (lo <= stop)
        hit = (held & (takes >= limit)) | stop_now | tp_open | stop_open
        first_exit = np.argmax(hit, axis=0)
        exit_values = np.where(stop_open, op,
                               np.where(tp_open, limit, np.where(stop_now, stop, limit)))
        sold = np.where(hit.any(axis=0), exit_values[first_exit, np.arange(n)], close[-1])
        proceeds += shares*sold*.999
    return np.where(ok, proceeds-100., 0.)


def labels(data, t, ids, features, days):
    prices = data[:, t+1:t+1+days]
    ok = np.isfinite(prices[3][:, ids]).all(axis=0)
    active = ids[ok]
    stock = prices[:, :, active]
    equity = 100*(stock[3, -1]/stock[0, 0] - prices[3, -1, 0]/prices[0, 0, 0])
    swing = swing_labels(stock, data[3, t, active], features["A"][ok, 5])
    return ok, {"equity": equity, "swing": swing}


def fit_at(samples, first, days, task, design):
    train = [s for s in samples if s[0]+days < first-5]
    x = np.concatenate([s[1][design][s[2]] for s in train])
    y = np.concatenate([s[3][task] for s in train])
    limits = np.quantile(y, [.025, .975], method="lower")
    scale = StandardScaler().fit(x)
    fit = Ridge(alpha=.1*len(y)).fit(scale.transform(x).clip(-4, 4), y.clip(*limits))
    return len(y), train[-1][0]+days, lambda z: fit.predict(scale.transform(z[design]).clip(-4, 4))


def quarter(d):
    day = date.fromisoformat(d)
    return (day.year, (day.month-1)//3+1)


def replay(dates, picks, spec, task, fee, slip):
    days, look = spec[:2]
    path = [100000.]
    stats = Counter()
    for t, selected in picks:
        allocation = path[-1]/10
        tracks = []
        for ticker in selected:
            quotes = history(ticker)
            prior = [quotes[d] for d in dates[t+1-look:t+1]]
            bars = [quotes[d] for d in dates[t+1:t+1+days]]
            if task == 'swing':
                tracks.append(slot(prior, bars, allocation, fee, slip, False, stats))
            else:
                shares = allocation/(1+fee)/(1+slip)/bars[0]['open']
                values = [shares*b['close'] for b in bars]
                values[-1] *= (1-fee)*(1-slip)
                tracks.append(values)
                stats["filled"] += 1
        cash = allocation*(10-len(tracks))
        path.extend(cash+sum(track[k] for track in tracks) for k in range(days))
    curve = np.array(path)
    daily = curve[1:]/curve[:-1]-1
    return [100*(curve[-1]/curve[0]-1), 100*(1-curve/np.maximum.accumulate(curve)).max(),
            math.sqrt(252)*daily.mean()/daily.std(ddof=1), stats["filled"]]


def audit_interval(series, days, ref):
    """Pair on dates, reconstruct the specified seed, then draw entire blocks."""
    x = np.asarray(series, dtype=float)
    n, width = len(x), math.ceil(days / 5)
    if n < 4 * width or not np.isfinite(x).all():
        require(ref is None, 'not enough independent blocks')
        return
    require(ref and ref['block'] == width and ref['sessions'] == n, 'resampling calendar')
    blocks, draws = math.ceil(n / width), 10000
    state = 20261229
    # Use integer arithmetic to recover the JS sample origins exactly.
    starts = np.empty(draws * blocks, dtype=np.int64)
    for k in range(len(starts)):
        state = (1664525 * state + 1013904223) % 2**32
        starts[k] = (state * n) // 2**32
    index = starts.reshape(draws, blocks, 1) + np.arange(width)
    means = x[index.reshape(draws, -1)[:, :n] % n].mean(axis=1)
    # The frozen protocol reports order statistics without interpolation.
    limits = np.sort(means)[[249, 9749, draws // 240 - 1]]
    np.testing.assert_allclose([x.mean(), *limits],
                               [ref['estimate'], *ref['ci95'], ref['simultaneousLower']],
                               atol=5.1e-8, rtol=0, err_msg='paired moving blocks')


def audit_period(period, dates, symbols, data, base, selection, report):
    spec = SPECS[period]
    h, look = spec[:2]
    samples, signals, fits = [], {}, {}
    start = dates.index("2025-01-02")
    rebalance = set(range(start, len(dates)-h, h))
    for t in sorted(set(range(0, len(dates)-h, 5)) | rebalance):
        if t < look-1:
            continue
        ids, x = point_in_time(data, t, spec)
        if t >= start:
            m = base[dates[t][:4]]
            h1 = ((x["A"]-m["mean"])/m["scale"]).clip(-4, 4) @ m["weights"]+m["intercept"]
            signals[t] = (ids, x, h1)
        if t % 5 == 0:
            ok, y = labels(data, t, ids, x, h)
            samples.append((t, x, ok, y))
    for fold in report['audit']:
        first = dates.index(fold["first"])
        for task, design in selection.items():
            n, end, prediction = fit_at(samples, first, h, task, design)
            ref = fold["models"][task+design]
            require(n == ref["training"] and dates[end] == ref["labelEnd"], 'training cutoff')
            fits[quarter(dates[first]), task] = prediction
    for task in selection:
        target = report["records"][task]
        scores, picks = {}, {"base": [], "candidate": []}
        for t, (ids, x, h1) in signals.items():
            prediction = fits[quarter(dates[t]), task](x)
            scores[t] = prediction
            if t in rebalance:
                for name, values in zip(picks, [h1, prediction], strict=True):
                    ordered = sorted([(symbols[i], v) for i, v in zip(ids, values, strict=True) if v > 0],
                                     key=lambda r: (-r[1], r[0]))
                    picks[name].append((t, [s for s, _ in ordered[:10]]))
        loss, hit, ic, old = [], [], [], []
        zero, prior_loss, prior_hit, gain, stamp, counts = [], [], [], [], [], []
        for t, _, ok, label in samples:
            if t < start:
                continue
            pred, actual, prior = scores[t][ok], label[task], signals[t][2][ok]
            stamp.append(dates[t][:4])
            counts.append(len(actual))
            zero.extend(np.abs(actual))
            if task == "equity":
                prior_loss.extend(np.abs(prior-actual))
                prior_hit.extend(np.sign(prior) == np.sign(actual))
                gain.append(np.mean(np.abs(prior-actual)-np.abs(pred-actual)))
            loss.extend(np.abs(pred-actual))
            hit.extend(np.sign(pred) == np.sign(actual))
            ic.append(spearmanr(pred, actual).statistic)
            old.append(spearmanr(prior, actual).statistic)
        a = target['all']
        require(len(loss) == a['n'] and len(ic) == a['sessions'], 'evaluation counts')
        np.testing.assert_allclose([np.mean(loss), 100*np.mean(hit), np.mean(ic), np.mean(old)],
                                   [a['candidateMAE'], a['directionPct'], a['candidateIC'], a['baseIC']],
                                   atol=5.1e-8, rtol=0, err_msg=period+' '+task+' scores')
        np.testing.assert_allclose(np.mean(zero), a['zeroMAE'], atol=5.1e-8, rtol=0)
        audit_interval(np.subtract(ic, old), h, a['icChange'])
        if task == "equity":
            audit_interval(gain, h, a['maeReduction'])
            np.testing.assert_allclose([np.mean(prior_loss), 100*np.mean(prior_hit)],
                                       [a['baseMAE'], a['baseDirectionPct']], atol=5.1e-8, rtol=0)
        else:
            require(all(a[k] is None for k in ['maeReduction', 'baseMAE', 'baseDirectionPct']),
                    'incompatible baseline targets')
        for year, annual in target['years'].items():
            index = np.asarray(stamp) == year
            require(annual['n'] == np.asarray(counts)[index].sum() and
                    annual['sessions'] == index.sum(), 'annual signal dates')
            if index.any():
                np.testing.assert_allclose([np.asarray(ic)[index].mean(), np.asarray(old)[index].mean()],
                                           [annual['candidateIC'], annual['baseIC']], atol=5.1e-8, rtol=0)
            else:
                require(annual['candidateIC'] is None and annual['baseIC'] is None, 'unmatured IC')
        for cost, (fee, slip) in COSTS.items():
            bench = [(t, ['SPY'] * 10) for t in sorted(rebalance)]
            stats = replay(dates, bench, spec, 'equity', fee, slip)
            spy = target['portfolios'][cost]['spy']
            np.testing.assert_allclose(stats[:3], [spy[k] for k in ('netPct', 'maxDrawdownPct', 'sharpe')],
                                       atol=5.1e-7, rtol=0, err_msg='SPY benchmark')
            for name, selected in picks.items():
                actual = replay(dates, selected, spec, task, fee, slip)
                entry = target['portfolios'][cost][name]
                np.testing.assert_allclose(actual, [entry[k] for k in ('netPct', 'maxDrawdownPct', 'sharpe', 'trades')],
                                           atol=5.1e-7, rtol=0, err_msg=period+' '+task+' '+cost+' '+name)
        print(period, task, len(loss), 'labels, 8 quarterly refits, 6 portfolios, SPY, years and intervals OK', flush=True)


def main():
    universe = read("research/universe.json")
    dates, symbols = universe["dates"], ["SPY", *universe["symbols"]]
    raw = panel(dates, symbols)
    base = read("research/horizons/models.json")["weights"]
    designs = read("research/challenger/development.json")["periods"]
    results = read("research/challenger/results.json")["periods"]
    for name in SPECS:
        audit_period(name, dates, symbols, raw, base[name], designs[name]["selected"], results[name])


if __name__ == "__main__":
    with threadpool_limits(limits=1):
        main()
