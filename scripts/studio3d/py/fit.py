"""Coordinate normalization, archetype fit, contact-plane alignment, keep-out & slot checks."""

import math
import bmesh
import bpy
from mathutils import Matrix, Vector


UPWARD_NORMAL_MIN_Z = 0.85
KEEP_OUT_INSET = 0.002
ENVELOPE_EPS = 1e-3


class FitRefusal(Exception):
    """Raised when a mesh cannot physically fit the target archetype."""

    def __init__(self, reason, detail):
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


def yup_point_to_blender(pt):
    """Converts a Y-up (Sims 4 / glTF) point (x, y, z) into Blender Z-up (x, -z, y)."""
    return (float(pt[0]), -float(pt[2]), float(pt[1]))


def blender_point_to_yup(pt):
    """Converts a Blender Z-up point (x, y, z) into Y-up (Sims 4 / glTF) (x, z, -y)."""
    return (float(pt[0]), float(pt[2]), -float(pt[1]))


def compute_blender_bounds(obj):
    """Returns (min_xyz, max_xyz) in Blender local/world space (assuming identity matrix_world)."""
    verts = obj.data.vertices
    if len(verts) == 0:
        raise FitRefusal("empty-mesh", "Mesh contains zero vertices.")
    min_x = min_y = min_z = math.inf
    max_x = max_y = max_z = -math.inf
    for v in verts:
        co = v.co
        x, y, z = co.x, co.y, co.z
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
            raise FitRefusal("non-finite-mesh", "Mesh contains NaN or infinite vertex coordinates.")
        if x < min_x:
            min_x = x
        if y < min_y:
            min_y = y
        if z < min_z:
            min_z = z
        if x > max_x:
            max_x = x
        if y > max_y:
            max_y = y
        if z > max_z:
            max_z = z
    return (min_x, min_y, min_z), (max_x, max_y, max_z)


def compute_yup_bounds(obj):
    """Returns {'min': [x, y, z], 'max': [x, y, z]} in Sims 4 / glTF Y-up metres."""
    bmin, bmax = compute_blender_bounds(obj)
    return {
        "min": [bmin[0], bmin[2], -bmax[1]],
        "max": [bmax[0], bmax[2], -bmin[1]],
    }


def apply_transform_and_clean(obj):
    """Bakes object world transform into mesh vertices, removes loose/degenerate geometry, fixes normals."""
    mesh = obj.data
    if obj.matrix_world != Matrix.Identity(4):
        mesh.transform(obj.matrix_world)
        obj.matrix_world = Matrix.Identity(4)

    bm = bmesh.new()
    bm.from_mesh(mesh)

    # Check finite coordinates first.
    for v in bm.verts:
        if not (math.isfinite(v.co.x) and math.isfinite(v.co.y) and math.isfinite(v.co.z)):
            bm.free()
            raise FitRefusal("non-finite-mesh", "Mesh contains non-finite vertex coordinates.")

    # Remove zero-area faces and loose edges/verts.
    degenerate_faces = [f for f in bm.faces if f.calc_area() <= 1e-12]
    if degenerate_faces:
        bmesh.ops.delete(bm, geom=degenerate_faces, context="FACES")

    loose_edges = [e for e in bm.edges if len(e.link_faces) == 0]
    if loose_edges:
        bmesh.ops.delete(bm, geom=loose_edges, context="EDGES")

    loose_verts = [v for v in bm.verts if len(v.link_faces) == 0]
    if loose_verts:
        bmesh.ops.delete(bm, geom=loose_verts, context="VERTS")

    if len(bm.verts) == 0 or len(bm.faces) == 0:
        bm.free()
        raise FitRefusal("empty-mesh", "Mesh has no valid faces after cleanup.")

    # Recalculate consistent outward normals on closed or manifold shells.
    has_boundary = any(len(e.link_faces) == 1 for e in bm.edges)
    if not has_boundary:
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if bm.calc_volume(signed=True) < 0.0:
            bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
    else:
        # For open meshes, ensure non-zero normals and flip only if mostly inward relative to centroid.
        bm.faces.ensure_lookup_table()
        centroid = Vector((0.0, 0.0, 0.0))
        for v in bm.verts:
            centroid += v.co
        centroid /= float(len(bm.verts))
        outward_score = 0.0
        for f in bm.faces:
            area = f.calc_area()
            if area <= 1e-12:
                continue
            delta = f.calc_center_median() - centroid
            if delta.length > 1e-6:
                outward_score += area * f.normal.dot(delta)
        if outward_score < -1e-6:
            bmesh.ops.reverse_faces(bm, faces=list(bm.faces))

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def translate_mesh(obj, dx, dy, dz):
    """Translates all mesh vertices in Blender Z-up space."""
    if dx == 0.0 and dy == 0.0 and dz == 0.0:
        return
    obj.data.transform(Matrix.Translation((dx, dy, dz)))
    obj.data.update()


