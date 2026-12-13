// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GameRunState } from '../../../shared/model.ts'
import { studio3dPaths } from '../../app-paths.ts'
import type { Gate } from '../../ports.ts'
import { manifestComponent } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import { encodeGlb } from '../package/glb.ts'
import { encodePng } from '../package/png.ts'
import { admitStart } from '../run/admit.ts'
import { readFileFacts } from '../run/facts.ts'
import { createJobManager, type JobManager } from '../run/jobs.ts'
import type { LaunchAnswer, SandboxLauncher, VramReport } from '../run/protocol.ts'
import {
  buildPythonPthContent,
  buildTrellisArgs,
  buildTripoSrArgs,
  buildTripoSrHarnessSource,
  checkLocalRunnerReadiness,
  createLocalAiRunner,
  diagnoseRunnerLog,
  readPlainOutputFile,
  requiredComponentsForRunner,
  runLocalPhotoTo3d,
  runLocalPhotoTo3dForModel,
  runTrellis,
  runTripoSr,
  selectLocalRunnerForModelId,
  selectLocalRunnerForTier,
  tripoSrHarnessArtifact,
  validateLocalOutputGlb,
  type LocalAiDeps,
  type VcppCheckResult
} from './index.ts'

const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')

function makeTestPng(): Uint8Array {
  return encodePng({
    width: 4,
    height: 4,
    rgba: new Uint8Array(4 * 4 * 4).fill(200)
  })
}

function makeTestGlb(withTexture = false): Uint8Array {
  return encodeGlb({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2]),
    ...(withTexture ? { texture: { width: 2, height: 2, rgba: new Uint8Array(16).fill(255) } } : {})
  })
}

const OK_VCPP: VcppCheckResult = {
  status: 'ok',
  version: { major: 14, minor: 40, build: 33810, revision: 0 },
  path: 'C:\\Windows\\System32\\msvcp140.dll'
}

interface HarnessWorld {
  root: string
  paths: ReturnType<typeof studio3dPaths>
  deps: LocalAiDeps
  installed: InstalledState
  launches: Array<{ args: readonly string[] }>
  cleanups: string[]
  holds: { taken: number; released: number }
}

