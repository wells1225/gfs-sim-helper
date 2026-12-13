// Pure-TS TripoSR local runner adapter (PR 3D-11, Spike K4 findings #1-#6).
// Runs inside 3D-6's OS sandbox via embeddable Python 3.11.9 (`python.exe -I`), offline env + audit hook,
// PyMCubes==0.1.6 replacing torchmcubes (un-negated density, no [2,1,0] axis flip), --no-remove-bg
// (stubbing rembg/imageio so tsr/utils.py imports cleanly without onnxruntime), and no --bake-texture
// (bypassing moderngl; vertex-colored GLB for Portable Blender 3D-7 cleanup/baking).
import { createHash } from 'node:crypto'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { manifestComponent } from '../addon/manifest.ts'
import { readInstalled, type InstalledState } from '../addon/state.ts'
import { isDriverAtLeast, MIN_BLACKWELL_DRIVER_MAJOR, MIN_BLACKWELL_DRIVER_MINOR } from '../model-picker.ts'
import { decodePng } from '../package/png.ts'
import type { PinnedFile } from '../run/admit-types.ts'
import type { JobRequest } from '../run/jobs.ts'
import { capGpuJobMemoryMb, resolveStudio3dMemoryProfile } from './memory-profile.ts'
import {
  diagnoseRunnerLog,
  MAX_LOG_TAIL_BYTES,
  MAX_RAW_AI_GLB_BYTES,
  readPlainOutputFile,
  readSafeLogTail,
  validateLocalOutputGlb
} from './output.ts'
import {
  buildPythonAuditHookSource,
  PYTHON_EMBED_PIN,
  SANDBOX_SAFE_PYTHON_ENV,
  validatePythonRuntimeLayout
} from './python-runtime.ts'
import { mapJobOutcomeToFailure } from './trellis.ts'
import {
  LOCAL_AI_MESSAGES,
  type LocalAiDeps,
  type LocalAiInput,
  type LocalAiOutcome
} from './types.ts'
import { checkVcppRuntime, defaultMsvcp140Candidates } from './vcpp.ts'

const GIB = 1024 * 1024 * 1024

export const TRIPOSR_HARNESS_NAME = 'triposr_harness.py'
export const TRIPOSR_MIN_VRAM_BYTES = 4 * GIB
export const TRIPOSR_MEMORY_MB = 12_288
export const TRIPOSR_TIME_SEC = 600
export const TRIPOSR_DEFAULT_MC_RESOLUTION = 256
export const TRIPOSR_DEFAULT_FOREGROUND_RATIO = 0.85
export const TRIPOSR_DEFAULT_CHUNK_SIZE = 8192

export interface TripoSrRuntimePaths {
  toolDir: string
  pythonDir: string
  pythonExe: PinnedFile
  triposrDir: string
  weightsDir: string
  dinoConfigPath: string
  hfCacheDir: string
}

export interface TripoSrArgOptions {
  harnessPath: string
  inputPngPath: string
  outputGlbPath: string
  triposrDir: string
  weightsDir: string
  dinoConfigPath?: string
  hfCacheDir: string
  workDir: string
  mcResolution?: number
  foregroundRatio?: number
  chunkSize?: number
}

/**
 * Generates the pinned TripoSR Python harness executed via `python.exe -I`.
 * Incorporates all live-verified Spike K4 findings:
 * 1. Offline env (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `NO_PROXY=*`) + audit hook before ML imports.
 * 2. PyMCubes==0.1.6 replacing `torchmcubes`: passes un-negated density to `mcubes.marching_cubes(density, 0.0)`
 *    and drops TripoSR's `v_pos[..., [2, 1, 0]]` axis flip, patching `MarchingCubeHelper.forward`.
 * 3. Stubs optional `rembg` and `imageio` before importing `tsr.system` (upstream `tsr/utils.py` has top-level
 *    `import imageio` and `import rembg`, which are excluded because `--no-remove-bg` is always enforced).
 * 4. Resolves both flat `tools/triposr/tsr/` and unstripped codeload `tools/triposr/TripoSR-<sha>/tsr/`.
 * 5. Enforces `weights_only=True` on `torch.load` (refuses `weights_only=False`; no unsafe pickle deserialization).
 * 6. Provides a `yaml.safe_load`-backed `omegaconf` shim (eliminates sdist-only `antlr4-python3-runtime`) and
 *    offline pinned `facebook/dino-vitb16/config.json` resolution without any network access.
 * 7. No `--bake-texture` (no `moderngl`; exports vertex-colored GLB for Portable Blender 3D-7).
 */
