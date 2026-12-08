// @vitest-environment node
import { zipSync } from 'fflate'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_CAPS, type RiskyScript } from '../../shared/corebundle.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import { buildInventory } from '../inventory/index.ts'
import type { Host } from '../locate/host.ts'
import { createContext } from '../services.ts'
import { checkScripts, clearScriptSafetyCache } from './index.ts'
import { riskyNow } from './play-stop.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  clearScriptSafetyCache()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function startWithOneWarning() {
  const root = await makeTempDir('sims-playstop-')
  const ctx = await makeCtx(root)
  const folderPath = join(root, 'Sims4')
  const modsDir = join(folderPath, 'Mods')
  const settings = join(ctx.paths.stateDir, 'settings.json')
  await mkdir(modsDir, { recursive: true })
  await writeFile(settings, JSON.stringify({ folderPath }))
  // The filename alone triggers a warning. No executable content is needed.
  const flagged = zipSync({ 'placeholder.exe': new Uint8Array() })
  await writeFile(join(modsDir, 'a.ts4script'), flagged)
  async function scan() {
    const inventory = await buildInventory({ modsDir, curseForgeInstanceFile: null })
    const scriptSafety = await checkScripts({ folderPath, inventory }, { enabled: true })
    expect(scriptSafety.status).toBe('done')
    const sample = sampleScan()
    ctx.session.scan = { ...sample, folder: { ...sample.folder, path: folderPath }, inventory, scriptSafety }
  }
  await scan()
  expect((await riskyNow(ctx, { enabled: true })).map((r) => r.relPath)).toEqual(['a.ts4script'])
  return { ctx, root, modsDir, settings, flagged, scan }
}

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

  it('filters existing files before capping at CORE_CAPS.maxRiskyShown so item #21+ is not missed after #1..#20 are removed', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsDir = join(root, 'Sims4')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })

    const risky: RiskyScript[] = []
    for (let i = 0; i < CORE_CAPS.maxRiskyShown + 3; i += 1) {
      const relPath = `mod_${i}.ts4script`
      // Only items beyond index 20 still exist on disk
      if (i >= CORE_CAPS.maxRiskyShown) {
        await writeFile(join(simsDir, 'Mods', relPath), 'zip')
      }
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
    expect(result.map((r) => r.relPath)).toEqual([
      `mod_${CORE_CAPS.maxRiskyShown}.ts4script`,
      `mod_${CORE_CAPS.maxRiskyShown + 1}.ts4script`,
      `mod_${CORE_CAPS.maxRiskyShown + 2}.ts4script`
    ])

    // Once more than a full page survives, keep the first present scripts in scan order.
    const cap = CORE_CAPS.maxRiskyShown
    for (let i = risky.length; i < 2 * cap + 3; i += 1) {
      const relPath = `mod_${i}.ts4script`
      await writeFile(join(simsDir, 'Mods', relPath), 'zip')
      risky.push({ relPath, groupId: `file:${relPath}`, indicators: ['download-and-run'], entry: 'b.py' })
    }
    expect(await riskyNow(ctx, { enabled: true })).toEqual(risky.slice(cap, 2 * cap))
  })

  it('still catches remaining risky scripts when ctx.session.scan was cleared after a fix', async () => {
    const root = await makeTempDir('sims-playstop-')
    const simsDir = join(root, 'Sims4')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })
    await writeFile(join(simsDir, 'Mods', 'bad_a.ts4script'), 'zip')
    await writeFile(join(simsDir, 'Mods', 'bad_b.ts4script'), 'zip')

    const ctx = await makeCtx(root)
    await writeFile(join(ctx.paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: simsDir }))

    const badA: RiskyScript = { relPath: 'bad_a.ts4script', groupId: 'file:a', indicators: ['shell-launch'], entry: 'a.py' }
    const badB: RiskyScript = { relPath: 'bad_b.ts4script', groupId: 'file:b', indicators: ['shell-launch'], entry: 'b.py' }
    const scan = sampleScan()
    ctx.session.scan = {
      ...scan,
      folder: { ...scan.folder, path: simsDir },
      scriptSafety: { status: 'done', risky: [badA, badB], watch: [], scriptsChecked: 2, scriptsSkipped: 0, tookMs: 2 }
    }

    expect(await riskyNow(ctx, { enabled: true })).toEqual([badA, badB])

    // Simulate setting aside bad_a (removed from disk) and the fix handler clearing ctx.session.scan
    await rm(join(simsDir, 'Mods', 'bad_a.ts4script'))
    ctx.session.scan = null

    expect(await riskyNow(ctx, { enabled: true })).toEqual([badB])

    // Once bad_b is also removed, riskyNow clears cleanly
    await rm(join(simsDir, 'Mods', 'bad_b.ts4script'))
    expect(await riskyNow(ctx, { enabled: true })).toEqual([])
  })

  it('uses the latest check-up after a play-set switch clears the scan, scoped to the active folder', async () => {
    const { ctx, root, modsDir, settings, flagged, scan } = await startWithOneWarning()
    await writeFile(join(modsDir, 'b.ts4script'), flagged)
    await scan()
    expect(ctx.session.scan?.scriptSafety).toMatchObject({
      risky: [{ relPath: 'a.ts4script' }, { relPath: 'b.ts4script' }]
    })

    // Switch play sets without pressing Play between the second check-up and the switch.
    await rm(join(modsDir, 'a.ts4script'))
    ctx.session.scan = null
    expect((await riskyNow(ctx, { enabled: true })).map((r) => r.relPath)).toEqual(['b.ts4script'])

    const other = join(root, 'OtherSims4')
    await mkdir(join(other, 'Mods'), { recursive: true })
    await writeFile(join(other, 'Mods', 'b.ts4script'), flagged)
    await writeFile(settings, JSON.stringify({ folderPath: other }))
    expect(await riskyNow(ctx, { enabled: true })).toEqual([])
  })

  it('forgets a previous Play warning after a clean rescan of a replacement at the same path', async () => {
    const { ctx, modsDir, scan } = await startWithOneWarning()
    await writeFile(join(modsDir, 'a.ts4script'), zipSync({ 'safe.py': new Uint8Array() }))
    await scan()
    expect(ctx.session.scan?.scriptSafety).toMatchObject({ risky: [], scriptsChecked: 1 })
    ctx.session.scan = null
    expect(await riskyNow(ctx, { enabled: true })).toEqual([])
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
