// @vitest-environment node
// The Describe it engine against the real gate, budget and store in a temp folder. Claude, the verdict and the
// sandboxed pipeline are fakes: what is checked here is the order of things, the money, busy, and fail closed.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreateResult } from '../../../shared/model.ts'
import { appPaths } from '../../app-paths.ts'
import type { Host } from '../../locate/host.ts'
import { readBudgetSummary } from '../../maker/budget.ts'
import type { AppContext, MakerMessage, MakerReply, MakerVisionMessage } from '../../ports.ts'
import { createContext } from '../../services.ts'
import type { BlenderPipelineRequest, BlenderPipelineResult, ValidatedBlenderOutput } from '../blender/types.ts'
import { BPY_GUARD_MODULE } from '../bpy/guard.ts'
import type { BpyVerdict } from '../bpy/verdict.ts'
import { encodeGlb } from '../package/glb.ts'
import { encodePng } from '../package/png.ts'
import { createDescribeEngine, QA_SHEET_HEIGHT, QA_SHEET_WIDTH, type DescribeEngine, type SandboxState } from './describe.ts'
import { createDescribeStore } from './store.ts'

const USER = 'LilaSecretUser'
const USAGE = { inputTokens: 1_000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const SCRIPT = 'import bpy\nimport bmesh\nmesh = bpy.data.meshes.new("vase")'
const scriptReply = (script = SCRIPT): MakerReply => ({ status: 'text', text: `Here it is.\n\`\`\`python\n${script}\n\`\`\``, usage: USAGE })
const qaReply = (looksRight: boolean): MakerReply => ({
  status: 'text',
  text: JSON.stringify(looksRight ? { looksRight, problems: [], fix: '' } : { looksRight, problems: ['The neck is too short.'], fix: 'Make the neck taller.' }),
  usage: USAGE
})

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function glb(): Uint8Array {
  return encodeGlb({
    positions: new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.2, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2])
  })
}

function output(): ValidatedBlenderOutput {
  const diffuse = { width: 2, height: 2, rgba: new Uint8Array([40, 80, 200, 255, 40, 80, 200, 255, 40, 80, 200, 255, 40, 80, 200, 255]) }
  const lod = (n: 0 | 1 | 2) => ({ lod: n, triangles: 1, vertices: 3, glbBytes: glb() })
  return { lods: [lod(0), lod(1), lod(2)], diffuse, diffusePng: encodePng(diffuse), bakedTexture: true } as unknown as ValidatedBlenderOutput
}

function sheet(width = QA_SHEET_WIDTH, height = QA_SHEET_HEIGHT): Uint8Array {
  return encodePng({ width, height, rgba: new Uint8Array(width * height * 4).fill(200) })
}

interface World {
  ctx: AppContext
  engine: DescribeEngine
  texts: MakerMessage[]
  visions: MakerVisionMessage[]
  replies: MakerReply[]
  visionReplies: MakerReply[]
  builds: BlenderPipelineRequest[]
  pipeline: BlenderPipelineResult[]
  verdicts: BpyVerdict[]
  sandbox: SandboxState
  holds: { taken: number; released: number }
  keyStatus: 'set' | 'not-set'
}

