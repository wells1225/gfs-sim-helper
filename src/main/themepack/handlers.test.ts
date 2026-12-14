// @vitest-environment node
// The Theme Pack handlers against the real context: real gate, safety, journal, budget, planner, build, admission,
// store and install, with only the paid call faked. A gameplay-only pack goes from her idea to her game and back out.
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcInvoke } from '../../shared/ipc.ts'
import { THEMEPACK_READY } from '../../shared/model.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext, MakerMessage, MakerReply, MakerUsage } from '../ports.ts'
import { createContext } from '../services.ts'
import type { ThemePackObjectSource } from './build.ts'
import { completeDraftBuild, themePackHandlers, type ThemePackChannel, type ThemePackHandlerOptions } from './handlers.ts'
import { generatePackObjectSources } from './objects/index.ts'
import { chairInput, lampInput } from './objects/test-fixtures.ts'
import { buildOutlineSystemPrompt, buildTuningSystemPrompt, scriptSlugOf } from './planner/prompts.ts'
import { OBJECTS, TUNINGS, TUNING_XML, outlineJson } from './planner/test-fixtures.ts'
import { createThemePackStore } from './store.ts'

const IDEA = 'A cozy cabin theme pack with a trait for sims who love cozy places and a warm glow moodlet'
const USAGE: MakerUsage = { inputTokens: 1_000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const NOT_STARTED = { status: 'refused', refusal: { why: 'not-started' } }
const NOTHING_TO_DO = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
const GAMEPLAY_ONLY = TUNINGS.filter((t) => t.id !== 'sit-snug')

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

type Answer = (kind: 'outline' | 'tuning' | 'script', name: string | undefined) => MakerReply | Promise<MakerReply>

interface World {
  simsFolder: string
  stateDir: string
  ctx: AppContext
  calls: MakerMessage[]
  handlers(answer?: Answer, enabled?: boolean, generateObjects?: ThemePackHandlerOptions['generateObjects']): ReturnType<typeof themePackHandlers>
}

/** A 3D maker that cannot make anything, so a pack with objects stays a saved draft. */
const cannotMake: NonNullable<ThemePackHandlerOptions['generateObjects']> = () => {
  throw new Error('the 3D maker is not available')
}

const text = (body: string): MakerReply => ({ status: 'text', text: body, usage: USAGE })

/** A model that plans a pack of gameplay only: no objects, a trait and a moodlet. */
const gameplayOnly: Answer = (kind, name) => {
  if (kind === 'outline') return text(outlineJson({ objects: [], tunings: GAMEPLAY_ONLY }))
  if (kind === 'tuning') return text(TUNING_XML[name!]!)
  return { status: 'failed', why: 'error' }
}

async function makeWorld(key: 'set' | 'not-set' = 'set'): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-tp-handlers-')))
  roots.push(root)
  const userHome = join(root, 'Users', 'Lila')
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
  await mkdir(join(simsFolder, 'saves'), { recursive: true })
  await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
  await writeFile(join(simsFolder, 'saves', 'Slot_00000002.save'), 'precious save data')
  const paths = appPaths({ localAppData: join(userHome, 'AppData', 'Local'), appData: join(userHome, 'AppData', 'Roaming'), desktopDir: join(userHome, 'Desktop'), env: {} })
  const host: Host = {
    documentsDir,
    env: { USERNAME: 'Lila', USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => [],
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  const ctx = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 30, 12, 0, tick++)) },
    newId: () => `20261130-120000-${String(++seq).padStart(4, '0')}`,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (t) => Buffer.from(t, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null,
    pickImage: async () => null
  })
  ctx.keyStore = { ...ctx.keyStore, status: async () => key }
  const outlineSystem = buildOutlineSystemPrompt()
  const tuningSystem = buildTuningSystemPrompt()
  const calls: MakerMessage[] = []
  return {
    simsFolder,
    stateDir: paths.stateDir,
    ctx,
    calls,
    handlers: (answer = gameplayOnly, enabled = true, generateObjects) =>
      themePackHandlers(ctx, {
        enabled,
        ...(generateObjects !== undefined ? { generateObjects } : {}),
        async callModel(message) {
          calls.push(message)
          const kind = message.system === outlineSystem ? 'outline' : message.system === tuningSystem ? 'tuning' : 'script'
          const name = /Write this tuning: i="[^"]+" c="[^"]+" n="([^"]+)"/.exec(message.messages[0]!.content)?.[1]
          return await answer(kind, name)
        }
      })
  }
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  async function walk(at: string): Promise<void> {
    for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) await walk(path)
      else out.push(relative(dir, path).split('\\').join('/'))
    }
  }
  await walk(dir)
  return out.sort()
}

