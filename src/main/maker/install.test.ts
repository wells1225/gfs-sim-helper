// @vitest-environment node
// Real integration: the real gate, safety, fixes, inventory, rules, prune and recovery, against a temp Sims folder.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FixOutcome, MakerProject } from '../../shared/model.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import { locate } from '../locate/index.ts'
import type { AppContext, MakerMessage, MakerReply } from '../ports.ts'
import { brokenPackage, scriptTooDeep, wrongGamePackage } from '../rules/rules.ts'
import { runScan } from '../scan/index.ts'
import { createContext } from '../services.ts'
import { makerHandlers } from './handlers.ts'
import { safeMakerFolderName } from './install.ts'

const USER = 'LilaSecretUser'
const INIT_PY = 'def tick():\n    return True\n'
const FIXED_PY = 'def tick():\n    return False\n'
const BUFF_XML = `<?xml version="1.0" encoding="utf-8"?>
<I c="Buff" i="buff" m="buffs.buff" n="sims_helper_fast_homework_buff" s="12345678901234567890">
  <T n="visible">True</T>
</I>
`

function mixedReply(source = INIT_PY): string {
  return JSON.stringify({
    title: 'Fast Homework',
    summary: 'Your Sims finish homework twice as fast.',
    kind: 'mixed',
    slug: 'fast_homework',
    pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source }],
    tuningFiles: [{ path: 'sims_helper_fast_homework_buff.xml', xml: BUFF_XML, resourceType: 'buff' }],
    stblStrings: [{ keyName: 'sims_helper_fast_homework_title', text: 'Fast Homework' }]
  })
}

const USED = { inputTokens: 100, outputTokens: 100, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }

interface World {
  root: string
  simsFolder: string
  stateDir: string
  holdingDir: string
  journalDir: string
  ctx: AppContext
  handlers: ReturnType<typeof makerHandlers>
  replies: MakerReply[]
  calls: MakerMessage[]
  processes: string[] | null // null: listing the processes fails
  refuseInstall: boolean // ctx.safety.runAction refuses install-mod plans; set-asides still run for real
}

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

async function makeWorld(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-install-')))
  roots.push(root)
  const userHome = join(root, 'Users', USER)
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
  await mkdir(join(simsFolder, 'saves'), { recursive: true })
  await mkdir(join(simsFolder, 'Tray'), { recursive: true })
  await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
  await writeFile(join(simsFolder, 'saves', 'Slot_00000002.save'), 'precious save data')
  await writeFile(join(simsFolder, 'Tray', 'house.trayitem'), 'precious tray data')
  const paths = appPaths({
    localAppData: join(userHome, 'AppData', 'Local'),
    appData: join(userHome, 'AppData', 'Roaming'),
    desktopDir: join(userHome, 'Desktop'),
    env: {}
  })
  const world = {
    root,
    simsFolder,
    stateDir: paths.stateDir,
    holdingDir: paths.holdingDir,
    journalDir: paths.journalDir,
    replies: [],
    calls: [],
    processes: [],
    refuseInstall: false
  } as unknown as World
  const host: Host = {
    documentsDir,
    env: { USERNAME: USER, USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => {
      if (world.processes === null) throw new Error('cannot list')
      return world.processes
    },
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  const base = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 26, 14, 30, tick++)) },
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
  world.ctx = {
    ...base,
    safety: {
      ...base.safety,
      runAction: async (plan, onProgress) =>
        world.refuseInstall && plan.action === 'install-mod'
          ? { status: 'refused', refusal: { why: 'not-started' } }
          : await base.safety.runAction(plan, onProgress)
    },
    keyStore: {
      ...base.keyStore,
      status: async () => 'set',
      generate: async (message) => {
        world.calls.push(message)
        const next = world.replies.shift()
        if (next === undefined) throw new Error('no reply queued')
        return next
      }
    }
  }
  world.handlers = makerHandlers(world.ctx)
  return world
}

async function buildMixed(w: World): Promise<MakerProject> {
  const preview = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
  w.replies.push({ status: 'text', text: mixedReply(), usage: USED })
  const built = await w.handlers['maker:build']({ previewId: preview.id })
  if (built.status !== 'ready') throw new Error(`not built: ${JSON.stringify(built)}`)
  return built.project
}

async function fixToV2(w: World, projectId: string, source = FIXED_PY): Promise<MakerProject> {
  const home = w.simsFolder
  const body = `Traceback (most recent call last):\n  File "${home}\\Mods\\Sims Helper - Fast Homework\\sims_helper_fast_homework.ts4script\\sims_helper_fast_homework\\__init__.py", line 2, in tick\nAttributeError: boom`
  await writeFile(join(w.simsFolder, 'lastException_1.txt'), `<root><report><desyncdata>${body}</desyncdata></report></root>`)
  const preview = await w.handlers['maker:fix-preview']({ projectId })
  if (preview === null) throw new Error('no fix preview')
  w.replies.push({ status: 'text', text: mixedReply(source), usage: USED })
  const fixed = await w.handlers['maker:fix']({ previewId: preview.id })
  if (fixed.status !== 'ready') throw new Error(`not fixed: ${JSON.stringify(fixed)}`)
  return fixed.project
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  async function walk(at: string): Promise<void> {
    let entries
    try {
      entries = await readdir(at, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) await walk(path)
      else out.push(relative(dir, path).split('\\').join('/'))
    }
  }
  await walk(dir)
  return out.sort()
}

