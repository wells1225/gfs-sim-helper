"""Clean UV unwrap ([0, 1] range) and CPU diffuse texture baking (<= 1024x1024 8-bit RGBA PNG)."""

import math
import os
import bmesh
import bpy


DEFAULT_BASE_COLOR = (0.72, 0.67, 0.61, 1.0)
MAX_TEXTURE_DIM = 1024
BAKE_UV_NAME = "Studio3DBakeUV"


def _uv_stats(mesh, uv_layer=None):
    """Returns (has_uv, all_valid, uv_area) for the given (or active) UV layer."""
    layer = uv_layer if uv_layer is not None else mesh.uv_layers.active
    if layer is None or len(layer.data) == 0:
        return (False, False, 0.0)

    for item in layer.data:
        u, v = item.uv.x, item.uv.y
        if not (math.isfinite(u) and math.isfinite(v)):
            return (True, False, 0.0)
        if u < -0.01 or u > 1.01 or v < -0.01 or v > 1.01:
            return (True, False, 0.0)

    area = 0.0
    for poly in mesh.polygons:
        loops = poly.loop_indices
        if len(loops) < 3:
            continue
        u0 = layer.data[loops[0]].uv
        for i in range(1, len(loops) - 1):
            u1 = layer.data[loops[i]].uv
            u2 = layer.data[loops[i + 1]].uv
            cross = (u1.x - u0.x) * (u2.y - u0.y) - (u1.y - u0.y) * (u2.x - u0.x)
            area += 0.5 * abs(cross)

    return (True, area > 1e-5, area)


def _clamp_uvs(mesh):
    """Clamps active UV coordinates strictly into [0.0, 1.0]."""
    uv_layer = mesh.uv_layers.active
    if uv_layer is None:
        return
    for item in uv_layer.data:
        u = item.uv.x
        v = item.uv.y
        if not math.isfinite(u):
            u = 0.0
        if not math.isfinite(v):
            v = 0.0
        item.uv.x = min(1.0, max(0.0, u))
        item.uv.y = min(1.0, max(0.0, v))


