"""Fit the locked leave-one-year-out study with no access to the application or its database."""
import os
for key in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[key] = "1"

from pathlib import Path
import json
import sys
import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import Ridge


def keep_outside_year(starts, ends, omit):
    """Use only samples whose entire [feature start, outcome end] misses omit."""
    if (starts > ends).any():
        raise ValueError("Invalid sample window")
    return (ends < f"{omit}-01-01") | (starts >= f"{omit + 1}-01-01")


def fit_models(folder):
    df = pd.read_csv(folder / "research.csv")
    dates = json.loads((folder / "dates.json").read_text())
    assert dates == sorted(set(dates)) and dates[-1] == "2026-12-18"
    indices = {d: i for i, d in enumerate(dates)}
    features = df.columns[7:].tolist()
    assert len(features) == 41 and features[9] == "return20"
    assert not df.duplicated(["day","ticker"]).any()
    assert df.notna().all().all() and np.isfinite(df[features + ["target"]].to_numpy()).all()
    df = df[df.until != "FUTURE"].copy()
    assert (df.day.map(indices) >= 99).all()
    assert ((df.until.map(indices) - df.day.map(indices)) == 17).all()
    df["begin"] = df.day.map({d:dates[i-99] for i,d in enumerate(dates) if i >= 99})
    for year in (2023, 2024, 2025, 2026):
        start, end = f"{year}-01-01", f"{year+1}-01-01"
        train = df.loc[df.until < start]
        valid = df.loc[(df.day >= start) & (df.until < end)]
        assert train.until.max() < valid.day.min() and valid.day.nunique() > 200
        out = valid[["day","ticker"]].copy()
        models = []
        for omit in [None, *range(2020, year)]:
            selection = train if omit is None else train.loc[keep_outside_year(train.begin, train.until, omit)]
            assert len(selection)>0 and selection.until.max()<start
            if omit is not None:
                assert len(selection)<len(train)
                assert not ((selection.begin <= f"{omit}-12-31") & (selection.until >= f"{omit}-01-01")).any()
            x=selection[features].to_numpy()
            transform=StandardScaler().fit(x)
            scaled=np.clip(transform.transform(x),-4,4)
            model=Ridge(alpha=4000).fit(scaled,selection.target.to_numpy())
            out[str(omit or "full")]=model.predict(np.clip(transform.transform(valid[features].to_numpy()),-4,4))
            models.append(dict(omit=omit, rows=len(selection), through=selection.until.max(), kind="ridge",
                               mean=transform.mean_.tolist(), std=transform.scale_.tolist(),
                               coef=model.coef_.tolist(), bias=float(model.intercept_)))
        (folder / f"{year}.json").write_text(json.dumps(dict(models=models,features=features),allow_nan=False))
        out.to_csv(folder / f"{year}.csv",index=False,float_format="%.17g")
        print(year, len(models), "fits,", len(valid), "aligned predictions per fit",flush=True)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    fit_models(Path(sys.argv[1]))
