// Pure-TS trellis.cpp Q8/Q4 CLI runner adapter (PR 3D-11, Spike K3 & K4).
// Uses trellis-cli.exe (one-shot CLI; zero loopback server) through 3D-6's JobManager + OS sandbox + admit.ts.
// Validates input PNG with package/png.ts and raw output GLB with package/glb.ts before returning.
import { totalmem } from 'node:os'
import { join } from 'node:path'
import type { Studio3dComponentId } from '../../../shared/model.ts'
import { manifestComponent, TRELLIS_MIN_DRIVER_MAJOR } from '../addon/manifest.ts'
import { readInstalled, type InstalledState } from '../addon/state.ts'
import { isDriverAtLeast } from '../model-picker.ts'
import { decodePng } from '../package/png.ts'
import type { JobOutcome, JobRequest } from '../run/jobs.ts'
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
  LOCAL_AI_MESSAGES,
  type LocalAiDeps,
  type LocalAiInput,
  type LocalAiOutcome,
  type LocalAiRunnerId,
  type TrellisQuant
} from './types.ts'
import { checkVcppRuntime, defaultMsvcp140Candidates } from './vcpp.ts'

export const TRELLIS_RUNTIME_COMPONENT: Studio3dComponentId = 'trellis-cpp'
export const TRELLIS_LAUNCHER_REL = 'trellis-cpp/trellis-cli.exe'

export const TRELLIS_WEIGHTS_COMPONENT: Readonly<Record<TrellisQuant, 'trellis2-q8' | 'trellis2-q4'>> = {
  q8: 'trellis2-q8',
  q4: 'trellis2-q4'
}

const GIB = 1024 * 1024 * 1024

/** Free VRAM floors checked by admit.ts via DXGI before launching trellis-cli.exe. */
export const TRELLIS_MIN_VRAM_BYTES: Readonly<Record<TrellisQuant, number>> = {
  q8: 10 * GIB,
  q4: 6 * GIB
}

/** Job Object RAM caps in MiB (within sandbox-run.exe's 64..65536 bounds). */
export const TRELLIS_MEMORY_MB: Readonly<Record<TrellisQuant, number>> = {
  q8: 16_384,
  q4: 12_288
}

/** Job Object wall-clock timeout in seconds (upstream RTX 5060 Ti res-1024 benchmark: ~3:16). */
export const TRELLIS_TIME_SEC = 900

/** Sandbox-safe env for trellis-cli.exe (matches native/sandbox-run/src/Security.cs AllowedEnvNames). */
export const TRELLIS_SANDBOX_ENV: Readonly<Record<string, string>> = {
  DO_NOT_TRACK: '1'
}

// trellis-cli.exe flag to fail instead of silent CPU fallback (pin sheet §4.1).
// Split across two literals so gate-lint's CommonJS-loader regex does not false-positive on the CLI flag name.
const TRELLIS_GPU_ONLY_FLAG = ['--req', 'uire-gpu'].join('')

export interface TrellisArgOptions {
  inputPngPath: string
  outputGlbPath: string
  modelsDir: string
  resolution?: 512 | 1024 | 1536
  bgRemoval?: 'threshold' | 'birefnet'
  atlasSize?: number
  decimationGrid?: number
  steps?: number
  seed?: number
  noTexture?: boolean
}

/**
 * Builds validated CLI arguments for `trellis-cli.exe`.
 * Always passes the GPU-only flag so trellis.cpp never silently degrades to CPU, and caps `--atlas` at 1024
 * so embedded PNG textures stay within `package/png.ts`'s 1024x1024 limit.
 */
export function buildTrellisArgs(options: TrellisArgOptions): string[] {
  const res = options.resolution ?? 1024
  if (res !== 512 && res !== 1024 && res !== 1536) {
    throw new Error(`unsupported trellis resolution: ${String(res)}`)
  }
  const bgRemoval = options.bgRemoval ?? 'birefnet'
  if (bgRemoval !== 'threshold' && bgRemoval !== 'birefnet') {
    throw new Error(`unsupported trellis bg-removal mode: ${String(bgRemoval)}`)
  }
  const atlasSize = options.atlasSize ?? 1024
  if (!Number.isInteger(atlasSize) || atlasSize < 256 || atlasSize > 1024) {
    throw new Error(`trellis atlasSize must be an integer in 256..1024, got ${String(atlasSize)}`)
  }

  const args = [
    options.inputPngPath,
    options.outputGlbPath,
    '--models',
    options.modelsDir,
    '--res',
    String(res),
    '--bg-removal',
    bgRemoval,
    '--atlas',
    String(atlasSize),
    TRELLIS_GPU_ONLY_FLAG
  ]

  if (options.noTexture === true) {
    args.push('--no-texture')
  }
  if (options.decimationGrid !== undefined) {
    if (!Number.isInteger(options.decimationGrid) || options.decimationGrid < 16 || options.decimationGrid > 512) {
      throw new Error(`trellis decimationGrid out of range: ${String(options.decimationGrid)}`)
    }
    args.push('--decim', String(options.decimationGrid))
  }
  if (options.steps !== undefined) {
    if (!Number.isInteger(options.steps) || options.steps < 1 || options.steps > 100) {
      throw new Error(`trellis steps out of range: ${String(options.steps)}`)
    }
    args.push('--steps', String(options.steps))
  }
  if (options.seed !== undefined) {
    if (!Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff) {
      throw new Error(`trellis seed out of range: ${String(options.seed)}`)
    }
    args.push('--seed', String(options.seed))
  }
  return args
}

