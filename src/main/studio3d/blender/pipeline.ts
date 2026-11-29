// Sandboxed Blender geometry pipeline orchestrator (PR 3D-7).
// Packages our pinned Python harness + job config + raw mesh (or validated bpy script) into 3D-6's outbox,
// runs headless portable Blender inside AppContainer + Job Object, strictly validates outputs in TS, and always
// cleans up the job's work folder.
import { join } from 'node:path'
import type { Studio3dCreateFailure } from '../../../shared/model.ts'
import { manifestComponent } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import { COMPILER_CAPS } from '../package/types.ts'
import { maxTrianglesForLod } from '../package/validate.ts'
import type { PinnedFile } from '../run/admit-types.ts'
import type { JobHarnessFile, JobOutcome } from '../run/jobs.ts'
import type { OutboxFile } from '../run/outbox.ts'
import { resolveArchetypeSpec } from './archetypes.ts'
import { HARNESS_ENTRY, HARNESS_FILES, harnessOutboxFiles, harnessPinnedFiles } from './harness.generated.ts'
import type {
  BlenderArchetypeSpec,
  BlenderJobConfigJson,
  BlenderPipelineDeps,
  BlenderPipelineRequest,
  BlenderPipelineResult,
  BlenderTextureSize
} from './types.ts'
import { validateBlenderOutput } from './validate-output.ts'

export const JOB_CONFIG_FILE = 'job.json'
export const USER_SCRIPT_FILE = 'user_script.py'
export const DEFAULT_MEMORY_MB = 4096
export const DEFAULT_TIME_SEC = 180
export const DEFAULT_TEXTURE_SIZE: BlenderTextureSize = 512

export const SUPPORTED_MESH_EXTENSIONS: ReadonlySet<string> = new Set([
  '.glb',
  '.gltf',
  '.obj',
  '.ply',
  '.stl',
  '.fbx'
])

/** Only non-code asset extensions may be passed as extraFiles (never .py/.pyc/.pyd/.pth/.dll/.exe). */
export const ALLOWED_EXTRA_EXTENSIONS: ReadonlySet<string> = new Set([
  '.glb',
  '.gltf',
  '.obj',
  '.ply',
  '.stl',
  '.fbx',
  '.png',
  '.jpg',
  '.jpeg',
  '.json',
  '.mtl',
  '.bin'
])

/**
 * Env flags allowed by sandbox-run.exe (native/sandbox-run/src/Security.cs AllowedEnvNames).
 * Note: sandbox-run.exe already sets PYTHONDONTWRITEBYTECODE=1, PYTHONNOUSERSITE=1, and BLENDER_USER_* itself
 * and refuses --env calls that attempt to set them.
 */
export const BLENDER_OFFLINE_ENV: Readonly<Record<string, string>> = {
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUNBUFFERED: '1',
  PYTHONHASHSEED: '0'
}

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const RESERVED_NAMES = new Set<string>([
  JOB_CONFIG_FILE.toLowerCase(),
  USER_SCRIPT_FILE.toLowerCase(),
  ...HARNESS_FILES.map((file) => file.name.toLowerCase())
])

