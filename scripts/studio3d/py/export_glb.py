"""Deterministic glTF 2.0 binary (.glb) export and result.json reporting."""

import json
import os
import bpy


def export_lod_glb(obj, out_path):
    """
    Exports a single triangulated mesh object to .glb with:
    - Y-up coordinates (Sims 4 / glTF 2.0 standard)
    - Top-left UV origin (handled automatically by Blender glTF exporter)
    - Outward CCW normals & TEXCOORD_0
    - No Draco compression, no cameras/lights/animations, no duplicated embedded textures
    """
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    # Build kwargs defensively against Blender's exporter RNA properties so minor flag additions never crash.
    rna_props = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
    desired = {
        "filepath": out_path,
        "export_format": "GLB",
        "use_selection": True,
        "export_apply": True,
        "export_yup": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_materials": "NONE",
        "export_draco_mesh_compression_enable": False,
        "export_meshopt_compression_enable": False,
        "export_use_gltfpack": False,
        "export_skins": False,
        "export_morph": False,
        "export_cameras": False,
        "export_lights": False,
        "export_animations": False,
    }
    kwargs = {k: v for k, v in desired.items() if k in rna_props}
    bpy.ops.export_scene.gltf(**kwargs)


def write_result_json(work_dir, payload):
    """Writes structured result.json into work_dir."""
    out_path = os.path.join(work_dir, "result.json")
    text = json.dumps(payload, indent=2, sort_keys=True) + "\n"
    with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