def scale_mesh_about_base(obj, factor, base_x, base_y):
    """Uniformly scales mesh vertices about grounded base point (base_x, base_y, 0)."""
    if abs(factor - 1.0) <= 1e-9:
        return
    m = (
        Matrix.Translation((base_x, base_y, 0.0))
        @ Matrix.Scale(factor, 4)
        @ Matrix.Translation((-base_x, -base_y, 0.0))
    )
    obj.data.transform(m)
    obj.data.update()


def ground_and_align(obj, envelope_yup, horizontal_align):
    """Grounds mesh on Blender z = 0 (Y-up y = 0) and aligns horizontally inside envelope."""
    bmin, bmax = compute_blender_bounds(obj)
    env_min = envelope_yup["min"]
    env_max = envelope_yup["max"]

    target_cx = 0.5 * (env_min[0] + env_max[0])
    cur_cx = 0.5 * (bmin[0] + bmax[0])
    dx = target_cx - cur_cx

    # Y-up Z maps to Blender -Y, so Y-up [env_min[2], env_max[2]] maps to Blender [-env_max[2], -env_min[2]].
    env_by_min = -env_max[2]
    env_by_max = -env_min[2]
    if horizontal_align == "back-to-wall":
        thickness = bmax[1] - bmin[1]
        if thickness <= env_max[2] + 1e-4:
            # Place back face (Blender max Y = Y-up min Z) at wall plane y = 0.
            dy = 0.0 - bmax[1]
        else:
            dy = 0.5 * (env_by_min + env_by_max) - 0.5 * (bmin[1] + bmax[1])
    else:
        dy = 0.5 * (env_by_min + env_by_max) - 0.5 * (bmin[1] + bmax[1])

    dz = -bmin[2]
    translate_mesh(obj, dx, dy, dz)
    return (dx, dy, dz)


