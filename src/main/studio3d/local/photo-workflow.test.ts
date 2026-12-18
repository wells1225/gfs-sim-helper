// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Progress, Studio3dProject } from '../../../shared/model.ts'
import { manifestComponent } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import type { BlenderPipelineResult, ValidatedBlenderLod, ValidatedBlenderOutput } from '../blender/types.ts'
import type { DonorProfile } from '../package/types.ts'
import {
  createPhotoRuns,
  handlePhotoCreate,
  isPhotoArchetype,
  LOCAL_FAILURE_TO_CREATE,
  PHOTO_MESH_FILE,
  PHOTO_MESSAGES,
  photoEligibility,
  type PhotoCreateItem,
  type PhotoWorkflowDeps
} from './photo-workflow.ts'
import { LOCAL_AI_MESSAGES, type LocalAiFailureCode, type LocalAiOutcome } from './types.ts'

const component = (version: string) => ({ version, installedAt: '2026-11-29T00:00:00.000Z', files: [] })

/** Each component at its manifest version, unless `versions` says otherwise. */
function installed(ids: string[], versions: Record<string, string> = {}): InstalledState {
  return {
    format: 1,
    components: Object.fromEntries(ids.map((id) => [id, component(versions[id] ?? manifestComponent(id as never)?.version ?? '1')]))
  } as unknown as InstalledState
}

const ALL_Q8 = installed(['blender', 'trellis-cpp', 'trellis2-q8'])

function lod(level: 0 | 1 | 2, triangles: number): ValidatedBlenderLod {
  return {
    lod: level,
    mesh: { lod: level, positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint16Array([0, 1, 2]) },
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    vertices: 3,
    triangles,
    glbBytes: new Uint8Array([1])
  }
}

const OUTPUT: ValidatedBlenderOutput = {
  lods: [lod(0, 900), lod(1, 400), lod(2, 100)],
  diffuse: { width: 1, height: 2, rgba: new Uint8Array([200, 100, 50, 255, 0, 0, 0, 0]) },
  diffusePng: new Uint8Array([137, 80]),
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  fit: { scaleApplied: 1, translationApplied: [0, 0, 0], measuredContactHeight: null, targetContactHeight: null, correctionRatio: null },
  bakedTexture: true
}

const SHAPE_OK: LocalAiOutcome = {
  status: 'ok',
  runner: 'trellis2-q8',
  jobId: 'j1',
  glbBytes: new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
  mesh: null,
  needsDecimation: true,
  vertices: 50_000,
  triangles: 100_000,
  hasVertexColors: false,
  vertexColoredOnly: false,
  durationMs: 1000
}

const DONOR = { id: 'donor', isPlaceholder: false, envelope: { min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] } } as unknown as DonorProfile

const PROJECT = { id: 's3-20261129-120000-abcd', title: 'Vase' } as Studio3dProject

const ITEM: PhotoCreateItem = { jobId: 's3p-1', projectId: null, archetype: 'tabletop-decor', title: 'Vase', imagePng: new Uint8Array([137, 80, 78, 71]) }

function makeDeps(overrides: Partial<PhotoWorkflowDeps> = {}) {
  const events: Progress[] = []
  const deps: PhotoWorkflowDeps = {
    tier: async () => 'high-local',
    readInstalled: async () => ALL_Q8,
    resolveBlender: (state) => (state.components.blender ? { toolDir: 'tools/blender', exe: { path: 'tools/blender/blender.exe', bytes: 1, sha256: 'b'.repeat(64) } } : null),
    gameState: async () => 'not-running',
    runLocal: vi.fn(async () => SHAPE_OK),
    runBlender: vi.fn(async (): Promise<BlenderPipelineResult> => ({ status: 'ok', jobId: 'j2', output: OUTPUT })),
    compile: vi.fn(() => ({ ok: true as const, bytes: new Uint8Array([9]), sha256: 'c'.repeat(64) })),
    donorFor: () => DONOR,
    save: vi.fn(async () => PROJECT),
    emit: (p) => events.push(p),
    cancelJob: vi.fn(() => true),
    ...overrides
  }
  return { deps, events }
}

