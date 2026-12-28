// @vitest-environment node
// Real integration: the real gate, safety, journal and recovery, against a temp Sims folder. A built Theme Pack goes
// into Mods as one install-mod action, comes out with one Undo, upgrades with the old version set aside in the same
// action, and is deleted only once it is out of her game.
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext } from '../ports.ts'
import { createContext } from '../services.ts'
import { buildThemePack } from './build.ts'
import { deleteThemePack, installThemePack, themePackFolderName } from './install.ts'
import { lampInput } from './objects/test-fixtures.ts'
import { createThemePackStore, type ThemePackManifest, type ThemePackStore } from './store.ts'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

interface World {
  simsFolder: string
  stateDir: string
  ctx: AppContext
  store: ThemePackStore
  processes: string[] | null
}

async function makeWorld(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-themepack-')))
  roots.push(root)
  const userHome = join(root, 'Users', 'Lila')
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
  await mkdir(join(simsFolder, 'saves'), { recursive: true })
  await mkdir(join(simsFolder, 'Tray'), { recursive: true })
  await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
  await writeFile(join(simsFolder, 'saves', 'Slot_00000002.save'), 'precious save data')
  await writeFile(join(simsFolder, 'Tray', 'house.trayitem'), 'precious tray data')
  const paths = appPaths({ localAppData: join(userHome, 'AppData', 'Local'), appData: join(userHome, 'AppData', 'Roaming'), desktopDir: join(userHome, 'Desktop'), env: {} })
  const world = { simsFolder, stateDir: paths.stateDir, processes: [] } as unknown as World
  const host: Host = {
    documentsDir,
    env: { USERNAME: 'Lila', USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => {
      if (world.processes === null) throw new Error('cannot list')
      return world.processes
    },
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  world.ctx = createContext({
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
  world.store = createThemePackStore({ gate: world.ctx.gate, paths: world.ctx.paths, clock: world.ctx.clock })
  return world
}

const PACK = 'cozy-cabin'
const MANIFEST: ThemePackManifest = {
  format: 1,
  packId: PACK,
  title: 'Cozy Cabin',
  objects: [{ id: 'lamp', template: 'lamp', category: 'decor', isLamp: true, swatches: 1 }],
  tunings: [],
  strings: [],
  script: { file: 'cozy_cabin.ts4script' }
}

/** Builds the pack for real and saves it as the next version. */
async function buildAndSave(w: World, price = 120): Promise<void> {
  const { title, description, lods, swatches, donor } = lampInput()
  const built = buildThemePack({
    manifest: MANIFEST,
    objects: [{ id: 'lamp', title, description, price, lods, swatches, donor }],
    tunings: [],
    scriptFiles: [{ path: 'cozy_cabin.py', source: `PRICE = ${price}\n` }]
  })
  if (!built.ok) throw new Error(JSON.stringify(built))
  const saved = await w.store.saveBuild(built.manifest, built.artifacts)
  if (!saved.ok) throw new Error(JSON.stringify(saved))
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

const mods = (w: World): Promise<string[]> => filesUnder(join(w.simsFolder, 'Mods'))
const savesAndTray = async (w: World): Promise<string[]> => [
  await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8'),
  await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8')
]
const NOTHING_TO_DO = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }

describe('installThemePack', () => {
  it('never treats damaged settings as permission to use the only folder, but accepts an unset preference', async () => {
    const w = await makeWorld()
    await buildAndSave(w)
    const settings = join(w.stateDir, 'settings.json')
    const install = () => installThemePack(w.ctx, w.store, { packId: PACK })
    await mkdir(settings)
    expect(await install()).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } })
    await rename(settings, settings + '.unreadable')
    for (const raw of ['{', 'null', '[]', '{"folderPath":123}', '{"folderPath":""}', '{"folderPath":"  "}', '{"welcome":false}']) {
      await writeFile(settings, raw)
      expect(await install(), raw).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } })
    }
    expect(await mods(w)).toEqual([])
    expect(await w.ctx.safety.listJournal()).toEqual([])
    await writeFile(settings, JSON.stringify({ welcome: 'seen', folderPath: null }))
    const added = await install()
    if (added.status !== 'done') throw new Error(JSON.stringify(added))
    expect((await w.ctx.safety.undo(added.entry.id, () => {})).status).toBe('done')
    await writeFile(settings, JSON.stringify({ welcome: 'seen' }))
    expect((await install()).status).toBe('done')
  })

  it('installs the .package and .ts4script into one folder as one action, and one Undo takes the whole pack out', async () => {
    const w = await makeWorld()
    await buildAndSave(w)
    const outcome = await installThemePack(w.ctx, w.store, { packId: PACK })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    expect(outcome.entry.action).toBe('install-mod')
    expect(outcome.entry.groupId).toBe(`themepack:${PACK}`)
    expect(outcome.entry.backupId).not.toBeNull()
    expect(outcome.entry.hasScript).toBe(true)
    const folder = themePackFolderName('Cozy Cabin', PACK, 1)
    expect(folder).toBe('Sims Helper - Cozy Cabin')
    expect(await mods(w)).toEqual([`${folder}/cozy-cabin.package`, `${folder}/cozy_cabin.ts4script`])
    expect(await w.ctx.safety.listJournal()).toHaveLength(1)

    const got = await w.store.get(PACK)
    if (!got.ok || got.stored === null) throw new Error('no record')
    expect(got.stored.installed).toMatchObject({ folder, version: 1, entryId: outcome.entry.id })
    // A second click with nothing new changes nothing.
    expect(await installThemePack(w.ctx, w.store, { packId: PACK })).toEqual(NOTHING_TO_DO)

    const undone = await w.ctx.safety.undo(outcome.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await mods(w)).toEqual([])
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('upgrades by setting the old version aside in the same action, and one Undo brings it back', async () => {
    const w = await makeWorld()
    await buildAndSave(w, 120)
    const v1 = await installThemePack(w.ctx, w.store, { packId: PACK })
    if (v1.status !== 'done') throw new Error(JSON.stringify(v1))
    const v1Files = await mods(w)
    const v1Bytes = await Promise.all(v1Files.map((rel) => readFile(join(w.simsFolder, 'Mods', rel))))

    await buildAndSave(w, 150)
    const v2 = await installThemePack(w.ctx, w.store, { packId: PACK })
    if (v2.status !== 'done') throw new Error(JSON.stringify(v2))
    expect(await mods(w)).toEqual(['Sims Helper - Cozy Cabin v2/cozy-cabin.package', 'Sims Helper - Cozy Cabin v2/cozy_cabin.ts4script'])
    expect(v2.entry.steps.filter((s) => s.kind === 'move')).toHaveLength(4) // two set aside, two moved in

    const undone = await w.ctx.safety.undo(v2.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await mods(w)).toEqual(v1Files)
    expect(await Promise.all(v1Files.map((rel) => readFile(join(w.simsFolder, 'Mods', rel))))).toEqual(v1Bytes)
  })

  it('refuses while 50/50 runs, while the game runs, and while the game state is unknown', async () => {
    const w = await makeWorld()
    await buildAndSave(w)
    await mkdir(w.stateDir, { recursive: true })
    await writeFile(join(w.stateDir, 'fiftyfifty.json'), JSON.stringify({ phase: 'ready-to-test' }))
    expect(await installThemePack(w.ctx, w.store, { packId: PACK })).toEqual({ status: 'refused', refusal: { why: 'fifty-fifty-running' } })
    await rm(join(w.stateDir, 'fiftyfifty.json'))
    w.processes = ['TS4_x64.exe']
    expect(await installThemePack(w.ctx, w.store, { packId: PACK })).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'game-running' } })
    w.processes = null
    expect(await installThemePack(w.ctx, w.store, { packId: PACK })).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'game-state-unknown' } })
    expect(await mods(w)).toEqual([])
    expect(await w.ctx.safety.listJournal()).toHaveLength(0)
  })

  it('refuses a built file that changed since it was built, before anything in Mods is touched', async () => {
    const w = await makeWorld()
    await buildAndSave(w)
    const path = join(w.stateDir, 'themepack-artifacts', PACK, 'v1', 'cozy-cabin.package')
    const bytes = await readFile(path)
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff
    await writeFile(path, bytes)
    expect(await installThemePack(w.ctx, w.store, { packId: PACK })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(await mods(w)).toEqual([])
    expect(await w.ctx.safety.listJournal()).toHaveLength(0)
  })

  it('answers nothing-to-do for a pack it does not know', async () => {
    const w = await makeWorld()
    expect(await installThemePack(w.ctx, w.store, { packId: 'nope' })).toEqual(NOTHING_TO_DO)
    expect(await installThemePack(w.ctx, w.store, { packId: 'Not An Id' })).toEqual(NOTHING_TO_DO)
  })
})

describe('deleteThemePack', () => {
  it('refuses while the pack is in Mods, and deletes it once Undo took it out', async () => {
    const w = await makeWorld()
    await buildAndSave(w)
    const outcome = await installThemePack(w.ctx, w.store, { packId: PACK })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))

    expect(await deleteThemePack(w.ctx, w.store, PACK)).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.store.get(PACK)).toMatchObject({ ok: true, stored: { manifest: { packId: PACK } } })

    expect((await w.ctx.safety.undo(outcome.entry.id, () => {})).status).toBe('done')
    expect(await deleteThemePack(w.ctx, w.store, PACK)).toEqual(NOTHING_TO_DO)
    expect(await w.store.get(PACK)).toEqual({ ok: true, stored: null })
    expect(await filesUnder(join(w.stateDir, 'themepack-artifacts'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })
})
