// @vitest-environment node
// Real integration: the real gate, safety, journal and recovery, against a temp Sims folder. Picture mode end to
// end: pick, preview, create, preview mesh, install, Undo in History, remake, delete.
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FixOutcome, Studio3dProject } from '../../../shared/model.ts'
import { appPaths, studio3dPaths } from '../../app-paths.ts'
import type { Host } from '../../locate/host.ts'
import type { AppContext } from '../../ports.ts'
import { createContext } from '../../services.ts'
import { NOT_INSTALLABLE_YET, studio3dCreatorHandlers } from '../creator-handlers.ts'
import { decodePackage, encodePng, RESOURCE_TYPES } from '../package/index.ts'
import { shippedDonorFor, type DonorFor } from '../projects/templates.ts'
import { packageFileName, studio3dFolderName } from './install.ts'

const USER = 'LilaSecretUser'
const MEASURED: DonorFor = (archetype) => ({ ...shippedDonorFor(archetype), isPlaceholder: false })

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function picture(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) rgba.set([...rgb, 255], i * 4)
  return encodePng({ width, height, rgba })
}

interface World {
  simsFolder: string
  ctx: AppContext
  handlers: ReturnType<typeof studio3dCreatorHandlers>
  picked: string | null
  processes: string[]
  dataDir: string
}

async function makeWorld(donorFor: DonorFor = MEASURED): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-studio3d-')))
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
  const world = { simsFolder, picked: null, processes: [], dataDir: paths.dataDir } as unknown as World
  const host: Host = {
    documentsDir,
    env: { USERNAME: USER, USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => world.processes,
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  world.ctx = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)) },
    newId: () => `20261129-120000-${String(++seq).padStart(4, '0')}`,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null,
    pickImage: async () => world.picked
  })
  world.handlers = studio3dCreatorHandlers(world.ctx, { enabled: true, donorFor })
  return world
}

