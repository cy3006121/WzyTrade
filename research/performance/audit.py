"""Read-only independent P1 execution audit using the Python standard library.

Run from the repository root after verifying the H1 input archive and H1
selections. H1 determines the orders. This path does not import JavaScript
or use its entry times, levels, exits, partial sale counts or equity paths.
"""

import json
import math
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from pathlib import Path
from statistics import pstdev, stdev, mean


def load(file):
    return json.loads(Path(file).read_text(encoding="utf-8"))


@lru_cache(maxsize=64)
def history(ticker):
    return {row["date"]: row for row in load(f"research-data/daily/{ticker}.json")}


def cents(value):
    return float(Decimal.from_float(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def tranche(bars, first, touch, stop, target):
    """Two independent half-sized positions, each with one limit and one stop."""
    for i in range(first, len(bars)):
        bar = bars[i]
        if i > first:
            if bar["open"] < stop:
                return i, bar["open"], "gap"
            if bar["open"] >= target:
                return i, target, "goal"
        if bar["low"] <= stop:
            return i, stop, "stop"
        observed = bar["close"] if i == first and touch else bar["high"]
        if observed >= target:
            return i, target, "goal"
    return len(bars)-1, bars[-1]["close"], "timeout"


def slot(prior, bars, budget, fee, slip, cap, stats):
    # All price limits use only the trailing window ending at the signal.
    close = [bar["close"] for bar in prior]
    daily = [later/before - 1 for later, before in zip(close[1:], close)]
    move = max(.01, min(.25, pstdev(daily) * math.sqrt(len(bars))))
    limits = [cents(close[-1]*(1+k*move)) for k in (-1.5, -.5, 0, 1, 2)]
    stop, lower, upper, first_target, last_target = limits
    marks = [budget] * len(bars)
    if min(limits) <= 0 or len(set(limits)) != 5:
        stats["canceled"] += 1
        return marks
    for i in range(3):
        if bars[i]["open"] < lower:
            stats["canceled"] += 1
            return marks
        if bars[i]["low"] <= upper:
            break
    else:
        stats["expired"] += 1
        return marks
    stats["filled"] += 1
    entry = min(upper, bars[i]["open"])
    touch = entry < bars[i]["open"]
    available = budget
    if cap:
        adv = mean(bar["volume"] * bar["close"] for bar in prior[-20:])
        available = min(budget, .01*adv)
        slip = min(.03, .25 * math.sqrt(available/adv))
    shares = available / (2 * entry * (1+fee) * (1+slip))
    marks[i:] = [budget-available] * (len(bars)-i)
    for target in (first_target, last_target):
        final, price, why = tranche(bars, i, touch, stop, target)
        proceeds = shares * price * (1-slip) * (1-fee)
        for k in range(i, len(bars)):
            marks[k] += shares*bars[k]["close"] if k < final else proceeds
        if target == first_target:
            stats["tp1"] += int(why == "goal")
        else:
            stats["held"] += final-i+1
            stats["tp2"] += int(why == "goal")
            stats["stop"] += int(why in ("gap", "stop"))
            stats["timeExit"] += int(why == "timeout")
            stats["gapStops"] += int(why == "gap")
    return marks


def audit(dates, picks, lookback, report, scenario, fee=.001, slip=0, cap=False):
    path, months, stats = [100000.], {}, Counter()
    days = report["days"]
    for order in picks:
        t = dates.index(order["signal"])
        sessions = dates[t+1:t+1+days]
        budget = path[-1]/10
        tracks = []
        for ticker in order["chosen"]:
            panel = history(ticker)
            prior = [panel[d] for d in dates[t+1-lookback:t+1]]
            bars = [panel[d] for d in sessions]
            tracks.append(slot(prior, bars, budget, fee, slip, cap, stats))
        unspent = (10-len(tracks)) * budget
        for i, date in enumerate(sessions):
            path.append(unspent + sum(track[i] for track in tracks))
            months[date[:7]] = path[-1]
    high, worst = path[0], 0.
    for value in path[1:]:
        high = max(high, value)
        worst = max(worst, 1-value/high)
    summary = report["strategies"]["swing"] if scenario == "swing" else next(
        case for case in report["stress"] if case["id"] == scenario)

    def check(key, actual, expected, tol=5.1e-7):
        if abs(actual-expected) > tol:
            raise ValueError(f"{scenario} {key}: {actual} differs from {expected}")

    check("return", 100*(path[-1]/path[0]-1), summary["netPct"])
    check("drawdown", 100*worst, summary["maxDrawdownPct"])
    check("filled", stats["filled"], summary["trades"])
    if scenario == "swing":
        for key in ("filled", "tp1", "tp2", "stop", "timeExit", "gapStops", "canceled", "expired"):
            check(key, stats[key], report["swing"][key])
        check("holding", stats["held"]/stats["filled"], report["swing"]["avgDays"])
        daily = [b/a-1 for b, a in zip(path[1:], path)]
        check("sharpe", mean(daily)*math.sqrt(252)/stdev(daily), summary["sharpe"])
        for day, equity in zip(report["months"], summary["equity"], strict=True):
            check(day, months[day], equity, .005001)


def main():
    results = load("research/horizons/results.json")["results"]
    periods = load("lib/performance.json")["periods"]
    dates = load("research/universe.json")["dates"]
    for name, lookback in (("short", 100), ("medium", 150), ("long", 253)):
        picks = results[name]["portfolio"]["10"]["ridge"]["rounds"]
        for scenario, kwargs in (("swing", {}), ("swing20", {"fee": .002}),
                                 ("swingSlippage", {"slip": .002}), ("swingCapacity", {"cap": True})):
            audit(dates, picks, lookback, periods[name], scenario, **kwargs)
        print(f"{name}: 4 paths, {len(picks)} rounds, {len(periods[name]['months'])} month ends OK")


if __name__ == "__main__":
    main()
