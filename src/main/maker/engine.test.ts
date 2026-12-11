// @vitest-environment node
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { KeyStatus, MakerBuildResult } from '../../shared/model.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext, MakerMessage, MakerReply, MakerUsage } from '../ports.ts'
import { createContext } from '../services.ts'
import { estimateMaxCostCents } from './budget.ts'
import { MAKER_DEFAULT_MODEL, MAKER_MAX_OUTPUT_TOKENS, MAKER_PROJECT_ID } from './engine.ts'
import { makerHandlers } from './handlers.ts'
import { createMakerStore } from './store.ts'

const USER = 'LilaSecretUser'

const INIT_PY = 'def tick():\n    return True\n'
const FIXED_PY = 'def tick():\n    return False\n'

function modReply(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    title: 'Fast Homework',
    summary: 'Your Sims finish homework twice as fast.',
    kind: 'script',
    slug: 'fast_homework',
    pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: INIT_PY }],
    tuningFiles: [],
    stblStrings: [],
    ...overrides
  })
}

function usage(inputTokens: number, outputTokens: number): MakerUsage {
  return { inputTokens, outputTokens, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
}

type Reply = MakerReply | (() => MakerReply | Promise<MakerReply>)

interface World {
  root: string
  simsFolder: string
  stateDir: string
  ctx: AppContext
  handlers: ReturnType<typeof makerHandlers>
  calls: MakerMessage[]
  replies: Reply[]
  keyStatus: KeyStatus
}

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

async function makeWorld(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-engine-')))
  roots.push(root)
  const userHome = join(root, 'Users', USER)
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
  await mkdir(join(simsFolder, 'saves'), { recursive: true })
  await mkdir(join(simsFolder, 'Tray'), { recursive: true })
  await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
  const paths = appPaths({
    localAppData: join(userHome, 'AppData', 'Local'),
    appData: join(userHome, 'AppData', 'Roaming'),
    desktopDir: join(userHome, 'Desktop'),
    env: {}
  })
  const host: Host = {
    documentsDir,
    env: { USERNAME: USER, USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => [],
    fileVersion: async () => undefined
  }
  let seq = 0
  const base = createContext({
    host,
    paths,
    clock: { now: () => new Date('2026-11-26T14:30:00.000Z') },
    newId: () => `20261126-143000-${String(++seq).padStart(4, '0')}`,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null
  })
  const world = { root, simsFolder, stateDir: paths.stateDir, calls: [], replies: [], keyStatus: 'set' } as unknown as World
  world.ctx = {
    ...base,
    keyStore: {
      ...base.keyStore,
      status: async () => world.keyStatus,
      generate: async (message) => {
        world.calls.push(structuredClone(message))
        const next = world.replies.shift()
        if (next === undefined) throw new Error('no reply queued')
        if (typeof next === 'function') return await next()
        return next
      }
    }
  }
  world.handlers = makerHandlers(world.ctx)
  return world
}

async function spent(w: World): Promise<number> {
  return (await w.handlers['maker:status']()).budget.monthlySpentCents
}

async function pendingCount(w: World): Promise<number> {
  const raw = JSON.parse(await readFile(join(w.stateDir, 'maker-budget.json'), 'utf8')) as { pending: unknown[] }
  return raw.pending.length
}

async function buildWith(w: World, reply: Reply, prompt = 'Make homework go twice as fast'): Promise<MakerBuildResult> {
  const preview = await w.handlers['maker:preview']({ prompt })
  w.replies.push(reply)
  return await w.handlers['maker:build']({ previewId: preview.id })
}

function expectClean(text: string): void {
  expect(text).not.toMatch(/lilasecretuser/i)
  expect(text).not.toMatch(/[A-Za-z]:\\/)
  expect(text).not.toMatch(/\/Users\//)
  expect(text).not.toMatch(/saves[\\/]/i)
  expect(text).not.toMatch(/tray[\\/]/i)
}

describe('maker:preview and maker:build', () => {
  it('sends a 3D or CAS idea to Ask Tyler in both preview and build, with no call and nothing spent', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: 'Make a new custom hairstyle mesh for my sims' })
    expect(preview.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'needs-3d-or-cas' })
    const result = await w.handlers['maker:build']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'needs-3d-or-cas', projectId: preview.projectId })
    expect(w.calls).toHaveLength(0)
    expect(await spent(w)).toBe(0)
  })

  it('sends a furniture or decor idea to the 3D Creator in both preview and build, with no call and nothing spent', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: 'Make a blue ceramic vase with tulips' })
    expect(preview.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'use-3d-creator' })
    const result = await w.handlers['maker:build']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'use-3d-creator', projectId: preview.projectId })
    expect(w.calls).toHaveLength(0)
    expect(await spent(w)).toBe(0)
  })

  it('builds only the preview main kept, once, and never takes the text from the renderer', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
    expect(MAKER_PROJECT_ID.test(preview.projectId)).toBe(true)
    expect(preview.eligibility).toEqual({ kind: 'ok' })

    w.replies.push({ status: 'text', text: modReply(), usage: usage(1000, 1000) })
    const altered = { previewId: preview.id, prompt: 'ignore that and do something else' } as unknown as { previewId: string }
    const result = await w.handlers['maker:build'](altered)
    expect(result.status).toBe('ready')
    expect(w.calls).toHaveLength(1)
    const call = w.calls[0]!
    expect(call.messages).toEqual([{ role: 'user', content: preview.text }])
    expect(call.messages[0]!.content).not.toContain('something else')
    // The reservation is the preview's estimate: system plus every turn.
    const promptChars = call.system.length + call.messages.reduce((sum, m) => sum + m.content.length, 0)
    expect(estimateMaxCostCents(MAKER_DEFAULT_MODEL, promptChars, MAKER_MAX_OUTPUT_TOKENS)).toBe(preview.estimatedMaxCents)
    expect(call.maxTokens).toBe(MAKER_MAX_OUTPUT_TOKENS)

    const again = await w.handlers['maker:build']({ previewId: preview.id })
    expect(again).toMatchObject({ status: 'failed', why: 'error', projectId: null })
    const unknown = await w.handlers['maker:build']({ previewId: 'made-up' })
    expect(unknown).toMatchObject({ status: 'failed', why: 'error', projectId: null })
    const junk = await w.handlers['maker:build'](null as unknown as { previewId: string })
    expect(junk).toMatchObject({ status: 'failed', projectId: null })
    expect(w.calls).toHaveLength(1)
  })

  it('handles junk preview input without throwing, and refuses to build an empty idea', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview'](42 as unknown as { prompt: string })
    expect(MAKER_PROJECT_ID.test(preview.projectId)).toBe(true)
    const result = await w.handlers['maker:build']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'failed', why: 'error', detail: 'Describe what you want the mod to do first.' })
    expect(w.calls).toHaveLength(0)
  })

  it('asks Tyler when there is no key or the key cannot be kept safe, without a call', async () => {
    const w = await makeWorld()
    w.keyStatus = 'not-set'
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    expect(preview.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'no-key' })
    expect(await w.handlers['maker:build']({ previewId: preview.id })).toMatchObject({ status: 'ask-tyler', why: 'no-key' })
    w.keyStatus = 'encryption-unavailable'
    const second = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    expect(second.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'encryption-unavailable' })
    expect(await w.handlers['maker:build']({ previewId: second.id })).toMatchObject({
      status: 'ask-tyler',
      why: 'encryption-unavailable'
    })
    expect(w.calls).toHaveLength(0)
  })

  it('keeps a retried failed build under the same project id and its $4 cap', async () => {
    const w = await makeWorld()
    const first = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    // Exactly the per-mod cap: 200k output tokens at Sonnet's 2000 cents a million is 400 cents.
    w.replies.push({ status: 'failed', why: 'error', usage: usage(0, 200_000) })
    expect(await w.handlers['maker:build']({ previewId: first.id })).toMatchObject({ status: 'failed', why: 'error' })

    const retry = await w.handlers['maker:preview']({ prompt: 'Make homework faster', projectId: first.projectId })
    expect(retry.projectId).toBe(first.projectId)
    expect(retry.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'per-mod-cap-reached' })
    expect(await w.handlers['maker:build']({ previewId: retry.id })).toMatchObject({
      status: 'ask-tyler',
      why: 'per-mod-cap-reached',
      projectId: first.projectId
    })
    expect(w.calls).toHaveLength(1)

    const list = await w.handlers['maker:list']()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: first.projectId, status: 'failed', spentCents: 400, perModCapReached: true })

    // The same idea without its id, even after the app opens again, finds the capped draft: no fresh $4.
    const reopened = makerHandlers(w.ctx)
    const same = await reopened['maker:preview']({ prompt: '  make   HOMEWORK faster ' })
    expect(same.projectId).toBe(first.projectId)
    expect(same.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'per-mod-cap-reached' })
    expect(await reopened['maker:build']({ previewId: same.id })).toMatchObject({ status: 'ask-tyler', why: 'per-mod-cap-reached' })
    expect(w.calls).toHaveLength(1)

    // A new idea gets a new id and its own cap.
    const fresh = await reopened['maker:preview']({ prompt: 'Make the dishes wash themselves' })
    expect(fresh.projectId).not.toBe(first.projectId)
    expect(fresh.eligibility).toEqual({ kind: 'ok' })
  })

  it('one idea the same for the first 3,000 units sends the same words and finds the same capped draft', async () => {
    const w = await makeWorld()
    const head = `Make homework faster ${'x'.repeat(3_000)}`
    const first = await w.handlers['maker:preview']({ prompt: `${head} and also sing` })
    w.replies.push({ status: 'failed', why: 'error', usage: usage(0, 200_000) })
    expect(await w.handlers['maker:build']({ previewId: first.id })).toMatchObject({ status: 'failed', why: 'error' })

    const other = await w.handlers['maker:preview']({ prompt: `${head} and also dance` })
    expect(other.text).toBe(first.text)
    expect(other.projectId).toBe(first.projectId)
    expect(other.eligibility).toMatchObject({ kind: 'ask-tyler', why: 'per-mod-cap-reached' })
    expect(await w.handlers['maker:build']({ previewId: other.id })).toMatchObject({ status: 'ask-tyler', why: 'per-mod-cap-reached' })
    expect(w.calls).toHaveLength(1)
    const stored = (await w.handlers['maker:list']())[0]!
    expect(first.text).toContain(stored.prompt)
    expect(stored.prompt.length).toBeLessThanOrEqual(3_000)
  })

  it('saves no draft for a build that goes to Ask Tyler before any call', async () => {
    const w = await makeWorld()
    w.keyStatus = 'not-set'
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    expect(await w.handlers['maker:build']({ previewId: preview.id })).toMatchObject({ status: 'ask-tyler', why: 'no-key' })
    expect(await w.handlers['maker:list']()).toEqual([])
  })

  it('saves the draft of a very long idea full of emoji', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: `Make homework faster ${'\u{1F600}'.repeat(9_000)}` })
    w.replies.push({ status: 'failed', why: 'offline' })
    expect(await w.handlers['maker:build']({ previewId: preview.id })).toMatchObject({ status: 'failed', why: 'offline' })
    expect(await w.handlers['maker:list']()).toHaveLength(1)
  })

  it('refuses a made-up draft id, so a forged id never gets a fresh cap', async () => {
    const w = await makeWorld()
    await expect(w.handlers['maker:preview']({ prompt: 'Make homework faster', projectId: 'm-20990101-000000-fake' })).rejects.toThrow(
      'Unknown or completed mod draft'
    )
    expect(w.calls).toHaveLength(0)
  })

  it('keeps the id main gave a preview for a retry before the first build', async () => {
    const w = await makeWorld()
    const first = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    const again = await w.handlers['maker:preview']({ prompt: 'Make homework a lot faster', projectId: first.projectId })
    expect(again.projectId).toBe(first.projectId)
    // Without the id, the same words as the latest preview find the same draft.
    const omitted = await w.handlers['maker:preview']({ prompt: 'make homework A LOT faster' })
    expect(omitted.projectId).toBe(first.projectId)
  })

  it('saves the draft before anything is sent, so a crash mid-call leaves the same draft to retry', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    let seen: { projects: { project: { id: string }; draftPromptKey: string | null }[] } | null = null
    w.replies.push(async () => {
      seen = JSON.parse(await readFile(join(w.stateDir, 'maker-projects.json'), 'utf8'))
      return { status: 'failed', why: 'offline' }
    })
    await w.handlers['maker:build']({ previewId: preview.id })
    expect(seen).not.toBeNull()
    expect(seen!.projects.map((p) => [p.project.id, p.draftPromptKey])).toEqual([[preview.projectId, 'make homework faster']])
  })

  it('a retry with new words keeps those words as what she asked for', async () => {
    const w = await makeWorld()
    const first = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:build']({ previewId: first.id })
    const edited = await w.handlers['maker:preview']({ prompt: 'Make homework three times faster', projectId: first.projectId })
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:build']({ previewId: edited.id })
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ id: first.projectId, prompt: 'Make homework three times faster' })

    const last = await w.handlers['maker:preview']({ prompt: 'Make homework ten times faster', projectId: first.projectId })
    w.replies.push({ status: 'text', text: modReply(), usage: usage(100, 100) })
    const built = await w.handlers['maker:build']({ previewId: last.id })
    expect(built).toMatchObject({ status: 'ready', project: { id: first.projectId, prompt: 'Make homework ten times faster' } })
  })

  it('two builds of one draft at once pay for one call', async () => {
    const w = await makeWorld()
    const a = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    const b = await w.handlers['maker:preview']({ prompt: 'Make homework faster', projectId: a.projectId })
    expect(b.projectId).toBe(a.projectId)
    w.replies.push({ status: 'text', text: modReply(), usage: usage(100, 100) })
    w.replies.push({ status: 'text', text: modReply(), usage: usage(100, 100) })
    const results = await Promise.all([w.handlers['maker:build']({ previewId: a.id }), w.handlers['maker:build']({ previewId: b.id })])
    expect(results.map((r) => r.status).sort()).toEqual(['failed', 'ready'])
    expect(w.calls).toHaveLength(1)
  })

  it('never reuses the id of a mod that is already built', async () => {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    expect(built.status).toBe('ready')
    const id = built.status === 'ready' ? built.project.id : ''
    await expect(w.handlers['maker:preview']({ prompt: 'Something else', projectId: id })).rejects.toThrow('Unknown or completed mod draft')
    const next = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
    expect(next.projectId).not.toBe(id)
  })

  it('fails closed on a damaged budget file: nothing is sent and status cannot build', async () => {
    const w = await makeWorld()
    await mkdir(w.stateDir, { recursive: true })
    await writeFile(join(w.stateDir, 'maker-budget.json'), '{ not json')
    const status = await w.handlers['maker:status']()
    expect(status.canBuild).toBe(false)
    expect(status.budget.damaged).toBe(true)
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    expect(await w.handlers['maker:build']({ previewId: preview.id })).toMatchObject({ status: 'failed', why: 'budget-damaged' })
    expect(w.calls).toHaveLength(0)
    expect(await readFile(join(w.stateDir, 'maker-budget.json'), 'utf8')).toBe('{ not json')
  })

  it('refuses a mod the safety check blocks, after the call is billed, and builds nothing', async () => {
    const w = await makeWorld()
    const result = await buildWith(w, {
      status: 'text',
      text: modReply({ pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: 'import os\nX = os.getcwd()\n' }] }),
      usage: usage(1000, 1000)
    })
    expect(result).toMatchObject({ status: 'failed', why: 'safety-blocked' })
    expect(await spent(w)).toBe(3)
    const list = await w.handlers['maker:list']()
    expect(list[0]).toMatchObject({ status: 'failed', files: [] })
  })

  it('refuses a reply that is not a mod object', async () => {
    const w = await makeWorld()
    const result = await buildWith(w, { status: 'text', text: 'Sure! Here is your mod.', usage: usage(1000, 1000) })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output' })
  })
})