export function buildTripoSrHarnessSource(): string {
  return [
    '# Sims Helper TripoSR local runner harness (Spike K4 verified).',
    'import argparse',
    'import dataclasses',
    'import os',
    'import re',
    'import sys',
    'import types',
    '',
    buildPythonAuditHookSource(),
    'def _configure_offline_env(hf_cache_dir, work_dir):',
    '    os.environ.setdefault("USERNAME", "sandbox")',
    '    os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", os.environ.get("TEMP", work_dir or "."))',
    '    os.environ["HF_HUB_OFFLINE"] = "1"',
    '    os.environ["TRANSFORMERS_OFFLINE"] = "1"',
    '    os.environ["HF_DATASETS_OFFLINE"] = "1"',
    '    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"',
    '    os.environ["DO_NOT_TRACK"] = "1"',
    '    os.environ["NO_PROXY"] = "*"',
    '    cache_dir = hf_cache_dir or (os.path.join(work_dir, "hf-cache") if work_dir else os.environ.get("TEMP", "."))',
    '    if cache_dir:',
    '        os.makedirs(cache_dir, exist_ok=True)',
    '        os.environ["HF_HOME"] = cache_dir',
    '        os.environ["HUGGINGFACE_HUB_CACHE"] = cache_dir',
    '        os.environ["TRANSFORMERS_CACHE"] = cache_dir',
    '',
    'def _resolve_triposr_import_root(triposr_dir):',
    '    if os.path.isdir(os.path.join(triposr_dir, "tsr")):',
    '        return triposr_dir',
    '    if os.path.isdir(triposr_dir):',
    '        for entry in sorted(os.listdir(triposr_dir)):',
    '            candidate = os.path.join(triposr_dir, entry)',
    '            if os.path.isdir(os.path.join(candidate, "tsr")):',
    '                return candidate',
    '    return triposr_dir',
    '',
    'def _install_safe_torch_load():',
    '    import torch',
    '    _orig_load = torch.load',
    '    def _safe_torch_load(*args, **kwargs):',
    '        if kwargs.get("weights_only") is False:',
    '            raise RuntimeError("Unsafe pickle loading (weights_only=False) is disabled in Sims Helper")',
    '        kwargs["weights_only"] = True',
    '        return _orig_load(*args, **kwargs)',
    '    torch.load = _safe_torch_load',
    '',
    'def _install_offline_hf_hub(dino_config_path):',
    '    import huggingface_hub',
    '    def _offline_hf_hub_download(repo_id=None, filename=None, **_kwargs):',
    '        if (',
    '            repo_id == "facebook/dino-vitb16"',
    '            and filename == "config.json"',
    '            and dino_config_path',
    '            and os.path.isfile(dino_config_path)',
    '        ):',
    '            return dino_config_path',
    '        raise RuntimeError("Offline mode blocked unpinned download: " + str(repo_id) + "/" + str(filename))',
    '    huggingface_hub.hf_hub_download = _offline_hf_hub_download',
    '',
    'def _install_omegaconf_shim():',
    '    if "omegaconf" in sys.modules:',
    '        return',
    '    import yaml',
    '    _INTERP_EXACT = re.compile(r"^\\$\\{([A-Za-z0-9_.]+)\\}$")',
    '    class DictConfig(dict):',
    '        def __getattr__(self, key):',
    '            try:',
    '                return self[key]',
    '            except KeyError as exc:',
    '                raise AttributeError(key) from exc',
    '        def __setattr__(self, key, value):',
    '            self[key] = _wrap(value)',
    '    def _wrap(value):',
    '        if isinstance(value, DictConfig):',
    '            return value',
    '        if isinstance(value, dict):',
    '            return DictConfig({k: _wrap(v) for k, v in value.items()})',
    '        if isinstance(value, list):',
    '            return [_wrap(v) for v in value]',
    '        return value',
    '    def _lookup(root, dotted):',
    '        cur = root',
    '        for part in dotted.split("."):',
    '            if isinstance(cur, dict) and part in cur:',
    '                cur = cur[part]',
    '            else:',
    '                raise KeyError("Unresolved config interpolation: " + dotted)',
    '        return cur',
    '    def _resolve_node(root, node, depth=0):',
    '        if depth > 16:',
    '            raise RuntimeError("Cyclic config interpolation")',
    '        if isinstance(node, dict):',
    '            for k, v in list(node.items()):',
    '                node[k] = _resolve_node(root, v, depth + 1)',
    '            return node',
    '        if isinstance(node, list):',
    '            return [_resolve_node(root, v, depth + 1) for v in node]',
    '        if isinstance(node, str):',
    '            m = _INTERP_EXACT.match(node)',
    '            if m:',
    '                return _resolve_node(root, _lookup(root, m.group(1)), depth + 1)',
    '        return node',
    '    def _structured(schema):',
    '        if dataclasses.is_dataclass(schema):',
    '            out = DictConfig()',
    '            for f in dataclasses.fields(schema):',
    '                if f.default is not dataclasses.MISSING:',
    '                    out[f.name] = _wrap(f.default)',
    '                elif f.default_factory is not dataclasses.MISSING:',
    '                    out[f.name] = _wrap(f.default_factory())',
    '                else:',
    '                    out[f.name] = None',
    '            return out',
    '        return _wrap(schema if isinstance(schema, dict) else {})',
    '    def _merge_two(base, over):',
    '        out = DictConfig({k: _wrap(v) for k, v in base.items()})',
    '        if over is None:',
    '            return out',
    '        for k, v in over.items():',
    '            if isinstance(v, dict) and isinstance(out.get(k), dict):',
    '                out[k] = _merge_two(out[k], v)',
    '            else:',
    '                out[k] = _wrap(v)',
    '        return out',
    '    class OmegaConf:',
    '        @staticmethod',
    '        def load(path):',
    '            with open(path, "r", encoding="utf-8") as fh:',
    '                loaded = yaml.safe_load(fh)',
    '            if not isinstance(loaded, dict):',
    '                raise RuntimeError("TripoSR config.yaml must be a YAML mapping")',
    '            return _wrap(loaded)',
    '        @staticmethod',
    '        def resolve(cfg):',
    '            _resolve_node(cfg, cfg, 0)',
    '        @staticmethod',
    '        def structured(schema):',
    '            return _structured(schema)',
    '        @staticmethod',
    '        def merge(*configs):',
    '            acc = DictConfig()',
    '            for cfg in configs:',
    '                if cfg is not None:',
    '                    acc = _merge_two(acc, cfg)',
    '            return acc',
    '    mod = types.ModuleType("omegaconf")',
    '    mod.DictConfig = DictConfig',
    '    mod.OmegaConf = OmegaConf',
    '    sys.modules["omegaconf"] = mod',
    '',
    'def _install_disabled_optional_stubs():',
    '    # Upstream tsr/utils.py imports rembg and imageio at top level; both are excluded in K4.',
    '    if "rembg" not in sys.modules:',
    '        rembg_stub = types.ModuleType("rembg")',
    '        def _blocked_rembg(*_a, **_kw):',
    '            raise RuntimeError("rembg is disabled in Sims Helper (--no-remove-bg)")',
    '        rembg_stub.remove = _blocked_rembg',
    '        rembg_stub.new_session = _blocked_rembg',
    '        sys.modules["rembg"] = rembg_stub',
    '    if "imageio" not in sys.modules:',
    '        imageio_stub = types.ModuleType("imageio")',
    '        def _blocked_imageio(*_a, **_kw):',
    '            raise RuntimeError("imageio video rendering is disabled in Sims Helper")',
    '        imageio_stub.get_writer = _blocked_imageio',
    '        imageio_stub.mimwrite = _blocked_imageio',
    '        sys.modules["imageio"] = imageio_stub',
    '',
    'def _install_pymcubes_shim():',
    '    import mcubes',
    '    import numpy as np',
    '    import torch',
    '    def _shim_marching_cubes(density_tensor, threshold=0.0):',
    '        arr = density_tensor.detach().float().cpu().numpy()',
    '        verts_np, faces_np = mcubes.marching_cubes(arr, float(threshold))',
    '        verts = torch.from_numpy(verts_np.astype(np.float32, copy=False)).to(density_tensor.device)',
    '        faces = torch.from_numpy(faces_np.astype(np.int64, copy=False)).to(density_tensor.device)',
    '        return verts, faces',
    '    stub = types.ModuleType("torchmcubes")',
    '    stub.marching_cubes = _shim_marching_cubes',
    '    sys.modules["torchmcubes"] = stub',
    '',
    'def _patch_triposr_isosurface():',
    '    import mcubes',
    '    import numpy as np',
    '    import torch',
    '    from tsr.models.isosurface import MarchingCubeHelper',
    '    def _call_pymcubes(self, level):',
    '        res = int(self.resolution)',
    '        # K4 axis/winding proof: pass un-negated density to mcubes.marching_cubes',
    '        # and drop TripoSR original axis flip.',
    '        density = level.detach().float().cpu().numpy().reshape(res, res, res)',
    '        verts_np, faces_np = mcubes.marching_cubes(density, 0.0)',
    '        if verts_np.shape[0] == 0 or faces_np.shape[0] == 0:',
    '            raise RuntimeError("TripoSR marching cubes produced an empty mesh")',
    '        verts = torch.from_numpy(verts_np.astype(np.float32, copy=False))',
    '        verts = verts / float(res - 1)',
    '        faces = torch.from_numpy(faces_np.astype(np.int64, copy=False))',
    '        return verts.to(level.device), faces.to(level.device)',
    '    if hasattr(MarchingCubeHelper, "forward"):',
    '        MarchingCubeHelper.forward = _call_pymcubes',
    '    else:',
    '        MarchingCubeHelper.__call__ = _call_pymcubes',
    '',
    'def _orient_mesh_for_gltf(mesh):',
    '    import numpy as np',
    '    import trimesh',
    '    rot_x = trimesh.transformations.rotation_matrix(-np.pi / 2.0, [1.0, 0.0, 0.0])',
    '    rot_y = trimesh.transformations.rotation_matrix(np.pi / 2.0, [0.0, 1.0, 0.0])',
    '    mesh.apply_transform(np.matmul(rot_y, rot_x))',
    '    return mesh',
    '',
    'def main():',
    '    parser = argparse.ArgumentParser()',
    '    parser.add_argument("--input", required=True)',
    '    parser.add_argument("--output", required=True)',
    '    parser.add_argument("--triposr-dir", required=True)',
    '    parser.add_argument("--weights-dir", required=True)',
    '    parser.add_argument("--dino-config", default="")',
    '    parser.add_argument("--hf-cache-dir", default="")',
    '    parser.add_argument("--work-dir", required=True)',
    '    parser.add_argument("--no-remove-bg", action="store_true")',
    '    parser.add_argument("--mc-resolution", type=int, default=256)',
    '    parser.add_argument("--foreground-ratio", type=float, default=0.85)',
    '    parser.add_argument("--chunk-size", type=int, default=8192)',
    '    parser.add_argument("--model-save-format", default="glb")',
    '    args = parser.parse_args()',
    '    if not args.no_remove_bg:',
    '        raise RuntimeError("TripoSR runner must be invoked with --no-remove-bg")',
    '    if args.model_save_format != "glb":',
    '        raise RuntimeError("TripoSR runner only supports glb output")',
    '    _configure_offline_env(args.hf_cache_dir, args.work_dir)',
    '    _install_simshelper_audit_hook(args.work_dir)',
    '    import_root = _resolve_triposr_import_root(args.triposr_dir)',
    '    if import_root not in sys.path:',
    '        sys.path.insert(0, import_root)',
    '    import numpy as np',
    '    from PIL import Image',
    '    import torch',
    '    if not torch.cuda.is_available():',
    '        raise RuntimeError("no CUDA-capable device available for TripoSR")',
    '    _install_safe_torch_load()',
    '    dino_config = args.dino_config or os.path.join(args.weights_dir, "dino-vitb16", "config.json")',
    '    _install_offline_hf_hub(dino_config)',
    '    _install_omegaconf_shim()',
    '    _install_disabled_optional_stubs()',
    '    _install_pymcubes_shim()',
    '    _patch_triposr_isosurface()',
    '    from tsr.system import TSR',
    '    from tsr.utils import resize_foreground',
    '    image = Image.open(args.input)',
    '    if image.mode == "RGBA":',
    '        image = resize_foreground(image, args.foreground_ratio)',
    '        arr = np.array(image).astype(np.float32) / 255.0',
    '        arr = arr[:, :, :3] * arr[:, :, 3:4] + (1.0 - arr[:, :, 3:4]) * 0.5',
    '        image = Image.fromarray((arr * 255.0).astype(np.uint8))',
    '    else:',
    '        image = image.convert("RGB")',
    '    device = "cuda:0"',
    '    model = TSR.from_pretrained(args.weights_dir, config_name="config.yaml", weight_name="model.ckpt")',
    '    model.renderer.set_chunk_size(args.chunk_size)',
    '    model.to(device)',
    '    with torch.no_grad():',
    '        scene_codes = model([image], device=device)',
    '        meshes = model.extract_mesh(scene_codes, has_vertex_color=True, resolution=args.mc_resolution)',
    '    del scene_codes',
    '    del model',
    '    torch.cuda.empty_cache()',
    '    if not meshes:',
    '        raise RuntimeError("TripoSR produced no meshes")',
    '    mesh = _orient_mesh_for_gltf(meshes[0])',
    '    mesh.export(args.output, file_type="glb", include_normals=True)',
    '',
    'if __name__ == "__main__":',
    '    main()',
    ''
  ].join('\n')
}

