"""Headless Blender geometry pipeline entry point (PR 3D-7)."""

import importlib.util
import json
import os
import sys
import traceback

import bmesh
import bpy
from mathutils import Matrix

# Temporarily add our read-only outbox directory to import pinned sibling harness modules,
# then remove it from sys.path before loading any guard or user script (prevents stdlib shadowing).
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

from export_glb import export_lod_glb, write_result_json
from fit import FitRefusal, check_keep_out_boxes, check_surface_slots, fit_mesh_to_archetype, measure_contact_plane
from lods import count_triangles, generate_lods
from uv_bake import prepare_uv_and_diffuse

sys.path[:] = [p for p in sys.path if os.path.abspath(p) != _HERE]


def _parse_cli_args(argv):
    if "--" not in argv:
        raise RuntimeError("Missing '-- <job.json> <workDir>' separator in Blender arguments.")
    idx = argv.index("--")
    tail = argv[idx + 1 :]
    if len(tail) < 2:
        raise RuntimeError("Expected <job.json> and <workDir> after '--'.")
    return tail[0], tail[1]


def _clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _import_mesh_file(mesh_path):
    ext = os.path.splitext(mesh_path)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=mesh_path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=mesh_path)
    elif ext == ".ply":
        bpy.ops.wm.ply_import(filepath=mesh_path)
    elif ext == ".stl":
        bpy.ops.wm.stl_import(filepath=mesh_path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=mesh_path)
    else:
        raise RuntimeError(f"Unsupported input mesh extension: {ext}")


def _install_guard(input_dir, guard_name, work_dir):
    """Loads pinned in-process audit guard module and fails closed if missing or install() is absent."""
    if not guard_name or not isinstance(guard_name, str) or os.path.basename(guard_name) != guard_name:
        raise RuntimeError("bpy-script requires a pinned guardModule.")
    guard_path = os.path.join(input_dir, guard_name)
    spec = importlib.util.spec_from_file_location("studio3d_guard", guard_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load guard file: {guard_name}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    install_fn = getattr(mod, "install", None)
    if not callable(install_fn):
        raise RuntimeError(f"Guard file {guard_name} does not define a callable install().")
    install_fn(input_dir=input_dir, work_dir=work_dir)


def _run_bpy_script(input_dir, script_name, guard_name, work_dir):
    """Reads user bpy script, installs required audit guard, then runs script in isolated globals."""
    script_path = os.path.join(input_dir, script_name)
    with open(script_path, "r", encoding="utf-8") as handle:
        source = handle.read()
    code = compile(source, script_name, "exec")
    _install_guard(input_dir, guard_name, work_dir)
    ns = {"__name__": "__main__", "__file__": script_path}
    exec(code, ns, ns)


def _collect_and_merge_meshes():
    """
    Converts curves/surfaces, bakes world transforms (preserving parent empty/armature rotation & scale)
    BEFORE deleting non-mesh objects, and joins all meshes into one clean working object.
    """
    for obj in list(bpy.context.scene.objects):
        if obj.type in ("CURVE", "SURFACE", "META", "FONT"):
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.convert(target="MESH")

    bpy.context.view_layer.update()
    mesh_objs = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not mesh_objs:
        raise FitRefusal("empty-mesh", "No mesh geometry was produced or imported.")

    # Apply modifiers and bake each mesh's world transform BEFORE removing parent empties or armatures.
    for obj in mesh_objs:
        if obj.data.users > 1:
            obj.data = obj.data.copy()
        if obj.modifiers:
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            for mod in list(obj.modifiers):
                try:
                    bpy.ops.object.modifier_apply(modifier=mod.name)
                except Exception:
                    obj.modifiers.remove(mod)
        bpy.context.view_layer.update()
        world_mat = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = Matrix.Identity(4)
        if world_mat != Matrix.Identity(4):
            obj.data.transform(world_mat)
            if world_mat.determinant() < 0.0:
                bm = bmesh.new()
                bm.from_mesh(obj.data)
                bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
                bm.normal_update()
                bm.to_mesh(obj.data)
                bm.free()
            obj.data.update()

    # Now safely remove non-mesh objects (cameras, lights, parent empties, armatures).
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)

    if len(mesh_objs) == 1:
        merged = mesh_objs[0]
    else:
        bpy.ops.object.select_all(action="DESELECT")
        for obj in mesh_objs:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = mesh_objs[0]
        bpy.ops.object.join()
        merged = bpy.context.view_layer.objects.active

    merged.name = "studio3d_working"
    return merged