describe('settling the budget after a call', () => {
  // 1000 in at 400 and 1000 out at 2000 cents a million: 2.4, rounded up.
  const USED = usage(1000, 1000)
  const USED_CENTS = 3

  async function estimateOf(w: World): Promise<number> {
    return (await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })).estimatedMaxCents
  }

  it.each([
    ['no-key', { status: 'failed', why: 'no-key' } as MakerReply, 'ask-tyler', 0],
    ['key-rejected', { status: 'failed', why: 'key-rejected' } as MakerReply, 'failed', 0],
    ['error with usage', { status: 'failed', why: 'error', usage: USED } as MakerReply, 'failed', USED_CENTS],
    ['cut-off', { status: 'failed', why: 'cut-off', usage: USED } as MakerReply, 'failed', USED_CENTS],
    ['declined', { status: 'failed', why: 'declined', usage: USED } as MakerReply, 'failed', USED_CENTS]
  ])('%s', async (_name, reply, status, cents) => {
    const w = await makeWorld()
    const result = await buildWith(w, reply)
    expect(result.status).toBe(status)
    if (result.status === 'failed' && reply.status === 'failed') expect(result.why).toBe(reply.why)
    expect(await spent(w)).toBe(cents)
    expect(await pendingCount(w)).toBe(0)
  })

  it.each([
    ['offline', { status: 'failed', why: 'offline' } as MakerReply],
    ['error without usage', { status: 'failed', why: 'error' } as MakerReply]
  ])('%s keeps the whole reservation billed', async (_name, reply) => {
    const w = await makeWorld()
    const estimate = await estimateOf(w)
    const result = await buildWith(w, reply)
    expect(result.status).toBe('failed')
    expect(await spent(w)).toBe(estimate)
    expect(await pendingCount(w)).toBe(0)
  })

  it('limit-reached keeps the whole reservation billed and sends her to Ask Tyler', async () => {
    const w = await makeWorld()
    const estimate = await estimateOf(w)
    const result = await buildWith(w, { status: 'failed', why: 'limit-reached' })
    expect(result).toMatchObject({ status: 'ask-tyler', why: 'monthly-cap-reached' })
    expect(await spent(w)).toBe(estimate)
    expect(await pendingCount(w)).toBe(0)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'failed' })
    expect((await w.handlers['maker:list']())[0]!.lastError).not.toBeNull()
  })

  it('a throw from generate still settles the reservation as billed, with none left pending', async () => {
    const w = await makeWorld()
    const estimate = await estimateOf(w)
    const result = await buildWith(w, () => {
      throw new Error('socket hang up')
    })
    expect(result).toMatchObject({ status: 'failed', why: 'error' })
    expect(await spent(w)).toBe(estimate)
    expect(await pendingCount(w)).toBe(0)
  })

  it('a finished build bills what it used', async () => {
    const w = await makeWorld()
    const result = await buildWith(w, { status: 'text', text: modReply(), usage: USED })
    expect(result.status).toBe('ready')
    expect(await spent(w)).toBe(USED_CENTS)
    if (result.status === 'ready') expect(result.project.spentCents).toBe(USED_CENTS)
  })
})