function isPlainSafeName(name: string): boolean {
  return PLAIN_NAME.test(name) && !name.endsWith('.')
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/**
 * Resolves the installed pinned portable Blender executable from ADDON_MANIFEST and installed.json state.
 * Returns null if Blender is not installed, out of date, or missing its launcher pin.
 */
export function resolvePinnedBlender(
  toolsDir: string,
  installed: InstalledState
): { toolDir: string; exe: PinnedFile } | null {
  const component = manifestComponent('blender')
  if (component === undefined || component.launcher === null) return null
  const record = installed.components.blender
  if (record === undefined || record.version !== component.version) return null

  const wanted = component.launcher.replaceAll('\\', '/').toLowerCase()
  const match = record.files.find((file) => file.path.replaceAll('\\', '/').toLowerCase() === wanted)
  if (match === undefined) return null

  const parts = component.launcher.split('/').filter((segment) => segment.length > 0)
  return {
    toolDir: join(toolsDir, 'blender'),
    exe: {
      path: join(toolsDir, ...parts),
      bytes: match.bytes,
      sha256: match.sha256
    }
  }
}

/** Builds the headless Blender CLI arguments for one sandboxed geometry job. */
export function buildBlenderArgs(inputDir: string, workDir: string): string[] {
  return [
    '--background',
    '--factory-startup',
    '--disable-autoexec',
    '--python-exit-code',
    '1',
    '--python',
    join(inputDir, HARNESS_ENTRY),
    '--',
    join(inputDir, JOB_CONFIG_FILE),
    workDir
  ]
}

/** Builds the job.json configuration and outbox/harness file lists for a Blender pipeline run. */
export function prepareBlenderJob(
  request: BlenderPipelineRequest,
  spec: BlenderArchetypeSpec
): {
  config: BlenderJobConfigJson
  inputs: OutboxFile[]
  harness: JobHarnessFile[]
} {
  const textureSize = request.textureSize ?? DEFAULT_TEXTURE_SIZE
  if (textureSize !== 256 && textureSize !== 512 && textureSize !== 1024) {
    throw new Error(`Unsupported textureSize: ${String(textureSize)}`)
  }
  const memoryMb = request.memoryMb ?? DEFAULT_MEMORY_MB
  if (!Number.isInteger(memoryMb) || memoryMb < 64 || memoryMb > 65536) {
    throw new Error(`Invalid memoryMb: ${String(memoryMb)}`)
  }
  const timeSec = request.timeSec ?? DEFAULT_TIME_SEC
  if (!Number.isInteger(timeSec) || timeSec < 1 || timeSec > 7200) {
    throw new Error(`Invalid timeSec: ${String(timeSec)}`)
  }
  const bakeDiffuse = request.bakeDiffuse ?? true

  const inputs: OutboxFile[] = [...harnessOutboxFiles()]
  const harness: JobHarnessFile[] = [...harnessPinnedFiles()]
  let inputFile: string
  let guardModuleName: string | null = null
  let normalizeScale: boolean

  if (request.input.kind === 'mesh') {
    const fileName = request.input.fileName
    if (!isPlainSafeName(fileName) || RESERVED_NAMES.has(fileName.toLowerCase())) {
      throw new Error(`Invalid mesh input filename: ${fileName}`)
    }
    const ext = fileExtension(fileName)
    if (!SUPPORTED_MESH_EXTENSIONS.has(ext)) {
      throw new Error(`Unsupported mesh input extension: ${ext || '(none)'}`)
    }
    if (request.input.bytes.byteLength === 0) {
      throw new Error('Mesh input file is empty')
    }
    inputFile = fileName
    normalizeScale = request.input.normalizeScale ?? false
    inputs.push({ name: fileName, data: request.input.bytes })
  } else {
    if (request.input.script.trim().length === 0) {
      throw new Error('Generated bpy script is empty')
    }
    inputFile = USER_SCRIPT_FILE
    normalizeScale = request.input.normalizeScale ?? false
    inputs.push({ name: USER_SCRIPT_FILE, data: request.input.script })

    // TODO(3D-8): make guardModule mandatory for 'bpy-script' once PR 3D-8 lands guard.py.
    if (request.input.guardModule !== undefined) {
      const guard = request.input.guardModule
      if (!isPlainSafeName(guard.name) || fileExtension(guard.name) !== '.py' || RESERVED_NAMES.has(guard.name.toLowerCase())) {
        throw new Error(`Invalid guard module name: ${guard.name}`)
      }
      guardModuleName = guard.name
      inputs.push({ name: guard.name, data: guard.source })
      harness.push({ name: guard.name, bytes: guard.bytes, sha256: guard.sha256 })
    }

    if (request.input.extraFiles !== undefined) {
      const used = new Set(inputs.map((item) => item.name.toLowerCase()))
      used.add(JOB_CONFIG_FILE.toLowerCase())
      for (const extra of request.input.extraFiles) {
        const ext = fileExtension(extra.name)
        if (!isPlainSafeName(extra.name) || !ALLOWED_EXTRA_EXTENSIONS.has(ext) || used.has(extra.name.toLowerCase())) {
          throw new Error(`Invalid or colliding extra input file: ${extra.name}`)
        }
        used.add(extra.name.toLowerCase())
        inputs.push(extra)
      }
    }
  }

  const config: BlenderJobConfigJson = {
    format: 1,
    archetype: spec.archetype,
    label: spec.label,
    category: spec.category,
    inputKind: request.input.kind,
    inputFile,
    guardModule: guardModuleName,
    normalizeScale,
    envelope: spec.envelope,
    minDimensions: spec.minDimensions,
    groundTolerance: spec.groundTolerance,
    horizontalAlign: spec.horizontalAlign,
    contactPlane: spec.contactPlane,
    keepOutBoxes: spec.keepOutBoxes,
    slots: spec.slots,
    lodCaps: {
      lod0: maxTrianglesForLod(0, spec.category),
      lod1: maxTrianglesForLod(1, spec.category),
      lod2: maxTrianglesForLod(2, spec.category),
      maxVertices: COMPILER_CAPS.maxVerticesPerLod
    },
    textureSize,
    bakeDiffuse,
    doesNotFitMessage: spec.doesNotFitMessage
  }

  inputs.push({ name: JOB_CONFIG_FILE, data: `${JSON.stringify(config, null, 2)}\n` })
  return { config, inputs, harness }
}

function mapNonDoneOutcome(outcome: Exclude<JobOutcome, { status: 'done' }>): BlenderPipelineResult {
  if (outcome.status === 'refused') {
    let why: Studio3dCreateFailure = 'error'
    if (outcome.why === 'game-running' || outcome.why === 'game-unknown') why = 'game-running'
    else if (outcome.why === 'vram-low' || outcome.why === 'vram-unknown') why = 'low-vram'
    return { status: 'failed', jobId: null, why, message: outcome.message, detail: `job refused: ${outcome.why}` }
  }
  if (outcome.status === 'stopped') {
    const why: Studio3dCreateFailure = outcome.why === 'cancelled' ? 'cancelled' : 'game-running'
    return { status: 'failed', jobId: outcome.jobId, why, message: outcome.message, detail: `job stopped: ${outcome.why}` }
  }
  const why: Studio3dCreateFailure =
    outcome.why === 'sandbox-refused' || outcome.why === 'launcher' ? 'sandbox-unavailable' : 'error'
  return {
    status: 'failed',
    jobId: outcome.jobId,
    why,
    message: outcome.message,
    detail: `${outcome.why}: ${outcome.detail}`
  }
}

/**
 * Runs the sandboxed Blender geometry pipeline end-to-end:
 * 1. Prepares pinned harness files + job.json + input mesh/script in 3D-6's outbox.
 * 2. Runs portable Blender headless inside sandbox-run.exe (AppContainer + Job Object).
 * 3. Strictly reads and validates lod0..lod2 GLBs + diffuse.png + physical fit in pure TS.
 * 4. Always cleans up the job's work folder in finally.
 */
export async function runBlenderPipeline(
  request: BlenderPipelineRequest,
  deps: BlenderPipelineDeps
): Promise<BlenderPipelineResult> {
  const spec = resolveArchetypeSpec(request.archetype, request.archetypeOverrides)
  let prepared: ReturnType<typeof prepareBlenderJob>
  try {
    prepared = prepareBlenderJob(request, spec)
  } catch (err) {
    return {
      status: 'failed',
      jobId: null,
      why: 'error',
      message: "Sims Helper couldn't prepare that 3D job. Nothing was changed.",
      detail: err instanceof Error ? err.message : String(err)
    }
  }

  const memoryMb = request.memoryMb ?? DEFAULT_MEMORY_MB
  const timeSec = request.timeSec ?? DEFAULT_TIME_SEC

  const outcome = await deps.jobs.start({
    kind: 'blender',
    toolDir: deps.blenderToolDir,
    exe: deps.blenderExe,
    inputs: prepared.inputs,
    harness: prepared.harness,
    args: ({ inputDir, workDir }) => buildBlenderArgs(inputDir, workDir),
    memoryMb,
    timeSec,
    profile: 'appcontainer',
    env: BLENDER_OFFLINE_ENV,
    vramBytesNeeded: null
  })

  if (outcome.status !== 'done') {
    return mapNonDoneOutcome(outcome)
  }

  try {
    const validated = await validateBlenderOutput(outcome.workDir, spec)
    if (outcome.exitCode !== 0) {
      const detail =
        validated.status === 'invalid' || validated.status === 'does-not-fit'
          ? `Blender exited with code ${outcome.exitCode}; ${validated.detail}`
          : `Blender exited with non-zero code ${outcome.exitCode}`
      return {
        status: 'failed',
        jobId: outcome.jobId,
        why: 'invalid-output',
        message: "Sims Helper couldn't prepare that 3D model cleanly. Nothing was changed.",
        detail
      }
    }
    if (validated.status === 'does-not-fit') {
      return {
        status: 'does-not-fit',
        jobId: outcome.jobId,
        reason: validated.reason,
        message: validated.message,
        detail: validated.detail
      }
    }
    if (validated.status === 'invalid') {
      return {
        status: 'failed',
        jobId: outcome.jobId,
        why: 'invalid-output',
        message: validated.message,
        detail: validated.detail
      }
    }
    return { status: 'ok', jobId: outcome.jobId, output: validated.output }
  } finally {
    await deps.jobs.cleanup(outcome.jobId).catch(() => false)
  }
}