export function tripoSrHarnessArtifact(): { name: string; bytes: Uint8Array; sha256: string } {
  const bytes = new TextEncoder().encode(buildTripoSrHarnessSource())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { name: TRIPOSR_HARNESS_NAME, bytes, sha256 }
}

/**
 * Builds isolated-mode (`python.exe -I`) CLI arguments for the TripoSR harness.
 * Always passes `-I`, `--no-remove-bg`, and `--model-save-format glb`, and never passes `--bake-texture`.
 */
export function buildTripoSrArgs(options: TripoSrArgOptions): string[] {
  const mcResolution = options.mcResolution ?? TRIPOSR_DEFAULT_MC_RESOLUTION
  if (!Number.isInteger(mcResolution) || mcResolution < 64 || mcResolution > 256) {
    throw new Error(`TripoSR mcResolution must be an integer in 64..256, got ${String(mcResolution)}`)
  }
  const foregroundRatio = options.foregroundRatio ?? TRIPOSR_DEFAULT_FOREGROUND_RATIO
  if (!Number.isFinite(foregroundRatio) || foregroundRatio < 0.5 || foregroundRatio > 0.95) {
    throw new Error(`TripoSR foregroundRatio must be in 0.5..0.95, got ${String(foregroundRatio)}`)
  }
  const chunkSize = options.chunkSize ?? TRIPOSR_DEFAULT_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize < 1024 || chunkSize > 32_768) {
    throw new Error(`TripoSR chunkSize must be an integer in 1024..32768, got ${String(chunkSize)}`)
  }

  const args = [
    '-I',
    options.harnessPath,
    '--input',
    options.inputPngPath,
    '--output',
    options.outputGlbPath,
    '--triposr-dir',
    options.triposrDir,
    '--weights-dir',
    options.weightsDir
  ]
  if (options.dinoConfigPath !== undefined) {
    if (options.dinoConfigPath.trim() === '' || options.dinoConfigPath.startsWith('-') || options.dinoConfigPath.includes('\0')) {
      throw new Error(`TripoSR dinoConfigPath is invalid: ${String(options.dinoConfigPath)}`)
    }
    args.push('--dino-config', options.dinoConfigPath)
  }
  args.push(
    '--hf-cache-dir',
    options.hfCacheDir,
    '--work-dir',
    options.workDir,
    '--no-remove-bg',
    '--model-save-format',
    'glb',
    '--mc-resolution',
    String(mcResolution),
    '--foreground-ratio',
    String(foregroundRatio),
    '--chunk-size',
    String(chunkSize)
  )
  return args
}