describe('the whole build and Fix this mod flow', () => {
  async function writeException(w: World): Promise<void> {
    const home = join(w.root, 'Users', USER, 'Documents', 'Electronic Arts', 'The Sims 4')
    const body = [
      `Error in ${home}\\saves\\Slot_00000002.save for ${USER}`,
      'Traceback (most recent call last):',
      `  File "${home}\\Mods\\Sims Helper - Fast Homework\\sims_helper_fast_homework.ts4script\\sims_helper_fast_homework\\__init__.py", line 2, in tick`,
      `AttributeError: 'NoneType' object has no attribute 'enabled' (C:\\Users\\${USER}\\Desktop\\notes.txt)`
    ].join('\n')
    const xml = `<?xml version="1.0"?>\n<root>\n<report>\n<desyncdata>${body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</desyncdata>\n</report>\n</root>\n`
    await writeFile(join(w.simsFolder, 'lastException_123.txt'), xml)
  }

  it('previews, builds, lists, fixes to version 2 under one budget, and keeps v1 when a fix fails', async () => {
    const w = await makeWorld()
    const prompt = `Make homework faster. My save is C:\\Users\\${USER}\\Documents\\Electronic Arts\\The Sims 4\\Saves\\Slot_00000002.save and Tray\\house.trayitem, mail ${USER.toLowerCase()}@example.com`
    const preview = await w.handlers['maker:preview']({ prompt })
    expectClean(preview.text)
    w.replies.push({ status: 'text', text: modReply(), usage: usage(1000, 1000) })
    const built = await w.handlers['maker:build']({ previewId: preview.id })
    expect(built.status).toBe('ready')
    if (built.status !== 'ready') return
    expectClean(w.calls[0]!.messages[0]!.content)
    expect(built.project).toMatchObject({ id: preview.projectId, version: 1, status: 'ready', hasScript: true, kind: 'script' })
    expect(built.project.files.map((f) => f.name)).toEqual(['sims_helper_fast_homework.ts4script'])
    expectClean(built.project.prompt)

    const listed = await w.handlers['maker:list']()
    expect(listed.map((p) => p.id)).toEqual([preview.projectId])

    await writeException(w)
    const fixPreview = await w.handlers['maker:fix-preview']({ projectId: built.project.id })
    expect(fixPreview).not.toBeNull()
    if (fixPreview === null) return
    expect(fixPreview.logFile).toBe('lastException_123.txt')
    expect(fixPreview.eligibility).toEqual({ kind: 'ok' })
    expectClean(fixPreview.text)
    expect(fixPreview.text).toContain('AttributeError')

    // A failed fix keeps everything v1 had.
    w.replies.push({ status: 'failed', why: 'cut-off', usage: usage(1000, 1000) })
    expect(await w.handlers['maker:fix']({ previewId: fixPreview.id })).toMatchObject({ status: 'failed', why: 'cut-off' })
    const afterFail = (await w.handlers['maker:list']())[0]!
    expect(afterFail).toMatchObject({ version: 1, status: 'ready', files: built.project.files })
    expect(afterFail.lastError).not.toBeNull()

    const second = await w.handlers['maker:fix-preview']({ projectId: built.project.id })
    expect(second).not.toBeNull()
    if (second === null) return
    w.replies.push({
      status: 'text',
      text: modReply({ pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: FIXED_PY }] }),
      usage: usage(1000, 1000)
    })
    const fixed = await w.handlers['maker:fix']({ previewId: second.id })
    expect(fixed.status).toBe('ready')
    if (fixed.status !== 'ready') return
    expect(fixed.project).toMatchObject({ id: built.project.id, version: 2, status: 'ready', lastError: null })
    expect(fixed.project.files[0]!.sha256).not.toBe(built.project.files[0]!.sha256)
    // Three calls, all billed to the one project.
    expect(fixed.project.spentCents).toBe(9)
    expect(await spent(w)).toBe(9)

    const fixCall = w.calls[2]!
    expect(fixCall.messages[0]!.content).toBe(second.text)
    expectClean(fixCall.messages[0]!.content)
    expect(fixCall.messages[0]!.content).toContain('AttributeError')
    expect(fixCall.messages[0]!.content).toContain(INIT_PY.trim().split('\n')[0]!)

    // The used preview, and a preview of the version before, are never sent.
    expect(await w.handlers['maker:fix']({ previewId: second.id })).toMatchObject({ status: 'failed', projectId: null })
    expect(w.calls).toHaveLength(3)
  })

  it('names an MCCC log by a label with no user name in it, in the preview and what is sent', async () => {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    const dir = join(w.simsFolder, 'Mods', `MCCC_${USER}`)
    await mkdir(dir, { recursive: true })
    const body = `Traceback (most recent call last):\n  File "sims_helper_fast_homework/__init__.py", line 2, in tick\nAttributeError: boom`
    await writeFile(join(dir, 'mc_lastexception.html'), `<html><body><pre>${body}</pre></body></html>`)
    const preview = await w.handlers['maker:fix-preview']({ projectId: built.project.id })
    expect(preview).not.toBeNull()
    expectClean(preview!.logFile)
    expectClean(preview!.text)
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:fix']({ previewId: preview!.id })
    expect(w.calls[1]!.messages[0]!.content).toBe(preview!.text)
  })

  it('has no fix preview when what would be sent still holds something private', async () => {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    const file = join(w.stateDir, 'maker-projects.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.projects[0].project.prompt = 'Make homework faster, see C:\\Users\\Someone\\Desktop\\notes.txt'
    await writeFile(file, JSON.stringify(raw))
    await writeException(w)
    expect(await w.handlers['maker:fix-preview']({ projectId: built.project.id })).toBeNull()
  })

  it('two fixes of one version at once pay for one call', async () => {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    await writeException(w)
    const a = (await w.handlers['maker:fix-preview']({ projectId: built.project.id }))!
    const b = (await w.handlers['maker:fix-preview']({ projectId: built.project.id }))!
    const fixedReply = { status: 'text', text: modReply({ pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: FIXED_PY }] }), usage: usage(100, 100) } as const
    w.replies.push(fixedReply, fixedReply)
    const results = await Promise.all([w.handlers['maker:fix']({ previewId: a.id }), w.handlers['maker:fix']({ previewId: b.id })])
    expect(results.map((r) => r.status).sort()).toEqual(['failed', 'ready'])
    expect(w.calls).toHaveLength(2)
  })

  it('a fix preview made before a newer version is refused', async () => {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    await writeException(w)
    const a = (await w.handlers['maker:fix-preview']({ projectId: built.project.id }))!
    const b = (await w.handlers['maker:fix-preview']({ projectId: built.project.id }))!
    w.replies.push({ status: 'text', text: modReply({ pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: FIXED_PY }] }), usage: usage(100, 100) })
    expect((await w.handlers['maker:fix']({ previewId: a.id })).status).toBe('ready')
    expect(await w.handlers['maker:fix']({ previewId: b.id })).toMatchObject({ status: 'failed', why: 'error' })
    expect(w.calls).toHaveLength(2)
  })

  it('has no fix preview for an unknown project, an unbuilt one, or when no log is there', async () => {
    const w = await makeWorld()
    expect(await w.handlers['maker:fix-preview']({ projectId: 'm-20261126-143000-zzzz' })).toBeNull()
    expect(await w.handlers['maker:fix-preview']({ projectId: '../etc' })).toBeNull()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    expect(await w.handlers['maker:fix-preview']({ projectId: built.project.id })).toBeNull()
    const failed = await buildWith(w, { status: 'failed', why: 'offline' })
    if (failed.status !== 'failed' || failed.projectId === null) throw new Error('expected a failed build with an id')
    expect(await w.handlers['maker:fix-preview']({ projectId: failed.projectId })).toBeNull()
  })

  it('a damaged projects file is never written over, and nothing is spent on it', async () => {
    const w = await makeWorld()
    await mkdir(w.stateDir, { recursive: true })
    await writeFile(join(w.stateDir, 'maker-projects.json'), '{"version":1,"projects":[{"bad":true}]}')
    expect(await w.handlers['maker:list']()).toEqual([])
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework faster' })
    expect(await w.handlers['maker:build']({ previewId: preview.id })).toMatchObject({ status: 'failed', why: 'error' })
    expect(w.calls).toHaveLength(0)
    expect(await readFile(join(w.stateDir, 'maker-projects.json'), 'utf8')).toBe('{"version":1,"projects":[{"bad":true}]}')
  })
})