describe('photoEligibility', () => {
  it('is ok when the tier runner and Blender are installed and the game is closed', async () => {
    expect(await photoEligibility(makeDeps().deps)).toEqual({ kind: 'ok' })
  })

  it('is not-ready with no PC check yet or a procedural-only PC', async () => {
    expect(await photoEligibility(makeDeps({ tier: async () => null }).deps)).toEqual({ kind: 'not-ready' })
    expect(await photoEligibility(makeDeps({ tier: async () => 'procedural-only' }).deps)).toEqual({ kind: 'not-ready' })
    expect(await photoEligibility(makeDeps({ readInstalled: async () => Promise.reject(new Error('x')) }).deps)).toEqual({ kind: 'not-ready' })
  })

  it('names every missing part, Blender included, before it asks about the game', async () => {
    const gameState = vi.fn(async () => 'running' as const)
    const { deps } = makeDeps({ readInstalled: async () => installed(['trellis-cpp']), gameState })
    expect(await photoEligibility(deps)).toEqual({ kind: 'needs-addon', components: ['blender', 'trellis2-q8'] })
    expect(gameState).not.toHaveBeenCalled()
  })

  it('needs Blender even when the photo model is installed', async () => {
    const { deps } = makeDeps({ readInstalled: async () => installed(['trellis-cpp', 'trellis2-q8']) })
    expect(await photoEligibility(deps)).toEqual({ kind: 'needs-addon', components: ['blender'] })
  })

  it('counts an out-of-date photo model as missing, so the mode stays off until it is updated', async () => {
    const { deps } = makeDeps({ readInstalled: async () => installed(['blender', 'trellis-cpp', 'trellis2-q8'], { 'trellis-cpp': 'v0.0.1' }) })
    expect(await photoEligibility(deps)).toEqual({ kind: 'needs-addon', components: ['trellis-cpp'] })
  })

  it('answers game-running while the game is open, and when it cannot tell', async () => {
    expect(await photoEligibility(makeDeps({ gameState: async () => 'running' }).deps)).toEqual({ kind: 'game-running' })
    expect(await photoEligibility(makeDeps({ gameState: async () => 'unknown' }).deps)).toEqual({ kind: 'game-running' })
    expect(await photoEligibility(makeDeps({ gameState: async () => Promise.reject(new Error('x')) }).deps)).toEqual({ kind: 'game-running' })
  })

  it('requires blender, python, and triposr at pinned versions for tight-local', async () => {
    const tightOk = makeDeps({
      tier: async () => 'tight-local',
      readInstalled: async () => installed(['blender', 'python', 'triposr'])
    }).deps
    expect(await photoEligibility(tightOk)).toEqual({ kind: 'ok' })

    const missingPython = makeDeps({
      tier: async () => 'tight-local',
      readInstalled: async () => installed(['blender', 'triposr'])
    }).deps
    expect(await photoEligibility(missingPython)).toEqual({ kind: 'needs-addon', components: ['python'] })

    const missingTriposr = makeDeps({
      tier: async () => 'tight-local',
      readInstalled: async () => installed(['blender', 'python'])
    }).deps
    expect(await photoEligibility(missingTriposr)).toEqual({ kind: 'needs-addon', components: ['triposr'] })

    const missingBoth = makeDeps({
      tier: async () => 'tight-local',
      readInstalled: async () => installed(['blender'])
    }).deps
    expect(await photoEligibility(missingBoth)).toEqual({ kind: 'needs-addon', components: ['python', 'triposr'] })
  })
})