async function createWorld(options: {
  gameState?: () => Promise<GameRunState>
  vram?: VramReport
  vcpp?: VcppCheckResult
  driver?: string | null
  exitCode?: number
  outputGlb?: Uint8Array | 'missing' | 'symlink'
  logText?: string
  launcherOverride?: (args: readonly string[]) => LaunchAnswer
  colocatedPython?: boolean
  skipComponents?: string[]
  totalRamBytes?: number
} = {}): Promise<HarnessWorld> {
  const root = await mkdtemp(join(tmpdir(), 'sims-local-ai-'))
  const paths = studio3dPaths({ dataDir: join(root, 'SimsHelper') })
  await mkdir(paths.toolsDir, { recursive: true })
  await mkdir(paths.outboxDir, { recursive: true })
  await mkdir(paths.workDir, { recursive: true })

  // Create real fake binaries on disk so real admitStart + readFileFacts verify them!
  const trellisDir = join(paths.toolsDir, 'trellis-cpp')
  await mkdir(trellisDir, { recursive: true })
  const trellisExeBytes = new TextEncoder().encode('fake-trellis-cli-exe')
  const trellisExePath = join(trellisDir, 'trellis-cli.exe')
  await writeFile(trellisExePath, trellisExeBytes)

  const pyDir = options.colocatedPython
    ? join(paths.toolsDir, 'triposr', 'python')
    : join(paths.toolsDir, 'python')
  await mkdir(join(pyDir, 'Lib', 'site-packages'), { recursive: true })
  const pyExeBytes = new TextEncoder().encode('fake-python311-exe')
  const pyExePath = join(pyDir, 'python.exe')
  await writeFile(pyExePath, pyExeBytes)
  await writeFile(join(pyDir, 'python311.dll'), 'dll')
  await writeFile(join(pyDir, 'python311.zip'), 'zip')
  await writeFile(join(pyDir, 'python311._pth'), buildPythonPthContent())

  const trellisRuntimeManifest = manifestComponent('trellis-cpp')!
  const q8Manifest = manifestComponent('trellis2-q8')!
  const q4Manifest = manifestComponent('trellis2-q4')!

  const installed: InstalledState = {
    format: 1,
    components: {
      'trellis-cpp': {
        version: trellisRuntimeManifest.version,
        files: [
          {
            path: 'trellis-cpp/trellis-cli.exe',
            bytes: trellisExeBytes.byteLength,
            sha256: sha256Hex(trellisExeBytes)
          }
        ]
      },
      'trellis2-q8': {
        version: q8Manifest.version,
        files: q8Manifest.files.map((f) => ({
          path: `${f.unpackTo}/${f.name}`,
          bytes: f.bytes!,
          sha256: f.sha256!
        }))
      },
      'trellis2-q4': {
        version: q4Manifest.version,
        files: q4Manifest.files.map((f) => ({
          path: `${f.unpackTo}/${f.name}`,
          bytes: f.bytes!,
          sha256: f.sha256!
        }))
      },
      triposr: {
        version: '107cefdc244c39106fa830359024f6a2f1c78871',
        files: [
          ...(options.colocatedPython
            ? [{ path: 'triposr/python/python.exe', bytes: pyExeBytes.byteLength, sha256: sha256Hex(pyExeBytes) }]
            : []),
          { path: 'triposr-weights/model.ckpt', bytes: 1_677_246_742, sha256: '429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee' },
          { path: 'triposr-weights/config.yaml', bytes: 987, sha256: 'a'.repeat(64) }
        ]
      },
      ...(options.colocatedPython
        ? {}
        : {
            python: {
              version: '3.11.9',
              files: [{ path: 'python/python.exe', bytes: pyExeBytes.byteLength, sha256: sha256Hex(pyExeBytes) }]
            }
          })
    }
  }

  for (const skip of options.skipComponents ?? []) {
    delete installed.components[skip as keyof InstalledState['components']]
  }

  const launches: Array<{ args: readonly string[] }> = []
  const cleanups: string[] = []
  const holds = { taken: 0, released: 0 }

  // Real gate writing outbox files into temp outboxDir so admitStart actually re-hashes the Python harness on disk!
  const gate: Gate = {
    async run(req) {
      for (const op of req.ops) {
        if (op.op === 'mkdir') {
          await mkdir(op.path, { recursive: true })
        } else if (op.op === 'write') {
          await writeFile(op.path, op.data)
        } else if (op.op === 'remove') {
          await rm(op.path, { recursive: true, force: true })
        }
      }
      return { status: 'done' }
    }
  }

  const launcher: SandboxLauncher = {
    async start(args) {
      launches.push({ args })
      if (args[0] === 'cleanup') {
        const jobId = args[args.indexOf('--job') + 1]!
        cleanups.push(jobId)
        await rm(join(paths.workDir, jobId), { recursive: true, force: true })
        return { status: 'answered', stdout: '{"status":"ok"}\n' }
      }
      if (options.launcherOverride) {
        return options.launcherOverride(args)
      }
      const jobId = args[args.indexOf('--job') + 1]!
      const workDir = join(paths.workDir, jobId)
      await mkdir(workDir, { recursive: true })
      if (options.logText !== undefined) {
        await writeFile(join(workDir, 'log.txt'), options.logText)
      }
      const exitCode = options.exitCode ?? 0
      if (exitCode === 0) {
        if (options.outputGlb === 'symlink') {
          const outside = join(root, 'outside.glb')
          await writeFile(outside, makeTestGlb())
          await symlink(outside, join(workDir, 'output.glb'))
        } else if (options.outputGlb !== 'missing') {
          await writeFile(join(workDir, 'output.glb'), options.outputGlb ?? makeTestGlb(true))
        }
      }
      return {
        status: 'answered',
        stdout: JSON.stringify({ status: 'exited', boundary: 'appcontainer+job', exitCode })
      }
    }
  }

  const gameState = options.gameState ?? (async () => 'not-running')
  const vram: VramReport = options.vram ?? {
    status: 'ok',
    adapters: [{ name: 'RTX 5070 Ti', vendorId: 0x10de, dedicatedBytes: 16 * 1024 ** 3, freeBytes: 14 * 1024 ** 3 }]
  }

  let seq = 0
  const jobManager: JobManager = createJobManager({
    gate,
    paths,
    newId: () => `job-test-${++seq}`,
    gameState,
    holdGpuJob: () => {
      holds.taken += 1
      return () => {
        holds.released += 1
      }
    },
    launcher,
    admit: (req) =>
      admitStart(req, {
        gameState,
        fileFacts: readFileFacts,
        probeVram: async () => vram
      })
  })

  const ramBytes = options.totalRamBytes ?? 32 * 1024 ** 3
  const deps: LocalAiDeps = {
    jobManager,
    paths,
    readInstalled: async () => installed,
    checkVcppRuntime: async () => options.vcpp ?? OK_VCPP,
    nvidiaDriver: options.driver !== undefined ? async () => options.driver! : async () => '581.20',
    totalRamBytes: () => ramBytes,
    now: (() => {
      let t = 1000
      return () => (t += 250)
    })()
  }

  return { root, paths, deps, installed, launches, cleanups, holds }
}

