// Types and plain-English messages for local Photo-to-3D AI runners (PR 3D-11).
// Reuses 3D-6's OS sandbox, JobManager, game guard, VRAM check, and run/admit.ts.
import type { Studio3dComponentId, Studio3dModelId, Studio3dTier } from '../../../shared/model.ts'
import type { Studio3dPaths } from '../../app-paths.ts'
import type { InstalledState } from '../addon/state.ts'
import type { ParsedGlbMesh } from '../package/glb.ts'
import type { JobManager } from '../run/jobs.ts'

export type LocalAiRunnerId = 'trellis2-q8' | 'trellis2-q4' | 'triposr'

export type TrellisQuant = 'q8' | 'q4'

export interface LocalAiSpec {
  tier: Exclude<Studio3dTier, 'procedural-only'>
  modelId: Exclude<Studio3dModelId, 'procedural-blender'>
  runner: LocalAiRunnerId
  label: string
  /** Components that must be installed in addons/studio3d/ before this runner can start. */
  requiredComponents: readonly Studio3dComponentId[]
  /** Free VRAM needed before launching the GPU job (checked by admit.ts via DXGI). */
  minVramBytes: number
  /** Job Object memory cap in MiB (within sandbox-run.exe's 64..65536 range). */
  memoryMb: number
  /** Job Object wall-clock timeout in seconds (within sandbox-run.exe's 1..7200 range). */
  timeSec: number
  /** Minimum NVIDIA driver major version needed for this runner's CUDA kernels. */
  minNvidiaDriverMajor: number
  /** Whether the Windows VC++ 2015-2022 runtime (msvcp140.dll >= 14.40) must be verified before launch. */
  needsVcppRuntime: boolean
  /** True when the runner exports a vertex-colored GLB without baked UVs (Portable Blender bakes later). */
  vertexColoredOutput: boolean
}

export type LocalAiSelection =
  | { supported: true; spec: LocalAiSpec }
  | {
      supported: false
      tier: 'procedural-only'
      modelId: 'procedural-blender'
      why: 'procedural-only'
      message: string
    }

export interface LocalAiInput {
  /** Renderer-re-encoded PNG (EXIF stripped). Validated by package/png.ts before launch. */
  imagePng: Uint8Array
  seed?: number
  /** trellis.cpp output resolution (512 | 1024 | 1536; default 1024). */
  resolution?: 512 | 1024 | 1536
  /** trellis.cpp background removal mode (default 'birefnet'). */
  bgRemoval?: 'threshold' | 'birefnet'
  /** trellis.cpp texture atlas size in pixels (256..1024; default 1024 to fit package/png.ts cap). */
  atlasSize?: number
  /** trellis.cpp decimation grid (optional). */
  decimationGrid?: number
  /** trellis.cpp sampling steps (optional). */
  steps?: number
  /** trellis.cpp skip texturing flag (optional). */
  noTexture?: boolean
  /** TripoSR marching-cubes grid resolution (64..256; default 256). */
  mcResolution?: number
  /** TripoSR foreground ratio (0.5..0.95; default 0.85). */
  foregroundRatio?: number
  /** TripoSR chunk size for triplane evaluation (1024..32768; default 8192). */
  chunkSize?: number
}

export type LocalAiFailureCode =
  | 'procedural-only'
  | 'not-installed'
  | 'vcpp-missing'
  | 'vcpp-too-old'
  | 'driver-too-old'
  | 'invalid-input'
  | 'game-running'
  | 'game-unknown'
  | 'vram-low'
  | 'vram-unknown'
  | 'busy'
  | 'timeout'
  | 'memory'
  | 'sandbox-unavailable'
  | 'runner-failed'
  | 'invalid-output'

