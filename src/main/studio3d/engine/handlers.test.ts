// @vitest-environment node
// Describe it through the real 3D Creator handlers: the channels, the list, and that a Describe creation never goes
// into her game in this version. Claude and the sandboxed pipeline are fakes; the gate, budget and stores are real.
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../../app-paths.ts'
import type { Host } from '../../locate/host.ts'
import type { AppContext, MakerReply } from '../../ports.ts'
import { createContext } from '../../services.ts'
import type { ValidatedBlenderOutput } from '../blender/types.ts'
import { DESCRIBE_NOT_INSTALLABLE_YET, studio3dCreatorHandlers } from '../creator-handlers.ts'
import { encodeGlb } from '../package/glb.ts'
import { encodePng } from '../package/png.ts'

const USER = 'LilaSecretUser'
const USAGE = { inputTokens: 1_000, outputTokens: 500, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const SCRIPT = 'import bpy\nmesh = bpy.data.meshes.new("vase")\nobj = bpy.data.objects.new("vase", mesh)\nbpy.context.scene.collection.objects.link(obj)'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function output(): ValidatedBlenderOutput {
  const glb = () =>
    encodeGlb({
      positions: new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.2, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      indices: new Uint16Array([0, 1, 2])
    })
  const diffuse = { width: 1, height: 1, rgba: new Uint8Array([40, 80, 200, 255]) }
  const lod = (n: 0 | 1 | 2) => ({ lod: n, triangles: 1, vertices: 3, glbBytes: glb() })
  return { lods: [lod(0), lod(1), lod(2)], diffuse, diffusePng: encodePng(diffuse), bakedTexture: true } as unknown as ValidatedBlenderOutput
}

async function makeWorld() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-describe-h-')))
  roots.push(root)
  const userHome = join(root, 'Users', USER)
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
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
  const handlers = studio3dCreatorHandlers(ctx, {
    enabled: true,
    describe: { sandboxState: async () => ({ kind: 'ok' }), runPipeline: async () => ({ status: 'ok', jobId: 'd1', output: output() }), cancelPipeline: () => false }
  })
  return { handlers, holds, simsFolder }
}

const sheet = () => encodePng({ width: 1024, height: 768, rgba: new Uint8Array(1024 * 768 * 4).fill(200) })

describe('Describe it through the 3D Creator handlers', () => {
  it('makes a creation, shows it as building during the look-over, then ready, and never puts it in her game', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['studio3d:create-preview']({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A blue vase', title: 'Blue Vase' })
    expect(preview).toMatchObject({ sendsToClaude: true, eligibility: { kind: 'ok' } })
    const first = await w.handlers['studio3d:create']({ previewId: preview.id })
    expect(first).toMatchObject({ status: 'needs-qa', jobId: preview.id, round: 1 })

    const during = await w.handlers['studio3d:projects']()
    expect(during).toEqual([expect.objectContaining({ id: preview.projectId, mode: 'describe', status: 'building' })])
    expect(await w.handlers['studio3d:delete-project']({ projectId: preview.projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await w.handlers['studio3d:preview-mesh']({ projectId: preview.projectId })).toMatchObject({ projectId: preview.projectId })

    const done = await w.handlers['studio3d:qa-sheet']({ jobId: preview.id, round: 1, png: sheet() })
    expect(done).toMatchObject({ status: 'ready', project: { status: 'ready' } })
    expect(w.holds).toEqual({ taken: 1, released: 1 })

    const after = await w.handlers['studio3d:projects']()
    expect(after[0]).toMatchObject({ status: 'ready', lastError: DESCRIBE_NOT_INSTALLABLE_YET })
    expect(await w.handlers['studio3d:install']({ projectId: preview.projectId })).toMatchObject({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await readdir(join(w.simsFolder, 'Mods'))).toEqual([])

    expect(await w.handlers['studio3d:delete-project']({ projectId: preview.projectId })).toMatchObject({ refusal: { detail: 'nothing-to-do' } })
    expect(await w.handlers['studio3d:projects']()).toEqual([])
  })
})