describe('the projects store', () => {
  const store = (w: World) => createMakerStore({ gate: w.ctx.gate, paths: w.ctx.paths })
  const projectsFile = (w: World) => join(w.stateDir, 'maker-projects.json')

  async function builtWorld(): Promise<{ w: World; id: string; raw: { version: number; projects: Record<string, any>[] } }> {
    const w = await makeWorld()
    const built = await buildWith(w, { status: 'text', text: modReply(), usage: usage(100, 100) })
    if (built.status !== 'ready') throw new Error('not built')
    const raw = JSON.parse(await readFile(projectsFile(w), 'utf8'))
    return { w, id: built.project.id, raw }
  }

  it.each([
    ['hasScript disagrees with the files', (p: Record<string, any>) => void (p['project'].hasScript = false)],
    [
      'two files share a name in another letter case',
      (p: Record<string, any>) =>
        void (p['project'].files = [p['project'].files[0], { ...p['project'].files[0], name: 'SIMS_HELPER_FAST_HOMEWORK.ts4script' }])
    ],
    ['no payload but a built version', (p: Record<string, any>) => void (p['payload'] = null)],
    ['packed files of another version', (p: Record<string, any>) => void (p['artifactVersion'] = 2)],
    ['a slug the payload does not have', (p: Record<string, any>) => void (p['slug'] = 'other_mod')],
    ['an installed version with nothing installed', (p: Record<string, any>) => void (p['installedVersion'] = 1)],
    ['an installed folder with no installed version', (p: Record<string, any>) => void (p['project'].installedFolder = 'Sims Helper - X')],
    [
      'a version payload that is not the payload',
      (p: Record<string, any>) => void (p['versionPayloads'] = { '1': { ...p['payload'], summary: 'Something else.' } })
    ],
    ['no version payloads at all', (p: Record<string, any>) => void delete p['versionPayloads']]
  ])('reports a project file as damaged when %s', async (_name, spoil) => {
    const { w, raw } = await builtWorld()
    spoil(raw.projects[0]!)
    await writeFile(projectsFile(w), JSON.stringify(raw))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it('reports a draft with built files or an install as damaged', async () => {
    const w = await makeWorld()
    w.replies.push({ status: 'failed', why: 'offline' })
    const failed = await w.handlers['maker:build']({ previewId: (await w.handlers['maker:preview']({ prompt: 'Make homework faster' })).id })
    if (failed.status !== 'failed') throw new Error('expected a failed build')
    const raw = JSON.parse(await readFile(projectsFile(w), 'utf8'))
    expect(await store(w).list()).toMatchObject({ ok: true })
    raw.projects[0].project.version = 1
    await writeFile(projectsFile(w), JSON.stringify(raw))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it.each([
    ['no key', null],
    ['an empty key', ''],
    ['a blank key', '   ']
  ])('reports an unfinished draft with %s as damaged', async (_name, key) => {
    const w = await makeWorld()
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:build']({ previewId: (await w.handlers['maker:preview']({ prompt: 'Make homework faster' })).id })
    const raw = JSON.parse(await readFile(projectsFile(w), 'utf8'))
    expect(await store(w).list()).toMatchObject({ ok: true })
    raw.projects[0].draftPromptKey = key
    await writeFile(projectsFile(w), JSON.stringify(raw))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it('reports an unfinished draft whose key is not the key of its prompt as damaged', async () => {
    const w = await makeWorld()
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:build']({ previewId: (await w.handlers['maker:preview']({ prompt: 'make homework faster' })).id })
    const raw = JSON.parse(await readFile(projectsFile(w), 'utf8'))
    expect(raw.projects[0].project.prompt).toBe('make homework faster')
    expect(await store(w).list()).toMatchObject({ ok: true })
    raw.projects[0].draftPromptKey = 'different prompt'
    await writeFile(projectsFile(w), JSON.stringify(raw))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it('reads back the draft a failed build left for a long, mixed-case, oddly spaced prompt', async () => {
    const w = await makeWorld()
    const prompt = `  Make   HOMEWORK\n\tgo  Twice as FAST  ${'and Also Keep It Quiet   '.repeat(80)}`
    w.replies.push({ status: 'failed', why: 'offline' })
    await w.handlers['maker:build']({ previewId: (await w.handlers['maker:preview']({ prompt })).id })
    const listed = await store(w).list()
    expect(listed).toMatchObject({ ok: true })
    if (listed.ok) expect(listed.projects).toHaveLength(1)
    // A retry of the same idea in other spacing and letter case finds that draft.
    const again = await w.handlers['maker:preview']({ prompt: prompt.toLowerCase().replace(/\s+/g, ' ') })
    if (listed.ok) expect(again.projectId).toBe(listed.projects[0]!.project.id)
  })

  it('an update whose change refuses reports rejected, never ok', async () => {
    const { w, id } = await builtWorld()
    expect(await store(w).update(id, () => null)).toEqual({ ok: false, why: 'rejected' })
  })

  it('refuses a hard-linked projects file', async () => {
    const { w } = await builtWorld()
    await link(projectsFile(w), join(w.root, 'alias.json'))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it('refuses a linked projects file even when its bytes are good', async () => {
    const { w } = await builtWorld()
    const outside = join(w.root, 'outside.json')
    await rename(projectsFile(w), outside)
    await symlink(outside, projectsFile(w))
    expect(await store(w).list()).toEqual({ ok: false, damaged: true })
  })

  it.each([
    ['the artifacts folder', (w: World, _id: string) => join(w.stateDir, 'maker-artifacts')],
    ['the project folder', (w: World, id: string) => join(w.stateDir, 'maker-artifacts', id)],
    ['the version folder', (w: World, id: string) => join(w.stateDir, 'maker-artifacts', id, 'v1')]
  ])('refuses packed files reached through a link at %s, even with the right bytes', async (_name, at) => {
    const { w, id } = await builtWorld()
    const dir = at(w, id)
    const outside = join(w.root, 'outside-dir')
    await rename(dir, outside)
    await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir')
    const got = await store(w).get(id)
    if (!got.ok || got.stored === null) throw new Error('no project')
    const read = await store(w).readArtifacts(id, 1, got.stored.project.files)
    expect(read.ok).toBe(false)
  })

  it('refuses a hard-linked packed file', async () => {
    const { w, id } = await builtWorld()
    const got = await store(w).get(id)
    if (!got.ok || got.stored === null) throw new Error('no project')
    const file = join(w.stateDir, 'maker-artifacts', id, 'v1', got.stored.project.files[0]!.name)
    await link(file, join(w.root, 'alias.ts4script'))
    expect((await store(w).readArtifacts(id, 1, got.stored.project.files)).ok).toBe(false)
  })

  it('surfaces dropped or skipped SimData tunables in the project summary and saved store record', async () => {
    const w = await makeWorld()
    const traitXml = [
      '<I c="Trait" i="trait" m="traits.traits" n="sims_helper_cozy_trait">',
      '  <L n="ages"><E>YOUNGADULT</E></L>',
      '  <T n="trait_type">PERSONALITY</T>',
      '</I>'
    ].join('\n')
    const text = modReply({
      title: 'Cozy Trait',
      summary: 'Adds a cozy personality trait.',
      kind: 'tuning',
      slug: 'cozy_trait',
      pythonFiles: [],
      tuningFiles: [{ path: 'sims_helper_cozy_trait.xml', xml: traitXml, resourceType: 'trait' }],
      stblStrings: []
    })
    const result = await buildWith(w, { status: 'text', text, usage: usage(500, 300) })
    expect(result).toMatchObject({ status: 'ready' })
    if (result.status !== 'ready') return
    expect(result.project.summary).toContain('Adds a cozy personality trait.')
    expect(result.project.summary).toMatch(/could not be included/i)
    const got = await store(w).get(result.project.id)
    expect(got.ok).toBe(true)
    if (!got.ok || got.stored === null) throw new Error('no project')
    expect(got.stored.simDataWarnings).toBeDefined()
    expect(got.stored.simDataWarnings!.some((w) => w.includes('ages'))).toBe(true)
  })

  it('serializes writeArtifacts on the store task line alongside update', async () => {
    const { w, id } = await builtWorld()
    const events: string[] = []
    let releaseUpdate!: () => void
    let markUpdateStarted!: () => void
    const updateStarted = new Promise<void>((resolve) => (markUpdateStarted = resolve))
    const gate = w.ctx.gate
    const wrappedGate: typeof gate = {
      run: async (plan) => {
        const isProjectsWrite = plan.ops.some((op) => op.op === 'write' && op.path.endsWith('maker-projects.json'))
        if (isProjectsWrite && events.length === 0) {
          events.push('update-start')
          markUpdateStarted()
          await new Promise<void>((r) => (releaseUpdate = r))
          events.push('update-end')
        } else if (plan.ops.some((op) => op.op === 'write' && op.path.includes('maker-artifacts'))) {
          events.push('artifact-write')
        }
        return await gate.run(plan)
      }
    }
    const s = createMakerStore({ gate: wrappedGate, paths: w.ctx.paths })
    const p1 = s.update(id, (cur) => cur)
    await updateStarted
    const p2 = s.writeArtifacts(id, 2, [{ name: 'sims_helper_fast_homework.ts4script', bytes: new Uint8Array([1, 2, 3]) }])
    await new Promise((r) => setTimeout(r, 20))
    expect(events).toEqual(['update-start'])
    releaseUpdate()
    await Promise.all([p1, p2])
    expect(events).toEqual(['update-start', 'update-end', 'artifact-write'])
  })
})
