"""Consume one sealed fold on stdin. No market files or serialized models."""
import json
import sys

import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingRegressor
from threadpoolctl import threadpool_limits


def weights(dates):
    _, ids, counts = np.unique(dates, return_inverse=True, return_counts=True)
    return (len(dates) / len(counts)) / counts[ids]


def split(matrix, n, first, end, days):
    if not (matrix.ndim == 2 and matrix.shape[1] == 21 and 1024 <= n < len(matrix)):
        raise ValueError("Invalid fold")
    if days not in (15, 63, 252) or not (first < end):
        raise ValueError("Invalid period")
    clock = matrix[:, 0]
    x = matrix[:, 1:19]
    if not (np.isfinite(x).all() and np.abs(x).max() <= 1
            and np.isfinite(clock).all() and np.all(clock == np.floor(clock))
            and np.all(np.diff(clock) >= 0) and np.all(clock[:n] % 5 == 0)
            and np.max(clock[:n]) + days + 5 < first
            and np.min(clock[n:]) >= first and np.max(clock[n:]) < end):
        raise ValueError("Embargo, rank or chronological violation")
    if not (np.isfinite(matrix[:n, 19:]).all() and np.isnan(matrix[n:, 19:]).all()):
        raise ValueError("Invalid training or exposed evaluation labels")
    return x[:n], matrix[:n, 19:], weights(clock[:n]), x[n:]


def evaluate(matrix, n, first, end, days):
    if sklearn.__version__ != '1.8.0':
        raise ValueError("Use the pinned research requirements")
    x, labels, w, x_eval = split(matrix, n, first, end, days)
    fits = []
    for y in labels.T:
        bounds = np.sort(y)[[int(.025*(n-1)), int(.975*(n-1))]]
        learner = HistGradientBoostingRegressor(
            loss='squared_error', max_iter=48, learning_rate=.05,
            max_leaf_nodes=7, max_depth=3, min_samples_leaf=512,
            l2_regularization=100, max_bins=63, early_stopping=False,
            random_state=20261229)
        learner.fit(x, np.clip(y, *bounds), sample_weight=w)
        if learner.n_iter_ != 48:
            raise ValueError("The registered iteration count changed")
        fits.append(learner.predict(x_eval))
    return dict(n=n, dates=int(np.unique(matrix[:n, 0]).size), version=sklearn.__version__,
                predictions=np.stack(fits, axis=1).tolist())


if __name__ == "__main__":
    block = np.frombuffer(sys.stdin.buffer.read(), dtype="<f8").reshape(-1, 21)
    with threadpool_limits(limits=1):
        print(json.dumps(evaluate(block, *map(int, sys.argv[1:])), allow_nan=False))
