"""Bounds correction for decimated LODs, in pure Python (no bpy) so it can be tested without Blender."""


class LodFitError(RuntimeError):
    """A decimated LOD drifted further than the correction limit."""


# Largest correction applied to decimated LOD1 and LOD2 (seen from 20 m and further), kept under validate-output.ts's
# 0.05 m LOD drift limit. LOD0 is seen close up, so it only gets the old 5 mm tolerance. A LOD that drifted further
# fails loudly instead of being reshaped.
LOD_MAX_CORRECTION = 0.04
LOD0_MAX_CORRECTION = 0.005
# validate-output.ts refuses a LOD whose bounds moved more than 0.05 m from LOD0's; stay just inside that.
LOD_MAX_DRIFT = 0.049


def envelope_to_blender(envelope_yup):
    """Y-up (x, y, z) envelope -> Blender Z-up (x, -z, y) min/max tuples."""
    env_min = envelope_yup["min"]
    env_max = envelope_yup["max"]
    return (
        (float(env_min[0]), -float(env_max[2]), float(env_min[1])),
        (float(env_max[0]), -float(env_min[2]), float(env_max[1])),
    )


def coords_bounds(coords):
    """(min, max) tuples of Blender Z-up coordinates."""
    return (
        tuple(min(c[a] for c in coords) for a in range(3)),
        tuple(max(c[a] for c in coords) for a in range(3)),
    )


def _clamp_axis_into(out, axis, lo, hi, label, max_correction):
    """Clamps every coordinate on one axis into [lo, hi]; refuses an overshoot bigger than max_correction."""
    values = [c[axis] for c in out]
    below = lo - min(values)
    above = max(values) - hi
    if below > max_correction or above > max_correction:
        raise LodFitError(
            f"{label} drifted {max(below, above):.3f} m outside the item's space after simplification "
            f"(limit {max_correction:.3f} m)."
        )
    for c in out:
        if c[axis] < lo:
            c[axis] = lo
        elif c[axis] > hi:
            c[axis] = hi


def correct_lod_coords(coords, envelope_yup, label="LOD", max_correction=LOD_MAX_CORRECTION, reference_bounds=None):
    """
    Returns a corrected copy of Blender Z-up vertex coordinates [(x, y, z), ...] for one decimated LOD:
    puts a LOD that floats after simplification back on the floor, then clamps vertices that sank below the floor
    or poked out of the envelope back onto it. Raises LodFitError when any of that exceeds max_correction, or when
    the result's bounds sit more than LOD_MAX_DRIFT from reference_bounds (LOD0's, from coords_bounds).
    """
    if envelope_yup is None or len(coords) == 0:
        return [tuple(c) for c in coords]
    bmin, bmax = envelope_to_blender(envelope_yup)
    out = [list(c) for c in coords]

    gap = min(c[2] for c in out) - bmin[2]
    if gap > max_correction:
        raise LodFitError(f"{label} floats {gap:.3f} m above the floor after simplification.")
    if gap > 0.0:
        for c in out:
            c[2] -= gap

    for axis in range(3):
        _clamp_axis_into(out, axis, bmin[axis], bmax[axis], label, max_correction)

    if reference_bounds is not None:
        got_min, got_max = coords_bounds(out)
        ref_min, ref_max = reference_bounds
        for axis in range(3):
            drift = max(abs(got_min[axis] - ref_min[axis]), abs(got_max[axis] - ref_max[axis]))
            if drift > LOD_MAX_DRIFT:
                raise LodFitError(f"{label} moved {drift:.3f} m away from LOD0 after simplification.")
    return [tuple(c) for c in out]
