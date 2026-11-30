"""Non-destructive LOD0, LOD1, LOD2 generation obeying Sims 4 compiler triangle and vertex caps."""

import bmesh
import bpy

from lod_bounds import LOD0_MAX_CORRECTION, LOD_MAX_CORRECTION, coords_bounds, correct_lod_coords


def _triangulate_and_clean(obj):
    """Triangulates mesh in-place, removes loose verts/edges and zero-area faces, updates normals."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))

    bad_faces = [f for f in bm.faces if len(f.verts) != 3 or f.calc_area() <= 1e-12]
    if bad_faces:
        bmesh.ops.delete(bm, geom=bad_faces, context="FACES")

    loose_edges = [e for e in bm.edges if len(e.link_faces) == 0]
    if loose_edges:
        bmesh.ops.delete(bm, geom=loose_edges, context="EDGES")

    loose_verts = [v for v in bm.verts if len(v.link_faces) == 0]
    if loose_verts:
        bmesh.ops.delete(bm, geom=loose_verts, context="VERTS")

    # Clamp UVs to [0, 1] after decimation in case collapse interpolated slightly outside bounds.
    uv_layer = bm.loops.layers.uv.active
    if uv_layer is not None:
        for f in bm.faces:
            for loop in f.loops:
                uv = loop[uv_layer].uv
                uv.x = min(1.0, max(0.0, float(uv.x)))
                uv.y = min(1.0, max(0.0, float(uv.y)))

    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def count_triangles(obj):
    """Counts triangles in a mesh object (counting n-gons as n-2 triangles)."""
    total = 0
    for poly in obj.data.polygons:
        n = len(poly.vertices)
        if n >= 3:
            total += n - 2
    return total


def _apply_decimate_modifier(obj, ratio, delimit_uv):
    """Applies one Blender Collapse Decimate modifier pass to obj."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    mod = obj.modifiers.new(name="Studio3DDecimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = max(0.01, min(1.0, float(ratio)))
    mod.use_collapse_triangulate = True
    if delimit_uv:
        mod.delimit = {"UV"}
    else:
        mod.delimit = set()

    bpy.ops.object.modifier_apply(modifier=mod.name)


def _duplicate_mesh_object(source_obj, name):
    """Creates an independent copy of source_obj linked to the active collection."""
    mesh_copy = source_obj.data.copy()
    mesh_copy.name = name
    obj_copy = bpy.data.objects.new(name, mesh_copy)
    obj_copy.matrix_world = source_obj.matrix_world.copy()
    bpy.context.collection.objects.link(obj_copy)
    return obj_copy


def _decimate_to_cap(obj, target_tris, hard_max_tris, max_verts):
    """
    Adaptively decimates obj toward target_tris; raises only if final count exceeds hard_max_tris or max_verts.
    Separating target_tris from hard_max_tris prevents heuristic lower-LOD reductions from failing valid models.
    """
    _triangulate_and_clean(obj)
    current_tris = count_triangles(obj)
    if current_tris <= target_tris and len(obj.data.vertices) <= max_verts:
        return

    # Pass 1-4: UV-preserving collapse decimation.
    for _ in range(4):
        current_tris = count_triangles(obj)
        if current_tris <= target_tris and len(obj.data.vertices) <= max_verts:
            return
        if current_tris <= 4:
            break
        target_ratio = min(0.90, (float(target_tris) / float(current_tris)) * 0.92)
        before_tris = current_tris
        _apply_decimate_modifier(obj, target_ratio, delimit_uv=True)
        _triangulate_and_clean(obj)
        if count_triangles(obj) >= before_tris:
            break

    # Pass 5-8: unrestricted collapse decimation if UV seams blocked further reduction.
    for _ in range(4):
        current_tris = count_triangles(obj)
        if current_tris <= target_tris and len(obj.data.vertices) <= max_verts:
            return
        if current_tris <= 4:
            break
        target_ratio = min(0.85, (float(target_tris) / float(current_tris)) * 0.88)
        before_tris = current_tris
        _apply_decimate_modifier(obj, target_ratio, delimit_uv=False)
        _triangulate_and_clean(obj)
        if count_triangles(obj) >= before_tris:
            # Merge near-duplicate vertices to unlock collapse on disconnected triangle soup.
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=0.002)
            bm.to_mesh(obj.data)
            bm.free()
            _triangulate_and_clean(obj)

    final_tris = count_triangles(obj)
    final_verts = len(obj.data.vertices)
    if final_tris > hard_max_tris or final_verts > max_verts:
        raise RuntimeError(
            f"Could not simplify mesh within caps: {final_tris} tris (max {hard_max_tris}), {final_verts} verts (max {max_verts})."
        )


def _stabilize_lod_bounds(obj, envelope_yup, label, max_correction, reference_bounds=None):
    """
    Brings a decimated LOD back inside the archetype envelope and onto the floor (see lod_bounds.py), then drops any
    triangle the clamp flattened so no vertex is left with a zero normal. Returns the LOD's bounds afterwards.
    Runs on every LOD: on Tylers_PC a real 1024-res trellis mesh passed fit at LOD0, then LOD2 sank 27 mm below the
    floor and poked 5 mm out of the envelope, which the old 5 mm tolerance did not absorb.
    """
    coords = [tuple(v.co) for v in obj.data.vertices]
    if envelope_yup is None or len(coords) == 0:
        return None
    fixed = correct_lod_coords(coords, envelope_yup, label, max_correction, reference_bounds)
    if fixed != coords:
        for vert, co in zip(obj.data.vertices, fixed):
            vert.co = co
        obj.data.update()
        _triangulate_and_clean(obj)
    return coords_bounds([tuple(v.co) for v in obj.data.vertices])


def generate_lods(source_obj, lod_caps, envelope_yup=None):
    """
    Produces three independent, triangulated LOD mesh objects [lod0, lod1, lod2]
    satisfying compiler triangle and vertex caps and monotonic simplification.
    """
    max_verts = int(lod_caps["maxVertices"])
    cap0 = int(lod_caps["lod0"])
    cap1 = int(lod_caps["lod1"])
    cap2 = int(lod_caps["lod2"])

    lod0 = _duplicate_mesh_object(source_obj, "studio3d_lod0")
    _decimate_to_cap(lod0, cap0, cap0, max_verts)
    lod0_bounds = _stabilize_lod_bounds(lod0, envelope_yup, "LOD0", LOD0_MAX_CORRECTION)
    tris0 = count_triangles(lod0)

    # LOD1 hard cap is min(cap1, tris0); heuristically aim for ~55% when LOD0 is already under cap1.
    hard1 = min(cap1, tris0)
    target1 = max(32, int(round(tris0 * 0.55))) if (tris0 > 64 and hard1 == tris0) else hard1
    lod1 = _duplicate_mesh_object(lod0, "studio3d_lod1")
    _decimate_to_cap(lod1, target1, hard1, max_verts)
    _stabilize_lod_bounds(lod1, envelope_yup, "LOD1", LOD_MAX_CORRECTION, lod0_bounds)
    tris1 = count_triangles(lod1)

    hard2 = min(cap2, tris1)
    target2 = max(12, int(round(tris1 * 0.50))) if (tris1 > 32 and hard2 == tris1) else hard2
    lod2 = _duplicate_mesh_object(lod1, "studio3d_lod2")
    _decimate_to_cap(lod2, target2, hard2, max_verts)
    _stabilize_lod_bounds(lod2, envelope_yup, "LOD2", LOD_MAX_CORRECTION, lod0_bounds)

    return [lod0, lod1, lod2]
