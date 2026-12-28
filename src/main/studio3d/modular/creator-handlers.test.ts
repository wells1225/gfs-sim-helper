// @vitest-environment node
// Real integration for PR 3D-13: the Modular builder and Photo to 3D through the real creator handlers, gate, safety,
// journal and stores, against a temp Sims folder. Photo to 3D swaps only the AI and Blender steps.
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreateRequest } from '../../../shared/model.ts'
import { buildModularMesh, defaultDesign, MODULAR_KIT_ID, partsFromDesign, type ModularArchetype } from '../../../renderer/studio3d/builder/kit.ts'
import { appPaths, studio3dPaths } from '../../app-paths.ts'
import type { InstalledState } from '../addon/state.ts'
import { manifestComponent } from '../addon/manifest.ts'
import type { BlenderPipelineResult, ValidatedBlenderLod, ValidatedBlenderOutput } from '../blender/types.ts'
import type { Host } from '../../locate/host.ts'
import type { AppContext } from '../../ports.ts'
import { scanHandlers } from '../../scan/handlers.ts'
import { createContext } from '../../services.ts'
import { studio3dCreatorHandlers } from '../creator-handlers.ts'
import { encodeGlb, encodePng } from '../package/index.ts'
import { decodePackage } from '../package/decode.ts'
import { RESOURCE_TYPES } from '../package/types.ts'
import { shippedDonorFor } from '../projects/templates.ts'
import type { LocalAiOutcome } from '../local/types.ts'
import type { PhotoWorkflowDeps } from '../local/photo-workflow.ts'
import { MADE_NOT_INSTALLABLE_YET, type MadeCreatorOptions } from './creator.ts'
import { createMadeStore, parseStoredMade } from './store.ts'
import { installCreation } from '../install/install.ts'
import { isModsRel } from '../projects/store.ts'
import { modularDonor } from './templates.ts'

const USER = 'LilaSecretUser'
const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

interface World {
  simsFolder: string
  ctx: AppContext
  handlers: ReturnType<typeof studio3dCreatorHandlers>
  dataDir: string
}

const measured = (archetype: ModularArchetype) => ({ ...modularDonor(archetype), isPlaceholder: false })

const processes: string[] = []
afterEach(() => {
  processes.length = 0
})

