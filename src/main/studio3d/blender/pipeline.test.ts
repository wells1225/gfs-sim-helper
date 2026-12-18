// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { manifestComponent } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import { encodeGlb } from '../package/glb.ts'
import { buildCubeGeometry, buildGoldenCubeTexture } from '../package/k1-cube.ts'
import { encodePng } from '../package/png.ts'
import type { JobManager, JobOutcome, JobRequest } from '../run/jobs.ts'
import { BLENDER_ARCHETYPES } from './archetypes.ts'
import { HARNESS_ENTRY, HARNESS_FILES } from './harness.generated.ts'
import {
  BLENDER_OFFLINE_ENV,
  JOB_CONFIG_FILE,
  prepareBlenderJob,
  resolvePinnedBlender,
  runBlenderPipeline,
  USER_SCRIPT_FILE
} from './pipeline.ts'
import { OUTPUT_FILES } from './validate-output.ts'

function fakeJobManager(onStart: (req: JobRequest) => Promise<JobOutcome>): {
  jobs: JobManager
  cleanedUp: string[]
  lastRequest: () => JobRequest | null
} {
  let captured: JobRequest | null = null
  const cleanedUp: string[] = []
  const jobs: JobManager = {
    async start(req) {
      captured = req
      return await onStart(req)
    },
    cancel() {
      return false
    },
    running() {
      return false
    },
    async cleanup(jobId) {
      cleanedUp.push(jobId)
      return true
    }
  }
  return { jobs, cleanedUp, lastRequest: () => captured }
}

const FAKE_BLENDER_EXE = {
  path: 'C:\\tools\\blender\\blender-5.2.5-windows-x64\\blender.exe',
  bytes: 123456,
  sha256: 'a'.repeat(64)
}