export type LocalAiOutcome =
  | {
      status: 'ok'
      runner: LocalAiRunnerId
      jobId: string
      glbBytes: Uint8Array
      /** Populated via package/glb.ts when within compiler LOD0 caps; null when raw AI output needs Blender first
       * (over the caps, or a WebP texture that only Blender reads). */
      mesh: ParsedGlbMesh | null
      needsDecimation: boolean
      vertices: number
      triangles: number
      hasVertexColors: boolean
      vertexColoredOnly: boolean
      durationMs: number
    }
  | {
      status: 'stopped'
      why: 'cancelled' | 'game-started'
      runner: LocalAiRunnerId
      jobId: string
      message: string
    }
  | {
      status: 'failed'
      why: LocalAiFailureCode
      runner: LocalAiRunnerId | null
      message: string
      detail: string
    }

export interface VcppVersion {
  major: number
  minor: number
  build: number
  revision: number
}

export type VcppCheckResult =
  | { status: 'ok'; version: VcppVersion; path: string }
  | { status: 'missing'; message: string; detail: string }
  | { status: 'too-old'; version: VcppVersion; required: { major: number; minor: number }; path: string; message: string; detail: string }
  | { status: 'unreadable'; path: string; message: string; detail: string }

export interface LocalAiDeps {
  jobManager: JobManager
  paths: Pick<Studio3dPaths, 'toolsDir' | 'outboxDir' | 'workDir' | 'installedFile' | 'addonDir' | 'downloadsDir' | 'libraryDir' | 'projectsDir'>
  readInstalled?: () => Promise<InstalledState>
  checkVcppRuntime?: (extraCandidates?: readonly string[]) => Promise<VcppCheckResult>
  readOutputFile?: (absPath: string, maxBytes: number) => Promise<Uint8Array | null>
  readLogTail?: (absPath: string, maxBytes: number) => Promise<string>
  nvidiaDriver?: () => Promise<string | null>
  validatePythonLayout?: (pythonDir: string) => Promise<{ ok: true } | { ok: false; detail: string }>
  totalRamBytes?: () => number
  now?: () => number
}

export const LOCAL_AI_MESSAGES: Readonly<Record<LocalAiFailureCode, string>> = {
  'procedural-only':
    'Photo to 3D needs a compatible NVIDIA graphics card. You can still use Picture mode, Describe it, and Modular Builder on this PC.',
  'not-installed':
    'The local 3D model tools are not installed yet. Open 3D Creator Setup and choose Install to add them.',
  'vcpp-missing':
    'This PC is missing the Microsoft Visual C++ 2015–2022 (x64) runtime that the 3D tools need. Ask Tyler to install the latest Microsoft VC++ Redistributable, then try again.',
  'vcpp-too-old':
    'This PC has an older Microsoft Visual C++ runtime (msvcp140.dll below 14.40). Ask Tyler to install the latest Microsoft VC++ 2015–2022 (x64) Redistributable, then try again.',
  'driver-too-old':
    'Your NVIDIA graphics driver needs an update before this 3D model tool can run. Update the NVIDIA driver and try again.',
  'invalid-input':
    'That image could not be read as a valid PNG picture. Pick another photo and try again.',
  'game-running': 'Save and close The Sims 4 first, then try again. Keep it closed until the job finishes.',
  'game-unknown': "Sims Helper couldn't tell whether The Sims 4 is open. Save and close it if it is, then try again.",
  'vram-low':
    "Your graphics card doesn't have enough free memory right now. Save and close The Sims 4 and other open apps, then try again.",
  'vram-unknown':
    "Sims Helper couldn't check your graphics card's memory, so it didn't start this 3D job.",
  busy: 'Another 3D job is still running. Wait for it to finish, then try again.',
  timeout: 'Building the 3D shape took too long, so it was stopped. Nothing was changed.',
  memory:
    'Building the 3D shape ran out of memory, so it was stopped. Nothing was changed. Save and close The Sims 4 and other open apps, then try again.',
  'sandbox-unavailable': "The 3D tools couldn't start safely on this PC. Nothing was changed.",
  'runner-failed':
    "The local 3D builder couldn't finish turning this photo into a 3D shape. Try a clearer photo on a plain background.",
  'invalid-output':
    'The local 3D builder returned a damaged or oversized 3D file, so Sims Helper did not use it. Try another photo.'
}
