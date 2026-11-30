"""Tests for lod_bounds.py. Run: python3 -B scripts/studio3d/py/test_lod_bounds.py (lod-bounds.test.ts runs it)."""

import unittest

from lod_bounds import LOD0_MAX_CORRECTION, LodFitError, coords_bounds, correct_lod_coords

# The pass rules validate-output.ts applies to every LOD (Y-up metres).
TS_ENVELOPE_EPS = 1e-4
TS_MAX_LOD_DRIFT = 0.05

TABLETOP_DECOR_ENVELOPE = {"min": [-0.25, 0.0, -0.25], "max": [0.25, 0.55, 0.25]}
GROUND_TOLERANCE = 0.015


def yup(c):
    """Blender Z-up (x, y, z) -> Y-up (x, z, -y)."""
    return (c[0], c[2], -c[1])


def blender(c):
    """Y-up (x, y, z) -> Blender Z-up (x, -z, y)."""
    return (c[0], -c[2], c[1])


def yup_bounds(coords):
    pts = [yup(c) for c in coords]
    return (
        [min(p[a] for p in pts) for a in range(3)],
        [max(p[a] for p in pts) for a in range(3)],
    )


def ts_would_accept(coords, envelope, lod0_coords):
    """Mirrors validateMeshLod's envelope check, checkGroundingAndSize's ground check and checkLodBoundsDrift."""
    bmin, bmax = yup_bounds(coords)
    lmin, lmax = yup_bounds(lod0_coords)
    problems = []
    for a in range(3):
        if bmin[a] < envelope["min"][a] - TS_ENVELOPE_EPS or bmax[a] > envelope["max"][a] + TS_ENVELOPE_EPS:
            problems.append(f"axis {a} outside envelope: {bmin[a]:.4f}..{bmax[a]:.4f}")
        if abs(bmin[a] - lmin[a]) > TS_MAX_LOD_DRIFT or abs(bmax[a] - lmax[a]) > TS_MAX_LOD_DRIFT:
            problems.append(f"axis {a} drifted from LOD0")
    if abs(bmin[1]) > GROUND_TOLERANCE:
        problems.append(f"not grounded: min y {bmin[1]:.4f}")
    return problems


def box_corners_yup(x0, y0, z0, x1, y1, z1):
    return [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]


# LOD0 of the real 1024-res trellis-cli vase that passed fit: grounded, inside the tabletop-decor envelope.
LOD0 = [blender(p) for p in box_corners_yup(-0.24, 0.0, -0.249, 0.24, 0.52, 0.249)]


