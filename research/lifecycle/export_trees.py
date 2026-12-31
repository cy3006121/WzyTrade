"""Export numeric split/leaf values. No pickle, samples or labels leave here."""
import json
import sys
import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingRegressor
from threadpoolctl import threadpool_limits
from research.challenger.trees.fit import split


def pack(tree):
    nodes = []
    for row in tree.nodes:
        if row["is_leaf"]:
            nodes.append([float(row["value"])])
        else:
            if row["is_categorical"]:
                raise ValueError("Unexpected categorical split")
            nodes.append([int(row["feature_idx"]), float(row["num_threshold"]),
                          int(row["left"]), int(row["right"])])
    return nodes


def run(block, n, first, end, days):
    if sklearn.__version__ != "1.8.0":
        raise ValueError("Unexpected training environment")
    x, labels, w, check = split(block, n, first, end, days)
    result = []
    for y in labels.T:
        bounds = np.sort(y)[[int(.025*(n-1)), int(.975*(n-1))]]
        model = HistGradientBoostingRegressor(
            loss="squared_error", max_iter=48, learning_rate=.05,
            max_leaf_nodes=7, max_depth=3, min_samples_leaf=512,
            l2_regularization=100, max_bins=63, early_stopping=False,
            random_state=20261229)
        model.fit(x, np.clip(y, *bounds), sample_weight=w)
        result.append(dict(base=float(model._baseline_prediction[0, 0]),
                           trees=[pack(t[0]) for t in model._predictors],
                           check=model.predict(check).tolist()))
    return result


if __name__ == "__main__":
    mat = np.frombuffer(sys.stdin.buffer.read(), dtype="<f8").reshape(-1, 21)
    with threadpool_limits(limits=1):
        print(json.dumps(run(mat, *map(int, sys.argv[1:])), allow_nan=False))