describe('handlePhotoCreate', () => {
  it('runs shape, clean-up and package in order, and saves what they made', async () => {
    const { deps, events } = makeDeps()
    const result = await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))
    expect(result).toEqual({ status: 'ready', project: PROJECT })
    expect(deps.runLocal).toHaveBeenCalledWith('high-local', { imagePng: ITEM.imagePng })
    expect(deps.runBlender).toHaveBeenCalledWith(
      { archetype: 'tabletop-decor', archetypeOverrides: { envelope: DONOR.envelope }, input: { kind: 'mesh', fileName: PHOTO_MESH_FILE, bytes: SHAPE_OK.status === 'ok' ? SHAPE_OK.glbBytes : null, normalizeScale: true }, bakeDiffuse: true },
      expect.objectContaining({ toolDir: 'tools/blender' })
    )
    const compileInput = vi.mocked(deps.compile).mock.calls[0]![0]
    expect(compileInput.projectId).toBe(PROJECT.id)
    expect(compileInput.title).toBe('Vase')
    expect(compileInput.donor).toBe(DONOR)
    expect(compileInput.lods.map((l) => l.lod)).toEqual([0, 1, 2])
    expect(compileInput.swatches[0]!.diffuse).toBe(OUTPUT.diffuse)
    // Transparent pixels do not pull the swatch chip toward black.
    expect(compileInput.swatches[0]!.colorArgb).toBe(0xffc86432)
    // Blender fits into the measured donor's own envelope, so the compile check of the same envelope agrees.
    expect(vi.mocked(deps.runBlender).mock.calls[0]![0].archetypeOverrides).toEqual({ envelope: DONOR.envelope })
    const built = vi.mocked(deps.save).mock.calls[0]![0]
    expect(built).toMatchObject({ packageSha256: 'c'.repeat(64), installNote: null, triangles: 900, colorArgb: 0xffc86432 })
    expect(events.map((e) => [e.task, e.stage, e.done, e.total])).toEqual([
      ['studio3d-job', 'building', 0, 3],
      ['studio3d-job', 'building', 1, 3],
      ['studio3d-job', 'packing', 2, 3],
      ['studio3d-job', 'packing', 3, 3]
    ])
  })

  it('saves without a package, with a plain note, while the donor is unmeasured or a placeholder', async () => {
    for (const donor of [null, { ...DONOR, isPlaceholder: true } as DonorProfile]) {
      const { deps } = makeDeps({ donorFor: () => donor })
      expect((await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).status).toBe('ready')
      expect(deps.compile).not.toHaveBeenCalled()
      // No measured envelope to fit into: Blender keeps the archetype's default.
      expect(vi.mocked(deps.runBlender).mock.calls[0]![0].archetypeOverrides).toBeUndefined()
      expect(vi.mocked(deps.save).mock.calls[0]![0]).toMatchObject({ packageBytes: null, packageSha256: null, installNote: PHOTO_MESSAGES.notInstallable })
    }
  })

  it('maps every local-runner refusal to a create failure with the runner’s own words', async () => {
    for (const why of Object.keys(LOCAL_AI_MESSAGES) as LocalAiFailureCode[]) {
      const outcome: LocalAiOutcome = { status: 'failed', why, runner: 'trellis2-q8', message: LOCAL_AI_MESSAGES[why], detail: 'd' }
      const { deps } = makeDeps({ runLocal: async () => outcome })
      const result = await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))
      expect(result).toEqual({ status: 'failed', projectId: null, why: LOCAL_FAILURE_TO_CREATE[why], message: LOCAL_AI_MESSAGES[why] })
      expect(deps.runBlender).not.toHaveBeenCalled()
    }
    expect(LOCAL_FAILURE_TO_CREATE['game-running']).toBe('game-running')
    expect(LOCAL_FAILURE_TO_CREATE['vram-low']).toBe('low-vram')
  })

  it('turns a stopped shape job into cancelled or game-running', async () => {
    const stop = (why: 'cancelled' | 'game-started'): LocalAiOutcome => ({ status: 'stopped', why, runner: 'triposr', jobId: 'j', message: 'The Sims 4 started.' })
    let { deps } = makeDeps({ runLocal: async () => stop('cancelled') })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'cancelled', message: PHOTO_MESSAGES.cancelled })
    ;({ deps } = makeDeps({ runLocal: async () => stop('game-started') }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'game-running', message: 'The Sims 4 started.' })
  })

  it('passes on Blender’s does-not-fit wording and its failures', async () => {
    let { deps } = makeDeps({ runBlender: async () => ({ status: 'does-not-fit', jobId: 'j', reason: 'exceeds-envelope', message: 'Try Decor.', detail: '' }) })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'does-not-fit', message: 'Try Decor.' })
    ;({ deps } = makeDeps({ runBlender: async () => ({ status: 'failed', jobId: null, why: 'sandbox-unavailable', message: 'No sandbox.', detail: '' }) }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'sandbox-unavailable', message: 'No sandbox.' })
    ;({ deps } = makeDeps({ runBlender: async () => ({ status: 'failed', jobId: 'j', why: 'cancelled', message: 'x', detail: '' }) }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'cancelled', message: PHOTO_MESSAGES.cancelled })
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('refuses a package the compiler would not admit, and a save that did not land', async () => {
    let { deps } = makeDeps({ compile: () => ({ ok: false, reasons: ['admit-refused'] }) })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'invalid-output', message: PHOTO_MESSAGES.notPacked })
    expect(deps.save).not.toHaveBeenCalled()
    ;({ deps } = makeDeps({ save: async () => null }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'error', message: PHOTO_MESSAGES.notSaved })
    ;({ deps } = makeDeps({ save: async () => Promise.reject(new Error('disk')) }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ why: 'error', message: PHOTO_MESSAGES.notSaved })
  })

  it('refuses without starting anything when Blender or the tier is missing', async () => {
    let { deps } = makeDeps({ readInstalled: async () => installed(['trellis-cpp', 'trellis2-q8']) })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ status: 'failed', message: LOCAL_AI_MESSAGES['not-installed'] })
    expect(deps.runLocal).not.toHaveBeenCalled()
    ;({ deps } = makeDeps({ tier: async () => 'procedural-only' }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ status: 'failed', message: LOCAL_AI_MESSAGES['procedural-only'] })
    expect(deps.runLocal).not.toHaveBeenCalled()
  })

  it('keeps the project id she is remaking in its failures', async () => {
    const { deps } = makeDeps({ save: async () => null })
    expect(await handlePhotoCreate({ ...ITEM, projectId: PROJECT.id }, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))).toMatchObject({ projectId: PROJECT.id })
  })

  it('supports armchair end-to-end with Blender archetype fit and armchair catalog price', async () => {
    const { deps } = makeDeps()
    const armchairItem: PhotoCreateItem = { ...ITEM, archetype: 'armchair', title: 'Reading Chair' }
    const result = await handlePhotoCreate(armchairItem, PROJECT.id, deps, createPhotoRuns(deps.cancelJob))
    expect(result).toEqual({ status: 'ready', project: PROJECT })
    expect(vi.mocked(deps.runBlender).mock.calls[0]![0]).toMatchObject({ archetype: 'armchair' })
    expect(vi.mocked(deps.compile).mock.calls[0]![0]).toMatchObject({ title: 'Reading Chair', price: 350, donor: DONOR })
  })
})

