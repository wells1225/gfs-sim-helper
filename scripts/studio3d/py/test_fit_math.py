"""Tests for fit_math.py. Run: python3 -B scripts/studio3d/py/test_fit_math.py (lod-bounds.test.ts runs it)."""

import unittest

from fit_math import normalize_factor

# side-table envelope 0.846 x 0.77 x 0.693 (Y-up), top at 0.741 with at most 10% correction.
SIDE_TABLE_ENV = (0.846, 0.77, 0.693)
TOP = 0.741
MAX_CORRECTION = 0.1


def correction_after_normalize(size, top_fraction, has_contact):
    """A mesh whose top sits at top_fraction of its height: how far the contact step must still scale it."""
    f = normalize_factor(size, SIDE_TABLE_ENV, has_contact)
    measured_top = size[1] * f * top_fraction
    return abs(TOP / measured_top - 1.0)


class NormalizeFactorTests(unittest.TestCase):
    def test_a_photo_side_table_with_the_donors_own_proportions_fits(self):
        # Width is the limiting axis (Neon's review): scaling to 90% of the envelope needed an 11% top correction.
        size = (8.46, 7.41, 6.93)  # trellis output at 10x scale
        self.assertLessEqual(correction_after_normalize(size, 1.0, True), MAX_CORRECTION)

    def test_a_tall_photo_side_table_still_fits(self):
        size = (2.0, 3.0, 2.0)
        self.assertLessEqual(correction_after_normalize(size, 1.0, True), MAX_CORRECTION)

    def test_decor_without_a_contact_plane_keeps_the_10_percent_margin(self):
        self.assertAlmostEqual(normalize_factor((1.0, 1.0, 1.0), (0.5, 0.55, 0.5), False), 0.45)

    def test_with_a_contact_plane_it_fills_the_envelope_exactly(self):
        self.assertAlmostEqual(normalize_factor((1.0, 1.0, 1.0), (0.5, 0.55, 0.5), True), 0.5)


if __name__ == "__main__":
    unittest.main()