async function savesAndTray(w: World): Promise<string[]> {
  return [
    await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8'),
    await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8'),
    ...(await filesUnder(join(w.simsFolder, 'saves'))),
    ...(await filesUnder(join(w.simsFolder, 'Tray')))
  ]
}

/** A real scan of the folder, and the three findings a bad install would raise. */
async function expectCleanScan(w: World): Promise<void> {
  const located = await locate(w.ctx.host)
  const folder = located.userFolders[0]!
  const result = await runScan(w.ctx.scan, {
    folders: located.userFolders,
    game: located.gameInstall,
    gameRunning: located.gameRunning,
    folder,
    symptom: 'not-sure'
  })
  expect(result.status).toBe('done')
  if (result.status !== 'done') return
  const { scan } = result
  for (const file of scan.inventory.files.filter((f) => f.relPath.startsWith('Sims Helper - '))) expect(file.depth).toBe(1)
  expect(scriptTooDeep(scan)).toEqual([])
  expect(brokenPackage(scan)).toEqual([])
  expect(wrongGamePackage(scan)).toEqual([])
  const bad = scan.findings.filter((f) => ['script-too-deep', 'broken-package', 'wrong-game-package'].includes(f.rule))
  expect(bad).toEqual([])
}

/**
 * Prune reads every journal entry strictly and answers 'unsafe-state' when one fails isValidJournalEntry. With
 * more verified backups than it keeps, a 'done' means it accepted the maker entries and pruned around them.
 */
async function expectPruneRuns(w: World): Promise<void> {
  for (let i = 0; i < 3; i += 1) expect((await w.ctx.safety.createBackup(w.simsFolder)).status).toBe('verified')
  const pruned = await w.ctx.safety.pruneBackups(w.simsFolder)
  expect(pruned.status).toBe('done')
  if (pruned.status === 'done') expect(pruned.removedBackups).toBeGreaterThan(0)
}

function expectDone(outcome: FixOutcome): asserts outcome is Extract<FixOutcome, { status: 'done' }> {
  expect(outcome.status).toBe('done')
}