def _verify_post_decimation_fit(lod0_obj, config):
    """Re-checks contact plane, keep-out boxes, and surface slots on LOD0 after decimation."""
    contact_rule = config.get("contactPlane")
    if contact_rule is not None:
        found = measure_contact_plane(lod0_obj, contact_rule)
        target = float(contact_rule["targetHeight"])
        tol = float(contact_rule["tolerance"])
        label = str(contact_rule.get("label", "contact surface"))
        if found is None:
            raise FitRefusal("no-contact-surface", f"After LOD0 simplification, no flat {label} surface remained.")
        if abs(found[0] - target) > tol + 0.002:
            raise FitRefusal(
                "contact-height-mismatch",
                f"After LOD0 simplification, {label} height {found[0]:.3f} m drifted beyond {tol:.3f} m of {target:.3f} m.",
            )
    check_keep_out_boxes(lod0_obj, config.get("keepOutBoxes", []))
    check_surface_slots(lod0_obj, config.get("slots", []))


def run_pipeline(job_path, work_dir):
    with open(job_path, "r", encoding="utf-8") as handle:
        config = json.load(handle)

    input_dir = os.path.dirname(os.path.abspath(job_path))
    input_kind = config["inputKind"]
    input_file = config["inputFile"]
    guard_name = config.get("guardModule")

    _clear_scene()

    if input_kind == "mesh":
        _import_mesh_file(os.path.join(input_dir, input_file))
    elif input_kind == "bpy-script":
        _run_bpy_script(input_dir, input_file, guard_name, work_dir)
    else:
        raise RuntimeError(f"Unknown inputKind: {input_kind}")

    working = _collect_and_merge_meshes()
    fit_info = fit_mesh_to_archetype(working, config)

    texture_info = prepare_uv_and_diffuse(
        working,
        work_dir,
        texture_size=config.get("textureSize", 512),
        bake_diffuse=bool(config.get("bakeDiffuse", True)),
    )

    lod_objs = generate_lods(working, config["lodCaps"], config["envelope"])
    _verify_post_decimation_fit(lod_objs[0], config)

    lod_reports = []
    for idx, lod_obj in enumerate(lod_objs):
        file_name = f"lod{idx}.glb"
        out_path = os.path.join(work_dir, file_name)
        export_lod_glb(lod_obj, out_path)
        lod_reports.append(
            {
                "lod": idx,
                "file": file_name,
                "triangles": count_triangles(lod_obj),
                "vertices": len(lod_obj.data.vertices),
            }
        )

    write_result_json(
        work_dir,
        {
            "status": "ok",
            "archetype": config["archetype"],
            "bounds": fit_info["bounds"],
            "fit": fit_info["fit"],
            "lods": lod_reports,
            "texture": texture_info,
        },
    )


def main():
    work_dir = None
    does_not_fit_msg = "This model doesn't fit the chosen item type."
    try:
        job_path, work_dir = _parse_cli_args(sys.argv)
        try:
            with open(job_path, "r", encoding="utf-8") as handle:
                cfg = json.load(handle)
                if isinstance(cfg.get("doesNotFitMessage"), str):
                    does_not_fit_msg = cfg["doesNotFitMessage"]
        except Exception:
            pass
        run_pipeline(job_path, work_dir)
    except FitRefusal as refusal:
        if work_dir:
            write_result_json(
                work_dir,
                {
                    "status": "does-not-fit",
                    "reason": refusal.reason,
                    "message": does_not_fit_msg,
                    "detail": refusal.detail,
                },
            )
    except Exception as exc:
        detail = f"{type(exc).__name__}: {exc}"
        traceback.print_exc()
        if work_dir:
            write_result_json(
                work_dir,
                {
                    "status": "error",
                    "message": "Blender pipeline failed.",
                    "detail": detail,
                },
            )
        sys.exit(1)


if __name__ == "__main__":
    main()