describe('Blender pipeline orchestrator', () => {
  let workDir: string

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'sims-helper-blender-pipe-'))
  })

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true })
  })

  it('resolvePinnedBlender resolves blender.exe from manifest + installed state', () => {
    const blenderComp = manifestComponent('blender')!
    const state: InstalledState = {
      format: 1,
      components: {
        blender: {
          version: blenderComp.version,
          files: [
            { path: blenderComp.launcher!, bytes: 42_000_000, sha256: 'b'.repeat(64) }
          ]
        }
      }
    }
    const resolved = resolvePinnedBlender('/app/tools', state)
    expect(resolved).not.toBeNull()
    expect(resolved!.toolDir).toBe(join('/app/tools', 'blender'))
    expect(resolved!.exe.path).toBe(join('/app/tools', 'blender', 'blender-5.2.5-windows-x64', 'blender.exe'))
    expect(resolved!.exe.bytes).toBe(42_000_000)

    // Outdated version returns null (fail closed).
    expect(
      resolvePinnedBlender('/app/tools', {
        format: 1,
        components: { blender: { version: '4.0.0', files: state.components.blender!.files } }
      })
    ).toBeNull()
  })

  it('prepareBlenderJob pins all harness scripts + required guardModule and rejects bad or missing inputs', () => {
    const guardSource = 'def install(input_dir, work_dir):\n    pass\n'
    const guardPin = {
      name: 'guard.py',
      source: guardSource,
      bytes: Buffer.byteLength(guardSource, 'utf8'),
      sha256: createHash('sha256').update(guardSource, 'utf8').digest('hex')
    }
    const prepared = prepareBlenderJob(
      {
        archetype: 'dining-chair',
        input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin },
        textureSize: 1024
      },
      BLENDER_ARCHETYPES['dining-chair']
    )

    expect(prepared.config.inputKind).toBe('bpy-script')
    expect(prepared.config.inputFile).toBe(USER_SCRIPT_FILE)
    expect(prepared.config.guardModule).toBe('guard.py')
    expect(prepared.config.lodCaps.lod0).toBe(10_000)
    expect(prepared.config.lodCaps.lod1).toBe(2_500)
    expect(prepared.config.lodCaps.lod2).toBe(800)

    const harnessNames = prepared.harness.map((h) => h.name)
    for (const file of HARNESS_FILES) {
      expect(harnessNames).toContain(file.name)
    }
    expect(harnessNames).toContain('guard.py')
    expect(prepared.inputs.some((i) => i.name === JOB_CONFIG_FILE)).toBe(true)

    // Fails closed when bpy-script omits guardModule (runtime guard against untyped callers).
    expect(() =>
      prepareBlenderJob(
        {
          archetype: 'tabletop-decor',
          input: { kind: 'bpy-script', script: 'import bpy\n' } as unknown as Parameters<typeof prepareBlenderJob>[0]['input']
        },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/guardModule/i)

    // Rejects unsupported mesh extension and reserved filename collision.
    expect(() =>
      prepareBlenderJob(
        { archetype: 'tabletop-decor', input: { kind: 'mesh', fileName: 'bad.exe', bytes: new Uint8Array([1]) } },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/Unsupported mesh/)
    expect(() =>
      prepareBlenderJob(
        { archetype: 'tabletop-decor', input: { kind: 'mesh', fileName: 'harness.py', bytes: new Uint8Array([1]) } },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/Invalid mesh/)

    // Rejects .py or executable files in extraFiles (prevents shadowing stdlib before guard loads).
    expect(() =>
      prepareBlenderJob(
        {
          archetype: 'tabletop-decor',
          input: {
            kind: 'bpy-script',
            script: 'import bpy\n',
            guardModule: guardPin,
            extraFiles: [{ name: 'fnmatch.py', data: 'x = 1\n' }]
          }
        },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/extra input file/i)

    // Rejects out-of-range memoryMb and timeSec.
    expect(() =>
      prepareBlenderJob(
        { archetype: 'tabletop-decor', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin }, memoryMb: 16 },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/memoryMb/)
    expect(() =>
      prepareBlenderJob(
        { archetype: 'tabletop-decor', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin }, timeSec: 99999 },
        BLENDER_ARCHETYPES['tabletop-decor']
      )
    ).toThrow(/timeSec/)
  })

  it('BLENDER_OFFLINE_ENV uses only names allowed by sandbox-run.exe (never PYTHONDONTWRITEBYTECODE or PYTHONNOUSERSITE)', () => {
    const allowedBySandbox = new Set([
      'CUDA_VISIBLE_DEVICES',
      'DO_NOT_TRACK',
      'HF_DATASETS_OFFLINE',
      'HF_HUB_DISABLE_TELEMETRY',
      'HF_HUB_OFFLINE',
      'MKL_NUM_THREADS',
      'NUMEXPR_NUM_THREADS',
      'OMP_NUM_THREADS',
      'OPENBLAS_NUM_THREADS',
      'PYTHONHASHSEED',
      'PYTHONIOENCODING',
      'PYTHONUNBUFFERED',
      'PYTHONUTF8',
      'TRANSFORMERS_OFFLINE'
    ])
    for (const [key, value] of Object.entries(BLENDER_OFFLINE_ENV)) {
      expect(allowedBySandbox.has(key), `env var ${key} is refused by sandbox-run.exe`).toBe(true)
      expect(value).toMatch(/^[A-Za-z0-9_.,:=-]{0,128}$/)
    }
  })

  it('runs Blender inside AppContainer, validates outputs, and always cleans up workDir', async () => {
    const cube = buildCubeGeometry(0.4)
    const glb = encodeGlb(cube)
    const png = encodePng(buildGoldenCubeTexture(64))

    const fake = fakeJobManager(async (req) => {
      expect(req.kind).toBe('blender')
      expect(req.profile).toBe('appcontainer')
      expect(req.vramBytesNeeded).toBeNull()
      expect(req.env).toEqual(BLENDER_OFFLINE_ENV)
      const cli = req.args({ inputDir: 'C:\\outbox\\job-1', workDir })
      expect(cli).toContain('--background')
      expect(cli).toContain('--factory-startup')
      expect(cli).toContain('--disable-autoexec')
      expect(cli).toContain(join('C:\\outbox\\job-1', HARNESS_ENTRY))
      expect(cli).toContain(join('C:\\outbox\\job-1', JOB_CONFIG_FILE))
      expect(cli.at(-1)).toBe(workDir)

      await writeFile(join(workDir, OUTPUT_FILES.lod0), glb)
      await writeFile(join(workDir, OUTPUT_FILES.lod1), glb)
      await writeFile(join(workDir, OUTPUT_FILES.lod2), glb)
      await writeFile(join(workDir, OUTPUT_FILES.diffuse), png)
      await writeFile(
        join(workDir, OUTPUT_FILES.result),
        JSON.stringify({
          status: 'ok',
          archetype: 'tabletop-decor',
          bounds: { min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] },
          fit: {
            scaleApplied: 1,
            translationApplied: [0, 0, 0],
            measuredContactHeight: null,
            targetContactHeight: null,
            correctionRatio: null
          },
          texture: { file: 'diffuse.png', width: 64, height: 64, baked: true }
        })
      )
      return { status: 'done', jobId: 'job-1', exitCode: 0, workDir }
    })

    const res = await runBlenderPipeline(
      {
        archetype: 'tabletop-decor',
        input: { kind: 'mesh', fileName: 'raw.glb', bytes: glb, normalizeScale: true }
      },
      { jobs: fake.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )

    expect(res.status).toBe('ok')
    expect(fake.cleanedUp).toEqual(['job-1'])
  })

  it('fails closed on non-zero exit code even if files look valid, and still cleans up', async () => {
    const cube = buildCubeGeometry(0.4)
    const glb = encodeGlb(cube)
    const png = encodePng(buildGoldenCubeTexture(64))

    const fake = fakeJobManager(async () => {
      await writeFile(join(workDir, OUTPUT_FILES.lod0), glb)
      await writeFile(join(workDir, OUTPUT_FILES.lod1), glb)
      await writeFile(join(workDir, OUTPUT_FILES.lod2), glb)
      await writeFile(join(workDir, OUTPUT_FILES.diffuse), png)
      await writeFile(
        join(workDir, OUTPUT_FILES.result),
        JSON.stringify({
          status: 'ok',
          fit: { scaleApplied: 1, translationApplied: [0, 0, 0] }
        })
      )
      return { status: 'done', jobId: 'job-nonzero', exitCode: 1, workDir }
    })

    const res = await runBlenderPipeline(
      { archetype: 'tabletop-decor', input: { kind: 'mesh', fileName: 'raw.glb', bytes: glb } },
      { jobs: fake.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )

    expect(res.status).toBe('failed')
    if (res.status === 'failed') {
      expect(res.why).toBe('invalid-output')
    }
    expect(fake.cleanedUp).toEqual(['job-nonzero'])
  })

  it('surfaces does-not-fit cleanly and cleans up workDir', async () => {
    const fake = fakeJobManager(async () => {
      await writeFile(
        join(workDir, OUTPUT_FILES.result),
        JSON.stringify({
          status: 'does-not-fit',
          reason: 'keep-out-intrusion',
          detail: 'Mesh intrudes into sitting-volume'
        })
      )
      return { status: 'done', jobId: 'job-nofit', exitCode: 0, workDir }
    })

    const guardSource = 'def install(input_dir, work_dir):\n    pass\n'
    const guardPin = {
      name: 'guard.py',
      source: guardSource,
      bytes: Buffer.byteLength(guardSource, 'utf8'),
      sha256: createHash('sha256').update(guardSource, 'utf8').digest('hex')
    }
    const res = await runBlenderPipeline(
      { archetype: 'dining-chair', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin } },
      { jobs: fake.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )

    expect(res.status).toBe('does-not-fit')
    if (res.status === 'does-not-fit') {
      expect(res.reason).toBe('keep-out-intrusion')
      expect(res.message).toBe(BLENDER_ARCHETYPES['dining-chair'].doesNotFitMessage)
    }
    expect(fake.cleanedUp).toEqual(['job-nofit'])
  })

  it('maps sandbox, cancellation, and timeout failures to Studio3dCreateFailure codes', async () => {
    const guardSource = 'def install(input_dir, work_dir):\n    pass\n'
    const guardPin = {
      name: 'guard.py',
      source: guardSource,
      bytes: Buffer.byteLength(guardSource, 'utf8'),
      sha256: createHash('sha256').update(guardSource, 'utf8').digest('hex')
    }
    const sandboxRefused = fakeJobManager(async () => ({
      status: 'failed',
      why: 'sandbox-refused',
      jobId: 'job-sbx',
      detail: 'AppContainer unavailable',
      message: "The 3D tools couldn't start on this PC. Nothing was changed."
    }))
    const r1 = await runBlenderPipeline(
      { archetype: 'lamp', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin } },
      { jobs: sandboxRefused.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )
    expect(r1.status).toBe('failed')
    if (r1.status === 'failed') expect(r1.why).toBe('sandbox-unavailable')

    const cancelled = fakeJobManager(async () => ({
      status: 'stopped',
      why: 'cancelled',
      jobId: 'job-cancel',
      message: 'Stopped. Nothing was changed.'
    }))
    const r2 = await runBlenderPipeline(
      { archetype: 'lamp', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin } },
      { jobs: cancelled.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )
    expect(r2.status).toBe('failed')
    if (r2.status === 'failed') expect(r2.why).toBe('cancelled')

    const timeout = fakeJobManager(async () => ({
      status: 'failed',
      why: 'timeout',
      jobId: 'job-time',
      detail: 'appcontainer+job',
      message: 'The 3D job took too long, so it was stopped. Nothing was changed.'
    }))
    const r3 = await runBlenderPipeline(
      { archetype: 'lamp', input: { kind: 'bpy-script', script: 'import bpy\n', guardModule: guardPin } },
      { jobs: timeout.jobs, blenderToolDir: 'C:\\tools\\blender', blenderExe: FAKE_BLENDER_EXE }
    )
    expect(r3.status).toBe('failed')
    if (r3.status === 'failed') expect(r3.why).toBe('error')
  })
})
