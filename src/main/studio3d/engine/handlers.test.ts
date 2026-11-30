// @vitest-environment node
// Describe it through the real 3D Creator handlers: the channels, the list, and (since v0.6.1) install, Undo and delete.
// Claude and the sandboxed pipeline are fakes; the gate, budget, compiler, stores and History are real.
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths, studio3dPaths } from '../../app-paths.ts'
import type { Host } from '../../locate/host.ts'
import type { AppContext, MakerReply } from '../../ports.ts'
import { createContext } from '../../services.ts'
import type { BlenderPipelineRequest, ValidatedBlenderOutput } from '../blender/types.ts'
import { studio3dCreatorHandlers } from '../creator-handlers.ts'
import { decodePackage } from '../package/decode.ts'
import { encodeGlb } from '../package/glb.ts'
import { encodePng } from '../package/png.ts'
import { RESOURCE_TYPES, type DonorProfile } from '../package/types.ts'
import { DESCRIBE_NOT_INSTALLABLE_YET, DESCRIBE_TOO_BIG_FOR_GAME } from './install.ts'
import { DESCRIBE_FILE, parseStoredDescribe } from './store.ts'
import { describeDonorProfile, type DescribeArchetype } from './templates.ts'

const USER = 'LilaSecretUser'
const USAGE = { inputTokens: 1_000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const SCRIPT = 'import bpy\nmesh = bpy.data.meshes.new("vase")\nobj = bpy.data.objects.new("vase", mesh)\nbpy.context.scene.collection.objects.link(obj)'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

/** A closed box standing on y = 0, centred on the origin (Y-up like the GLBs Blender writes). */
function box(halfWidth: number, height: number, halfDepth: number) {
  const x = halfWidth
  const z = halfDepth
  const positions = new Float32Array([-x, 0, -z, x, 0, -z, x, 0, z, -x, 0, z, -x, height, -z, x, height, -z, x, height, z, -x, height, z])
  const normals = new Float32Array(Array.from({ length: 8 }, (_, i) => [0, i < 4 ? -1 : 1, 0]).flat())
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1])
  const indices = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7])
  return { positions, normals, uvs, indices }
}

/** A vase-sized box; `height` over the donor's 0.436 m makes one too big for the game. */
function output(height = 0.3): ValidatedBlenderOutput {
  const glb = () => encodeGlb(box(0.1, height, 0.1))
  const diffuse = { width: 4, height: 4, rgba: new Uint8Array(4 * 4 * 4).fill(160) }
  const lod = (n: 0 | 1 | 2) => ({ lod: n, triangles: 12, vertices: 8, glbBytes: glb() })
  return { lods: [lod(0), lod(1), lod(2)], diffuse, diffusePng: encodePng(diffuse), bakedTexture: true } as unknown as ValidatedBlenderOutput
}

async function makeWorld(options: { height?: number; donorFor?: (archetype: DescribeArchetype) => DonorProfile } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-describe-h-')))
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
  const holds = { taken: 0, released: 0 }
  const ctx: AppContext = {
    ...base,
    holdBusy: () => {
      holds.taken += 1
      return () => void (holds.released += 1)
    },
    keyStore: {
      ...base.keyStore,
      status: async () => 'set',
      generate: async (): Promise<MakerReply> => ({ status: 'text', text: '```python\n' + SCRIPT + '\n```', usage: USAGE }),
      generateVision: async (): Promise<MakerReply> => ({ status: 'text', text: '{"looksRight": true, "problems": [], "fix": ""}', usage: USAGE })
    }
  }
  const requests: BlenderPipelineRequest[] = []
  const handlers = studio3dCreatorHandlers(ctx, {
    enabled: true,
    describe: {
      sandboxState: async () => ({ kind: 'ok' }),
      runPipeline: async (request) => {
        requests.push(request)
        return { status: 'ok', jobId: 'd1', output: output(options.height) }
      },
      cancelPipeline: () => false,
      ...(options.donorFor === undefined ? {} : { donorFor: options.donorFor })
    }
  })
  return { handlers, holds, simsFolder, ctx, requests, projectsDir: studio3dPaths(paths).projectsDir }
}

type World = Awaited<ReturnType<typeof makeWorld>>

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

