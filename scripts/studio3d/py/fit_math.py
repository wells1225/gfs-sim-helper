"""Scale math for fit.py, in pure Python (no bpy) so it can be tested without Blender."""

# Without a seat or top plane, a photo mesh is scaled to 90% of the envelope so it never touches the edges.
NORMALIZE_MARGIN = 0.90


def normalize_factor(size, envelope_size, has_contact_plane):
    """
    Uniform scale that fits a mesh of `size` (x, y, z metres) into `envelope_size`. With a seat or top plane the mesh
    fills the envelope exactly: the contact step then rescales it to the donor's height by at most 10%, and a 90%
    margin here would by itself need an 11% correction whenever width or depth is the limiting axis.
    """
    factor = min(envelope_size[a] / size[a] for a in range(3))
    return factor if has_contact_plane else factor * NORMALIZE_MARGIN