def measure_contact_plane(obj, rule):
    """Finds the largest upward flat region inside [bandMin, bandMax] in Blender Z-up space."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.normal_update()

    band_min = float(rule["bandMin"])
    band_max = float(rule["bandMax"])
    min_area = float(rule["minFlatArea"])
    bin_size = 0.01
    bins = {}

    for f in bm.faces:
        if len(f.verts) != 3:
            continue
        area = f.calc_area()
        if area <= 1e-10:
            continue
        if f.normal.z < UPWARD_NORMAL_MIN_Z:
            continue
        mean_z = (f.verts[0].co.z + f.verts[1].co.z + f.verts[2].co.z) / 3.0
        if mean_z < band_min or mean_z > band_max:
            continue
        key = int(round(mean_z / bin_size))
        entry = bins.get(key)
        if entry is None:
            bins[key] = [mean_z * area, area]
        else:
            entry[0] += mean_z * area
            entry[1] += area

    bm.free()

    if not bins:
        return None

    sorted_keys = sorted(bins.keys())
    best_height = 0.0
    best_area = 0.0
    cluster_wz = 0.0
    cluster_area = 0.0
    prev_key = None

    for key in sorted_keys:
        wz, area = bins[key]
        if prev_key is not None and key - prev_key > 1:
            if cluster_area > best_area:
                best_area = cluster_area
                best_height = cluster_wz / cluster_area
            cluster_wz = 0.0
            cluster_area = 0.0
        cluster_wz += wz
        cluster_area += area
        prev_key = key

    if cluster_area > best_area:
        best_area = cluster_area
        best_height = cluster_wz / cluster_area

    if best_area < min_area:
        return None
    return (best_height, best_area)


def _triangle_intersects_aabb(v0, v1, v2, bmin, bmax):
    """Exact 3D triangle vs axis-aligned box intersection (Separating Axis Theorem)."""
    cx = 0.5 * (bmin[0] + bmax[0])
    cy = 0.5 * (bmin[1] + bmax[1])
    cz = 0.5 * (bmin[2] + bmax[2])
    hx = 0.5 * (bmax[0] - bmin[0])
    hy = 0.5 * (bmax[1] - bmin[1])
    hz = 0.5 * (bmax[2] - bmin[2])
    if hx <= 0.0 or hy <= 0.0 or hz <= 0.0:
        return False

    a0, a1, a2 = v0[0] - cx, v0[1] - cy, v0[2] - cz
    b0, b1, b2 = v1[0] - cx, v1[1] - cy, v1[2] - cz
    c0, c1, c2 = v2[0] - cx, v2[1] - cy, v2[2] - cz

    if min(a0, b0, c0) > hx or max(a0, b0, c0) < -hx:
        return False
    if min(a1, b1, c1) > hy or max(a1, b1, c1) < -hy:
        return False
    if min(a2, b2, c2) > hz or max(a2, b2, c2) < -hz:
        return False

    e0x, e0y, e0z = b0 - a0, b1 - a1, b2 - a2
    e1x, e1y, e1z = c0 - b0, c1 - b1, c2 - b2
    e2x, e2y, e2z = a0 - c0, a1 - c1, a2 - c2

    nx = e0y * e1z - e0z * e1y
    ny = e0z * e1x - e0x * e1z
    nz = e0x * e1y - e0y * e1x
    plane_dist = nx * a0 + ny * a1 + nz * a2
    plane_rad = hx * abs(nx) + hy * abs(ny) + hz * abs(nz)
    if abs(plane_dist) > plane_rad:
        return False

    for ex, ey, ez in ((e0x, e0y, e0z), (e1x, e1y, e1z), (e2x, e2y, e2z)):
        p0 = -ez * a1 + ey * a2
        p1 = -ez * b1 + ey * b2
        p2 = -ez * c1 + ey * c2
        rad = hy * abs(ez) + hz * abs(ey)
        if min(p0, p1, p2) > rad or max(p0, p1, p2) < -rad:
            return False

        p0 = ez * a0 - ex * a2
        p1 = ez * b0 - ex * b2
        p2 = ez * c0 - ex * c2
        rad = hx * abs(ez) + hz * abs(ex)
        if min(p0, p1, p2) > rad or max(p0, p1, p2) < -rad:
            return False

        p0 = -ey * a0 + ex * a1
        p1 = -ey * b0 + ex * b1
        p2 = -ey * c0 + ex * c1
        rad = hx * abs(ey) + hy * abs(ex)
        if min(p0, p1, p2) > rad or max(p0, p1, p2) < -rad:
            return False

    return True


def check_keep_out_boxes(obj, keep_out_boxes):
    """Refuses if any mesh triangle intrudes into any archetype keep-out box (Y-up coords)."""
    if not keep_out_boxes:
        return
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))

    tris_yup = [
        (
            blender_point_to_yup(f.verts[0].co),
            blender_point_to_yup(f.verts[1].co),
            blender_point_to_yup(f.verts[2].co),
        )
        for f in bm.faces
        if len(f.verts) == 3
    ]
    bm.free()

    for box in keep_out_boxes:
        bmin = (
            float(box["min"][0]) + KEEP_OUT_INSET,
            float(box["min"][1]) + KEEP_OUT_INSET,
            float(box["min"][2]) + KEEP_OUT_INSET,
        )
        bmax = (
            float(box["max"][0]) - KEEP_OUT_INSET,
            float(box["max"][1]) - KEEP_OUT_INSET,
            float(box["max"][2]) - KEEP_OUT_INSET,
        )
        for v0, v1, v2 in tris_yup:
            if _triangle_intersects_aabb(v0, v1, v2, bmin, bmax):
                raise FitRefusal(
                    "keep-out-intrusion",
                    f"Mesh intrudes into keep-out box {box['id']} ({box['label']}).",
                )


def _interp_y_in_triangle_xz(px, pz, a, b, c):
    v0x, v0z = c[0] - a[0], c[2] - a[2]
    v1x, v1z = b[0] - a[0], b[2] - a[2]
    v2x, v2z = px - a[0], pz - a[2]
    dot00 = v0x * v0x + v0z * v0z
    dot01 = v0x * v1x + v0z * v1z
    dot02 = v0x * v2x + v0z * v2z
    dot11 = v1x * v1x + v1z * v1z
    dot12 = v1x * v2x + v1z * v2z
    denom = dot00 * dot11 - dot01 * dot01
    if abs(denom) < 1e-12:
        return None
    inv = 1.0 / denom
    u = (dot11 * dot02 - dot01 * dot12) * inv
    v = (dot00 * dot12 - dot01 * dot02) * inv
    eps = -1e-4
    if u >= eps and v >= eps and u + v <= 1.0 - eps:
        return a[1] + u * (c[1] - a[1]) + v * (b[1] - a[1])
    return None


def check_surface_slots(obj, slots):
    """Refuses if any required surface slot lacks upward-facing geometry underneath it."""
    if not slots:
        return
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.normal_update()

    upward_tris = [
        (
            blender_point_to_yup(f.verts[0].co),
            blender_point_to_yup(f.verts[1].co),
            blender_point_to_yup(f.verts[2].co),
        )
        for f in bm.faces
        if len(f.verts) == 3 and f.normal.z >= UPWARD_NORMAL_MIN_Z and f.calc_area() > 1e-10
    ]
    bm.free()

    for slot in slots:
        sx, sy, sz = (float(slot["position"][0]), float(slot["position"][1]), float(slot["position"][2]))
        tol = float(slot["tolerance"])
        supported = False
        for a, b, c in upward_tris:
            hit_y = _interp_y_in_triangle_xz(sx, sz, a, b, c)
            if hit_y is not None and abs(hit_y - sy) <= tol:
                supported = True
                break
        if not supported:
            raise FitRefusal(
                "slot-unsupported",
                f"Surface does not support slot {slot['id']} at ({sx:.3f}, {sy:.3f}, {sz:.3f}).",
            )


def _is_within_envelope(bounds_yup, envelope_yup):
    for axis in range(3):
        if bounds_yup["min"][axis] < envelope_yup["min"][axis] - ENVELOPE_EPS:
            return False
        if bounds_yup["max"][axis] > envelope_yup["max"][axis] + ENVELOPE_EPS:
            return False
    return True


def fit_mesh_to_archetype(obj, config):
    """Runs full cleanup, grounding, centering, scale/seat alignment, envelope, keep-out, and slot checks."""
    envelope_yup = config["envelope"]
    min_dims = config["minDimensions"]
    horizontal_align = config.get("horizontalAlign", "center")
    contact_rule = config.get("contactPlane")
    keep_out_boxes = config.get("keepOutBoxes", [])
    slots = config.get("slots", [])
    normalize_scale = bool(config.get("normalizeScale", False))

    apply_transform_and_clean(obj)

    total_scale = 1.0
    total_tx = 0.0
    total_ty = 0.0
    total_tz = 0.0

    dx, dy, dz = ground_and_align(obj, envelope_yup, horizontal_align)
    total_tx += dx
    total_ty += dy
    total_tz += dz

    bounds_yup = compute_yup_bounds(obj)
    size_x = bounds_yup["max"][0] - bounds_yup["min"][0]
    size_y = bounds_yup["max"][1] - bounds_yup["min"][1]
    size_z = bounds_yup["max"][2] - bounds_yup["min"][2]
    if size_x <= 1e-6 or size_y <= 1e-6 or size_z <= 1e-6:
        raise FitRefusal("too-small", "Mesh is collapsed along at least one axis.")

    env_dx = envelope_yup["max"][0] - envelope_yup["min"][0]
    env_dy = envelope_yup["max"][1] - envelope_yup["min"][1]
    env_dz = envelope_yup["max"][2] - envelope_yup["min"][2]

    # Mode C / arbitrary-scale normalization into the archetype envelope before contact-plane alignment.
    if normalize_scale:
        fit_factor = min(env_dx / size_x, env_dy / size_y, env_dz / size_z) * 0.90
        if fit_factor > 0.0 and math.isfinite(fit_factor):
            bmin, bmax = compute_blender_bounds(obj)
            scale_mesh_about_base(obj, fit_factor, 0.5 * (bmin[0] + bmax[0]), 0.5 * (bmin[1] + bmax[1]))
            total_scale *= fit_factor
            dx2, dy2, dz2 = ground_and_align(obj, envelope_yup, horizontal_align)
            total_tx += dx2
            total_ty += dy2
            total_tz += dz2

    measured_contact = None
    target_contact = None
    correction_ratio = None

    if contact_rule is not None:
        target_contact = float(contact_rule["targetHeight"])
        max_corr = float(contact_rule["maxCorrectionRatio"])
        tol = float(contact_rule["tolerance"])
        label = str(contact_rule.get("label", "contact surface"))

        found = measure_contact_plane(obj, contact_rule)
        if found is None:
            raise FitRefusal(
                "no-contact-surface",
                f"Could not find a flat upward {label} between {contact_rule['bandMin']:.2f} m and {contact_rule['bandMax']:.2f} m.",
            )
        measured_z, _area = found
        measured_contact = measured_z
        if measured_z <= 1e-4:
            raise FitRefusal("no-contact-surface", f"Measured {label} height is too close to the floor.")

        ratio = target_contact / measured_z
        correction_ratio = abs(ratio - 1.0)
        if correction_ratio > max_corr + 1e-6:
            raise FitRefusal(
                "contact-height-mismatch",
                f"Measured {label} height {measured_z:.3f} m would need {correction_ratio * 100.0:.1f}% vertical adjustment (max {max_corr * 100.0:.0f}%).",
            )

        bmin, bmax = compute_blender_bounds(obj)
        scale_mesh_about_base(obj, ratio, 0.5 * (bmin[0] + bmax[0]), 0.5 * (bmin[1] + bmax[1]))
        total_scale *= ratio
        dx3, dy3, dz3 = ground_and_align(obj, envelope_yup, horizontal_align)
        total_tx += dx3
        total_ty += dy3
        total_tz += dz3

        # Verify post-scale plane height is within 1 cm tolerance.
        rechecked = measure_contact_plane(obj, contact_rule)
        if rechecked is None or abs(rechecked[0] - target_contact) > tol + 1e-4:
            actual = "none" if rechecked is None else f"{rechecked[0]:.3f} m"
            raise FitRefusal(
                "contact-height-mismatch",
                f"After scaling, {label} height ({actual}) is outside {tol:.3f} m of {target_contact:.3f} m.",
            )
        measured_contact = rechecked[0]

    bounds_yup = compute_yup_bounds(obj)
    if not _is_within_envelope(bounds_yup, envelope_yup):
        raise FitRefusal(
            "exceeds-envelope",
            f"Fitted bounds {bounds_yup['min']}..{bounds_yup['max']} exceed archetype envelope {envelope_yup['min']}..{envelope_yup['max']}.",
        )

    final_dx = bounds_yup["max"][0] - bounds_yup["min"][0]
    final_dy = bounds_yup["max"][1] - bounds_yup["min"][1]
    final_dz = bounds_yup["max"][2] - bounds_yup["min"][2]
    if final_dx < min_dims[0] - 1e-4 or final_dy < min_dims[1] - 1e-4 or final_dz < min_dims[2] - 1e-4:
        raise FitRefusal(
            "too-small",
            f"Fitted size ({final_dx:.3f} x {final_dy:.3f} x {final_dz:.3f} m) is below minimum {min_dims}.",
        )

    check_keep_out_boxes(obj, keep_out_boxes)
    check_surface_slots(obj, slots)

    # Convert accumulated Blender translation into Y-up report vector.
    t_yup = blender_point_to_yup((total_tx, total_ty, total_tz))
    return {
        "bounds": bounds_yup,
        "fit": {
            "scaleApplied": round(total_scale, 6),
            "translationApplied": [round(t_yup[0], 6), round(t_yup[1], 6), round(t_yup[2], 6)],
            "measuredContactHeight": None if measured_contact is None else round(measured_contact, 6),
            "targetContactHeight": None if target_contact is None else round(target_contact, 6),
            "correctionRatio": None if correction_ratio is None else round(correction_ratio, 6),
        },
    }