async function makeWorld(made: MadeCreatorOptions = {}): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-made-')))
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
  const host: Host = {
    documentsDir,
    env: { USERNAME: USER, USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => processes,
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  const ctx = createContext({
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
  const handlers = studio3dCreatorHandlers(ctx, { enabled: true, donorFor: (a) => ({ ...shippedDonorFor(a), isPlaceholder: false }), made })
  return { simsFolder, ctx, handlers, dataDir: paths.dataDir }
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

const savesAndTray = async (w: World) => [
  await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8'),
  await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8')
]

function modularRequest(archetype: ModularArchetype, extra: Partial<Studio3dCreateRequest> = {}): Studio3dCreateRequest {
  return {
    mode: 'modular',
    archetype,
    title: 'My Lamp',
    modular: { kitId: MODULAR_KIT_ID, parts: partsFromDesign(defaultDesign(archetype)) },
    ...extra
  } as Studio3dCreateRequest
}

async function makeModular(w: World, archetype: ModularArchetype, extra: Partial<Studio3dCreateRequest> = {}) {
  const preview = await w.handlers['studio3d:create-preview'](modularRequest(archetype, extra))
  expect(preview.eligibility).toEqual({ kind: 'ok' })
  expect(preview.sendsToClaude).toBe(false)
  const result = await w.handlers['studio3d:create']({ previewId: preview.id })
  if (result.status !== 'ready') throw new Error(`not created: ${JSON.stringify(result)}`)
  return result.project
}

describe('Choosing a Sims 4 folder for a lamp', () => {
  async function withOlderFolder(w: World) {
    const oneDrive = join(dirname(w.ctx.host.documentsDir), 'OneDrive')
    w.ctx.host.env.OneDrive = oneDrive
    const older = join(oneDrive, 'Documents', 'Electronic Arts', 'The Sims 4')
    await mkdir(join(older, 'Mods'), { recursive: true })
    await mkdir(join(older, 'saves'))
    await writeFile(join(older, 'Options.ini'), '[options]\nmodsdisabled = 0\n')
    await utimes(join(older, 'Options.ini'), 1_600_000_000, 1_600_000_000)
    return older
  }

  it.each(['unselected', 'moved'] as const)('leaves the lamp ready and both games untouched when the choice is %s', async (choice) => {
    const w = await makeWorld()
    const older = await withOlderFolder(w)
    const settings = scanHandlers(w.ctx)
    await settings['settings:update']({ welcome: 'seen', folderPath: choice === 'moved' ? older : null })
    const moved = older + ' moved'
    if (choice === 'moved') await rename(older, moved)
    const project = await makeModular(w, 'lamp')
    const writes = vi.spyOn(w.ctx.gate, 'run')
    const answer = await w.handlers['studio3d:install']({ projectId: project.id })
    expect(answer).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } })
    expect(await w.handlers['studio3d:projects']()).toMatchObject([{ id: project.id, status: 'ready', installedFolder: null }])
    expect(writes).not.toHaveBeenCalled()
    expect(await w.ctx.safety.listJournal()).toEqual([])
    expect(await readdir(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await readdir(join(choice === 'moved' ? moved : older, 'Mods'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('uses a current check-up, then honors a switch to the older folder only on the next Add', async () => {
    const w = await makeWorld()
    const older = await withOlderFolder(w)
    const settings = scanHandlers(w.ctx)
    await settings['settings:update']({ folderPath: older })
    const scan = await settings['scan:run']({ folderPath: w.simsFolder, symptom: 'not-sure' })
    expect(scan.status).toBe('done')
    const project = await makeModular(w, 'lamp')
    const add = () => w.handlers['studio3d:install']({ projectId: project.id })
    const first = await add()
    if (first.status !== 'done') throw new Error(JSON.stringify(first))
    expect(first.entry.folderPath).toBe(w.simsFolder)
    expect((await w.ctx.safety.undo(first.entry.id, () => {})).status).toBe('done')

    await settings['scan:run']({ folderPath: w.simsFolder, symptom: 'not-sure' })
    expect(w.ctx.session.scan?.folder.path).toBe(w.simsFolder)
    await settings['settings:update']({ folderPath: older })
    expect(w.ctx.session.scan).toBeNull()
    expect(await filesUnder(join(older, 'Mods'))).toEqual([])
    const second = await add()
    if (second.status !== 'done') throw new Error(JSON.stringify(second))
    expect(second.entry.folderPath).toBe(older)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await filesUnder(join(older, 'Mods'))).toHaveLength(1)
    expect((await w.ctx.safety.undo(second.entry.id, () => {})).status).toBe('done')
    expect(await filesUnder(join(older, 'Mods'))).toEqual([])
  })
})

describe('Modular builder, end to end', () => {
  it.each(['running', 'unknown'] as const)('blocks creation and local pictures while the game is %s, then lets her retry', async state => {
    const w = await makeWorld()
    const preview = await w.handlers['studio3d:create-preview'](modularRequest('lamp'))
    w.ctx.gameState = async () => state
    const make = () => w.handlers['studio3d:create']({ previewId: preview.id })
    const picture = () => w.handlers['studio3d:local-picture']({ jobId: 'pic-test', prompt: 'A blue lamp' })
    expect(await make()).toMatchObject({ status: 'failed', why: 'game-running' })
    expect(await picture()).toMatchObject({ status: 'failed', message: expect.stringContaining('Save and close') })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
    w.ctx.gameState = async () => 'not-running'
    expect(await picture()).toEqual({ status: 'needs-setup' })
    expect((await make()).status).toBe('ready')
  })

  it('makes a lamp in app data only, lists it, and the viewer gets its mesh', async () => {
    const w = await makeWorld()
    const project = await makeModular(w, 'lamp')
    expect(project).toMatchObject({ mode: 'modular', archetype: 'lamp', status: 'ready', title: 'My Lamp' })
    expect(project.lastError ?? null).toBeNull() // measured donor, approved for v0.6.0: nothing says it cannot go in yet
    expect(project.triangles).toBe(buildModularMesh(defaultDesign('lamp'), 0).indices.length / 3)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await filesUnder(join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, project.id))).toEqual(['made.json'])
    expect((await w.handlers['studio3d:projects']()).map((p) => p.id)).toEqual([project.id])

    const mesh = await w.handlers['studio3d:preview-mesh']({ projectId: project.id })
    expect(mesh?.positions).toBeInstanceOf(Float32Array)
    expect(mesh?.indices.length).toBe(project.triangles! * 3)
    expect(mesh?.texture).toMatchObject({ width: 64, height: 64 })
  })

  it('refuses a design the kit would not make, before holding on to it', async () => {
    const w = await makeWorld()
    const parts = partsFromDesign(defaultDesign('lamp'))
    parts[0]!.partId = 'base:spiky'
    const preview = await w.handlers['studio3d:create-preview'](modularRequest('lamp', { modular: { kitId: MODULAR_KIT_ID, parts } } as never))
    expect(preview.eligibility.kind).not.toBe('ok')
    expect(await w.handlers['studio3d:create']({ previewId: preview.id })).toEqual({ status: 'not-ready' })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
  })

  it('installs a lamp with two colors as one package: one shared LITE and an OBJD per color (v0.6.0)', async () => {
    const w = await makeWorld()
    const project = await makeModular(w, 'lamp')
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'modular', archetype: 'lamp', projectId: project.id, swatches: [{ name: 'Sage', colorHex: '#a3b18a' }] } as never)
    expect(preview.eligibility).toEqual({ kind: 'ok' })
    const saved = await w.handlers['studio3d:create']({ previewId: preview.id })
    if (saved.status !== 'ready') throw new Error(JSON.stringify(saved))
    expect(saved.project.swatchCount).toBe(2)
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    const files = (await filesUnder(join(w.simsFolder, 'Mods'))).filter((f) => f.endsWith('.package'))
    expect(files).toHaveLength(1)
    const decoded = decodePackage(new Uint8Array(await readFile(join(w.simsFolder, 'Mods', files[0]!))))
    const count = (type: number) => decoded.resources.filter((r) => r.entry.type === type).length
    expect(count(RESOURCE_TYPES.LITE)).toBe(1)
    expect(count(RESOURCE_TYPES.MODL)).toBe(1)
    expect(count(RESOURCE_TYPES.OBJD)).toBe(2)
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('never installs while the donor is a placeholder, and leaves Mods empty', async () => {
    const w = await makeWorld({ donorFor: (archetype) => ({ ...modularDonor(archetype), isPlaceholder: true }) })
    const project = await makeModular(w, 'side-table')
    expect(project.lastError).toBe(MADE_NOT_INSTALLABLE_YET)
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    expect(outcome.status).toBe('refused')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
  })

  it('installs through History once the donor is measured, Undo takes it out, and delete waits for that', async () => {
    const w = await makeWorld({ donorFor: measured })
    const project = await makeModular(w, 'dining-chair', { title: 'Cozy Chair' })
    expect(project.lastError).toBeNull()
    const outcome = await w.handlers['studio3d:install']({ projectId: project.id })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    expect(outcome.entry.action).toBe('install-mod')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(1)
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })

    expect((await w.ctx.safety.undo(outcome.entry.id, () => {})).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await w.handlers['studio3d:delete-project']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
    expect(await savesAndTray(w)).toEqual(['precious save data', 'precious tray data'])
  })

  it('saves her colors on a builder creation, and a remake keeps them', async () => {
    const w = await makeWorld()
    const project = await makeModular(w, 'armchair', { title: 'Reading Chair' })
    const colors = await w.handlers['studio3d:create-preview']({
      mode: 'modular',
      archetype: 'armchair',
      projectId: project.id,
      swatches: [{ name: 'Sage', colorHex: '#a3b18a' }]
    } as never)
    expect(colors.eligibility).toEqual({ kind: 'ok' })
    const saved = await w.handlers['studio3d:create']({ previewId: colors.id })
    if (saved.status !== 'ready') throw new Error(JSON.stringify(saved))
    expect(saved.project.swatches.map((s) => s.name)).toEqual([project.swatches[0]!.name, 'Sage'])
    const tinted = await w.handlers['studio3d:preview-mesh']({ projectId: project.id, swatchIndex: 1 })
    expect(tinted?.texture).not.toBeNull()

    const remade = await makeModular(w, 'armchair', { title: 'Reading Chair', projectId: project.id })
    expect(remade.id).toBe(project.id)
    expect(remade.swatches.map((s) => s.name)).toContain('Sage')
  })
})

describe('Picture mode remake (PR 3D-9 gap)', () => {
  it('keeps the colors she added', async () => {
    const w = await makeWorld()
    const png = encodePng({ width: 64, height: 64, rgba: new Uint8Array(64 * 64 * 4).fill(200) })
    const make = async (projectId?: string) => {
      const preview = await w.handlers['studio3d:create-preview']({
        mode: 'picture',
        archetype: 'rug',
        title: 'Rug',
        imagePng: png,
        ...(projectId ? { projectId } : {})
      })
      const result = await w.handlers['studio3d:create']({ previewId: preview.id })
      if (result.status !== 'ready') throw new Error(JSON.stringify(result))
      return result.project
    }
    const first = await make()
    const colors = await w.handlers['studio3d:create-preview']({
      mode: 'picture',
      archetype: 'rug',
      projectId: first.id,
      swatches: [{ name: 'Sky', colorHex: '#9cc3e0' }]
    } as never)
    expect((await w.handlers['studio3d:create']({ previewId: colors.id })).status).toBe('ready')
    const remade = await make(first.id)
    expect(remade.swatches.map((s) => s.name)).toContain('Sky')
  })
})

function kitLod(level: 0 | 1 | 2): ValidatedBlenderLod {
  const mesh = buildModularMesh(defaultDesign('tabletop-decor'), level)
  return {
    lod: level,
    mesh: { lod: level, positions: mesh.positions, normals: mesh.normals, uvs: mesh.uvs, indices: mesh.indices },
    bounds: mesh.bounds,
    vertices: mesh.positions.length / 3,
    triangles: mesh.indices.length / 3,
    glbBytes: encodeGlb(mesh)
  } as ValidatedBlenderLod
}

function photoDeps(): Partial<PhotoWorkflowDeps> {
  const diffuse = { width: 2, height: 2, rgba: new Uint8Array(16).fill(180) }
  const output: ValidatedBlenderOutput = {
    lods: [kitLod(0), kitLod(1), kitLod(2)],
    diffuse,
    diffusePng: encodePng(diffuse),
    bounds: kitLod(0).bounds,
    fit: { scaleApplied: 1, translationApplied: [0, 0, 0], measuredContactHeight: null, targetContactHeight: null, correctionRatio: null },
    bakedTexture: true
  }
  const shape: LocalAiOutcome = {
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
  const installed = {
    format: 1,
    components: Object.fromEntries(
      ['blender', 'trellis-cpp', 'trellis2-q8'].map((id) => [
        id,
        { version: manifestComponent(id as never)?.version ?? '1', installedAt: '2026-11-29T00:00:00.000Z', files: [] }
      ])
    )
  } as unknown as InstalledState
  return {
    tier: async () => 'high-local',
    readInstalled: async () => installed,
    resolveBlender: () => ({ toolDir: 'tools/blender', exe: { path: 'tools/blender/blender.exe', bytes: 1, sha256: 'b'.repeat(64) } }),
    gameState: async () => 'not-running',
    runLocal: vi.fn(async () => shape),
    runBlender: vi.fn(async (): Promise<BlenderPipelineResult> => ({ status: 'ok', jobId: 'j2', output })),
    cancelJob: () => false
  }
}

describe('Photo to 3D, end to end through the handlers', () => {
  it('makes a creation from her photo in app data only, and the viewer reads its saved mesh', async () => {
    const w = await makeWorld({ photo: photoDeps() })
    const png = encodePng({ width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4).fill(120) })
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'photo', archetype: 'tabletop-decor', title: 'Vase', imagePng: png } as never)
    expect(preview.eligibility).toEqual({ kind: 'ok' })
    expect(preview.sendsToClaude).toBe(false)
    const result = await w.handlers['studio3d:create']({ previewId: preview.id })
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result.project).toMatchObject({ mode: 'photo', archetype: 'tabletop-decor', title: 'Vase' })
    const dir = join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, result.project.id)
    expect(await filesUnder(dir)).toEqual(['diffuse.png', 'lod0.glb', 'lod1.glb', 'lod2.glb', 'made.json'])
    const mesh = await w.handlers['studio3d:preview-mesh']({ projectId: result.project.id })
    expect(mesh?.indices.length).toBe(kitLod(0).triangles * 3)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.handlers['studio3d:install']({ projectId: result.project.id })).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).not.toEqual([])
  })

  it('says not-ready with no PC check, and starts nothing', async () => {
    const deps = { ...photoDeps(), tier: async () => null }
    const w = await makeWorld({ photo: deps })
    const png = encodePng({ width: 8, height: 8, rgba: new Uint8Array(256).fill(1) })
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'photo', archetype: 'lamp', title: 'Lamp', imagePng: png } as never)
    expect(preview.eligibility).toEqual({ kind: 'not-ready' })
    expect(deps.runLocal).not.toHaveBeenCalled()
  })
})