describe('cancel that lands outside a running job', () => {
  it('stops before the photo model starts when cancel lands while the checks run', async () => {
    const runs = createPhotoRuns(() => false)
    const { deps, events } = makeDeps({
      readInstalled: async () => {
        runs.cancel(ITEM.jobId)
        return ALL_Q8
      }
    })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ why: 'cancelled', message: PHOTO_MESSAGES.cancelled })
    expect(deps.runLocal).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('reads as cancelled, not as an error, when a step fails after she cancelled', async () => {
    const runs = createPhotoRuns(() => false)
    const fail = (why: LocalAiFailureCode): LocalAiOutcome => ({ status: 'failed', why, runner: 'trellis2-q8', message: 'broke', detail: '' })
    let { deps } = makeDeps({ runLocal: async () => (runs.cancel(ITEM.jobId), fail('invalid-output')) })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ why: 'cancelled' })
    ;({ deps } = makeDeps({ runBlender: async () => (runs.cancel(ITEM.jobId), { status: 'does-not-fit', jobId: 'j', reason: 'too-small', message: 'x', detail: '' }) }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ why: 'cancelled' })
    ;({ deps } = makeDeps({ compile: () => (runs.cancel(ITEM.jobId), { ok: false, reasons: ['x'] }) }))
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ why: 'cancelled' })
  })

  it('frees the one-job slot when a step throws', async () => {
    const runs = createPhotoRuns(() => false)
    const { deps } = makeDeps({ runBlender: async () => Promise.reject(new Error('boom')) })
    await expect(handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).rejects.toThrow('boom')
    expect(runs.begin('next')).toBe(true)
  })

  it('returns cancelled when cancel lands during save', async () => {
    const runs = createPhotoRuns(() => false)
    const { deps, events } = makeDeps({
      save: async () => {
        runs.cancel(ITEM.jobId)
        return PROJECT
      }
    })
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ status: 'failed', why: 'cancelled' })
    expect(events.some((e) => e.done === e.total)).toBe(false)
  })
})