class CorrectLodCoordsTests(unittest.TestCase):
    def test_reported_lod2_sink_and_front_overshoot_is_brought_back_inside(self):
        # Tylers_PC, 2026-11-29: after decimation LOD2 sank to Y = -0.027 and poked out to z = 0.255.
        lod2 = [blender(p) for p in box_corners_yup(-0.238, -0.027, -0.247, 0.238, 0.515, 0.255)]
        self.assertNotEqual(ts_would_accept(lod2, TABLETOP_DECOR_ENVELOPE, LOD0), [])

        fixed = correct_lod_coords(lod2, TABLETOP_DECOR_ENVELOPE)
        self.assertEqual(ts_would_accept(fixed, TABLETOP_DECOR_ENVELOPE, LOD0), [])

    def test_lod1_overshoot_on_every_side_is_clamped(self):
        lod1 = [blender(p) for p in box_corners_yup(-0.262, -0.012, -0.271, 0.259, 0.571, 0.268)]
        fixed = correct_lod_coords(lod1, TABLETOP_DECOR_ENVELOPE)
        self.assertEqual(ts_would_accept(fixed, TABLETOP_DECOR_ENVELOPE, LOD0), [])

    def test_a_lod_that_floats_after_decimation_is_put_back_on_the_floor(self):
        lod2 = [blender(p) for p in box_corners_yup(-0.24, 0.03, -0.24, 0.24, 0.53, 0.24)]
        fixed = correct_lod_coords(lod2, TABLETOP_DECOR_ENVELOPE)
        self.assertEqual(ts_would_accept(fixed, TABLETOP_DECOR_ENVELOPE, LOD0), [])
        self.assertAlmostEqual(yup_bounds(fixed)[0][1], 0.0, places=6)

    def test_a_lod_already_inside_is_returned_unchanged(self):
        fixed = correct_lod_coords(LOD0, TABLETOP_DECOR_ENVELOPE)
        self.assertEqual([tuple(c) for c in LOD0], fixed)

    def test_drift_bigger_than_the_correction_limit_fails_loudly(self):
        sunk = [blender(p) for p in box_corners_yup(-0.24, -0.08, -0.24, 0.24, 0.5, 0.24)]
        with self.assertRaises(LodFitError):
            correct_lod_coords(sunk, TABLETOP_DECOR_ENVELOPE)

        wide = [blender(p) for p in box_corners_yup(-0.33, 0.0, -0.24, 0.24, 0.5, 0.24)]
        with self.assertRaises(LodFitError):
            correct_lod_coords(wide, TABLETOP_DECOR_ENVELOPE)

    def test_a_shift_that_would_drift_from_lod0_fails_loudly(self):
        # Decimation dropped LOD2's foot (floats 3.5 cm) and shaved 2 cm off its top: lowering it by 3.5 cm would
        # put its top 5.5 cm under LOD0's, which validate-output.ts refuses as LOD drift.
        lod2 = [blender(p) for p in box_corners_yup(-0.24, 0.035, -0.24, 0.24, 0.50, 0.24)]
        with self.assertRaises(LodFitError):
            correct_lod_coords(lod2, TABLETOP_DECOR_ENVELOPE, reference_bounds=coords_bounds(LOD0))

    def test_lod1_and_lod2_shifts_do_not_add_up_past_the_drift_limit(self):
        lod1 = [blender(p) for p in box_corners_yup(-0.24, 0.03, -0.24, 0.24, 0.55, 0.24)]
        ref = coords_bounds(LOD0)
        fixed1 = correct_lod_coords(lod1, TABLETOP_DECOR_ENVELOPE, reference_bounds=ref)
        self.assertEqual(ts_would_accept(fixed1, TABLETOP_DECOR_ENVELOPE, LOD0), [])
        # LOD2 starts from the corrected LOD1 (Blender z is up), floats 2.5 cm and loses 2.5 cm off its top.
        lod2 = [(c[0], c[1], c[2] + 0.025 if c[2] < 0.1 else c[2] - 0.025) for c in fixed1]
        try:
            fixed2 = correct_lod_coords(lod2, TABLETOP_DECOR_ENVELOPE, reference_bounds=ref)
        except LodFitError:
            return
        self.assertEqual(ts_would_accept(fixed2, TABLETOP_DECOR_ENVELOPE, LOD0), [])

    def test_lod0_gets_only_the_small_tolerance(self):
        lod0 = [blender(p) for p in box_corners_yup(-0.24, -0.02, -0.24, 0.24, 0.5, 0.24)]
        with self.assertRaises(LodFitError):
            correct_lod_coords(lod0, TABLETOP_DECOR_ENVELOPE, max_correction=LOD0_MAX_CORRECTION)
        tiny = [blender(p) for p in box_corners_yup(-0.24, -0.004, -0.24, 0.24, 0.5, 0.254)]
        fixed = correct_lod_coords(tiny, TABLETOP_DECOR_ENVELOPE, max_correction=LOD0_MAX_CORRECTION)
        self.assertEqual(ts_would_accept(fixed, TABLETOP_DECOR_ENVELOPE, fixed), [])

    def test_no_envelope_or_no_vertices_is_a_no_op(self):
        self.assertEqual(correct_lod_coords([], TABLETOP_DECOR_ENVELOPE), [])
        self.assertEqual(correct_lod_coords(LOD0, None), [tuple(c) for c in LOD0])


if __name__ == "__main__":
    unittest.main()