/** A model that plans a pack with an armchair and a lamp, a trait and a moodlet, and a script when asked for one. */
function withObjects(script: { packId: string | null } | null = null): Answer {
  return (kind, name) => {
    if (kind === 'outline') {
      return text(outlineJson({ objects: OBJECTS, tunings: GAMEPLAY_ONLY, ...(script ? { needsScript: true, scriptSummary: 'Light the lanterns at dusk.' } : {}) }))
    }
    if (kind === 'tuning') return text(TUNING_XML[name!]!)
    if (script?.packId) {
      const slug = scriptSlugOf(script.packId)
      return text(
        JSON.stringify({
          title: 'Cozy Cabin script',
          summary: 'Makes the cabin cozy.',
          kind: 'script',
          slug,
          pythonFiles: [{ path: `sims_helper_${slug}/__init__.py`, source: 'GREETING = "cozy"\n' }],
          tuningFiles: [],
          stblStrings: []
        })
      )
    }
    return { status: 'failed', why: 'error' }
  }
}

/** As withObjects, with the armchair linked to its own GameObject tuning. */
function withChairTuning(script: { packId: string | null } | null = null): Answer {
  const chair = { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: 'cozy_cabin:object_chair', summary: 'The plaid chair.', usesStrings: [], usesTunings: [] }
  const base = withObjects(script)
  return (kind, name) => {
    if (kind === 'outline') {
      return text(
        outlineJson({
          objects: [{ ...OBJECTS[0], tuningId: 'chair-tuning' }, OBJECTS[1]],
          tunings: [...GAMEPLAY_ONLY, chair],
          ...(script ? { needsScript: true, scriptSummary: 'Light the lanterns at dusk.' } : {})
        })
      )
    }
    if (kind === 'tuning' && name === chair.name) return text(`<I c="GameObject" i="object" m="objects.game_object" n="${chair.name}" s="0"/>`)
    return base(kind, name)
  }
}

/** What Studio 3D would hand over for the planned armchair and lamp: real measured donors, boxes inside them. */
function madeObjects(): ThemePackObjectSource[] {
  const made = (id: string, input: ReturnType<typeof lampInput>): ThemePackObjectSource => {
    const spec = OBJECTS.find((o) => o.id === id)!
    return { id, title: spec.title, description: spec.description, price: spec.price, lods: input.lods, swatches: input.swatches, donor: input.donor }
  }
  return [made('plaid-chair', chairInput()), made('lantern-lamp', lampInput())]
}

/** Previews and plans one idea; the preview must be eligible. */
async function previewAndPlan(h: ReturnType<typeof themePackHandlers>, idea = IDEA) {
  const preview = await h['themepack:preview']({ idea })
  expect(preview.eligibility).toEqual({ kind: 'ok' })
  return { preview, outcome: await h['themepack:plan']({ previewId: preview.id }) }
}