describe('cancel between steps', () => {
  // Cancel lands while each step runs; JobManager.cancel stops a running job, but the gap after it must stop too.
  const gaps = ['after shape', 'after clean-up', 'after package'] as const
  for (const gap of gaps) {
    it(`stops ${gap} and saves nothing`, async () => {
      const runs = createPhotoRuns(() => false)
      const cancelNow = () => expect(runs.cancel(ITEM.jobId)).toEqual({ status: 'cancelled' })
      const { deps } = makeDeps({
        runLocal: vi.fn(async () => {
          if (gap === 'after shape') cancelNow()
          return SHAPE_OK
        }),
        runBlender: vi.fn(async (): Promise<BlenderPipelineResult> => {
          if (gap === 'after clean-up') cancelNow()
          return { status: 'ok', jobId: 'j2', output: OUTPUT }
        }),
        compile: vi.fn(() => {
          if (gap === 'after package') cancelNow()
          return { ok: true as const, bytes: new Uint8Array([9]), sha256: 'c'.repeat(64) }
        })
      })
      const result = await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)
      expect(result).toEqual({ status: 'failed', projectId: null, why: 'cancelled', message: PHOTO_MESSAGES.cancelled })
      expect(deps.save).not.toHaveBeenCalled()
      if (gap === 'after shape') expect(deps.runBlender).not.toHaveBeenCalled()
      if (gap === 'after clean-up') expect(deps.compile).not.toHaveBeenCalled()
    })
  }
})

describe('createPhotoRuns', () => {
  it('allows one job at a time, stops the running job, and frees the slot at the end', async () => {
    const cancelJob = vi.fn(() => true)
    const runs = createPhotoRuns(cancelJob)
    expect(runs.cancel('s3p-1')).toEqual({ status: 'nothing-running' })
    expect(runs.begin('s3p-1')).toBe(true)
    expect(runs.begin('s3p-2')).toBe(false)
    expect(runs.cancel('s3p-2')).toEqual({ status: 'nothing-running' })
    expect(cancelJob).not.toHaveBeenCalled()
    expect(runs.cancel('s3p-1')).toEqual({ status: 'cancelled' })
    expect(cancelJob).toHaveBeenCalledTimes(1)
    expect(runs.cancel('s3p-1')).toEqual({ status: 'nothing-running' })
    expect(runs.cancelled('s3p-1')).toBe(true)
    runs.end('s3p-1')
    expect(runs.begin('s3p-2')).toBe(true)
  })

  it('answers busy for a second photo job while one runs', async () => {
    const { deps } = makeDeps()
    const runs = createPhotoRuns(deps.cancelJob)
    runs.begin('other')
    expect(await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).toMatchObject({ why: 'error', message: LOCAL_AI_MESSAGES.busy })
    expect(deps.runLocal).not.toHaveBeenCalled()
    runs.end('other')
    expect((await handlePhotoCreate(ITEM, PROJECT.id, deps, runs)).status).toBe('ready')
    // The slot is free again after a finished job.
    expect(runs.begin('next')).toBe(true)
  })
})

describe('isPhotoArchetype', () => {
  it('takes the six photo kinds and nothing else', () => {
    for (const a of ['tabletop-decor', 'table-plant', 'lamp', 'side-table', 'dining-chair', 'armchair']) expect(isPhotoArchetype(a)).toBe(true)
    for (const a of ['rug', 'wall-painting', 'floor-plant', '', null]) expect(isPhotoArchetype(a)).toBe(false)
  })
})