async function create(w: World, archetype: 'wall-painting' | 'rug', options: { title?: string; projectId?: string; png?: Uint8Array } = {}) {
  const preview = await w.handlers['studio3d:create-preview']({
    mode: 'picture',
    archetype,
    title: options.title ?? 'Beach Day',
    imagePng: options.png ?? picture(300, 200, [30, 120, 220]),
    ...(options.projectId ? { projectId: options.projectId } : {})
  })
  expect(preview.eligibility).toEqual({ kind: 'ok' })
  expect(preview.sendsToClaude).toBe(false)
  const result = await w.handlers['studio3d:create']({ previewId: preview.id })
  if (result.status !== 'ready') throw new Error(`not created: ${JSON.stringify(result)}`)
  return result.project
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

async function savesAndTray(w: World): Promise<string[]> {
  return [
    await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8'),
    await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8')
  ]
}

const onlyProject = async (w: World): Promise<Studio3dProject> => {
  const list = await w.handlers['studio3d:projects']()
  expect(list).toHaveLength(1)
  return list[0]!
}

describe('Picture mode, end to end', () => {
  it('creates a painting in app data only, and the viewer gets typed arrays of it', async () => {
    const w = await makeWorld()
    const project = await create(w, 'wall-painting')
    expect(project).toMatchObject({ mode: 'picture', archetype: 'wall-painting', status: 'ready', title: 'Beach Day', triangles: 12, lastError: null })
    expect(project.id).toMatch(/^s3-20261129-120000-\d{4}$/)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    const dir = join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, project.id)
    expect(await filesUnder(dir)).toEqual(['project.json', 'texture.png'])

    const mesh = await w.handlers['studio3d:preview-mesh']({ projectId: project.id })
    if (mesh === null) throw new Error('no mesh')
    expect(mesh.positions).toBeInstanceOf(Float32Array)
    expect(mesh.indices).toBeInstanceOf(Uint32Array)
    expect(mesh.indices.length).toBe(36)
    expect(mesh.texture).toMatchObject({ width: 256, height: 256 })
    expect(mesh.texture!.rgba.slice(0, 4)).toEqual(new Uint8Array([30, 120, 220, 255]))
    expect(mesh.bounds.max[0] - mesh.bounds.min[0]).toBeCloseTo(1.2, 5)
    expect(mesh.bounds.max[1] - mesh.bounds.min[1]).toBeCloseTo(1.2 / 1.5, 5)
  })

  it('installs into Mods one folder deep through History, and Undo takes it back out', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug', { title: 'Sunny Rug' })
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    expect(outcome.entry.action).toBe('install-mod')
    expect(outcome.entry.groupId).toBe(`studio3d:${project.id}`)
    expect(outcome.entry.backupId).not.toBeNull()
    const folder = studio3dFolderName('Sunny Rug', project.id, 1)
    expect(folder).toBe('Sims Helper 3D - Sunny Rug')
    const installed = await filesUnder(join(w.simsFolder, 'Mods'))
    expect(installed).toEqual([`${folder}/${packageFileName(project.id)}`])
    const bytes = await readFile(join(w.simsFolder, 'Mods', installed[0]!))
    const types = decodePackage(new Uint8Array(bytes)).dbpf.entries.map((e) => e.type)
    expect(types).toContain(RESOURCE_TYPES.OBJD)

    expect(await onlyProject(w)).toMatchObject({ status: 'installed', installedFolder: folder, lastEntryId: outcome.entry.id })
    // A second click with nothing new changes nothing.
    expect(await w.handlers['studio3d:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })

    const undone = await w.ctx.safety.undo(outcome.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await onlyProject(w)).toMatchObject({ status: 'ready', installedFolder: null })
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('a remade version moves the old one aside in the same action, and one Undo brings it back', async () => {
    const w = await makeWorld()
    const first = await create(w, 'wall-painting')
    const v1 = await w.handlers['studio3d:install']({ projectId: first.id })
    if (v1.status !== 'done') throw new Error(JSON.stringify(v1))
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))
    const v1Bytes = await readFile(join(w.simsFolder, 'Mods', v1Files[0]!))

    const remade = await create(w, 'wall-painting', { projectId: first.id, png: picture(200, 300, [220, 40, 40]) })
    expect(remade.id).toBe(first.id)
    const v2 = await w.handlers['studio3d:install']({ projectId: first.id })
    if (v2.status !== 'done') throw new Error(JSON.stringify(v2))
    const v2Files = await filesUnder(join(w.simsFolder, 'Mods'))
    expect(v2Files).toEqual([`Sims Helper 3D - Beach Day v2/${packageFileName(first.id)}`])

    const undone = await w.ctx.safety.undo(v2.entry.id, () => {})
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    expect(await readFile(join(w.simsFolder, 'Mods', v1Files[0]!))).toEqual(v1Bytes)
  })

  it('refuses while the game runs, and never installs an archetype whose donor is not measured', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    w.processes = ['TS4_x64.exe']
    expect(await w.handlers['studio3d:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-running' }
    })

    const shipped = await makeWorld((archetype) => ({ ...shippedDonorFor(archetype), isPlaceholder: true }))
    const painting = await create(shipped, 'wall-painting')
    expect(painting.lastError).toBe(NOT_INSTALLABLE_YET['wall-painting'])
    const refused: FixOutcome = { status: 'refused', refusal: { why: 'not-started' } }
    expect(await shipped.handlers['studio3d:install']({ projectId: painting.id })).toEqual(refused)
    expect(await filesUnder(join(shipped.simsFolder, 'Mods'))).toEqual([])
    expect(await filesUnder(join(shipped.dataDir, 'holding'))).toEqual([])
  })

  it('deletes only her app-data copy, and refuses while the creation is in her game', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    expect(outcome.status).toBe('done')
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:projects']()).toHaveLength(1)

    if (outcome.status !== 'done') return
    await w.ctx.safety.undo(outcome.entry.id, () => {})
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
  })

  // Neon review: History is the truth for what is in her game, even when the store never recorded the install.
  async function forgetInstall(w: World, projectId: string, entryId: string, status: 'done' | 'needs-attention'): Promise<void> {
    const file = join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, projectId, 'project.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...stored, installed: null }))
    const entryFile = join(w.dataDir, 'journal', `${entryId}.json`)
    const entry = JSON.parse(await readFile(entryFile, 'utf8')) as Record<string, unknown>
    await writeFile(entryFile, JSON.stringify({ ...entry, status }))
  }

  it('refuses to delete while History shows an install of it that stopped part way', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    await forgetInstall(w, project.id, outcome.entry.id, 'needs-attention')
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:projects']()).toHaveLength(1)
  })

  it('refuses to delete when her Sims folder can’t be found and History says it is in her game', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    await forgetInstall(w, project.id, outcome.entry.id, 'done')
    await rename(w.simsFolder, `${w.simsFolder}-away`)
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:projects']()).toHaveLength(1)
  })

  it('picks an image through main’s dialog without ever returning the path', async () => {
    const w = await makeWorld()
    expect(await w.handlers['studio3d:pick-image']()).toEqual({ status: 'cancelled' })
    const dir = join(w.simsFolder, '..', '..', '..', 'Pictures')
    await mkdir(dir, { recursive: true })
    w.picked = join(dir, `${USER} beach.png`)
    await writeFile(w.picked, picture(8, 8, [1, 2, 3]))
    const got = await w.handlers['studio3d:pick-image']()
    if (got.status !== 'picked') throw new Error(JSON.stringify(got))
    expect(got.name).not.toContain(USER)
    expect(got.name).not.toContain(dir)
    expect(got.bytes.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

    w.picked = join(dir, 'notes.png')
    await writeFile(w.picked, 'not a picture at all')
    expect(await w.handlers['studio3d:pick-image']()).toEqual({ status: 'refused', why: 'not-an-image' })
  })

  it('answers a clean failure for a picture it cannot read, and an unknown or used preview id is not-ready', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'picture', archetype: 'rug', imagePng: new Uint8Array([1, 2, 3]) })
    const result = await w.handlers['studio3d:create']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'failed', why: 'invalid-output' })
    expect(await w.handlers['studio3d:create']({ previewId: preview.id })).toEqual({ status: 'not-ready' })
    expect(await w.handlers['studio3d:create']({ previewId: 'nope' })).toEqual({ status: 'not-ready' })
    expect((await w.handlers['studio3d:create-preview']({ mode: 'describe', archetype: 'rug' })).eligibility).toEqual({ kind: 'not-ready' })
    expect((await w.handlers['studio3d:create-preview']({ mode: 'picture', archetype: 'lamp', imagePng: picture(4, 4, [0, 0, 0]) })).eligibility).toEqual({
      kind: 'not-ready'
    })
  })

  it('answers not-ready on every channel when turned off, and reads or writes nothing', async () => {
    const w = await makeWorld()
    const off = studio3dCreatorHandlers(w.ctx, { enabled: false })
    expect(await off['studio3d:projects']()).toEqual([])
    expect(await off['studio3d:pick-image']()).toEqual({ status: 'refused', why: 'not-ready' })
    expect((await off['studio3d:create-preview']({ mode: 'picture', archetype: 'rug', imagePng: picture(4, 4, [0, 0, 0]) })).eligibility).toEqual({
      kind: 'not-ready'
    })
    expect(await filesUnder(w.dataDir)).toEqual([])
  })
})