describe('themePackHandlers ready flag and disabled guard', () => {
  it('ships enabled in v0.7.0 after Gate 3 and live 1.130 checks passed', () => {
    expect(THEMEPACK_READY).toBe(true)
  })

  it('answers not-ready on every channel when disabled, sends nothing and writes nothing', async () => {
    const w = await makeWorld()
    const h = w.handlers(gameplayOnly, false)
    const answers: { [C in ThemePackChannel]: IpcInvoke[C]['res'] } = {
      'themepack:status': await h['themepack:status'](),
      'themepack:list': await h['themepack:list'](),
      'themepack:preview': await h['themepack:preview']({ idea: IDEA }),
      'themepack:plan': await h['themepack:plan']({ previewId: 'tpp-anything' }),
      'themepack:cancel': await h['themepack:cancel']({ packId: 'tp-20261130-120000-abcd' }),
      'themepack:install': await h['themepack:install']({ packId: 'tp-20261130-120000-abcd' }),
      'themepack:delete': await h['themepack:delete']({ packId: 'tp-20261130-120000-abcd' }),
      'themepack:build': await h['themepack:build']({ packId: 'tp-20261130-120000-abcd' })
    }
    expect(answers['themepack:status']).toEqual({ ready: false, hasKey: false, budget: null })
    expect(answers['themepack:list']).toEqual([])
    expect(answers['themepack:preview']).toMatchObject({ id: '', eligibility: { kind: 'not-ready' } })
    expect(answers['themepack:plan']).toEqual({ status: 'not-ready' })
    expect(answers['themepack:cancel']).toEqual({ status: 'nothing-running' })
    expect(answers['themepack:install']).toEqual(NOT_STARTED)
    expect(answers['themepack:delete']).toEqual(NOT_STARTED)
    expect(answers['themepack:build']).toEqual({ status: 'not-ready' })
    expect(w.calls).toEqual([])
    expect(await filesUnder(w.stateDir)).toEqual([])
  })

  it('is on by default when enabled is omitted', async () => {
    const w = await makeWorld()
    const h = themePackHandlers(w.ctx)
    const status = await h['themepack:status']()
    expect(status.ready).toBe(true)
    expect(status.hasKey).toBe(true)
    expect(status.budget).toMatchObject({ monthlyCapReached: false, damaged: false })
  })
})

