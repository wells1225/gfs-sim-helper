"""Bounds correction for decimated LODs, in pure Python (no bpy) so it can be tested without Blender."""


class LodFitError(RuntimeError):
    """A decimated LOD drifted further than the correction limit."""


# Largest correction applied to a decimated LOD, kept under validate-output.ts's 0.05 m LOD drift limit. A LOD that
# drifted further fails loudly instead of being reshaped.
LOD_MAX_CORRECTION = 0.04


def envelope_to_blender(envelope_yup):
    """Y-up (x, y, z) envelope -> Blender Z-up (x, -z, y) min/max tuples."""
    env_min = envelope_yup["min"]
    env_max = envelope_yup["max"]
    return (
        (float(env_min[0]), -float(env_max[2]), float(env_min[1])),
        (float(env_max[0]), -float(env_min[2]), float(env_max[1])),
    )


def _shift_axis_into(out, axis, lo, hi, label):
    """Clamps every coordinate on one axis into [lo, hi]; refuses an overshoot bigger than LOD_MAX_CORRECTION."""
    values = [c[axis] for c in out]
    below = lo - min(values)
    above = max(values) - hi
    if below > LOD_MAX_CORRECTION or above > LOD_MAX_CORRECTION:
        raise LodFitError(
            f"{label} drifted {max(below, above):.3f} m outside the item's space after simplification "
            f"(limit {LOD_MAX_CORRECTION:.2f} m)."
        )
    for c in out:
        if c[axis] < lo:
            c[axis] = lo
        elif c[axis] > hi:
            c[axis] = hi


def correct_lod_coords(coords, envelope_yup, label="LOD"):
    """
    Returns a corrected copy of Blender Z-up vertex coordinates [(x, y, z), ...] for one decimated LOD:
    puts a LOD that floats after simplification back on the floor, then clamps vertices that sank below the floor
    or poked out of the envelope back onto it. Raises LodFitError when any of that exceeds LOD_MAX_CORRECTION.
    """
    if envelope_yup is None or len(coords) == 0:
        return [tuple(c) for c in coords]
    bmin, bmax = envelope_to_blender(envelope_yup)
    out = [list(c) for c in coords]

    gap = min(c[2] for c in out) - bmin[2]
    if gap > LOD_MAX_CORRECTION:
        raise LodFitError(f"{label} floats {gap:.3f} m above the floor after simplification.")
    if gap > 0.0:
        for c in out:
            c[2] -= gap

    for axis in range(3):
        _shift_axis_into(out, axis, bmin[axis], bmax[axis], label)
    return [tuple(c) for c in out]
