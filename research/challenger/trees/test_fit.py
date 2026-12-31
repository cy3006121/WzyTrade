"""Contract tests only. No research metrics come from these arrays."""
import unittest

import numpy as np

from .fit import split, weights


class TreeFold(unittest.TestCase):
    def setUp(self):
        self.X = np.zeros((1026, 21))
        self.X[:800, 0] = 100
        self.X[800:1024, 0] = 105
        self.X[1024:, 0] = 130
        self.X[1024:, -2:] = np.nan

    def sample(self):
        return split(self.X, 1024, 130, 170, 15)

    def test_dates_have_equal_total_weight_despite_different_coverage(self):
        x, y, w, future = self.sample()
        self.assertEqual((x.shape, y.shape, future.shape), ((1024, 18), (1024, 2), (2, 18)))
        self.assertAlmostEqual(w.mean(), 1)
        self.assertAlmostEqual(w[:800].sum(), w[800:].sum())
        np.testing.assert_array_equal(weights([0, 0, 1, 1]), np.ones(4))

    def test_labels_are_never_transmitted_for_prediction_rows(self):
        self.X[-1, -1] = 0.
        with self.assertRaises(ValueError):
            self.sample()

    def test_embargo_and_infinite_ranks_are_rejected(self):
        self.X[1023, 0] = 110
        with self.assertRaises(ValueError):
            self.sample()
        self.X[1023, 0] = 105
        self.X[15, 5] = np.inf
        with self.assertRaises(ValueError):
            self.sample()

    def test_future_row_must_be_inside_a_single_validation_fold(self):
        self.X[-1, 0] = 170
        with self.assertRaises(ValueError):
            self.sample()