/** Makes a vase from her words and waits for the look-over to end. */
async function makeVase(w: World): Promise<string> {
  const preview = await w.handlers['studio3d:create-preview']({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A blue vase', title: 'Blue Vase' })
  expect(await w.handlers['studio3d:create']({ previewId: preview.id })).toMatchObject({ status: 'needs-qa' })
  expect(await w.handlers['studio3d:qa-sheet']({ jobId: preview.id, round: 1, png: sheet() })).toMatchObject({ status: 'ready' })
  return preview.projectId
}

/** Turns a saved creation back into the file v0.6.0 wrote: no install record, built before sizes followed the donor. */
async function asV060File(w: World, projectId: string): Promise<void> {
  const file = join(w.projectsDir, projectId, DESCRIBE_FILE)
  const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  delete raw.installed
  delete raw.sizedForGame
  await writeFile(file, JSON.stringify(raw))
}

const sheet = () => encodePng({ width: 1024, height: 768, rgba: new Uint8Array(1024 * 768 * 4).fill(200) })

describe('Describe it through the 3D Creator handlers', () => {
  it('makes a creation, refuses to add it while it is being checked, then adds it through History; Undo takes it out', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A blue vase', title: 'Blue Vase' })
    expect(preview).toMatchObject({ sendsToClaude: true, eligibility: { kind: 'ok' } })
    const first = await w.handlers['studio3d:create']({ previewId: preview.id })
    expect(first).toMatchObject({ status: 'needs-qa', jobId: preview.id, round: 1 })

    const during = await w.handlers['studio3d:projects']()
    expect(during).toEqual([expect.objectContaining({ id: preview.projectId, mode: 'describe', status: 'building' })])
    expect(await w.handlers['studio3d:install']({ projectId: preview.projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:delete-project']({ projectId: preview.projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:preview-mesh']({ projectId: preview.projectId })).toMatchObject({ projectId: preview.projectId })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])

    const done = await w.handlers['studio3d:qa-sheet']({ jobId: preview.id, round: 1, png: sheet() })
    expect(done).toMatchObject({ status: 'ready', project: { status: 'ready' } })
    expect(w.holds).toEqual({ taken: 1, released: 1 })
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ status: 'ready', lastError: null })

    const outcome = await w.handlers['studio3d:install']({ projectId: preview.projectId })
    if (outcome.status !== 'done') throw new Error(JSON.stringify(outcome))
    expect(outcome.entry.action).toBe('install-mod')
    const files = (await filesUnder(join(w.simsFolder, 'Mods'))).filter((f) => f.endsWith('.package'))
    expect(files).toHaveLength(1)
    const decoded = decodePackage(new Uint8Array(await readFile(join(w.simsFolder, 'Mods', files[0]!))))
    const count = (type: number) => decoded.resources.filter((r) => r.entry.type === type).length
    expect(count(RESOURCE_TYPES.OBJD)).toBe(1)
    expect(count(RESOURCE_TYPES.COBJ)).toBe(1)
    expect(count(RESOURCE_TYPES.MODL)).toBe(1)
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ status: 'installed', installedGroupId: `studio3d:${preview.projectId}` })
    expect(await w.handlers['studio3d:delete-project']({ projectId: preview.projectId })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })

    expect((await w.ctx.safety.undo(outcome.entry.id, () => {})).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ status: 'ready', installedFolder: null })
    expect(await w.handlers['studio3d:delete-project']({ projectId: preview.projectId })).toMatchObject({ refusal: { detail: 'nothing-to-do' } })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
    expect(await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8')).toBe('precious save data')
    expect(await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8')).toBe('precious tray data')
  })

  it('has Blender fit the build to the donor, so it fits what install checks', async () => {
    const w = await makeWorld()
    await makeVase(w)
    expect(w.requests.length).toBeGreaterThan(0)
    for (const request of w.requests) expect(request.archetypeOverrides?.envelope).toEqual(describeDonorProfile('tabletop-decor').envelope)
  })

  it('never installs while the donor is a placeholder, says why, and leaves Mods empty', async () => {
    const w = await makeWorld({ donorFor: (archetype) => ({ ...describeDonorProfile(archetype), isPlaceholder: true }) })
    const projectId = await makeVase(w)
    expect(w.requests.every((request) => request.archetypeOverrides === undefined)).toBe(true)
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ status: 'ready', lastError: DESCRIBE_NOT_INSTALLABLE_YET })
    expect(await w.handlers['studio3d:install']({ projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
  })

  it('reads a v0.6.0 creation: one too big for the game says so and never reaches Mods', async () => {
    const w = await makeWorld({ height: 0.5 }) // the donor is 0.436 m tall
    const projectId = await makeVase(w)
    await asV060File(w, projectId)
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ id: projectId, status: 'ready', lastError: DESCRIBE_TOO_BIG_FOR_GAME })
    expect(DESCRIBE_TOO_BIG_FOR_GAME).not.toMatch(/\b(?:donor|envelope|LOD|mesh|package|bounds)\b/i)
    expect(await w.handlers['studio3d:install']({ projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
  })

  it('reads a v0.6.0 creation that fits: it can go into her game', async () => {
    const w = await makeWorld()
    const projectId = await makeVase(w)
    await asV060File(w, projectId)
    expect((await w.handlers['studio3d:projects']())[0]).toMatchObject({ id: projectId, lastError: null })
    expect((await w.handlers['studio3d:install']({ projectId })).status).toBe('done')
  })

  it('refuses a stored install place that is not exactly one folder inside Mods', async () => {
    const w = await makeWorld()
    const projectId = await makeVase(w)
    const raw = JSON.parse(await readFile(join(w.projectsDir, projectId, DESCRIBE_FILE), 'utf8')) as Record<string, unknown>
    const installed = { simsFolder: w.simsFolder, rel: '../Options.ini', bytes: 1, sha256: 'a'.repeat(64), version: 1 }
    expect(parseStoredDescribe(JSON.stringify({ ...raw, installed }), projectId)).toBeNull()
    expect(parseStoredDescribe(JSON.stringify({ ...raw, installed: { ...installed, rel: 'Folder/file.package' } }), projectId)).not.toBeNull()
    expect(parseStoredDescribe(JSON.stringify({ ...raw, sizedForGame: 'yes' }), projectId)).toBeNull()
  })
})