describe('maker:install', () => {
  it('installs a mixed mod one folder deep, passes the real scan and prune, and undoes cleanly', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const project = await buildMixed(w)
    expect(project.files.map((f) => f.kind)).toEqual(['ts4script', 'package'])

    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    expect(outcome.entry).toMatchObject({ action: 'install-mod', groupId: `maker:${project.id}`, status: 'done' })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'
    ])
    await expectCleanScan(w)

    const listed = (await w.handlers['maker:list']())[0]!
    expect(listed).toMatchObject({ status: 'installed', installedFolder: 'Sims Helper - Fast Homework', lastEntryId: outcome.entry.id })

    // Installing the same version again does nothing.
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })

    await expectPruneRuns(w)

    const undone = await w.ctx.safety.undo(outcome.entry.id)
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(before)

    const afterUndo = (await w.handlers['maker:list']())[0]!
    expect(afterUndo).toMatchObject({ status: 'ready', installedFolder: null })

    // She can install it again.
    expectDone(await w.handlers['maker:install']({ projectId: project.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(2)
  })

  it('sets the old version aside, installs v2 in its own folder, and Undo brings each back', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))

    const v2 = await fixToV2(w, v1.id)
    expect(v2.version).toBe(2)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ installedFolder: 'Sims Helper - Fast Homework' })

    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
    const journal = await w.ctx.safety.listJournal()
    const aside = journal.find((e) => e.action === 'disable-group' && e.groupId === `maker:${v1.id}`)
    expect(aside?.status).toBe('done')
    // v1 is in holding, byte for byte, never overwritten.
    const held = await filesUnder(join(w.holdingDir, aside!.id))
    expect(held).toEqual(v1Files.map((f) => `Mods/${f}`))
    for (const spec of v1.files) {
      const bytes = await readFile(join(w.holdingDir, aside!.id, 'Mods', 'Sims Helper - Fast Homework', spec.name))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(spec.sha256)
    }
    await expectCleanScan(w)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({
      version: 2,
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework v2'
    })

    await expectPruneRuns(w)

    expect((await w.ctx.safety.undo(second.entry.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.ctx.safety.undo(aside!.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    expect(await savesAndTray(w)).toEqual(before)

    // With v1 back in Mods, installing v2 again sets v1 aside again: never two versions side by side.
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
  })

  it('puts the old version back when the new one could not be installed', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))
    await fixToV2(w, v1.id)
    const holdingBefore = await readdir(w.holdingDir)

    w.refuseInstall = true
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    // The staged copy is gone; only the undone set-aside's own folder may stay in holding.
    const journal = await w.ctx.safety.listJournal()
    const aside = journal.find((e) => e.action === 'disable-group')
    expect(aside?.status).toBe('undone')
    const added = (await readdir(w.holdingDir)).filter((name) => !holdingBefore.includes(name) && name !== aside!.id)
    expect(added).toEqual([])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ version: 2, installedFolder: 'Sims Helper - Fast Homework' })

    w.refuseInstall = false
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect((await filesUnder(join(w.simsFolder, 'Mods'))).every((f) => f.startsWith('Sims Helper - Fast Homework v2/'))).toBe(true)
  })

  it('a second fix sets v2 aside and installs v3, and the set-aside versions stay listed', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const v3 = await fixToV2(w, v1.id, 'def tick():\n    return None\n')
    expect(v3.version).toBe(3)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v3/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v3/sims_helper_fast_homework.ts4script'
    ])
    const asides = (await w.ctx.safety.listJournal()).filter((e) => e.action === 'disable-group')
    expect(asides.map((e) => e.status)).toEqual(['done', 'done'])
    const disabled = await w.ctx.fixes.disabledGroups(w.simsFolder)
    expect(disabled.some((g) => g.groupId === `maker:${v1.id}`)).toBe(true)
    await expectCleanScan(w)
  })

  it('never puts a file over one already in Mods', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const taken = join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework')
    await mkdir(taken, { recursive: true })
    await writeFile(join(taken, 'sims_helper_fast_homework.ts4script'), 'someone else')
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    expect(await readFile(join(taken, 'sims_helper_fast_homework.ts4script'), 'utf8')).toBe('someone else')
    const folder = `Sims Helper - Fast Homework-${project.id.slice(-4)}`
    expect(await filesUnder(join(w.simsFolder, 'Mods', folder))).toHaveLength(2)
  })

  it('refuses a packed file that changed in app data before touching Mods', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    await writeFile(join(w.stateDir, 'maker-artifacts', project.id, 'v1', 'sims_helper_fast_homework.package'), 'tampered')
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' }
    })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await filesUnder(w.holdingDir)).toEqual([])
  })

  it('refuses while 50/50 runs, while the game runs or its state is unknown, and for an unknown project', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const project = await buildMixed(w)

    await mkdir(w.stateDir, { recursive: true })
    await writeFile(join(w.stateDir, 'fiftyfifty.json'), JSON.stringify({ phase: 'ready-to-test' }))
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'fifty-fifty-running' }
    })
    await rm(join(w.stateDir, 'fiftyfifty.json'))

    w.processes = ['TS4_x64.exe']
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-running' }
    })
    w.processes = null
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-state-unknown' }
    })
    w.processes = []

    expect(await w.handlers['maker:install']({ projectId: 'm-20261126-143000-none' })).toMatchObject({ status: 'refused' })
    expect(await w.handlers['maker:install']({ projectId: '../../saves' })).toMatchObject({ status: 'refused' })
    expect(await w.handlers['maker:install'](null as unknown as { projectId: string })).toMatchObject({ status: 'refused' })

    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(before)
  })

  it('answers stopped-part-way while an earlier install of the mod needs attention', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    const file = join(w.journalDir, `${outcome.entry.id}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...entry, status: 'needs-attention' }))
    const again = await w.handlers['maker:install']({ projectId: project.id })
    expect(again.status).toBe('stopped-part-way')
    if (again.status === 'stopped-part-way') expect(again.entry.id).toBe(outcome.entry.id)
  })

  it('an install cut off by a crash is put back by recovery, and the mod can be installed again', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    const file = join(w.journalDir, `${outcome.entry.id}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...entry, status: 'in-progress' }))

    const touched = await w.ctx.safety.recover()
    expect(touched.map((e) => e.id)).toEqual([outcome.entry.id])
    expect(touched[0]!.status).toBe('undone')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'ready', installedFolder: null })
    expectDone(await w.handlers['maker:install']({ projectId: project.id }))
  })
})

describe('safeMakerFolderName', () => {
  it('is one safe Windows folder name, versioned after v1', () => {
    expect(safeMakerFolderName('Fast Homework', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - Fast Homework')
    expect(safeMakerFolderName('Fast Homework', 'm-20261126-143000-abcd', 3)).toBe('Sims Helper - Fast Homework v3')
    expect(safeMakerFolderName('../..\\Saves', 'm-20261126-143000-abcd', 1)).not.toMatch(/[\\/]|\.\./)
    expect(safeMakerFolderName('CON', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - m-20261126-143000-abcd')
    expect(safeMakerFolderName('a<b>:c"d|e?f*g\u0007', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - a b c d e f g')
    const long = safeMakerFolderName(`${'x'.repeat(200)}. `, 'm-20261126-143000-abcd', 2)
    expect([...long.replace('Sims Helper - ', '').replace(/ v2$/, '')]).toHaveLength(70)
    expect(long).not.toMatch(/[. ]$/)
  })
})