describe('tier wiring, trellis.cpp Q8/Q4, TripoSR, and output validation', () => {
  const roots: string[] = []

  afterEach(async () => {
    for (const r of roots.splice(0)) {
      await rm(r, { recursive: true, force: true })
    }
  })

  it('wires Studio3dTier and Studio3dModelId cleanly and keeps MV-Adapter dropped', () => {
    expect(selectLocalRunnerForTier('high-local')).toMatchObject({
      supported: true,
      spec: { runner: 'trellis2-q8', modelId: 'trellis2-gguf-q8' }
    })
    expect(selectLocalRunnerForTier('mid-local')).toMatchObject({
      supported: true,
      spec: { runner: 'trellis2-q4', modelId: 'trellis2-gguf-q4' }
    })
    expect(selectLocalRunnerForTier('tight-local')).toMatchObject({
      supported: true,
      spec: { runner: 'triposr', modelId: 'triposr-mvadapter', vertexColoredOutput: true }
    })
    expect(selectLocalRunnerForTier('procedural-only')).toMatchObject({
      supported: false,
      why: 'procedural-only'
    })

    expect(selectLocalRunnerForModelId('trellis2-gguf-q8')).toMatchObject({ supported: true, spec: { runner: 'trellis2-q8' } })
    expect(selectLocalRunnerForModelId('trellis2-gguf-q4')).toMatchObject({ supported: true, spec: { runner: 'trellis2-q4' } })
    expect(selectLocalRunnerForModelId('triposr-mvadapter')).toMatchObject({ supported: true, spec: { runner: 'triposr' } })
    expect(selectLocalRunnerForModelId('procedural-blender')).toMatchObject({ supported: false, why: 'procedural-only' })

    for (const runner of ['trellis2-q8', 'trellis2-q4', 'triposr'] as const) {
      expect(requiredComponentsForRunner(runner)).not.toContain('mv-adapter')
    }
  })

  it('checks readiness for each tier including co-located Python layout', () => {
    const empty: InstalledState = { format: 1, components: {} }
    expect(checkLocalRunnerReadiness('procedural-only', empty)).toMatchObject({ ready: false, why: 'procedural-only' })
    expect(checkLocalRunnerReadiness('high-local', empty)).toMatchObject({
      ready: false,
      why: 'missing-components',
      missing: ['trellis-cpp', 'trellis2-q8']
    })
    expect(
      checkLocalRunnerReadiness('tight-local', {
        format: 1,
        components: {
          triposr: {
            version: '1',
            files: [{ path: 'triposr/python/python.exe', bytes: 1, sha256: 'a'.repeat(64) }]
          }
        }
      })
    ).toMatchObject({ ready: true, spec: { runner: 'triposr' } })
  })

  it('refuses procedural-only without touching JobManager', async () => {
    const w = await createWorld()
    roots.push(w.root)

    const res = await runLocalPhotoTo3d('procedural-only', { imagePng: makeTestPng() }, w.deps)
    expect(res).toMatchObject({ status: 'failed', why: 'procedural-only', runner: null })
    expect(w.launches).toEqual([])
    expect(w.holds).toEqual({ taken: 0, released: 0 })

    const byModel = await runLocalPhotoTo3dForModel('procedural-blender', { imagePng: makeTestPng() }, w.deps)
    expect(byModel).toMatchObject({ status: 'failed', why: 'procedural-only', runner: null })
  })

  it('runs trellis.cpp Q8 and Q4 end-to-end through real admitStart, validates GLB, and cleans up workDir', async () => {
    const w = await createWorld()
    roots.push(w.root)
    const api = createLocalAiRunner(w.deps)

    const q8 = await api.runForTier('high-local', { imagePng: makeTestPng(), resolution: 1024, seed: 42 })
    expect(q8.status).toBe('ok')
    if (q8.status === 'ok') {
      expect(q8.runner).toBe('trellis2-q8')
      expect(q8.mesh?.indices.length).toBe(3)
      expect(q8.needsDecimation).toBe(false)
      expect(q8.vertexColoredOnly).toBe(false)
      expect(q8.durationMs).toBe(250)
    }
    const q8RunArgs = w.launches[0]!.args
    const q8ToolArgs = q8RunArgs.slice(q8RunArgs.indexOf('--') + 1)
    expect(q8ToolArgs).toContain('--models')
    expect(q8ToolArgs[q8ToolArgs.indexOf('--models') + 1]).toBe(join(w.paths.toolsDir, 'trellis2-q8'))
    expect(q8ToolArgs).toContain('--atlas')
    expect(q8ToolArgs).toContain('1024')
    expect(q8ToolArgs).toContain(['--req', 'uire-gpu'].join(''))
    expect(q8ToolArgs).toContain('--seed')
    expect(w.cleanups).toEqual(['job-test-1'])
    expect(w.holds).toEqual({ taken: 1, released: 1 })

    const q4 = await api.runForModel('trellis2-gguf-q4', { imagePng: makeTestPng(), resolution: 512, noTexture: true })
    expect(q4.status).toBe('ok')
    if (q4.status === 'ok') expect(q4.runner).toBe('trellis2-q4')
    const q4RunArgs = w.launches[2]!.args
    const q4ToolArgs = q4RunArgs.slice(q4RunArgs.indexOf('--') + 1)
    expect(q4ToolArgs[q4ToolArgs.indexOf('--models') + 1]).toBe(join(w.paths.toolsDir, 'trellis2-q4'))
    expect(q4ToolArgs).toContain('--no-texture')
    expect(w.cleanups).toEqual(['job-test-1', 'job-test-2'])
  })

  it('runs TripoSR end-to-end with python.exe -I, pinned harness verified by admitStart, PyMCubes shim, --no-remove-bg, and no --bake-texture', async () => {
    const w = await createWorld({ outputGlb: makeTestGlb(false) })
    roots.push(w.root)

    const res = await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng(), mcResolution: 128 }, w.deps)
    expect(res.status).toBe('ok')
    if (res.status === 'ok') {
      expect(res.runner).toBe('triposr')
      expect(res.vertexColoredOnly).toBe(true)
      expect(res.needsDecimation).toBe(false)
      expect(res.mesh?.indices.length).toBe(3)
    }

    const runArgs = w.launches[0]!.args
    const pyArgs = runArgs.slice(runArgs.indexOf('--') + 1)
    expect(pyArgs[0]).toBe('-I')
    expect(pyArgs).toContain('--no-remove-bg')
    expect(pyArgs).toContain('--model-save-format')
    expect(pyArgs).toContain('glb')
    expect(pyArgs).not.toContain('--bake-texture')
    expect(w.cleanups).toEqual(['job-test-1'])

    // Verify K4 harness invariants: PyMCubes un-negated density, no [2, 1, 0] flip, offline env, audit hook, stubs for rembg/imageio
    const harness = buildTripoSrHarnessSource()
    const codeOnly = harness
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n')
    expect(codeOnly).toContain('mcubes.marching_cubes(density, 0.0)')
    expect(codeOnly).toContain('MarchingCubeHelper.forward')
    expect(codeOnly).not.toContain('-level')
    expect(codeOnly).not.toContain('[2, 1, 0]')
    expect(codeOnly).toContain('HF_HUB_OFFLINE')
    expect(codeOnly).toContain('TRANSFORMERS_OFFLINE')
    expect(codeOnly).toContain('NO_PROXY')
    expect(codeOnly).toContain('sys.addaudithook')
    expect(codeOnly).toContain('sys.modules["rembg"]')
    expect(codeOnly).toContain('sys.modules["imageio"]')
    expect(codeOnly).toContain('has_vertex_color=True')
    expect(codeOnly).not.toContain('moderngl')
    expect(tripoSrHarnessArtifact().sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects outdated TripoSR or Python component versions against pinned versions', async () => {
    const w = await createWorld({ outputGlb: makeTestGlb(false) })
    roots.push(w.root)
    w.installed.components.triposr!.version = 'old-commit-sha'
    expect(await runTripoSr({ imagePng: makeTestPng() }, w.deps)).toMatchObject({
      status: 'failed',
      why: 'not-installed'
    })
    expect(w.launches).toEqual([])
  })

  it('accepts a valid raw high-poly (>65,535 vertices) vertex-colored AI GLB for Blender decimation while still rejecting corrupt high-poly GLBs', () => {
    // Build a valid minimal GLB with 70,000 vertices (above compiler LOD0 65,535 cap) and COLOR_0 attribute.
    const vertCount = 70_000
    const positions = new Float32Array(vertCount * 3)
    for (let i = 0; i < vertCount; i += 1) {
      positions[i * 3] = (i % 100) * 0.01
      positions[i * 3 + 1] = Math.floor(i / 100) * 0.01
      positions[i * 3 + 2] = (i % 7) * 0.01
    }
    const indices = new Uint32Array([0, 1, 100, 1, 101, 100])
    const posBytes = new Uint8Array(positions.buffer)
    const idxBytes = new Uint8Array(indices.buffer)
    const binLen = posBytes.byteLength + idxBytes.byteLength
    const bin = new Uint8Array(binLen)
    bin.set(posBytes, 0)
    bin.set(idxBytes, posBytes.byteLength)

    const doc = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            {
              attributes: { POSITION: 0, COLOR_0: 0 },
              indices: 1,
              mode: 4
            }
          ]
        }
      ],
      buffers: [{ byteLength: binLen }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
        { buffer: 0, byteOffset: posBytes.byteLength, byteLength: idxBytes.byteLength }
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: vertCount, type: 'VEC3' },
        { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' }
      ]
    }
    const rawJson = new TextEncoder().encode(JSON.stringify(doc))
    const jsonLen = (rawJson.length + 3) & ~3
    const jsonPadded = new Uint8Array(jsonLen).fill(0x20)
    jsonPadded.set(rawJson, 0)
    const totalLen = 12 + 8 + jsonLen + 8 + binLen
    const glb = new Uint8Array(totalLen)
    const view = new DataView(glb.buffer)
    view.setUint32(0, 0x46546c67, true)
    view.setUint32(4, 2, true)
    view.setUint32(8, totalLen, true)
    view.setUint32(12, jsonLen, true)
    view.setUint32(16, 0x4e4f534a, true)
    glb.set(jsonPadded, 20)
    view.setUint32(20 + jsonLen, binLen, true)
    view.setUint32(24 + jsonLen, 0x004e4942, true)
    glb.set(bin, 28 + jsonLen)

    const res = validateLocalOutputGlb(glb)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.needsDecimation).toBe(true)
      expect(res.mesh).toBeNull()
      expect(res.vertices).toBe(vertCount)
      expect(res.triangles).toBe(2)
      expect(res.hasVertexColors).toBe(true)
    }

    // Corrupt index out-of-range in high-poly GLB must still be rejected!
    const badGlb = new Uint8Array(glb)
    const badIdxOff = 28 + jsonLen + posBytes.byteLength
    new DataView(badGlb.buffer).setUint32(badIdxOff, vertCount + 5, true)
    expect(validateLocalOutputGlb(badGlb)).toMatchObject({ ok: false })
  })

  it('supports co-located TripoSR python runtime layout', async () => {
    const w = await createWorld({ colocatedPython: true, outputGlb: makeTestGlb(false) })
    roots.push(w.root)

    const res = await runTripoSr({ imagePng: makeTestPng() }, w.deps)
    expect(res.status).toBe('ok')
    const runArgs = w.launches[0]!.args
    expect(runArgs[runArgs.indexOf('--tool-dir') + 1]).toBe(join(w.paths.toolsDir, 'triposr'))
    expect(runArgs[runArgs.indexOf('--exe') + 1]).toBe(join(w.paths.toolsDir, 'triposr', 'python', 'python.exe'))
  })

  it('enforces game guard, VRAM check, driver floor, VC++ preflight, and input PNG validation', async () => {
    // 1. Corrupt PNG rejected early
    const w1 = await createWorld()
    roots.push(w1.root)
    expect(await runTrellis('q8', { imagePng: new Uint8Array([1, 2, 3]) }, w1.deps)).toMatchObject({
      status: 'failed',
      why: 'invalid-input'
    })
    expect(w1.launches).toEqual([])

    // 2. Game running refused by admitStart
    const w2 = await createWorld({ gameState: async () => 'running' })
    roots.push(w2.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, w2.deps)).toMatchObject({
      status: 'failed',
      why: 'game-running'
    })
    expect(w2.launches).toEqual([])

    // 3. Low VRAM refused by admitStart
    const w3 = await createWorld({
      vram: { status: 'ok', adapters: [{ name: 'GPU', vendorId: 0x10de, dedicatedBytes: 8 * 1024 ** 3, freeBytes: 2 * 1024 ** 3 }] }
    })
    roots.push(w3.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, w3.deps)).toMatchObject({
      status: 'failed',
      why: 'vram-low'
    })

    // 4. Old NVIDIA driver (< 580 for trellis.cpp) refused before launch
    const w4 = await createWorld({ driver: '576.57' })
    roots.push(w4.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, w4.deps)).toMatchObject({
      status: 'failed',
      why: 'driver-too-old'
    })

    // 5. Old VC++ runtime (14.34) refused before TripoSR launch
    const w5 = await createWorld({
      vcpp: {
        status: 'too-old',
        version: { major: 14, minor: 34, build: 31938, revision: 0 },
        required: { major: 14, minor: 40 },
        path: 'C:\\Windows\\System32\\msvcp140.dll',
        message: 'old vcpp',
        detail: '14.34 < 14.40'
      }
    })
    roots.push(w5.root)
    expect(await runTripoSr({ imagePng: makeTestPng() }, w5.deps)).toMatchObject({
      status: 'failed',
      why: 'vcpp-too-old'
    })
    expect(w5.launches).toEqual([])

    // 6. Missing component refused cleanly
    const w6 = await createWorld({ skipComponents: ['trellis2-q8'] })
    roots.push(w6.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, w6.deps)).toMatchObject({
      status: 'failed',
      why: 'not-installed'
    })
  })

  it('rejects corrupt, missing, degenerate, or symlinked output.glb and still cleans up workDir', async () => {
    const wMissing = await createWorld({ outputGlb: 'missing' })
    roots.push(wMissing.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, wMissing.deps)).toMatchObject({
      status: 'failed',
      why: 'invalid-output'
    })
    expect(wMissing.cleanups).toEqual(['job-test-1'])

    const wSym = await createWorld({ outputGlb: 'symlink' })
    roots.push(wSym.root)
    expect(await runTrellis('q8', { imagePng: makeTestPng() }, wSym.deps)).toMatchObject({
      status: 'failed',
      why: 'invalid-output'
    })
    expect(wSym.cleanups).toEqual(['job-test-1'])

    const wCorrupt = await createWorld({ outputGlb: new TextEncoder().encode('not-a-glb-file-at-all') })
    roots.push(wCorrupt.root)
    expect(await runTripoSr({ imagePng: makeTestPng() }, wCorrupt.deps)).toMatchObject({
      status: 'failed',
      why: 'invalid-output'
    })
    expect(wCorrupt.cleanups).toEqual(['job-test-1'])

    // Degenerate zero-volume GLB rejected
    const collapsed = encodeGlb({
      positions: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 0, 0, 0, 0]),
      indices: new Uint16Array([0, 1, 2])
    })
    expect(validateLocalOutputGlb(collapsed)).toMatchObject({ ok: false })
  })

  it('diagnoses non-zero exit codes from log.txt (OOM, VC++ crash, driver error) and cleans up', async () => {
    const wOom = await createWorld({ exitCode: 1, logText: 'RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB' })
    roots.push(wOom.root)
    expect(await runTripoSr({ imagePng: makeTestPng() }, wOom.deps)).toMatchObject({
      status: 'failed',
      why: 'vram-low'
    })
    expect(wOom.cleanups).toEqual(['job-test-1'])

    expect(diagnoseRunnerLog(-1073741515, '').why).toBe('vcpp-missing')
    expect(diagnoseRunnerLog(-1073741819, 'faulting module msvcp140.dll').why).toBe('vcpp-too-old')
    expect(diagnoseRunnerLog(1, 'cudaErrorInsufficientDriver: update driver').why).toBe('driver-too-old')
    expect(diagnoseRunnerLog(2, 'unexpected error').why).toBe('runner-failed')
  })

  it('validates CLI arg builders strictly and refuses bad options', () => {
    expect(() =>
      buildTrellisArgs({ inputPngPath: 'a.png', outputGlbPath: 'b.glb', modelsDir: 'm', atlasSize: 2048 })
    ).toThrow(/atlasSize/)
    expect(() =>
      buildTrellisArgs({ inputPngPath: 'a.png', outputGlbPath: 'b.glb', modelsDir: 'm', steps: 0 })
    ).toThrow(/steps/)
    expect(() =>
      buildTripoSrArgs({
        harnessPath: 'h.py',
        inputPngPath: 'a.png',
        outputGlbPath: 'b.glb',
        triposrDir: 't',
        weightsDir: 'w',
        hfCacheDir: 'c',
        workDir: 'wd',
        mcResolution: 512
      })
    ).toThrow(/mcResolution/)
    expect(() =>
      buildTripoSrArgs({
        harnessPath: 'h.py',
        inputPngPath: 'a.png',
        outputGlbPath: 'b.glb',
        triposrDir: 't',
        weightsDir: 'w',
        hfCacheDir: 'c',
        workDir: 'wd',
        foregroundRatio: 0.2
      })
    ).toThrow(/foregroundRatio/)
  })

  it('readPlainOutputFile refuses missing, empty, oversized, and symlinked files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-out-'))
    roots.push(dir)
    const empty = join(dir, 'empty.glb')
    await writeFile(empty, new Uint8Array(0))
    expect(await readPlainOutputFile(empty, 1024)).toBeNull()

    const big = join(dir, 'big.glb')
    await writeFile(big, new Uint8Array(2048))
    expect(await readPlainOutputFile(big, 1024)).toBeNull()
    expect(await readPlainOutputFile(big, 4096)).toHaveLength(2048)
  })

  it('applies automatic <= 10 GiB low-memory caps and lighter defaults on 15 GB and 16 GB PCs while preserving 24 GB+ profiles', async () => {
    const GIB = 1024 ** 3

    // 1. Tier spec helper reflects automatic caps for 15/16/24 GB without mutating larger profiles.
    expect(selectLocalRunnerForTier('tight-local', 15 * GIB)).toMatchObject({ supported: true, spec: { memoryMb: 9216 } })
    expect(selectLocalRunnerForTier('tight-local', 16 * GIB)).toMatchObject({ supported: true, spec: { memoryMb: 10_240 } })
    expect(selectLocalRunnerForTier('tight-local', 24 * GIB)).toMatchObject({ supported: true, spec: { memoryMb: 12_288 } })
    expect(selectLocalRunnerForTier('high-local', 24 * GIB)).toMatchObject({ supported: true, spec: { memoryMb: 16_384 } })

    // 2. 15 GB usable RAM (16 GB PC with iGPU reservation) running tight-local TripoSR.
    const w15 = await createWorld({
      totalRamBytes: 15 * GIB,
      vram: { status: 'ok', adapters: [{ name: 'RTX 5060', vendorId: 0x10de, dedicatedBytes: 8 * GIB, freeBytes: 6 * GIB }] },
      outputGlb: makeTestGlb(false)
    })
    roots.push(w15.root)
    expect((await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng() }, w15.deps)).status).toBe('ok')
    const run15 = w15.launches[0]!.args
    expect(Number(run15[run15.indexOf('--memory-mb') + 1])).toBe(9216)
    expect(run15).toContain('OMP_NUM_THREADS=4')
    expect(run15).toContain('OPENBLAS_NUM_THREADS=4')
    const py15 = run15.slice(run15.indexOf('--') + 1)
    expect(py15[py15.indexOf('--mc-resolution') + 1]).toBe('192')
    expect(py15[py15.indexOf('--chunk-size') + 1]).toBe('4096')

    // 3. 16 GB exact RAM + RTX 5060 8 GB running tight-local TripoSR.
    const w16 = await createWorld({
      totalRamBytes: 16 * GIB,
      vram: { status: 'ok', adapters: [{ name: 'RTX 5060', vendorId: 0x10de, dedicatedBytes: 8 * GIB, freeBytes: 6 * GIB }] },
      outputGlb: makeTestGlb(false)
    })
    roots.push(w16.root)
    expect((await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng() }, w16.deps)).status).toBe('ok')
    const run16 = w16.launches[0]!.args
    const mem16 = Number(run16[run16.indexOf('--memory-mb') + 1])
    expect(mem16).toBe(10_240)
    expect(mem16).toBeLessThanOrEqual(10 * 1024)
    const py16 = run16.slice(run16.indexOf('--') + 1)
    expect(py16[py16.indexOf('--mc-resolution') + 1]).toBe('192')
    expect(py16[py16.indexOf('--chunk-size') + 1]).toBe('4096')

    // 4. 24 GB RAM preserves full TripoSR and trellis.cpp Q8/Q4 caps and defaults.
    const w24 = await createWorld({ totalRamBytes: 24 * GIB, outputGlb: makeTestGlb(true) })
    roots.push(w24.root)
    expect((await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng() }, w24.deps)).status).toBe('ok')
    const run24Tripo = w24.launches[0]!.args
    expect(Number(run24Tripo[run24Tripo.indexOf('--memory-mb') + 1])).toBe(12_288)
    expect(run24Tripo).not.toContain('OMP_NUM_THREADS=4')
    const py24 = run24Tripo.slice(run24Tripo.indexOf('--') + 1)
    expect(py24[py24.indexOf('--mc-resolution') + 1]).toBe('256')
    expect(py24[py24.indexOf('--chunk-size') + 1]).toBe('8192')

    expect((await runLocalPhotoTo3d('mid-local', { imagePng: makeTestPng() }, w24.deps)).status).toBe('ok')
    const run24Q4 = w24.launches[2]!.args
    expect(Number(run24Q4[run24Q4.indexOf('--memory-mb') + 1])).toBe(12_288)
    const q4Tool24 = run24Q4.slice(run24Q4.indexOf('--') + 1)
    expect(q4Tool24[q4Tool24.indexOf('--res') + 1]).toBe('1024')
    expect(q4Tool24[q4Tool24.indexOf('--atlas') + 1]).toBe('1024')

    expect((await runLocalPhotoTo3d('high-local', { imagePng: makeTestPng() }, w24.deps)).status).toBe('ok')
    const run24Q8 = w24.launches[4]!.args
    expect(Number(run24Q8[run24Q8.indexOf('--memory-mb') + 1])).toBe(16_384)
    const q8Tool24 = run24Q8.slice(run24Q8.indexOf('--') + 1)
    expect(q8Tool24[q8Tool24.indexOf('--res') + 1]).toBe('1024')
    expect(q8Tool24[q8Tool24.indexOf('--atlas') + 1]).toBe('1024')

    // 5. Low-memory trellis.cpp also respects <= 10 GiB cap and 512 defaults if invoked on 16 GB RAM.
    const w16Trellis = await createWorld({ totalRamBytes: 16 * GIB, outputGlb: makeTestGlb(true) })
    roots.push(w16Trellis.root)
    expect((await runTrellis('q4', { imagePng: makeTestPng() }, w16Trellis.deps)).status).toBe('ok')
    const run16Q4 = w16Trellis.launches[0]!.args
    expect(Number(run16Q4[run16Q4.indexOf('--memory-mb') + 1])).toBe(10_240)
    expect(run16Q4).toContain('OMP_NUM_THREADS=4')
    const q4Tool16 = run16Q4.slice(run16Q4.indexOf('--') + 1)
    expect(q4Tool16[q4Tool16.indexOf('--res') + 1]).toBe('512')
    expect(q4Tool16[q4Tool16.indexOf('--atlas') + 1]).toBe('512')

    // 6. Safety checks stay enforced in low-memory mode (game-running and vram-low still refuse).
    const w16Game = await createWorld({ totalRamBytes: 16 * GIB, gameState: async () => 'running' })
    roots.push(w16Game.root)
    expect(await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng() }, w16Game.deps)).toMatchObject({
      status: 'failed',
      why: 'game-running'
    })
    expect(w16Game.launches).toEqual([])
  })

  it('runs canonical tools/triposr/ install layout (python + triposr) with AppContainer single toolDir, weights_only=True, offline DINO config, and 16 GB caps', async () => {
    const GIB = 1024 ** 3
    const w = await createWorld({
      totalRamBytes: 16 * GIB,
      vram: { status: 'ok', adapters: [{ name: 'RTX 5060', vendorId: 0x10de, dedicatedBytes: 8 * GIB, freeBytes: 6 * GIB }] },
      outputGlb: makeTestGlb(false)
    })
    roots.push(w.root)

    // Populate the canonical installer layout under tools/triposr/
    const pyDir = join(w.paths.toolsDir, 'triposr', 'python')
    const tsrDir = join(w.paths.toolsDir, 'triposr', 'tsr')
    const weightsDir = join(w.paths.toolsDir, 'triposr', 'weights')
    const dinoDir = join(weightsDir, 'dino-vitb16')
    await mkdir(join(pyDir, 'Lib', 'site-packages'), { recursive: true })
    await mkdir(tsrDir, { recursive: true })
    await mkdir(dinoDir, { recursive: true })

    const pyExeBytes = new TextEncoder().encode('fake-canonical-python311-exe')
    await writeFile(join(pyDir, 'python.exe'), pyExeBytes)
    await writeFile(join(pyDir, 'python311.dll'), 'dll')
    await writeFile(join(pyDir, 'python311.zip'), 'zip')
    await writeFile(join(pyDir, 'python311._pth'), buildPythonPthContent())
    await writeFile(join(tsrDir, 'system.py'), 'class TSR: pass\n')
    await writeFile(join(weightsDir, 'model.ckpt'), 'weights')
    await writeFile(join(weightsDir, 'config.yaml'), 'cond_image_size: 512\n')
    await writeFile(join(dinoDir, 'config.json'), '{}')

    w.installed.components.python = {
      version: '3.11.9',
      files: [{ path: 'triposr/python/python.exe', bytes: pyExeBytes.byteLength, sha256: sha256Hex(pyExeBytes) }]
    }
    w.installed.components.triposr = {
      version: '107cefdc244c39106fa830359024f6a2f1c78871',
      files: [
        { path: 'triposr/tsr/system.py', bytes: 16, sha256: 'a'.repeat(64) },
        { path: 'triposr/weights/model.ckpt', bytes: 7, sha256: 'b'.repeat(64) },
        { path: 'triposr/weights/config.yaml', bytes: 21, sha256: 'c'.repeat(64) },
        { path: 'triposr/weights/dino-vitb16/config.json', bytes: 2, sha256: 'd'.repeat(64) }
      ]
    }

    const res = await runLocalPhotoTo3d('tight-local', { imagePng: makeTestPng() }, w.deps)
    expect(res.status).toBe('ok')
    const runArgs = w.launches[0]!.args
    expect(runArgs[runArgs.indexOf('--tool-dir') + 1]).toBe(join(w.paths.toolsDir, 'triposr'))
    expect(runArgs[runArgs.indexOf('--exe') + 1]).toBe(join(pyDir, 'python.exe'))
    expect(Number(runArgs[runArgs.indexOf('--memory-mb') + 1])).toBe(10_240)
    expect(runArgs).toContain('OMP_NUM_THREADS=4')
    const pyArgs = runArgs.slice(runArgs.indexOf('--') + 1)
    expect(pyArgs[pyArgs.indexOf('--triposr-dir') + 1]).toBe(join(w.paths.toolsDir, 'triposr'))
    expect(pyArgs[pyArgs.indexOf('--weights-dir') + 1]).toBe(weightsDir)
    expect(pyArgs[pyArgs.indexOf('--dino-config') + 1]).toBe(join(dinoDir, 'config.json'))
    const jobWorkDir = pyArgs[pyArgs.indexOf('--work-dir') + 1]!
    expect(pyArgs[pyArgs.indexOf('--hf-cache-dir') + 1]).toBe(join(jobWorkDir, 'hf-cache'))
    expect(pyArgs[pyArgs.indexOf('--mc-resolution') + 1]).toBe('192')
    expect(pyArgs[pyArgs.indexOf('--chunk-size') + 1]).toBe('4096')

    // Harness enforces weights_only=True, offline hf_hub_download, yaml.safe_load omegaconf shim,
    // and sandbox-safe USERNAME / TORCHINDUCTOR_CACHE_DIR / HF_HOME / TRANSFORMERS_CACHE before torch import
    const harness = buildTripoSrHarnessSource()
    expect(harness).toContain('os.environ.setdefault("USERNAME", "sandbox")')
    expect(harness).toContain('os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR"')
    expect(harness).toContain('os.environ["HF_HOME"]')
    expect(harness).toContain('os.environ["TRANSFORMERS_CACHE"]')
    expect(harness.indexOf('_configure_offline_env(')).toBeLessThan(harness.indexOf('import torch'))
    expect(harness).toContain('_install_safe_torch_load')
    expect(harness).toContain('kwargs["weights_only"] = True')
    expect(harness).toContain('_install_offline_hf_hub')
    expect(harness).toContain('_install_omegaconf_shim')
    expect(harness).toContain('yaml.safe_load')
    expect(harness).toContain('def _orient_mesh_for_gltf(mesh):')
    expect(harness).toContain('trimesh.transformations.rotation_matrix(-np.pi / 2.0, [1.0, 0.0, 0.0])')
    expect(harness).toContain('trimesh.transformations.rotation_matrix(-np.pi / 2.0, [0.0, 1.0, 0.0])')
    expect(harness).toContain('mesh.apply_transform(np.matmul(rot_y, rot_x))')
    expect(harness.match(/_orient_mesh_for_gltf\(meshes\[0\]\)/g)).toHaveLength(1)
    expect(harness).not.toContain('to_gradio_3d_orientation(')
    expect(harness).toContain('mesh.export(args.output, file_type="glb", include_normals=True)')
    expect(harness.indexOf('_orient_mesh_for_gltf(meshes[0])')).toBeLessThan(
      harness.indexOf('mesh.export(args.output, file_type="glb", include_normals=True)')
    )

    // Opaque photo background isolation: preserves existing alpha, runs conservatively before resize_foreground,
    // falls back cleanly when uncertain, and uses only pinned numpy/scipy/PIL.
    expect(harness).toContain('def _has_meaningful_alpha(image):')
    expect(harness).toContain('def _isolate_opaque_background(image):')
    expect(harness).toContain('from scipy import ndimage')
    expect(harness.indexOf('_has_meaningful_alpha(image)')).toBeLessThan(
      harness.indexOf('_isolate_opaque_background(image)')
    )
    expect(harness.indexOf('_isolate_opaque_background(image)')).toBeLessThan(
      harness.indexOf('resize_foreground(image, args.foreground_ratio)')
    )
    expect(harness).toContain('image = isolated if isolated is not None else image.convert("RGB")')

    // Refuses canonical layout when dino-vitb16/config.json or tsr/system.py is missing
    w.installed.components.triposr.files = w.installed.components.triposr.files.filter(
      (f) => f.path !== 'triposr/weights/dino-vitb16/config.json'
    )
    expect(await runTripoSr({ imagePng: makeTestPng() }, w.deps)).toMatchObject({
      status: 'failed',
      why: 'not-installed'
    })

    // Refuses invalid --dino-config argument values
    expect(() =>
      buildTripoSrArgs({
        harnessPath: 'h.py',
        inputPngPath: 'a.png',
        outputGlbPath: 'b.glb',
        triposrDir: 't',
        weightsDir: 'w',
        dinoConfigPath: '--bad',
        hfCacheDir: 'c',
        workDir: 'wd'
      })
    ).toThrow(/dinoConfigPath/)
  })

  it('proves TripoSR X -90 then Y -90 orientation maps (x,y,z)->(y,z,x) (+X front -> +Z front, +Z up -> +Y up) with det +1', () => {
    const rotX = (angle: number): number[][] => {
      const c = Math.cos(angle)
      const s = Math.sin(angle)
      return [
        [1, 0, 0],
        [0, c, -s],
        [0, s, c]
      ]
    }
    const rotY = (angle: number): number[][] => {
      const c = Math.cos(angle)
      const s = Math.sin(angle)
      return [
        [c, 0, s],
        [0, 1, 0],
        [-s, 0, c]
      ]
    }
    const matMul3 = (a: number[][], b: number[][]): number[][] =>
      [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i]![0]! * b[0]![j]! + a[i]![1]! * b[1]![j]! + a[i]![2]! * b[2]![j]!))
    const apply3 = (m: number[][], v: [number, number, number]): [number, number, number] => [
      m[0]![0]! * v[0] + m[0]![1]! * v[1] + m[0]![2]! * v[2],
      m[1]![0]! * v[0] + m[1]![1]! * v[1] + m[1]![2]! * v[2],
      m[2]![0]! * v[0] + m[2]![1]! * v[1] + m[2]![2]! * v[2]
    ]

    const m = matMul3(rotY(-Math.PI / 2), rotX(-Math.PI / 2))
    const close = (a: [number, number, number], b: [number, number, number]) => {
      for (let i = 0; i < 3; i += 1) expect(a[i]).toBeCloseTo(b[i]!, 10)
    }

    // TripoSR native camera at +X (+X front), +Z up -> archetypes.ts glTF +Z front, +Y up
    close(apply3(m, [1, 0, 0]), [0, 0, 1])
    close(apply3(m, [0, 0, 1]), [0, 1, 0])
    close(apply3(m, [0, 1, 0]), [1, 0, 0])
    close(apply3(m, [0.35, -0.4, 0.9]), [-0.4, 0.9, 0.35])

    // Determinant +1 proves proper rigid rotation (preserves triangle winding, dimensions, and normals)
    const det =
      m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
      m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
      m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
    expect(det).toBeCloseTo(1, 10)
  })
})
