"""Canary tests for accidental inclusion of a removed year."""
import unittest
import pandas as pd
from stability import keep_outside_year

class PurgeTest(unittest.TestCase):
    def test_purge_including_overlapping_lookbacks_and_labels(self):
        starts=pd.Series(["2020-07-01","2020-01-01","2021-12-31","2021-01-02","2022-01-01"])
        ends=pd.Series(["2020-12-31","2021-01-01","2022-03-10","2021-06-01","2022-06-09"])
        self.assertEqual(keep_outside_year(starts,ends,2021).tolist(),[True,False,False,False,True])

    def test_invalid_span_is_not_silently_used(self):
        with self.assertRaises(ValueError):
            keep_outside_year(pd.Series(["2023-02-01"]),pd.Series(["2022-12-31"]),2021)

if __name__ == "__main__":
    unittest.main()