describe('Colors (PR 3D-9), through the real handlers', () => {
  async function saveColors(w: World, projectId: string, swatches: unknown) {
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'picture', archetype: 'rug', projectId, swatches } as never)
    expect(preview.sendsToClaude).toBe(false)
    if (preview.eligibility.kind !== 'ok') return { status: 'refused' as const }
    return await w.handlers['studio3d:create']({ previewId: preview.id })
  }

  it('saves her colors in app data only, previews each one, and installs every color once live checked', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug', { title: 'Sunny Rug', png: picture(64, 64, [200, 120, 60]) })
    const saved = await saveColors(w, project.id, [{ name: 'Sage', colorHex: '#A3B18A' }, { name: 'Sky', colorHex: '#9cc3e0' }])
    if (saved.status !== 'ready') throw new Error(JSON.stringify(saved))
    expect(saved.project.swatches).toEqual([project.swatches[0], { index: 1, name: 'Sage', colorHex: '#a3b18a' }, { index: 2, name: 'Sky', colorHex: '#9cc3e0' }])
    expect(saved.project.swatchCount).toBe(3)
    expect((await onlyProject(w)).swatches).toHaveLength(3)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])

    const original = await w.handlers['studio3d:preview-mesh']({ projectId: project.id, swatchIndex: 0 })
    const sage = await w.handlers['studio3d:preview-mesh']({ projectId: project.id, swatchIndex: 1 })
    const base = await w.handlers['studio3d:preview-mesh']({ projectId: project.id })
    expect(original!.texture!.rgba.slice(0, 4)).toEqual(new Uint8Array([200, 120, 60, 255]))
    expect(base!.texture!.rgba).toEqual(original!.texture!.rgba)
    expect(sage!.texture!.rgba.slice(0, 4)).toEqual(new Uint8Array([0xa3, 0xb1, 0x8a, 255])) // a flat picture tints to the chip
    expect(sage!.positions).toEqual(original!.positions)
    expect(await w.handlers['studio3d:preview-mesh']({ projectId: project.id, swatchIndex: 3 })).toBeNull()

    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    const [file] = await filesUnder(join(w.simsFolder, 'Mods'))
    const decoded = decodePackage(new Uint8Array(await readFile(join(w.simsFolder, 'Mods', file!))))
    expect(decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.OBJD)).toHaveLength(3)
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('refuses a color list that could never be saved before holding on to it, and echoes no bad id', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    const tooMany = Array.from({ length: 8 }, (_, i) => ({ name: `c${i}`, colorHex: `#0000${(i + 16).toString(16)}` }))
    for (const swatches of [
      'red',
      tooMany,
      [{ name: 'x', colorHex: 'red' }],
      [null],
      [{ name: 'Again', colorHex: '#9cc3e0' }, { name: 'Again', colorHex: '#9CC3E0' }]
    ]) {
      expect(await saveColors(w, project.id, swatches)).toEqual({ status: 'refused' })
    }
    const bad = await w.handlers['studio3d:create-preview']({ mode: 'picture', archetype: 'rug', projectId: '../escape', swatches: [] } as never)
    expect(bad).toMatchObject({ projectId: '', eligibility: { kind: 'not-ready' } })
    expect((await onlyProject(w)).swatches).toEqual(project.swatches)
  })

  it('takes a color away, and refuses a repeated color or an unknown creation without changing anything', async () => {
    const w = await makeWorld()
    const project = await create(w, 'rug')
    const two = await saveColors(w, project.id, [{ name: 'Sage', colorHex: '#a3b18a' }, { name: 'Sky', colorHex: '#9cc3e0' }])
    if (two.status !== 'ready') throw new Error(JSON.stringify(two))
    const one = await saveColors(w, project.id, [{ name: 'Sky', colorHex: '#9cc3e0' }])
    if (one.status !== 'ready') throw new Error(JSON.stringify(one))
    expect(one.project.swatches.map((s) => s.colorHex)).toEqual([project.swatches[0]!.colorHex, '#9cc3e0'])

    // Her original's own chip again only shows up against the saved project, so it is refused on save.
    const sameAsOriginal = await saveColors(w, project.id, [{ name: 'Again', colorHex: project.swatches[0]!.colorHex }])
    expect(sameAsOriginal).toMatchObject({ status: 'failed', why: 'error' })
    expect((await onlyProject(w)).swatches).toEqual(one.project.swatches)
    expect(await saveColors(w, 's3-20261129-120000-zzzz', [])).toMatchObject({ status: 'failed' })
    expect(await saveColors(w, '../escape', [])).toEqual({ status: 'refused' })
  })
})
