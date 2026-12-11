// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_CAPS, type RiskyScript } from '../../shared/corebundle.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import { createContext } from '../services.ts'
import { riskyNow } from './play-stop.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeHost(): Host {
  return {
    documentsDir: '/fake/Documents',
    env: { USERNAME: 'Lila' },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    }
  }
}

async function makeCtx(dataDir: string) {
  const paths = appPaths({
    localAppData: join(dataDir, 'Local'),
    appData: join(dataDir, 'Roaming'),
    desktopDir: join(dataDir, 'Desktop'),
    env: {}
  })
  await mkdir(paths.stateDir, { recursive: true })
  return createContext({
    host: makeHost(),
    paths,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (d) => Buffer.from(d).toString('utf8')
    },
    emit: () => {},
    reveal: () => {}
  })
}

describe('riskyNow (§5.2.5)', () => {
  it('returns [] when disabled (default SCRIPT_SAFETY_READY = false)', async () => {
    const root = await makeTempDir('sims-playstop-')
    const ctx = await makeCtx(root)
    expect(await riskyNow(ctx)).toEqual([])
  })

  it('keeps only risky scripts still present in Mods/ and drops removed or traversal entries', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsDir = join(root, 'Sims4')
    await mkdir(join(simsDir, 'Mods', 'BadMod'), { recursive: true })
    await writeFile(join(simsDir, 'Mods', 'BadMod', 'still_here.ts4script'), 'zip')

    const ctx = await makeCtx(root)
    await writeFile(join(ctx.paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: simsDir }))

    const present: RiskyScript = {
      relPath: 'BadMod/still_here.ts4script',
      groupId: 'dir:badmod',
      indicators: ['download-and-run'],
      entry: 'bad.py'
    }
    const gone: RiskyScript = {
      relPath: 'BadMod/already_set_aside.ts4script',
      groupId: 'dir:badmod',
      indicators: ['shell-launch'],
      entry: 'gone.py'
    }
    const traversal: RiskyScript = {
      relPath: '../Options.ini',
      groupId: 'file:bad',
      indicators: ['known-bad'],
      entry: 'x.py'
    }

    const scan = sampleScan()
    ctx.session.scan = {
      ...scan,
      folder: { ...scan.folder, path: simsDir },
      scriptSafety: {
        status: 'done',
        risky: [present, gone, traversal],
        watch: [],
        scriptsChecked: 3,
        scriptsSkipped: 0,
        tookMs: 5
      }
    }

    expect(await riskyNow(ctx, { enabled: true })).toEqual([present])
  })

  it('returns [] when settings.json points to a different Sims folder than the cached scan', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsA = join(root, 'SimsA')
    const simsB = join(root, 'SimsB')
    await mkdir(join(simsA, 'Mods'), { recursive: true })
    await writeFile(join(simsA, 'Mods', 'bad.ts4script'), 'zip')

    const ctx = await makeCtx(root)
    await writeFile(join(ctx.paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: simsB }))

    const scan = sampleScan()
    ctx.session.scan = {
      ...scan,
      folder: { ...scan.folder, path: simsA },
      scriptSafety: {
        status: 'done',
        risky: [{ relPath: 'bad.ts4script', groupId: 'file:bad', indicators: ['shell-launch'], entry: 'a.py' }],
        watch: [],
        scriptsChecked: 1,
        scriptsSkipped: 0,
        tookMs: 2
      }
    }

    expect(await riskyNow(ctx, { enabled: true })).toEqual([])
  })

  it('caps returned results at CORE_CAPS.maxRiskyShown', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsDir = join(root, 'Sims4')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })

    const risky: RiskyScript[] = []
    for (let i = 0; i < CORE_CAPS.maxRiskyShown + 5; i += 1) {
      const relPath = `mod_${i}.ts4script`
      await writeFile(join(simsDir, 'Mods', relPath), 'zip')
      risky.push({ relPath, groupId: `file:${relPath}`, indicators: ['shell-launch'], entry: 'a.py' })
    }

    const ctx = await makeCtx(root)
    const scan = sampleScan()
    ctx.session.scan = {
      ...scan,
      folder: { ...scan.folder, path: simsDir },
      scriptSafety: { status: 'done', risky, watch: [], scriptsChecked: risky.length, scriptsSkipped: 0, tookMs: 2 }
    }

    const result = await riskyNow(ctx, { enabled: true })
    expect(result).toHaveLength(CORE_CAPS.maxRiskyShown)
  })

  it('filters out already-set-aside scripts BEFORE capping at CORE_CAPS.maxRiskyShown', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsDir = join(root, 'Sims4')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })

    // First 20 risky scripts are already set aside (not on disk); the next 5 are still in Mods/.
    const risky: RiskyScript[] = []
    for (let i = 0; i < CORE_CAPS.maxRiskyShown; i += 1) {
      const relPath = `set_aside_${i}.ts4script`
      risky.push({ relPath, groupId: `file:${relPath}`, indicators: ['shell-launch'], entry: 'a.py' })
    }
    const stillActive: RiskyScript[] = []
    for (let i = 0; i < 5; i += 1) {
      const relPath = `still_here_${i}.ts4script`
      await writeFile(join(simsDir, 'Mods', relPath), 'zip')
      const item: RiskyScript = { relPath, groupId: `file:${relPath}`, indicators: ['download-and-run'], entry: 'b.py' }
      risky.push(item)
      stillActive.push(item)
    }

    const ctx = await makeCtx(root)
    const scan = sampleScan()
    ctx.session.scan = {
      ...scan,
      folder: { ...scan.folder, path: simsDir },
      scriptSafety: { status: 'done', risky, watch: [], scriptsChecked: risky.length, scriptsSkipped: 0, tookMs: 2 }
    }

    const result = await riskyNow(ctx, { enabled: true })
    expect(result).toEqual(stillActive)

    // When >20 scripts remain present after already-set-aside ones, returns the first 20 present ones.
    for (let i = 5; i < CORE_CAPS.maxRiskyShown + 3; i += 1) {
      const relPath = `still_here_${i}.ts4script`
      await writeFile(join(simsDir, 'Mods', relPath), 'zip')
      const item: RiskyScript = { relPath, groupId: `file:${relPath}`, indicators: ['download-and-run'], entry: 'b.py' }
      risky.push(item)
      stillActive.push(item)
    }
    const capped = await riskyNow(ctx, { enabled: true })
    expect(capped).toEqual(stillActive.slice(0, CORE_CAPS.maxRiskyShown))
  })

  it('fails open to [] on any error', async () => {
    const badCtx = {
      get session() {
        throw new Error('boom')
      }
    } as unknown as Parameters<typeof riskyNow>[0]
    expect(await riskyNow(badCtx, { enabled: true })).toEqual([])
  })
})
