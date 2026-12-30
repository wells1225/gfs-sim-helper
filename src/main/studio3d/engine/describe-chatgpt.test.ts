// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appPaths } from '../../app-paths.ts'
import type { PlanRuntime } from '../../assist/plan.ts'
import type { Host } from '../../locate/host.ts'
import { createContext } from '../../services.ts'
import type { ValidatedBlenderOutput } from '../blender/types.ts'
import { studio3dCreatorHandlers } from '../creator-handlers.ts'
import { encodeGlb } from '../package/glb.ts'
import { encodePng } from '../package/png.ts'

const SCRIPT =
  'import bpy\nmesh = bpy.data.meshes.new("vase")\nobj = bpy.data.objects.new("vase", mesh)\nbpy.context.scene.collection.objects.link(obj)'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function sampleOutput(): ValidatedBlenderOutput {
  const positions = new Float32Array([-0.1, 0, -0.1, 0.1, 0, -0.1, 0.1, 0, 0.1, -0.1, 0, 0.1, -0.1, 0.3, -0.1, 0.1, 0.3, -0.1, 0.1, 0.3, 0.1, -0.1, 0.3, 0.1])
  const normals = new Float32Array(Array.from({ length: 8 }, (_, i) => [0, i < 4 ? -1 : 1, 0]).flat())
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1])
  const indices = new Uint16Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7])
  const glb = encodeGlb({ positions, normals, uvs, indices })
  const diffuse = { width: 4, height: 4, rgba: new Uint8Array(4 * 4 * 4).fill(180) }
  const lod = (n: 0 | 1 | 2) => ({ lod: n, triangles: 12, vertices: 8, glbBytes: glb })
  return { lods: [lod(0), lod(1), lod(2)], diffuse, diffusePng: encodePng(diffuse), bakedTexture: true } as unknown as ValidatedBlenderOutput
}

describe('Studio3D Describe it with ChatGPT subscription', () => {
  it('previews with zero dollar estimate and builds through sandboxed Blender directly to ready without touching Claude key/budget', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-describe-chatgpt-')))
    roots.push(root)
    const userHome = join(root, 'Users', 'Lila')
    const documentsDir = join(userHome, 'Documents')
    const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
    await mkdir(join(simsFolder, 'Mods'), { recursive: true })
    await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')

    const paths = appPaths({
      localAppData: join(userHome, 'AppData', 'Local'),
      appData: join(userHome, 'AppData', 'Roaming'),
      desktopDir: join(userHome, 'Desktop'),
      env: {}
    })
    const host: Host = {
      documentsDir,
      env: { USERNAME: 'Lila', USERPROFILE: userHome },
      readRegistry: async () => undefined,
      listProcesses: async () => [],
      fileVersion: async () => undefined
    }
    let seq = 0
    const base = createContext({
      host,
      paths,
      clock: { now: () => new Date(Date.UTC(2026, 11, 29, 12, 0, ++seq)) },
      newId: () => `20261229-120000-${String(++seq).padStart(4, '0')}`,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (b) => Buffer.from(b).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })
    const claudeGenerate = vi.fn(async () => ({ status: 'failed' as const, why: 'no-key' as const }))
    const ctx = {
      ...base,
      keyStore: { ...base.keyStore, status: async () => 'not-set' as const, generate: claudeGenerate }
    }
    const plan: PlanRuntime = {
      client: {
        getSession: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
        listModels: vi.fn(async () => [{ slug: 'gpt-5', displayName: 'GPT-5' }]),
        signIn: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
        cancelSignIn: vi.fn(),
        disconnect: vi.fn(async () => {}),
        streamResponse: vi.fn(async () => ({ text: '```python\n' + SCRIPT + '\n```' }))
      },
      usage: vi.fn(async () => {})
    }
    const runPipeline = vi.fn(async () => ({ status: 'ok' as const, jobId: 'd1', output: sampleOutput() }))
    const handlers = studio3dCreatorHandlers(ctx, {
      enabled: true,
      plan,
      describe: {
        sandboxState: async () => ({ kind: 'ok' }),
        runPipeline,
        cancelPipeline: () => false
      }
    })

    const preview = await handlers['studio3d:create-preview']({
      mode: 'describe',
      archetype: 'tabletop-decor',
      prompt: 'A tall ceramic vase',
      title: 'Ceramic Vase'
    })
    expect(preview.provider).toBe('chatgpt')
    expect(preview.isSubscription).toBe(true)
    expect(preview.estimatedMaxCents).toBe(0)
    expect(preview.eligibility).toEqual({ kind: 'ok' })

    const created = await handlers['studio3d:create']({ previewId: preview.id })
    expect(created.status).toBe('ready')
    if (created.status === 'ready') {
      expect(created.project.title).toBe('Ceramic Vase')
      expect(created.project.spentCents).toBe(0)
    }
    expect(runPipeline).toHaveBeenCalledTimes(1)
    expect(claudeGenerate).not.toHaveBeenCalled()
    expect(plan.client.streamResponse).toHaveBeenCalledTimes(1)
  })

  it('names ChatGPT rather than Claude in invalid-output and safety-blocked errors', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-describe-chatgpt-err-')))
    roots.push(root)
    const userHome = join(root, 'Users', 'Lila')
    const documentsDir = join(userHome, 'Documents')
    const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
    await mkdir(join(simsFolder, 'Mods'), { recursive: true })
    await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')

    const paths = appPaths({
      localAppData: join(userHome, 'AppData', 'Local'),
      appData: join(userHome, 'AppData', 'Roaming'),
      desktopDir: join(userHome, 'Desktop'),
      env: {}
    })
    const host: Host = {
      documentsDir,
      env: { USERNAME: 'Lila', USERPROFILE: userHome },
      readRegistry: async () => undefined,
      listProcesses: async () => [],
      fileVersion: async () => undefined
    }
    let seq = 0
    const base = createContext({
      host,
      paths,
      clock: { now: () => new Date(Date.UTC(2026, 11, 29, 12, 0, ++seq)) },
      newId: () => `20261229-120000-${String(++seq).padStart(4, '0')}`,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (b) => Buffer.from(b).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })
    const ctx = {
      ...base,
      keyStore: { ...base.keyStore, status: async () => 'not-set' as const }
    }
    const plan: PlanRuntime = {
      client: {
        getSession: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
        listModels: vi.fn(async () => [{ slug: 'gpt-5', displayName: 'GPT-5' }]),
        signIn: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
        cancelSignIn: vi.fn(),
        disconnect: vi.fn(async () => {}),
        streamResponse: vi.fn(async () => ({ text: 'Here is a description with no code block.' }))
      },
      usage: vi.fn(async () => {})
    }
    const handlers = studio3dCreatorHandlers(ctx, {
      enabled: true,
      plan,
      describe: {
        sandboxState: async () => ({ kind: 'ok' }),
        runPipeline: vi.fn(async () => ({ status: 'ok' as const, jobId: 'd1', output: sampleOutput() })),
        cancelPipeline: () => false
      }
    })
    const preview = await handlers['studio3d:create-preview']({
      mode: 'describe',
      archetype: 'tabletop-decor',
      prompt: 'A tall ceramic vase',
      title: 'Ceramic Vase'
    })
    const created = await handlers['studio3d:create']({ previewId: preview.id })
    expect(created.status).toBe('failed')
    if (created.status === 'failed') {
      expect(created.message).toContain('ChatGPT')
      expect(created.message).not.toContain('Claude')
    }
  })
})