describe('Neon review fixes', () => {
  it('a photo whose saved colors file changed shows nothing, rather than the colors inside its shape file', async () => {
    const w = await makeWorld({ photo: photoDeps() })
    const png = encodePng({ width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4).fill(120) })
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'photo', archetype: 'tabletop-decor', title: 'Vase', imagePng: png } as never)
    const result = await w.handlers['studio3d:create']({ previewId: preview.id })
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    const dir = join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, result.project.id)
    await writeFile(join(dir, 'diffuse.png'), encodePng({ width: 2, height: 2, rgba: new Uint8Array(16).fill(9) }))
    expect(await w.handlers['studio3d:preview-mesh']({ projectId: result.project.id })).toBeNull()
  })

  it('refuses a stored install place that is not exactly one folder inside Mods, in both stores', async () => {
    for (const rel of ['Folder/file.package']) expect(isModsRel(rel)).toBe(true)
    for (const rel of ['../Options.ini', '../x', '/x', './x', 'a/..', 'a\\b/c', '..\\Saves/x', 'a/', 'a/b/c', 'C:/x', 'a/b\u0000']) {
      expect(isModsRel(rel), rel).toBe(false)
    }
    const w = await makeWorld()
    const project = await makeModular(w, 'lamp')
    const file = join(studio3dPaths({ dataDir: w.dataDir }).projectsDir, project.id, 'made.json')
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    const installed = { simsFolder: w.simsFolder, rel: '../Options.ini', bytes: 1, sha256: 'a'.repeat(64), version: 1 }
    expect(parseStoredMade(JSON.stringify({ ...raw, installed }), project.id)).toBeNull()
    expect(parseStoredMade(JSON.stringify({ ...raw, installed: { ...installed, rel: 'Folder/file.package' } }), project.id)).not.toBeNull()
  })

  it('checks the game and History before building the package, so a refusal costs nothing', async () => {
    const w = await makeWorld({ donorFor: measured })
    const project = await makeModular(w, 'lamp')
    processes.push('TS4_x64.exe')
    const store = createMadeStore({ gate: w.ctx.gate, paths: w.ctx.paths })
    const compile = vi.fn(async () => 'not-installable' as const)
    const outcome = await installCreation(w.ctx, { store, installable: () => true, compile }, { projectId: project.id })
    expect(outcome).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'game-running' } })
    expect(compile).not.toHaveBeenCalled()
  })

  it('keeps a creation busy while a second remake of it still runs', async () => {
    const releases: (() => void)[] = []
    const deps = photoDeps()
    const real = deps.runLocal!
    deps.runLocal = vi.fn(async (...args: Parameters<NonNullable<typeof real>>) => {
      await new Promise<void>((resolve) => releases.push(resolve))
      return real(...args)
    })
    const w = await makeWorld({ photo: deps })
    const png = encodePng({ width: 32, height: 32, rgba: new Uint8Array(32 * 32 * 4).fill(120) })
    const make = async (projectId?: string) => {
      const preview = await w.handlers['studio3d:create-preview']({
        mode: 'photo',
        archetype: 'tabletop-decor',
        title: 'Vase',
        imagePng: png,
        ...(projectId ? { projectId } : {})
      } as never)
      return w.handlers['studio3d:create']({ previewId: preview.id })
    }
    const firstMade = make()
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releases.shift()!()
    const first = await firstMade
    if (first.status !== 'ready') throw new Error(JSON.stringify(first))
    const id = first.project.id

    const a = make(id)
    const b = make(id)
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releases.shift()!()
    expect((await a).status).toBe('ready')
    await vi.waitFor(() => expect(releases).toHaveLength(1)) // b now runs
    const late = Symbol('queued')
    const answer = await Promise.race([w.handlers['studio3d:delete-project']({ projectId: id }), new Promise((r) => setTimeout(() => r(late), 300))])
    expect(answer).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    releases.shift()!()
    expect((await b).status).toBe('ready')
  })
})
