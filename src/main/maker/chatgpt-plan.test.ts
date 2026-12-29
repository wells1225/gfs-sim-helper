// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type { PlanRuntime } from '../assist/plan.ts'
import type { Host } from '../locate/host.ts'
import { createContext } from '../services.ts'
import { makerHandlers } from './handlers.ts'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

const VALID_MOD_JSON = JSON.stringify({
  title: 'Fast Homework',
  slug: 'fast_homework',
  summary: 'Halves homework duration for teens.',
  kind: 'script',
  pythonFiles: [
    {
      path: 'sims_helper_fast_homework/__init__.py',
      source: 'def adjust_homework(speed):\n    return speed * 2\n'
    }
  ],
  tuningFiles: [],
  stblStrings: []
})

async function makeWorld(planOverrides: Partial<PlanRuntime['client']> = {}, keyPresent = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-maker-chatgpt-')))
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
    keyStore: {
      ...base.keyStore,
      status: async () => (keyPresent ? ('set' as const) : ('not-set' as const)),
      generate: claudeGenerate
    }
  }

  const plan: PlanRuntime = {
    client: {
      getSession: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
      listModels: vi.fn(async () => [{ slug: 'gpt-5', displayName: 'GPT-5' }]),
      signIn: vi.fn(async () => ({ status: 'connected' as const, sharing: true })),
      cancelSignIn: vi.fn(),
      disconnect: vi.fn(async () => {}),
      streamResponse: vi.fn(async () => ({ text: VALID_MOD_JSON })),
      ...planOverrides
    },
    usage: vi.fn(async () => {})
  }

  const handlers = makerHandlers(ctx, plan)
  return { handlers, plan, claudeGenerate }
}

describe('Mod Maker with ChatGPT subscription', () => {
  it('reports canBuild=true without a Claude API key and builds with zero dollar cost or budget spend', async () => {
    const w = await makeWorld()
    const status = await w.handlers['maker:status']()
    expect(status.keyStatus).toBe('not-set')
    expect(status.planStatus).toBe('ready')
    expect(status.defaultProvider).toBe('chatgpt')
    expect(status.canBuild).toBe(true)

    const preview = await w.handlers['maker:preview']({ prompt: 'Make teen Sims finish homework faster' })
    expect(preview.provider).toBe('chatgpt')
    expect(preview.isSubscription).toBe(true)
    expect(preview.estimatedMaxCents).toBe(0)
    expect(preview.eligibility).toEqual({ kind: 'ok' })

    const built = await w.handlers['maker:build']({ previewId: preview.id })
    expect(built.status).toBe('ready')
    if (built.status === 'ready') {
      expect(built.project.title).toBe('Fast Homework')
      expect(built.project.spentCents).toBe(0)
      expect(built.budget.monthlySpentCents).toBe(0)
    }
    expect(w.claudeGenerate).not.toHaveBeenCalled()
    expect(w.plan.client.streamResponse).toHaveBeenCalledTimes(1)
  })

  it('never silently falls back to Claude API when ChatGPT hits a usage limit', async () => {
    const w = await makeWorld(
      {
        streamResponse: vi.fn(async () => {
          throw { code: 'subscription_sharing_usage_limit_exceeded', status: 429 }
        })
      },
      true
    )

    const preview = await w.handlers['maker:preview']({
      prompt: 'Make teen Sims finish homework faster',
      provider: 'chatgpt'
    })
    expect(preview.provider).toBe('chatgpt')
    expect(preview.isSubscription).toBe(true)

    const built = await w.handlers['maker:build']({ previewId: preview.id })
    expect(built.status).toBe('failed')
    if (built.status === 'failed') {
      expect(built.why).toBe('limit-reached')
      expect(built.budget.monthlySpentCents).toBe(0)
    }
    expect(w.claudeGenerate).not.toHaveBeenCalled()
  })
})