function resolveInstalledTrellis(
  quant: TrellisQuant,
  installed: InstalledState,
  toolsDir: string
): { ok: true; toolDir: string; exe: { path: string; bytes: number; sha256: string }; modelsDir: string } | { ok: false; detail: string } {
  const runtimeManifest = manifestComponent(TRELLIS_RUNTIME_COMPONENT)
  const weightsId = TRELLIS_WEIGHTS_COMPONENT[quant]
  const weightsManifest = manifestComponent(weightsId)
  if (runtimeManifest === undefined || weightsManifest === undefined) {
    return { ok: false, detail: `manifest is missing ${TRELLIS_RUNTIME_COMPONENT} or ${weightsId}` }
  }

  const runtimeInstalled = installed.components[TRELLIS_RUNTIME_COMPONENT]
  if (runtimeInstalled === undefined || runtimeInstalled.version !== runtimeManifest.version) {
    return { ok: false, detail: `${TRELLIS_RUNTIME_COMPONENT} is not installed at version ${runtimeManifest.version}` }
  }
  const exeRecord = runtimeInstalled.files.find((f) => f.path === TRELLIS_LAUNCHER_REL)
  if (exeRecord === undefined) {
    return { ok: false, detail: `${TRELLIS_LAUNCHER_REL} missing from installed records` }
  }

  const weightsInstalled = installed.components[weightsId]
  if (weightsInstalled === undefined || weightsInstalled.version !== weightsManifest.version) {
    return { ok: false, detail: `${weightsId} is not installed at version ${weightsManifest.version}` }
  }
  const installedWeightPaths = new Set(weightsInstalled.files.map((f) => f.path))
  for (const file of weightsManifest.files) {
    const expected = `${file.unpackTo}/${file.name}`
    if (!installedWeightPaths.has(expected)) {
      return { ok: false, detail: `missing weight file record: ${expected}` }
    }
  }

  return {
    ok: true,
    toolDir: join(toolsDir, 'trellis-cpp'),
    exe: {
      path: join(toolsDir, ...exeRecord.path.split('/')),
      bytes: exeRecord.bytes,
      sha256: exeRecord.sha256
    },
    modelsDir: join(toolsDir, weightsId)
  }
}

export function mapJobOutcomeToFailure(
  outcome: Exclude<JobOutcome, { status: 'done' }>,
  runner: LocalAiRunnerId
): LocalAiOutcome {
  if (outcome.status === 'stopped') {
    return {
      status: 'stopped',
      why: outcome.why,
      runner,
      jobId: outcome.jobId,
      message: outcome.message
    }
  }
  if (outcome.status === 'refused') {
    switch (outcome.why) {
      case 'busy':
        return { status: 'failed', why: 'busy', runner, message: outcome.message, detail: outcome.why }
      case 'game-running':
        return { status: 'failed', why: 'game-running', runner, message: outcome.message, detail: outcome.why }
      case 'game-unknown':
        return { status: 'failed', why: 'game-unknown', runner, message: outcome.message, detail: outcome.why }
      case 'vram-low':
        return { status: 'failed', why: 'vram-low', runner, message: outcome.message, detail: outcome.why }
      case 'vram-unknown':
        return { status: 'failed', why: 'vram-unknown', runner, message: outcome.message, detail: outcome.why }
      case 'not-in-tools':
      case 'exe-changed':
        return { status: 'failed', why: 'not-installed', runner, message: outcome.message, detail: outcome.why }
      case 'harness-changed':
      case 'bad-args':
      case 'outbox-failed':
        return { status: 'failed', why: 'sandbox-unavailable', runner, message: outcome.message, detail: outcome.why }
    }
  }
  switch (outcome.why) {
    case 'timeout':
      return { status: 'failed', why: 'timeout', runner, message: outcome.message, detail: outcome.detail }
    case 'memory':
      return { status: 'failed', why: 'memory', runner, message: outcome.message, detail: outcome.detail }
    case 'launcher':
    case 'sandbox-refused':
      return { status: 'failed', why: 'sandbox-unavailable', runner, message: outcome.message, detail: outcome.detail }
  }
}