function resolveInstalledTripoSr(
  installed: InstalledState,
  toolsDir: string
): { ok: true; runtime: TripoSrRuntimePaths } | { ok: false; detail: string } {
  const triposrManifest = manifestComponent('triposr')
  const pythonManifest = manifestComponent('python')
  const triposr = installed.components.triposr
  if (triposr === undefined) {
    return { ok: false, detail: 'triposr component is not installed' }
  }
  if (triposrManifest !== undefined && triposr.version !== triposrManifest.version) {
    return { ok: false, detail: `triposr is installed at ${triposr.version}, expected ${triposrManifest.version}` }
  }

  const triposrPaths = new Set(triposr.files.map((f) => f.path))
  const hasScopedWeights =
    triposrPaths.has('triposr/weights/model.ckpt') && triposrPaths.has('triposr/weights/config.yaml')
  const hasLegacyWeights =
    triposrPaths.has('triposr-weights/model.ckpt') && triposrPaths.has('triposr-weights/config.yaml')
  if (!hasScopedWeights && !hasLegacyWeights) {
    return { ok: false, detail: 'triposr weights (model.ckpt / config.yaml) are missing from installed records' }
  }
  if (hasScopedWeights && (!triposrPaths.has('triposr/weights/dino-vitb16/config.json') || !triposrPaths.has('triposr/tsr/system.py'))) {
    return { ok: false, detail: 'triposr source or DINO config is missing from installed records' }
  }

  const weightsDir = hasScopedWeights ? join(toolsDir, 'triposr', 'weights') : join(toolsDir, 'triposr-weights')
  const dinoConfigPath = join(weightsDir, 'dino-vitb16', 'config.json')
  const hfCacheDir = join(weightsDir, 'hf-cache')
  const expectedPythonVersion = pythonManifest?.version ?? PYTHON_EMBED_PIN.version

  // Canonical AppContainer layout: `python` component installed under `tools/triposr/python/` so a single
  // `toolDir = tools/triposr` grant covers python.exe, site-packages, tsr/, weights/, and dino-vitb16/.
  const pythonComp = installed.components.python
  const scopedPythonExe = pythonComp?.files.find((f) => f.path === 'triposr/python/python.exe')
  if (pythonComp !== undefined && scopedPythonExe !== undefined) {
    if (pythonComp.version !== expectedPythonVersion) {
      return {
        ok: false,
        detail: `python is installed at ${pythonComp.version}, expected ${expectedPythonVersion}`
      }
    }
    const toolDir = join(toolsDir, 'triposr')
    return {
      ok: true,
      runtime: {
        toolDir,
        pythonDir: join(toolDir, 'python'),
        pythonExe: {
          path: join(toolsDir, ...scopedPythonExe.path.split('/')),
          bytes: scopedPythonExe.bytes,
          sha256: scopedPythonExe.sha256
        },
        triposrDir: toolDir,
        weightsDir,
        dinoConfigPath,
        hfCacheDir
      }
    }
  }

  // Legacy layouts: dedicated `tools/python/python.exe` or co-located inside the `triposr` component.
  const dedicatedExe = pythonComp?.files.find((f) => f.path === 'python/python.exe')
  if (pythonComp !== undefined && dedicatedExe !== undefined) {
    if (pythonComp.version !== expectedPythonVersion) {
      return {
        ok: false,
        detail: `python is installed at ${pythonComp.version}, expected ${expectedPythonVersion}`
      }
    }
    const pythonDir = join(toolsDir, 'python')
    return {
      ok: true,
      runtime: {
        toolDir: pythonDir,
        pythonDir,
        pythonExe: {
          path: join(toolsDir, ...dedicatedExe.path.split('/')),
          bytes: dedicatedExe.bytes,
          sha256: dedicatedExe.sha256
        },
        triposrDir: join(toolsDir, 'triposr'),
        weightsDir,
        dinoConfigPath,
        hfCacheDir
      }
    }
  }

  const colocatedExe = triposr.files.find((f) => f.path === 'triposr/python/python.exe')
  if (colocatedExe !== undefined) {
    const toolDir = join(toolsDir, 'triposr')
    return {
      ok: true,
      runtime: {
        toolDir,
        pythonDir: join(toolDir, 'python'),
        pythonExe: {
          path: join(toolsDir, ...colocatedExe.path.split('/')),
          bytes: colocatedExe.bytes,
          sha256: colocatedExe.sha256
        },
        triposrDir: toolDir,
        weightsDir,
        dinoConfigPath,
        hfCacheDir
      }
    }
  }

  return { ok: false, detail: 'embeddable Python 3.11.9 runtime (python.exe) is not installed' }
}