describe('themePackHandlers', () => {
  it('reports the key and the monthly budget', async () => {
    const w = await makeWorld()
    const status = await w.handlers()['themepack:status']()
    expect(status.ready).toBe(true)
    expect(status.hasKey).toBe(true)
    expect(status.budget).toMatchObject({ monthlyCapReached: false, damaged: false })
    const noKey = await (await makeWorld('not-set')).handlers()['themepack:status']()
    expect(noKey.hasKey).toBe(false)
  })

  it('previews without sending anything, and refuses ideas that do not fit or have no key', async () => {
    const w = await makeWorld()
    const h = w.handlers()
    const ok = await h['themepack:preview']({ idea: IDEA })
    expect(ok.id).toMatch(/^tpp-/)
    expect(ok.packId).toMatch(/^tp-20261130-/)
    expect(ok.text).toBe(IDEA)
    expect(ok.firstStepMaxCents).toBeGreaterThan(0)
    expect(ok.packCapCents).toBeGreaterThanOrEqual(ok.firstStepMaxCents)

    const empty = await h['themepack:preview']({ idea: '   ' })
    expect(empty.id).toBe('')
    expect(empty.eligibility.kind).toBe('refused')

    const noKey = await (await makeWorld('not-set')).handlers()['themepack:preview']({ idea: IDEA })
    expect(noKey.id).toBe('')
    expect(noKey.eligibility).toMatchObject({ kind: 'ask-tyler' })
    expect(w.calls).toEqual([])
  })

  it('takes a preview once, and refuses one it never gave', async () => {
    const w = await makeWorld()
    const h = w.handlers()
    expect(await h['themepack:plan']({ previewId: 'tpp-made-up' })).toEqual({ status: 'not-ready' })
    const { preview, outcome } = await previewAndPlan(h)
    expect(outcome.status).toBe('ready')
    expect(await h['themepack:plan']({ previewId: preview.id })).toEqual({ status: 'not-ready' })
  })

  it('plans, builds, checks and saves a gameplay-only pack, which goes into her game and comes out with one Undo', async () => {
    const w = await makeWorld()
    const h = w.handlers()
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'ready') throw new Error(JSON.stringify(outcome))
    expect(outcome.pack).toMatchObject({ title: 'Cozy Cabin', status: 'ready', objectCount: 0, tuningCount: 2, hasScript: false, installedFolder: null })
    expect(outcome.pack.items).toEqual([
      { kind: 'gameplay', tuningType: 'trait' },
      { kind: 'gameplay', tuningType: 'buff' }
    ])
    expect(outcome.spentCents).toBeGreaterThan(0)
    expect(w.calls).toHaveLength(3) // the outline, then one call per tuning
    const packId = outcome.pack.packId

    const listed = await h['themepack:list']()
    expect(listed.map((p) => [p.packId, p.status])).toEqual([[packId, 'ready']])

    const installed = await h['themepack:install']({ packId })
    if (installed.status !== 'done') throw new Error(JSON.stringify(installed))
    expect(installed.entry.action).toBe('install-mod')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([`Sims Helper - Cozy Cabin/${packId}.package`])
    const inGame = (await h['themepack:list']())[0]!
    expect(inGame).toMatchObject({ status: 'installed', installedFolder: 'Sims Helper - Cozy Cabin', lastEntryId: installed.entry.id })
    // Never deleted while it is in her game.
    expect(await h['themepack:delete']({ packId })).toEqual(NOT_STARTED)

    const undone = await w.ctx.safety.undo(installed.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await h['themepack:list']())[0]).toMatchObject({ status: 'ready', installedFolder: null, lastEntryId: null })

    expect(await h['themepack:delete']({ packId })).toEqual(NOTHING_TO_DO)
    expect(await h['themepack:list']()).toEqual([])
  })

  it('saves a pack with objects as a plan that cannot go into her game yet when its objects cannot be made', async () => {
    const w = await makeWorld()
    const h = w.handlers(withObjects(), true, cannotMake)
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'draft') throw new Error(JSON.stringify(outcome))
    expect(outcome.pack).toMatchObject({ status: 'draft', objectCount: 2, tuningCount: 2 })
    expect(outcome.pack.items.slice(0, 2)).toEqual([
      { kind: 'object', template: 'armchair', isLamp: false },
      { kind: 'object', template: 'lamp', isLamp: true }
    ])
    const packId = outcome.pack.packId
    // Every paid part of the plan is kept, so making the objects later never pays Claude again.
    const store = createThemePackStore({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })
    const draft = await store.readDraft(packId)
    if (!draft.ok) throw new Error(JSON.stringify(draft))
    expect(draft.draft).toMatchObject({ format: 1, packId, spentCents: outcome.spentCents })
    expect(draft.draft.tunings.map((t) => [t.id, t.xml])).toEqual(GAMEPLAY_ONLY.map((t) => [t.id, TUNING_XML[t.name]]))
    expect(draft.draft.objectSpecs.map((o) => [o.id, o.template, o.title, o.price, o.prompt])).toEqual(
      OBJECTS.map((o) => [o.id, o.template, o.title, o.price, o.prompt])
    )
    expect(draft.draft.script).toBeUndefined()
    expect((await h['themepack:list']()).map((p) => p.status)).toEqual(['draft'])
    expect(await h['themepack:install']({ packId })).toEqual(NOTHING_TO_DO)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])

    // An object's own tuning counts as that object, never as a gameplay tweak: the count matches the items she sees.
    const seeded = await store.update(packId, (current) =>
      current === null
        ? null
        : {
            ...current,
            manifest: {
              ...current.manifest,
              objects: current.manifest.objects.map((o, i) => (i === 0 ? { ...o, tuningId: 'armchair-object' } : o)),
              tunings: [...current.manifest.tunings, { id: 'armchair-object', tuningType: 'object', tuningClass: 'Object', name: 'cozy_cabin:object_armchair' }]
            }
          }
    )
    expect(seeded).toMatchObject({ ok: true })
    const [listed] = await h['themepack:list']()
    expect(listed).toMatchObject({ objectCount: 2, tuningCount: 2 })
    expect(listed!.items.filter((item) => item.kind === 'gameplay')).toHaveLength(listed!.tuningCount)

    // A draft can be planned again under the same pack; a built pack cannot.
    const again = await h['themepack:preview']({ idea: IDEA, packId })
    expect(again).toMatchObject({ packId, eligibility: { kind: 'ok' } })
  })

  it('builds a saved draft once its objects are made, from the paid plan alone, into a pack that goes into her game', async () => {
    const w = await makeWorld()
    const script = { packId: null as string | null }
    const h = w.handlers(withObjects(script), true, cannotMake)
    const preview = await h['themepack:preview']({ idea: IDEA })
    script.packId = preview.packId
    const outcome = await h['themepack:plan']({ previewId: preview.id })
    if (outcome.status !== 'draft') throw new Error(JSON.stringify(outcome))
    const packId = outcome.pack.packId
    expect(outcome.pack).toMatchObject({ status: 'draft', objectCount: 2, tuningCount: 2, hasScript: true })
    const paidCalls = w.calls.length
    expect(paidCalls).toBe(4) // the outline, one call per tuning, and the script

    const store = createThemePackStore({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })
    const draft = await store.readDraft(packId)
    if (!draft.ok) throw new Error(JSON.stringify(draft))
    expect(draft.draft.script).toEqual({ path: `sims_helper_${scriptSlugOf(packId)}/__init__.py`, file: draft.manifest.script!.file, source: 'GREETING = "cozy"\n' })

    // Objects that do not fit the plan build nothing and keep the draft.
    expect(await completeDraftBuild(store, packId, madeObjects().slice(0, 1))).toEqual({ ok: false, why: 'not-built' })
    expect((await store.readDraft(packId)).ok).toBe(true)

    const built = await completeDraftBuild(store, packId, madeObjects())
    if (!built.ok) throw new Error(JSON.stringify(built))
    expect(built.stored).toMatchObject({ version: 1, draft: null, manifest: draft.manifest })
    expect(built.stored.versionFiles['1']!.map((f) => f.name).sort()).toEqual([`${packId}.package`, draft.manifest.script!.file].sort())
    expect(w.calls).toHaveLength(paidCalls)
    expect(await completeDraftBuild(store, packId, madeObjects())).toEqual({ ok: false, why: 'already-made' })

    const [listed] = await h['themepack:list']()
    expect(listed).toMatchObject({ packId, status: 'ready', objectCount: 2, hasScript: true })
    const installed = await h['themepack:install']({ packId })
    if (installed.status !== 'done') throw new Error(JSON.stringify(installed))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(
      [`Sims Helper - Cozy Cabin/${packId}.package`, `Sims Helper - Cozy Cabin/${draft.manifest.script!.file}`].sort()
    )
    expect(w.calls).toHaveLength(paidCalls)
  })

  it('refuses to build a draft whose saved plan is missing or was changed', async () => {
    const w = await makeWorld()
    const h = w.handlers(withObjects(), true, cannotMake)
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'draft') throw new Error(JSON.stringify(outcome))
    const packId = outcome.pack.packId
    const store = createThemePackStore({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })
    const path = join(w.stateDir, 'themepack-artifacts', packId, 'draft', 'plan.json')
    await writeFile(path, '{}')
    expect(await completeDraftBuild(store, packId, madeObjects())).toEqual({ ok: false, why: 'tampered' })
    await rm(path)
    expect(await completeDraftBuild(store, packId, madeObjects())).toEqual({ ok: false, why: 'missing' })
    expect(await completeDraftBuild(store, 'tp-20261130-120000-none', madeObjects())).toEqual({ ok: false, why: 'missing' })
    expect((await h['themepack:list']()).map((p) => p.status)).toEqual(['draft'])

    // Deleting the draft pack takes its saved plan with it.
    expect(await h['themepack:delete']({ packId })).toEqual(NOTHING_TO_DO)
    expect(await filesUnder(join(w.stateDir, 'themepack-artifacts'))).toEqual([])
  })

  it('makes the objects of a planned pack and builds it at once: chair with its own tuning, lamp, trait and script, into her game and out', async () => {
    const w = await makeWorld()
    const script = { packId: null as string | null }
    const h = w.handlers(withChairTuning(script))
    const preview = await h['themepack:preview']({ idea: IDEA })
    script.packId = preview.packId
    const outcome = await h['themepack:plan']({ previewId: preview.id })
    if (outcome.status !== 'ready') throw new Error(JSON.stringify(outcome))
    const packId = outcome.pack.packId
    expect(outcome.pack).toMatchObject({ status: 'ready', objectCount: 2, tuningCount: 2, hasScript: true, installedFolder: null })
    expect(outcome.pack.items.slice(0, 2)).toEqual([
      { kind: 'object', template: 'armchair', isLamp: false },
      { kind: 'object', template: 'lamp', isLamp: true }
    ])
    const paidCalls = w.calls.length
    expect(paidCalls).toBe(5) // the outline, one call per tuning (the chair's own included), and the script

    // Built from the saved plan: the draft is gone and version 1 holds the package and the script.
    const store = createThemePackStore({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })
    const got = await store.get(packId)
    if (!got.ok || got.stored === null) throw new Error('the pack was not saved')
    expect(got.stored).toMatchObject({ version: 1, draft: null })
    expect(got.stored.manifest.objects[0]).toMatchObject({ id: 'plaid-chair', tuningId: 'chair-tuning', swatches: 3 })
    const scriptFile = got.stored.manifest.script!.file
    expect(got.stored.versionFiles['1']!.map((f) => f.name).sort()).toEqual([`${packId}.package`, scriptFile].sort())

    const installed = await h['themepack:install']({ packId })
    if (installed.status !== 'done') throw new Error(JSON.stringify(installed))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([`Sims Helper - Cozy Cabin/${packId}.package`, `Sims Helper - Cozy Cabin/${scriptFile}`].sort())
    expect((await h['themepack:list']())[0]).toMatchObject({ status: 'installed', lastEntryId: installed.entry.id })
    const undone = await w.ctx.safety.undo(installed.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(w.calls).toHaveLength(paidCalls)
  })

  it('keeps the paid plan when making the objects fails, and Finish building turns it ready with no paid call', async () => {
    const w = await makeWorld()
    let made = 0
    let broken = true
    const h = w.handlers(withChairTuning(), true, (specs) => {
      made += 1
      if (broken) throw new Error('the 3D maker stopped')
      return generatePackObjectSources(specs)
    })
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'draft') throw new Error(JSON.stringify(outcome))
    const packId = outcome.pack.packId
    expect(made).toBe(1)
    const paidCalls = w.calls.length
    const store = createThemePackStore({ gate: w.ctx.gate, paths: w.ctx.paths, clock: w.ctx.clock })
    expect((await store.readDraft(packId)).ok).toBe(true)
    expect((await h['themepack:list']()).map((p) => p.status)).toEqual(['draft'])

    // Still broken: she reads plain words, and the plan stays.
    const failed = await h['themepack:build']({ packId })
    expect(failed).toEqual({ status: 'failed', message: 'Sims Helper could not make the furniture in this pack. Your plan is still saved, so you can try again.' })
    expect((await store.readDraft(packId)).ok).toBe(true)

    broken = false
    const built = await h['themepack:build']({ packId })
    if (built.status !== 'ready') throw new Error(JSON.stringify(built))
    expect(built.pack).toMatchObject({ packId, status: 'ready', objectCount: 2 })
    expect(made).toBe(3)
    expect(w.calls).toHaveLength(paidCalls)
    expect((await h['themepack:list']()).map((p) => p.status)).toEqual(['ready'])

    // Already made: plain words, nothing built again.
    expect(await h['themepack:build']({ packId })).toEqual({ status: 'failed', message: 'This pack is already made. You can add it to your game from the list.' })
    expect(made).toBe(3)
    expect(await h['themepack:build']({ packId: 'Not An Id' })).toEqual({ status: 'not-ready' })
    expect(await h['themepack:build']({ packId: 'tp-20261130-120000-none' })).toEqual({
      status: 'failed',
      message: 'Sims Helper could not find the saved plan for this pack. Start a new pack instead.'
    })
    const installed = await h['themepack:install']({ packId })
    expect(installed.status).toBe('done')
    expect(w.calls).toHaveLength(paidCalls)
  })

  it('never plans again over a pack that is already made', async () => {
    const w = await makeWorld()
    const h = w.handlers()
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'ready') throw new Error(JSON.stringify(outcome))
    const again = await h['themepack:preview']({ idea: IDEA, packId: outcome.pack.packId })
    expect(again).toMatchObject({ id: '', eligibility: { kind: 'not-ready' } })
    expect(await h['themepack:preview']({ idea: IDEA, packId: 'Not An Id' })).toMatchObject({ id: '', eligibility: { kind: 'not-ready' } })
  })

  it('refuses a stale preview without making paid calls when the draft pack was built after previewing', async () => {
    const w = await makeWorld()
    let failObjects = true
    const h = w.handlers(withObjects(), true, (specs) => {
      if (failObjects) throw new Error('object maker busy')
      return madeObjects().filter((m) => specs.some((s) => s.id === m.id))
    })
    const first = await previewAndPlan(h)
    if (first.outcome.status !== 'draft') throw new Error(JSON.stringify(first.outcome))
    const packId = first.outcome.pack.packId

    // Mint a valid preview while the pack is still a draft (version === 0).
    const stalePreview = await h['themepack:preview']({ idea: IDEA, packId })
    expect(stalePreview.eligibility).toEqual({ kind: 'ok' })

    // Build the draft into version 1 before clicking plan on the stale preview.
    failObjects = false
    const built = await h['themepack:build']({ packId })
    expect(built.status).toBe('ready')

    const callsBefore = w.calls.length
    const outcome = await h['themepack:plan']({ previewId: stalePreview.id })
    expect(outcome).toEqual({
      status: 'failed',
      message: 'This pack is already made, so it was not planned again. Start a new pack instead.',
      spentCents: 0
    })
    expect(w.calls).toHaveLength(callsBefore)
  })

  it('cancels a running plan, and refuses a second plan, install, delete or build of that pack while it runs', async () => {
    const w = await makeWorld()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let started!: () => void
    const running = new Promise<void>((resolve) => (started = resolve))
    const h = w.handlers(async (kind, name) => {
      if (kind === 'outline') {
        started()
        await held
      }
      return gameplayOnly(kind, name)
    })
    const first = await h['themepack:preview']({ idea: IDEA })
    const plan = h['themepack:plan']({ previewId: first.id })
    await running
    const packId = first.packId

    const second = await h['themepack:preview']({ idea: IDEA, packId })
    expect(await h['themepack:plan']({ previewId: second.id })).toEqual({ status: 'busy' })
    expect(await h['themepack:install']({ packId })).toEqual(NOT_STARTED)
    expect(await h['themepack:delete']({ packId })).toEqual(NOT_STARTED)
    expect(await h['themepack:build']({ packId })).toEqual({ status: 'not-ready' })

    expect(await h['themepack:cancel']({ packId })).toEqual({ status: 'cancelled' })
    release()
    const outcome = await plan
    expect(outcome.status).toBe('cancelled')
    expect(w.calls).toHaveLength(1) // no tuning call after the cancel
    expect(await h['themepack:cancel']({ packId })).toEqual({ status: 'nothing-running' })
    expect(await h['themepack:list']()).toEqual([])
  })

  it('tells her plainly when Claude sends back something unreadable, and saves nothing', async () => {
    const w = await makeWorld()
    const h = w.handlers((kind) => (kind === 'outline' ? text('not a pack at all') : { status: 'failed', why: 'error' }))
    const { outcome } = await previewAndPlan(h)
    if (outcome.status !== 'failed') throw new Error(JSON.stringify(outcome))
    expect(outcome.message).toBe('Claude did not send back a pack Sims Helper could read, so nothing was made.')
    expect(Object.keys(outcome).sort()).toEqual(['message', 'spentCents', 'status'])
    expect(await h['themepack:list']()).toEqual([])
  })

  it('sends a no-key answer from the model to Tyler', async () => {
    const w = await makeWorld()
    const h = w.handlers(() => ({ status: 'failed', why: 'no-key' }))
    const { outcome } = await previewAndPlan(h)
    expect(outcome).toMatchObject({ status: 'ask-tyler', spentCents: 0 })
  })
})