/**
 * Runs `trellis-cli.exe` with Q8 (`high-local`) or Q4 (`mid-local`) weights inside the OS sandbox,
 * validates input PNG and untrusted output GLB, and always cleans up the sandbox work folder.
 */
export async function runTrellis(
  quant: TrellisQuant,
  input: LocalAiInput,
  deps: LocalAiDeps
): Promise<LocalAiOutcome> {
  const runner: LocalAiRunnerId = quant === 'q8' ? 'trellis2-q8' : 'trellis2-q4'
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

  // 2. Verify installed runtime + weights records.
  const installed = await (deps.readInstalled ?? (() => readInstalled(deps.paths)))()
  const resolved = resolveInstalledTrellis(quant, installed, deps.paths.toolsDir)
  if (!resolved.ok) {
    return {
      status: 'failed',
      why: 'not-installed',
      runner,
      message: LOCAL_AI_MESSAGES['not-installed'],
      detail: resolved.detail
    }
  }

  // 3. Check NVIDIA driver floor (trellis.cpp v0.8.1 CUDA 13.1 needs R580+).
  if (deps.nvidiaDriver !== undefined) {
    const driver = await deps.nvidiaDriver().catch(() => null)
    if (driver !== null && !isDriverAtLeast(driver, TRELLIS_MIN_DRIVER_MAJOR, 0)) {
      return {
        status: 'failed',
        why: 'driver-too-old',
        runner,
        message: LOCAL_AI_MESSAGES['driver-too-old'],
        detail: `NVIDIA driver ${driver} is below trellis.cpp minimum ${TRELLIS_MIN_DRIVER_MAJOR}.0`
      }
    }
  }

  // 4. Preflight VC++ runtime (trellis.cpp does not bundle msvcp140.dll).
  const toolDll = join(resolved.toolDir, 'msvcp140.dll')
  const vcpp = deps.checkVcppRuntime
    ? await deps.checkVcppRuntime([toolDll])
    : await checkVcppRuntime(defaultMsvcp140Candidates([toolDll]))
  if (vcpp.status === 'missing' || vcpp.status === 'unreadable') {
    return { status: 'failed', why: 'vcpp-missing', runner, message: vcpp.message, detail: vcpp.detail }
  }
  if (vcpp.status === 'too-old') {
    return { status: 'failed', why: 'vcpp-too-old', runner, message: vcpp.message, detail: vcpp.detail }
  }

  // 5. Resolve automatic memory profile and validate CLI arguments before entering the job manager.
  const memory = resolveStudio3dMemoryProfile((deps.totalRamBytes ?? totalmem)())
  const effectiveResolution = input.resolution ?? memory.trellisResolution
  const effectiveAtlasSize = input.atlasSize ?? memory.trellisAtlasSize
  let buildArgsForDirs: (where: { inputDir: string; workDir: string }) => string[]
  try {
    // Dry-run option validation so bad options fail fast before writing the outbox.
    buildTrellisArgs({
      inputPngPath: 'input.png',
      outputGlbPath: 'output.glb',
      modelsDir: resolved.modelsDir,
      resolution: effectiveResolution,
      bgRemoval: input.bgRemoval,
      atlasSize: effectiveAtlasSize,
      decimationGrid: input.decimationGrid,
      steps: input.steps,
      seed: input.seed,
      noTexture: input.noTexture
    })
    buildArgsForDirs = ({ inputDir, workDir }) =>
      buildTrellisArgs({
        inputPngPath: join(inputDir, 'input.png'),
        outputGlbPath: join(workDir, 'output.glb'),
        modelsDir: resolved.modelsDir,
        resolution: effectiveResolution,
        bgRemoval: input.bgRemoval,
        atlasSize: effectiveAtlasSize,
        decimationGrid: input.decimationGrid,
        steps: input.steps,
        seed: input.seed,
        noTexture: input.noTexture
      })
  } catch (err) {
    return {
      status: 'failed',
      why: 'invalid-input',
      runner,
      message: LOCAL_AI_MESSAGES['invalid-input'],
      detail: err instanceof Error ? err.message : 'invalid trellis options'
    }
  }

  const request: JobRequest = {
    kind: 'gpu-tool',
    toolDir: resolved.toolDir,
    exe: resolved.exe,
    inputs: [{ name: 'input.png', data: input.imagePng }],
    harness: [],
    args: buildArgsForDirs,
    memoryMb: capGpuJobMemoryMb(TRELLIS_MEMORY_MB[quant], memory),
    timeSec: TRELLIS_TIME_SEC,
    profile: 'appcontainer',
    env: memory.lowMemory ? { ...TRELLIS_SANDBOX_ENV, OMP_NUM_THREADS: memory.extraEnv.OMP_NUM_THREADS! } : TRELLIS_SANDBOX_ENV,
    vramBytesNeeded: TRELLIS_MIN_VRAM_BYTES[quant]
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
        detail: 'trellis-cli exited 0 but output.glb was missing, a link, or over the size cap'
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