/**
 * Runs TripoSR (`tight-local`) via embeddable Python 3.11.9 (`python.exe -I`) inside the OS sandbox.
 * Enforces VC++ runtime preflight (`msvcp140.dll >= 14.40`), `python311._pth` layout validation,
 * input PNG validation, strict output GLB validation, and work-folder cleanup.
 */
export async function runTripoSr(
  input: LocalAiInput,
  deps: LocalAiDeps
): Promise<LocalAiOutcome> {
  const runner = 'triposr' as const
  const clock = deps.now ?? Date.now
  const startedAt = clock()

  // 1. Validate input PNG before touching GPU or outbox.
  try {
    decodePng(input.imagePng, { maxWidth: 4096, maxHeight: 4096 })
  } catch (err) {
    return {
      status: 'failed',
      why: 'invalid-input',
      runner,
      message: LOCAL_AI_MESSAGES['invalid-input'],
      detail: err instanceof Error ? err.message : 'invalid input PNG'
    }
  }

  // 2. Verify installed Python 3.11.9 + TripoSR weights records and pinned versions.
  const installed = await (deps.readInstalled ?? (() => readInstalled(deps.paths)))()
  const resolved = resolveInstalledTripoSr(installed, deps.paths.toolsDir)
  if (!resolved.ok) {
    return {
      status: 'failed',
      why: 'not-installed',
      runner,
      message: LOCAL_AI_MESSAGES['not-installed'],
      detail: resolved.detail
    }
  }

  // 3. Check NVIDIA driver floor for PyTorch CUDA 12.8 (>= 576.57 when known).
  if (deps.nvidiaDriver !== undefined) {
    const driver = await deps.nvidiaDriver().catch(() => null)
    if (driver !== null && !isDriverAtLeast(driver, MIN_BLACKWELL_DRIVER_MAJOR, MIN_BLACKWELL_DRIVER_MINOR)) {
      return {
        status: 'failed',
        why: 'driver-too-old',
        runner,
        message: LOCAL_AI_MESSAGES['driver-too-old'],
        detail: `NVIDIA driver ${driver} is below PyTorch CUDA 12.8 floor ${MIN_BLACKWELL_DRIVER_MAJOR}.${MIN_BLACKWELL_DRIVER_MINOR}`
      }
    }
  }

  // 4. Preflight VC++ runtime (`msvcp140.dll >= 14.40`, Spike K4 finding #4).
  const pyDll = join(resolved.runtime.pythonDir, 'msvcp140.dll')
  const vcpp = deps.checkVcppRuntime
    ? await deps.checkVcppRuntime([pyDll])
    : await checkVcppRuntime(defaultMsvcp140Candidates([pyDll]))
  if (vcpp.status === 'missing' || vcpp.status === 'unreadable') {
    return { status: 'failed', why: 'vcpp-missing', runner, message: vcpp.message, detail: vcpp.detail }
  }
  if (vcpp.status === 'too-old') {
    return { status: 'failed', why: 'vcpp-too-old', runner, message: vcpp.message, detail: vcpp.detail }
  }

  // 5. Verify embeddable Python 3.11.9 layout & python311._pth (`Lib\site-packages` + `import site`).
  const checkLayout = deps.validatePythonLayout ?? validatePythonRuntimeLayout
  const layout = await checkLayout(resolved.runtime.pythonDir)
  if (!layout.ok) {
    return {
      status: 'failed',
      why: 'not-installed',
      runner,
      message: LOCAL_AI_MESSAGES['not-installed'],
      detail: layout.detail
    }
  }

  // 6. Resolve automatic memory profile and validate CLI args before entering the job manager.
  const memory = resolveStudio3dMemoryProfile((deps.totalRamBytes ?? totalmem)())
  const effectiveMcResolution = input.mcResolution ?? memory.triposrMcResolution
  const effectiveChunkSize = input.chunkSize ?? memory.triposrChunkSize
  const harness = tripoSrHarnessArtifact()
  let buildArgsForDirs: (where: { inputDir: string; workDir: string }) => string[]
  try {
    buildTripoSrArgs({
      harnessPath: harness.name,
      inputPngPath: 'input.png',
      outputGlbPath: 'output.glb',
      triposrDir: resolved.runtime.triposrDir,
      weightsDir: resolved.runtime.weightsDir,
      dinoConfigPath: resolved.runtime.dinoConfigPath,
      hfCacheDir: join('work', 'hf-cache'),
      workDir: 'work',
      mcResolution: effectiveMcResolution,
      foregroundRatio: input.foregroundRatio,
      chunkSize: effectiveChunkSize
    })
    buildArgsForDirs = ({ inputDir, workDir }) =>
      buildTripoSrArgs({
        harnessPath: join(inputDir, harness.name),
        inputPngPath: join(inputDir, 'input.png'),
        outputGlbPath: join(workDir, 'output.glb'),
        triposrDir: resolved.runtime.triposrDir,
        weightsDir: resolved.runtime.weightsDir,
        dinoConfigPath: resolved.runtime.dinoConfigPath,
        hfCacheDir: join(workDir, 'hf-cache'),
        workDir,
        mcResolution: effectiveMcResolution,
        foregroundRatio: input.foregroundRatio,
        chunkSize: effectiveChunkSize
      })
  } catch (err) {
    return {
      status: 'failed',
      why: 'invalid-input',
      runner,
      message: LOCAL_AI_MESSAGES['invalid-input'],
      detail: err instanceof Error ? err.message : 'invalid TripoSR options'
    }
  }

  const request: JobRequest = {
    kind: 'gpu-tool',
    toolDir: resolved.runtime.toolDir,
    exe: resolved.runtime.pythonExe,
    inputs: [
      { name: 'input.png', data: input.imagePng },
      { name: harness.name, data: harness.bytes }
    ],
    harness: [{ name: harness.name, bytes: harness.bytes.byteLength, sha256: harness.sha256 }],
    args: buildArgsForDirs,
    memoryMb: capGpuJobMemoryMb(TRIPOSR_MEMORY_MB, memory),
    timeSec: TRIPOSR_TIME_SEC,
    profile: 'appcontainer',
    env: memory.lowMemory ? { ...SANDBOX_SAFE_PYTHON_ENV, ...memory.extraEnv } : SANDBOX_SAFE_PYTHON_ENV,
    vramBytesNeeded: TRIPOSR_MIN_VRAM_BYTES
  }

  const outcome = await deps.jobManager.start(request)
  if (outcome.status !== 'done') {
    return mapJobOutcomeToFailure(outcome, runner)
  }

  const readOutput = deps.readOutputFile ?? readPlainOutputFile
  const readLog = deps.readLogTail ?? readSafeLogTail
  try {
    if (outcome.exitCode !== 0) {
      const logTail = await readLog(join(outcome.workDir, 'log.txt'), MAX_LOG_TAIL_BYTES)
      const diag = diagnoseRunnerLog(outcome.exitCode, logTail)
      return {
        status: 'failed',
        why: diag.why,
        runner,
        message: LOCAL_AI_MESSAGES[diag.why],
        detail: diag.detail
      }
    }

    const glbBytes = await readOutput(join(outcome.workDir, 'output.glb'), MAX_RAW_AI_GLB_BYTES)
    if (glbBytes === null) {
      return {
        status: 'failed',
        why: 'invalid-output',
        runner,
        message: LOCAL_AI_MESSAGES['invalid-output'],
        detail: 'TripoSR exited 0 but output.glb was missing, a link, or over the size cap'
      }
    }

    const validated = validateLocalOutputGlb(glbBytes)
    if (!validated.ok) {
      return {
        status: 'failed',
        why: 'invalid-output',
        runner,
        message: LOCAL_AI_MESSAGES['invalid-output'],
        detail: validated.detail
      }
    }

    return {
      status: 'ok',
      runner,
      jobId: outcome.jobId,
      glbBytes,
      mesh: validated.mesh,
      needsDecimation: validated.needsDecimation,
      vertices: validated.vertices,
      triangles: validated.triangles,
      hasVertexColors: validated.hasVertexColors,
      vertexColoredOnly: !validated.hasEmbeddedTexture,
      durationMs: Math.max(0, clock() - startedAt)
    }
  } finally {
    await deps.jobManager.cleanup(outcome.jobId).catch(() => false)
  }
}