async function makeWorld(qaWaitMs = 60_000): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-describe-')))
  roots.push(root)
  const userHome = join(root, 'Users', USER)
  const documentsDir = join(userHome, 'Documents')
  await mkdir(join(documentsDir, 'Electronic Arts', 'The Sims 4', 'Mods'), { recursive: true })
  const paths = appPaths({ localAppData: join(userHome, 'AppData', 'Local'), appData: join(userHome, 'AppData', 'Roaming'), desktopDir: join(userHome, 'Desktop'), env: {} })
  const host: Host = { documentsDir, env: { USERNAME: USER, USERPROFILE: userHome }, readRegistry: async () => undefined, listProcesses: async () => [], fileVersion: async () => undefined }
  let seq = 0
  let tick = 0
  const base = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)) },
    newId: () => `20261129-120000-${String(++seq).padStart(4, '0')}`,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (t) => Buffer.from(t, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null,
    pickImage: async () => null
  })
  const w = {
    texts: [],
    visions: [],
    replies: [],
    visionReplies: [],
    builds: [],
    pipeline: [],
    verdicts: [],
    sandbox: { kind: 'ok' },
    holds: { taken: 0, released: 0 },
    keyStatus: 'set'
  } as unknown as World
  w.ctx = {
    ...base,
    holdBusy: () => {
      w.holds.taken += 1
      let done = false
      return () => {
        if (!done) w.holds.released += 1
        done = true
      }
    },
    keyStore: {
      ...base.keyStore,
      status: async () => w.keyStatus,
      generate: async (m) => {
        w.texts.push(m)
        return w.replies.shift() ?? scriptReply()
      },
      generateVision: async (m) => {
        w.visions.push(m)
        return w.visionReplies.shift() ?? qaReply(true)
      }
    }
  }
  w.engine = createDescribeEngine({
    ctx: w.ctx,
    store: createDescribeStore({ gate: w.ctx.gate, paths: w.ctx.paths }),
    judge: () => w.verdicts.shift() ?? { verdict: 'allow' },
    guardModule: BPY_GUARD_MODULE,
    sandboxState: async () => w.sandbox,
    runPipeline: async (request) => {
      w.builds.push(request)
      return w.pipeline.shift() ?? { status: 'ok', jobId: 'd1', output: output() }
    },
    cancelPipeline: () => false,
    qaWaitMs
  })
  return w
}

async function start(w: World, prompt = 'A tall blue ceramic vase'): Promise<{ previewId: string; result: Studio3dCreateResult }> {
  const preview = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt, title: 'Blue Vase' })
  expect(preview.eligibility).toEqual({ kind: 'ok' })
  return { previewId: preview.id, result: await w.engine.create(preview.id) }
}

const spent = async (w: World): Promise<number> => (await readBudgetSummary({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })).summary.monthlySpentCents

