"""Independent linear algebra audit. No fitted parameters are mutated."""
import json
from pathlib import Path
import subprocess
import numpy as np


def audit():
    data = json.loads(Path("research/lifecycle/seed.json").read_text(encoding="utf8"))
    command = """import {paired} from './research/lifecycle/model.mjs';
import seed from './research/lifecycle/seed.json' with {type:'json'};
console.log(JSON.stringify(Object.fromEntries(Object.entries(seed.states).map(
  ([k,s])=>[k,paired(s,seed.firstEligible)]))))"""
    models = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", command]))
    for p, s in data["states"].items():
        n = s["dates"]
        gram = np.array(s["xx"])
        gram = gram + np.tril(gram, -1).T
        assert np.min(np.linalg.eigvalsh(gram)) >= -1e-8
        design = np.empty((28, 28))
        design[0, 0] = n
        design[0, 1:] = design[1:, 0] = s["sx"]
        design[1:, 1:] = gram + np.eye(27) * (.1*n)
        for task in ("equity", "swing"):
            m = models[p][task]
            expected = np.linalg.solve(design, [s[task]["sy"], *s[task]["xy"]])
            np.testing.assert_allclose([m["intercept"], *m["beta"]], expected, atol=1e-10, rtol=0)
            assert m["through"] < m["asOf"]
            assert m["band"] == np.quantile(s[task]["errors"], .5, method="lower")
            print(p, task, s["n"], n, "coefficients and uncertainty match")


if __name__ == "__main__":
    audit()