def _box_project_uvs(obj):
    """
    Deterministic pure-bmesh tri-planar box UV fallback packed into 3 non-overlapping quadrants
    inside [0.02, 0.98] so faces along different axes never overlap during baking.
    """
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.active
    if uv_layer is None:
        uv_layer = bm.loops.layers.uv.new("UVMap")

    xs = [v.co.x for v in bm.verts]
    ys = [v.co.y for v in bm.verts]
    zs = [v.co.z for v in bm.verts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    min_z, max_z = min(zs), max(zs)
    span_x = max(max_x - min_x, 1e-5)
    span_y = max(max_y - min_y, 1e-5)
    span_z = max(max_z - min_z, 1e-5)

    bm.normal_update()
    for f in bm.faces:
        ax = abs(f.normal.x)
        ay = abs(f.normal.y)
        az = abs(f.normal.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u = (co.x - min_x) / span_x
                v = (co.y - min_y) / span_y
                ox, oy = 0.02, 0.02
            elif ax >= ay:
                u = (co.y - min_y) / span_y
                v = (co.z - min_z) / span_z
                ox, oy = 0.52, 0.02
            else:
                u = (co.x - min_x) / span_x
                v = (co.z - min_z) / span_z
                ox, oy = 0.02, 0.52
            u = min(1.0, max(0.0, u))
            v = min(1.0, max(0.0, v))
            loop[uv_layer].uv = (ox + 0.46 * u, oy + 0.46 * v)

    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def ensure_clean_uvs(obj, force_unwrap=False):
    """
    Ensures obj has a clean active UV map with all UVs in [0, 1].
    When an existing UV layer is replaced (e.g. tiled UVs outside [0, 1]), preserves the original
    UV layer so image textures can still be sampled during baking, and returns (True, original_uv_name).
    Returns (reunwrapped_bool, source_uv_name_or_none).
    """
    mesh = obj.data
    orig_layer = mesh.uv_layers.active
    orig_name = orig_layer.name if orig_layer is not None else None
    has_uv, all_valid, _area = _uv_stats(mesh, orig_layer)
    if has_uv and all_valid and not force_unwrap:
        _clamp_uvs(mesh)
        return (False, orig_name)

    # Create a dedicated target UV layer so original UVs stay intact for source texture sampling.
    target_layer = mesh.uv_layers.new(name=BAKE_UV_NAME)
    mesh.uv_layers.active = target_layer
    target_layer.active_render = True

    smart_ok = False
    try:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(
            angle_limit=math.radians(66.0),
            island_margin=0.02,
            correct_aspect=True,
            scale_to_bounds=True,
        )
        bpy.ops.object.mode_set(mode="OBJECT")
        _clamp_uvs(mesh)
        _has2, valid2, _area2 = _uv_stats(mesh, target_layer)
        smart_ok = valid2
    except Exception:
        if bpy.context.mode != "OBJECT":
            try:
                bpy.ops.object.mode_set(mode="OBJECT")
            except Exception:
                pass
        smart_ok = False

    if not smart_ok:
        _box_project_uvs(obj)
        _clamp_uvs(mesh)

    return (True, orig_name)


def _prune_extra_uv_layers(obj, keep_name):
    """Deletes all UV layers except keep_name so exported GLBs carry only the clean [0, 1] UV map."""
    mesh = obj.data
    for layer in list(mesh.uv_layers):
        if layer.name != keep_name:
            mesh.uv_layers.remove(layer)
    kept = mesh.uv_layers.get(keep_name)
    if kept is not None:
        mesh.uv_layers.active = kept
        kept.active_render = True


def _ensure_node_tree(mat):
    """Returns material node tree, enabling nodes only if not already present (Blender 5.2+ compatible)."""
    if mat.node_tree is None:
        mat.use_nodes = True
    return mat.node_tree


def _find_single_base_color_image(obj):
    """If obj has a single simple material backed by one valid image texture, returns that image."""
    mats = [m for m in obj.data.materials if m is not None]
    if len(mats) != 1:
        return None
    mat = mats[0]
    if mat.node_tree is None:
        return None
    bsdf = None
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            bsdf = node
            break
    if bsdf is None:
        return None
    base_input = bsdf.inputs.get("Base Color")
    if base_input is None or not base_input.is_linked:
        return None
    src_node = base_input.links[0].from_node
    if src_node.type == "TEX_IMAGE" and src_node.image is not None:
        img = src_node.image
        if img.size[0] > 0 and img.size[1] > 0:
            return img
    return None


def _ensure_bakeable_materials(obj):
    """Ensures every material on obj has node shading ready for Cycles diffuse color baking."""
    mesh = obj.data
    color_attr_name = None
    if hasattr(mesh, "color_attributes") and len(mesh.color_attributes) > 0:
        color_attr_name = (
            mesh.color_attributes.active_color.name
            if mesh.color_attributes.active_color
            else mesh.color_attributes[0].name
        )

    if len(mesh.materials) == 0:
        mat = bpy.data.materials.new(name="Studio3DDefaultMat")
        tree = _ensure_node_tree(mat)
        bsdf = tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            if color_attr_name is not None:
                vcol = tree.nodes.new("ShaderNodeVertexColor")
                vcol.layer_name = color_attr_name
                tree.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
            else:
                bsdf.inputs["Base Color"].default_value = DEFAULT_BASE_COLOR
        mesh.materials.append(mat)
        return

    for idx, mat in enumerate(mesh.materials):
        if mat is None:
            fallback = bpy.data.materials.new(name=f"Studio3DFallback_{idx}")
            tree = _ensure_node_tree(fallback)
            bsdf = tree.nodes.get("Principled BSDF")
            if bsdf is not None:
                bsdf.inputs["Base Color"].default_value = DEFAULT_BASE_COLOR
            mesh.materials[idx] = fallback
            continue
        if mat.node_tree is None:
            col = tuple(mat.diffuse_color) if hasattr(mat, "diffuse_color") else DEFAULT_BASE_COLOR
            tree = _ensure_node_tree(mat)
            bsdf = tree.nodes.get("Principled BSDF")
            if bsdf is not None:
                bsdf.inputs["Base Color"].default_value = (col[0], col[1], col[2], 1.0)


def _save_image_as_png(image, out_path, max_dim):
    """
    Resizes image if needed (<= max_dim) and writes an 8-bit sRGB RGBA PNG to out_path.
    Uses Standard view transform so Blender's AgX default never desaturates baked albedo.
    """
    w, h = int(image.size[0]), int(image.size[1])
    if w <= 0 or h <= 0:
        raise RuntimeError("Texture image has zero dimensions.")
    if w > max_dim or h > max_dim:
        scale = min(float(max_dim) / float(w), float(max_dim) / float(h))
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        image.scale(new_w, new_h)
        w, h = new_w, new_h

    scene = bpy.context.scene
    scene.display_settings.display_device = "sRGB"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0

    img_settings = scene.render.image_settings
    img_settings.file_format = "PNG"
    img_settings.color_mode = "RGBA"
    img_settings.color_depth = "8"
    img_settings.compression = 15

    image.save_render(out_path, scene=scene)
    if not os.path.isfile(out_path):
        image.filepath_raw = out_path
        image.file_format = "PNG"
        image.save()
    return (w, h)


def _bake_diffuse_cycles(obj, out_path, tex_size, source_uv_name=None):
    """Bakes the object's diffuse albedo (COLOR pass only) to an 8-bit RGBA PNG on CPU Cycles."""
    _ensure_bakeable_materials(obj)
    bake_img = bpy.data.images.new(name="Studio3DBakeDiffuse", width=tex_size, height=tex_size, alpha=True)
    bake_img.generated_color = DEFAULT_BASE_COLOR

    active_uv = obj.data.uv_layers.active
    need_source_uv = source_uv_name is not None and active_uv is not None and source_uv_name != active_uv.name

    temp_nodes = []
    temp_links = []
    for mat in obj.data.materials:
        if mat is None or mat.node_tree is None:
            continue
        tree = mat.node_tree
        nodes = tree.nodes

        # If we unwrapped into a new UV layer, point existing image texture nodes at the original UV layer.
        if need_source_uv:
            uv_node = None
            for node in list(nodes):
                if node.type == "TEX_IMAGE" and node.image is not None and node.image != bake_img:
                    vec_in = node.inputs.get("Vector")
                    if vec_in is not None and not vec_in.is_linked:
                        if uv_node is None:
                            uv_node = nodes.new("ShaderNodeUVMap")
                            uv_node.uv_map = source_uv_name
                            temp_nodes.append((nodes, uv_node))
                        link = tree.links.new(uv_node.outputs["UV"], vec_in)
                        temp_links.append((tree, link))

        tex_node = nodes.new("ShaderNodeTexImage")
        tex_node.image = bake_img
        tex_node.select = True
        nodes.active = tex_node
        temp_nodes.append((nodes, tex_node))

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    scene.render.bake.use_pass_direct = False
    scene.render.bake.use_pass_indirect = False
    scene.render.bake.use_pass_color = True
    scene.render.bake.margin = 8
    scene.render.bake.use_clear = True

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    try:
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=8)
    finally:
        for tree, link in temp_links:
            try:
                tree.links.remove(link)
            except Exception:
                pass
        for nodes, node in temp_nodes:
            try:
                nodes.remove(node)
            except Exception:
                pass

    w, h = _save_image_as_png(bake_img, out_path, tex_size)
    bpy.data.images.remove(bake_img)
    return (w, h)


def prepare_uv_and_diffuse(obj, work_dir, texture_size=512, bake_diffuse=True):
    """
    Ensures clean [0, 1] UVs and writes <work_dir>/diffuse.png (<= 1024x1024 8-bit RGBA PNG).
    Returns texture metadata dict.
    """
    tex_size = min(max(int(texture_size), 64), MAX_TEXTURE_DIM)
    out_path = os.path.join(work_dir, "diffuse.png")

    existing_img = _find_single_base_color_image(obj)
    reunwrapped, source_uv_name = ensure_clean_uvs(obj, force_unwrap=False)
    active_uv_name = obj.data.uv_layers.active.name if obj.data.uv_layers.active is not None else "UVMap"

    if existing_img is not None and not reunwrapped and not bake_diffuse:
        w, h = _save_image_as_png(existing_img, out_path, tex_size)
        _prune_extra_uv_layers(obj, active_uv_name)
        return {"file": "diffuse.png", "width": w, "height": h, "baked": False}

    # Bake diffuse albedo with Cycles CPU so procedural shaders, multi-materials, or newly unwrapped UVs unify cleanly.
    w, h = _bake_diffuse_cycles(obj, out_path, tex_size, source_uv_name=source_uv_name if reunwrapped else None)
    _prune_extra_uv_layers(obj, active_uv_name)
    return {"file": "diffuse.png", "width": w, "height": h, "baked": True}