describe('Describe it engine', () => {
  it('blocks unknown state at preview and checks again before spending', async () => {
    const w = await makeWorld()
    const request = { mode: 'describe', archetype: 'tabletop-decor', prompt: 'A blue vase' } as const
    w.ctx.gameState = async () => 'unknown'
    expect((await w.engine.preview(request)).eligibility.kind).toBe('game-running')
    w.ctx.gameState = async () => 'not-running'
    const preview = await w.engine.preview(request)
    let calls = 0
    w.ctx.gameState = async () => ++calls === 1 ? 'not-running' : 'unknown'
    expect(await w.engine.create(preview.id)).toMatchObject({ status: 'failed', why: 'game-running' })
    expect(w.texts).toHaveLength(0)
    expect(await spent(w)).toBe(0)
  })

  it('previews what is sent, with the whole cost, and sends nothing yet', async () => {
    const w = await makeWorld()
    const preview = await w.engine.preview({ mode: 'describe', archetype: 'table-plant', prompt: `Pink tulips for ${USER}` })
    expect(preview).toMatchObject({ sendsToClaude: true, eligibility: { kind: 'ok' } })
    expect(preview.id).toMatch(/^s3d-/)
    expect(preview.projectId).toMatch(/^s3-/)
    expect(preview.text).not.toContain(USER)
    expect(preview.estimatedMaxCents).toBeGreaterThan(0)
    expect(preview.estimatedMaxCents).toBeLessThanOrEqual(400)
    expect(w.texts).toHaveLength(0)
    expect(await spent(w)).toBe(0)
  })

  it('runs two look-overs at most, holding busy from the first to the last, then is ready', async () => {
    const w = await makeWorld()
    w.visionReplies.push(qaReply(false), qaReply(false))
    const { previewId, result } = await start(w)
    expect(result).toMatchObject({ status: 'needs-qa', jobId: previewId, round: 1 })
    expect(w.holds).toEqual({ taken: 1, released: 0 })
    expect(w.builds[0]!.input).toMatchObject({ kind: 'bpy-script', guardModule: { name: 'bpy_guard.py' } })
    expect((w.builds[0]!.input as { script: string }).script).toContain('def cc0_assign')

    const round2 = await w.engine.qaSheet({ jobId: previewId, round: 1, png: sheet() })
    expect(round2).toMatchObject({ status: 'needs-qa', round: 2 })
    expect(w.holds).toEqual({ taken: 1, released: 0 })
    expect(w.texts).toHaveLength(2) // the first script and one change
    expect(w.builds).toHaveLength(2)

    const done = await w.engine.qaSheet({ jobId: previewId, round: 2, png: sheet() })
    expect(done).toMatchObject({ status: 'ready', project: { status: 'ready', mode: 'describe', archetype: 'tabletop-decor', title: 'Blue Vase' } })
    expect(w.holds).toEqual({ taken: 1, released: 1 })
    expect(w.visions).toHaveLength(2)
    const image = w.visions[0]!.messages[0]!.content[0] as { type: string; width: number; height: number }
    expect(image).toMatchObject({ type: 'image', width: 1024, height: 768 })
    expect(await spent(w)).toBeGreaterThan(0)
    // No third round
    expect(await w.engine.qaSheet({ jobId: previewId, round: 2, png: sheet() })).toEqual({ status: 'not-ready' })
  })

  it('is ready after one look-over when it looks right', async () => {
    const w = await makeWorld()
    const { previewId } = await start(w)
    const done = await w.engine.qaSheet({ jobId: previewId, round: 1, png: sheet() })
    expect(done.status).toBe('ready')
    expect(w.texts).toHaveLength(1)
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('refuses a look-over picture of the wrong size, the wrong job or the wrong round, and spends nothing on it', async () => {
    const w = await makeWorld()
    const { previewId } = await start(w)
    const before = await spent(w)
    expect(await w.engine.qaSheet({ jobId: 's3d-other', round: 1, png: sheet() })).toEqual({ status: 'not-ready' })
    expect(await w.engine.qaSheet({ jobId: previewId, round: 2, png: sheet() })).toEqual({ status: 'not-ready' })
    expect(w.holds.released).toBe(0)
    // A broken picture for the right job ends the check: the build is kept as it is and busy lets go.
    expect(await w.engine.qaSheet({ jobId: previewId, round: 1, png: sheet(512, 384) })).toMatchObject({ status: 'ready', project: { status: 'ready' } })
    expect(w.visions).toHaveLength(0)
    expect(await spent(w)).toBe(before)
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('ends the check on a picture that is not a picture, without spending', async () => {
    const w = await makeWorld()
    const { previewId } = await start(w)
    expect(await w.engine.qaSheet({ jobId: previewId, round: 1, png: new Uint8Array([1, 2, 3]) })).toMatchObject({ status: 'ready' })
    expect(w.visions).toHaveLength(0)
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('never sends her name or folders from a Blender error back to Claude', async () => {
    const w = await makeWorld()
    w.pipeline.push({
      status: 'failed',
      jobId: 'd1',
      why: 'invalid-output',
      message: 'no',
      detail: `RuntimeError: cannot read C:\\Users\\${USER}\\AppData\\Local\\x and /Users/${USER}/x for ${USER}`
    })
    const { result } = await start(w)
    expect(result.status).toBe('needs-qa')
    expect(w.texts).toHaveLength(2)
    const repair = String(w.texts[1]!.messages[0]!.content)
    expect(repair).not.toMatch(new RegExp(USER, 'i'))
    expect(repair).not.toMatch(/[A-Za-z]:\\/)
    expect(repair).not.toMatch(/\/Users\//)
  })

  it('stops while Claude is still writing: nothing is built and no look-over starts', async () => {
    const w = await makeWorld()
    const preview = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A vase' })
    let answer!: (reply: MakerReply) => void
    w.ctx.keyStore.generate = (m) => {
      w.texts.push(m)
      return new Promise<MakerReply>((resolve) => (answer = resolve))
    }
    const making = w.engine.create(preview.id)
    while (w.texts.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await w.engine.cancel(preview.id)).toEqual({ status: 'cancelled' })
    answer(scriptReply())
    expect(await making).toMatchObject({ status: 'failed', why: 'cancelled' })
    expect(w.builds).toHaveLength(0)
    expect(w.holds.taken).toBe(0)
  })

  it('stops during the first look-over: no change is paid for and the first build is kept', async () => {
    const w = await makeWorld()
    const { previewId } = await start(w)
    let answer!: (reply: MakerReply) => void
    w.ctx.keyStore.generateVision = (m) => {
      w.visions.push(m)
      return new Promise<MakerReply>((resolve) => (answer = resolve))
    }
    const checking = w.engine.qaSheet({ jobId: previewId, round: 1, png: sheet() })
    while (w.visions.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    const stopping = w.engine.cancel(previewId)
    answer(qaReply(false))
    expect(await checking).toMatchObject({ status: 'ready' })
    expect(await stopping).toEqual({ status: 'cancelled' })
    expect(w.texts).toHaveLength(1) // no paid change
    expect(w.builds).toHaveLength(1)
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('ignores a stop for some other job', async () => {
    const w = await makeWorld()
    await start(w)
    expect(await w.engine.cancel('s3d-someone-else')).toEqual({ status: 'nothing-running' })
    expect(w.holds.released).toBe(0)
  })

  it('answers nothing-running for a wrong jobId even while a real cancel is in progress', async () => {
    const w = await makeWorld()
    let releaseCall!: () => void
    const held = new Promise<void>((r) => (releaseCall = r))
    let markStarted!: () => void
    const started = new Promise<void>((r) => (markStarted = r))
    const preview = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A vase' })
    const origGenerate = w.ctx.keyStore.generate
    w.ctx.keyStore.generate = async (msg) => {
      markStarted()
      await held
      return await origGenerate(msg)
    }
    const pending = w.engine.create(preview.id)
    await started
    expect(await w.engine.cancel(preview.id)).toEqual({ status: 'cancelled' })
    expect(await w.engine.cancel('s3d-wrong-id')).toEqual({ status: 'nothing-running' })
    releaseCall()
    await pending
  })

  it('stays off and sends nothing when the safety box is off', async () => {
    const w = await makeWorld()
    w.sandbox = { kind: 'sandbox-off' }
    const preview = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A vase' })
    expect(preview.eligibility).toEqual({ kind: 'sandbox-off' })
    expect(await w.engine.create(preview.id)).toMatchObject({ status: 'failed', why: 'sandbox-unavailable' })
    expect(w.texts).toHaveLength(0)
    expect(w.builds).toHaveLength(0)
    expect(w.holds.taken).toBe(0)
  })

  it('turns itself off for the session once the sandbox refuses to start', async () => {
    const w = await makeWorld()
    w.pipeline.push({ status: 'failed', jobId: null, why: 'sandbox-unavailable', message: 'no', detail: 'launch refused' })
    const { result } = await start(w)
    expect(result).toMatchObject({ status: 'failed', why: 'sandbox-unavailable' })
    const again = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A vase' })
    expect(again.eligibility).toEqual({ kind: 'sandbox-off' })
  })

  it('never builds a script the verdict denies, and asks for one repair at most', async () => {
    const w = await makeWorld()
    const deny: BpyVerdict = { verdict: 'deny', violations: [{ code: 'import', line: 1, detail: 'import os is not allowed' }] } as BpyVerdict
    w.verdicts.push(deny, deny)
    const { result } = await start(w)
    expect(result).toMatchObject({ status: 'failed', why: 'safety-blocked' })
    expect(w.texts).toHaveLength(2)
    expect(w.texts[1]!.messages[0]!.content).toContain('import os is not allowed')
    expect(w.builds).toHaveLength(0)
    expect(w.holds.taken).toBe(0)
  })

  it('asks Tyler when no key is set, before anything is sent', async () => {
    const w = await makeWorld()
    w.keyStatus = 'not-set'
    const preview = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A vase' })
    expect(preview.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'no-key' })
    expect(await w.engine.create(preview.id)).toMatchObject({ status: 'ask-tyler', why: 'no-key' })
    expect(w.texts).toHaveLength(0)
  })

  it('keeps the build and lets busy go when she stops the look-over', async () => {
    const w = await makeWorld()
    const { previewId } = await start(w)
    expect(await w.engine.cancel(previewId)).toEqual({ status: 'cancelled' })
    expect(w.holds).toEqual({ taken: 1, released: 1 })
    expect(w.engine.isActive((await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'x' })).projectId)).toBe(false)
  })

  it('lets busy go when no look-over picture comes back in time', async () => {
    const w = await makeWorld(5)
    const { result } = await start(w)
    expect(result.status).toBe('needs-qa')
    await vi.waitFor(() => expect(w.holds).toEqual({ taken: 1, released: 1 }), { timeout: 2_000 })
  })

  it('makes one creation at a time', async () => {
    const w = await makeWorld()
    await start(w)
    const second = await w.engine.preview({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A candle' })
    expect(await w.engine.create(second.id)).toMatchObject({ status: 'failed', why: 'error' })
  })
})
