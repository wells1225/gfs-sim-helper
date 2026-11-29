// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../app-paths.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))

async function validateWithRelay(raw: string, expectedId: string): Promise<{ ok: boolean; report?: { pick: { tier: string }; hardware: { nvidia: { vramGB: number } | null } } }> {
  const modPath = pathToFileURL(join(THIS_DIR, '../../../relay/pc-report.mjs')).href
  const mod = (await import(/* @vite-ignore */ modPath)) as {
    validatePcReport: (raw: string, expectedId: string) => { ok: boolean; report?: { pick: { tier: string }; hardware: { nvidia: { vramGB: number } | null } } }
  }
  return mod.validatePcReport(raw, expectedId)
}
import type { Host, NvidiaGpuProbe } from '../locate/host.ts'
import { resetModFolderRoot } from '../requests/mod-folder.ts'
import { createContext } from '../services.ts'
import { studio3dHandlers } from './handlers.ts'
import {
  MAX_PC_REPORT_WIRE_BYTES,
  PC_REPORT_FILE,
  hardwareFingerprint,
  newPcReportId,
  runPcCheck,
  serializePcReport,
  type PcProbeDeps
} from './pc-check.ts'

const temps: string[] = []

afterEach(async () => {
  resetModFolderRoot()
  while (temps.length > 0) {
    await rm(temps.pop()!, { recursive: true, force: true })
  }
})

async function makeTempEnv(opts: {
  gpu?: NvidiaGpuProbe | null
  connectModFolder?: boolean
  probeDeps?: Partial<PcProbeDeps>
}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-studio3d-test-')))
  temps.push(root)
  const localAppData = join(root, 'LocalAppData')
  const appData = join(root, 'Roaming')
  const desktopDir = join(root, 'Desktop')
  const modFolder = join(root, 'G', 'My Drive', 'Sims Helper Mods')
  await mkdir(localAppData, { recursive: true })
  await mkdir(appData, { recursive: true })
  await mkdir(desktopDir, { recursive: true })
  await mkdir(modFolder, { recursive: true })

  const paths = appPaths({ localAppData, appData, desktopDir, env: {} })
  if (opts.connectModFolder) {
    await mkdir(paths.stateDir, { recursive: true })
    await writeFile(join(paths.stateDir, 'mod-folder.json'), JSON.stringify({ path: modFolder }))
  }

  let currentGpu: NvidiaGpuProbe | null = opts.gpu === undefined
    ? { name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.57', computeCap: '12.0' }
    : opts.gpu

  const host: Host = {
    documentsDir: join(root, 'Users', 'Lila', 'Documents'),
    env: { USERNAME: 'Lila', USERPROFILE: 'C:\\Users\\Lila' },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    },
    async probeNvidiaGpu() {
      return currentGpu
    }
  }

  let currentTime = new Date('2026-11-28T19:00:00.000Z')
  const ctx = createContext({
    host,
    paths,
    clock: { now: () => currentTime },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: () => {},
    reveal: () => {}
  })

  let freeDisk = 142.5
  let ramBytes = 32 * 1024 ** 3
  const probeDeps: PcProbeDeps = {
    totalmem: () => opts.probeDeps?.totalmem?.() ?? ramBytes,
    cpuModel: () => (opts.probeDeps?.cpuModel ? opts.probeDeps.cpuModel() : 'AMD Ryzen 7 7800X3D'),
    freeDiskGB: async (dir) => (opts.probeDeps?.freeDiskGB ? opts.probeDeps.freeDiskGB(dir) : freeDisk)
  }

  const handlers = studio3dHandlers(ctx, probeDeps)

  return {
    root,
    modFolder,
    paths,
    ctx,
    handlers,
    setGpu(next: NvidiaGpuProbe | null) {
      currentGpu = next
    },
    setFreeDisk(next: number) {
      freeDisk = next
    },
    setRamGB(gb: number) {
      ramBytes = gb * 1024 ** 3
    },
    setTime(iso: string) {
      currentTime = new Date(iso)
    }
  }
}

describe('studio3d pc-check and handlers', () => {
  it('keeps the report under 1 KB, sanitized of usernames/paths, and accepted by relay/pc-report.mjs', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.57', computeCap: '12.0' }
    })
    const evaluation = await runPcCheck(
      env.ctx.host,
      env.paths.dataDir,
      new Date('2026-11-28T19:00:00.000Z'),
      {
        totalmem: () => 32 * 1024 ** 3,
        cpuModel: () => 'AMD Ryzen 7 7800X3D C:\\Users\\Lila\\secret',
        freeDiskGB: async () => 142.5
      },
      env.ctx.redact
    )
    const id = newPcReportId(new Date('2026-11-28T19:00:00.000Z'))
    const raw = serializePcReport(id, evaluation, env.ctx.redact)

    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
    expect(raw).not.toContain('Lila')
    expect(raw).not.toContain('C:\\Users\\Lila')

    const validated = await validateWithRelay(raw, id)
    expect(validated.ok).toBe(true)
    if (validated.ok && validated.report) {
      expect(validated.report.pick.tier).toBe('mid-local')
      expect(validated.report.hardware.nvidia?.vramGB).toBe(8)
    }
  })

  it('produces a stable fingerprint across small free-disk changes but changes when tier or driver changes', async () => {
    const env = await makeTempEnv({})
    const deps = (disk: number): PcProbeDeps => ({
      totalmem: () => 32 * 1024 ** 3,
      cpuModel: () => 'AMD Ryzen 7 7800X3D',
      freeDiskGB: async () => disk
    })
    const first = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:00:00.000Z'), deps(142.5))
    const second = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:05:00.000Z'), deps(141.9))
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(hardwareFingerprint(first.hardware, first.recommendation)).toBe(first.fingerprint)

    // Crossing the 20 GB threshold changes tier from mid-local -> tight-local -> new fingerprint
    const third = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:10:00.000Z'), deps(18.0))
    expect(third.fingerprint).not.toBe(first.fingerprint)

    // Updating the driver changes the fingerprint
    env.setGpu({ name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.80', computeCap: '12.0' })
    const fourth = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:15:00.000Z'), deps(142.5))
    expect(fourth.fingerprint).not.toBe(first.fingerprint)
  })

  it('persists last check in stateDir/pc-check.json and works cleanly when Drive is not connected', async () => {
    const env = await makeTempEnv({ connectModFolder: false })

    expect(await env.handlers['studio3d:pc-status']()).toEqual({ lastCheck: null })

    const res = await env.handlers['studio3d:pc-check']()
    expect(res.tier).toBe('mid-local')
    expect(res.summary).toContain('about 7.5 GB')
    expect(res.summary).toContain('142 GB free')
    expect(res.installSizeLabel).toBe('7.5 GB')
    expect(res.recommendedItems.map((i) => i.id)).toEqual([
      'trellis2-q4',
      'mv-adapter',
      'portable-blender',
      'auto-remesher'
    ])

    const status = await env.handlers['studio3d:pc-status']()
    expect(status.lastCheck).toEqual(res)

    // Nothing written to the unconnected mod folder
    const modEntries = await readdir(env.modFolder)
    expect(modEntries).toEqual([])
  })

  it('writes one deduplicated pc-report to Sims Helper Mods/pc-reports/ and sends again only when hardware changes or Drive connects later', async () => {
    const env = await makeTempEnv({ connectModFolder: false })

    // 1. Check before Drive is connected -> succeeds, no Drive file yet
    await env.handlers['studio3d:pc-check']()
    expect(await readdir(env.modFolder)).toEqual([])

    // 2. Connect Drive later, click Check again -> writes 1 report because previous run had not reported yet
    await writeFile(join(env.paths.stateDir, 'mod-folder.json'), JSON.stringify({ path: env.modFolder }))
    env.setTime('2026-11-28T19:01:00.000Z')
    await env.handlers['studio3d:pc-check']()

    const reportsDir = join(env.modFolder, 'pc-reports')
    const afterFirstReport = await readdir(reportsDir)
    expect(afterFirstReport).toHaveLength(1)
    expect(PC_REPORT_FILE.test(afterFirstReport[0]!)).toBe(true)

    const reportText = await readFile(join(reportsDir, afterFirstReport[0]!), 'utf8')
    expect(Buffer.byteLength(reportText, 'utf8')).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
    const id1 = afterFirstReport[0]!.slice(0, -'.json'.length)
    expect((await validateWithRelay(reportText, id1)).ok).toBe(true)

    // 3. Click Check again with slight disk drift -> deduplicated, still only 1 report file!
    env.setFreeDisk(141.8)
    env.setTime('2026-11-28T19:02:00.000Z')
    await env.handlers['studio3d:pc-check']()
    expect(await readdir(reportsDir)).toEqual(afterFirstReport)

    // 4. Driver updates -> new fingerprint -> writes a second report!
    env.setGpu({ name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.80', computeCap: '12.0' })
    env.setTime('2026-11-28T19:03:00.000Z')
    await env.handlers['studio3d:pc-check']()
    const afterUpdate = await readdir(reportsDir)
    expect(afterUpdate).toHaveLength(2)
  })

  it('keeps the fingerprint identical across disk drift even when a low-disk warning is present', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'NVIDIA GeForce RTX 5060 Ti', vramMB: 16303, driverVersion: '576.80', computeCap: '12.0' }
    })
    const deps = (disk: number): PcProbeDeps => ({
      totalmem: () => 32 * 1024 ** 3,
      cpuModel: () => 'AMD Ryzen 7 7800X3D',
      freeDiskGB: async () => disk
    })

    const at22_3 = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:00:00.000Z'), deps(22.3))
    const at22_1 = await runPcCheck(env.ctx.host, env.paths.dataDir, new Date('2026-11-28T19:05:00.000Z'), deps(22.1))
    expect(at22_3.recommendation.tier).toBe('mid-local')
    expect(at22_3.recommendation.warningCodes).toEqual(['disk-below-high'])
    expect(at22_1.recommendation.warningCodes).toEqual(['disk-below-high'])
    expect(at22_3.fingerprint).toBe(at22_1.fingerprint)
  })

  it('round-trips serialized reports through relay/pc-report.mjs across all 4 tiers and edge cases', async () => {
    const cases: Array<{
      label: string
      gpu: NvidiaGpuProbe | null
      ramGB: number
      diskGB: number | null
      expectedTier: string
    }> = [
      {
        label: 'high-local',
        gpu: { name: 'NVIDIA GeForce RTX 5060 Ti', vramMB: 16303, driverVersion: '576.80', computeCap: '12.0' },
        ramGB: 32,
        diskGB: 100,
        expectedTier: 'high-local'
      },
      {
        label: 'mid-local',
        gpu: { name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.57', computeCap: '12.0' },
        ramGB: 24,
        diskGB: 40,
        expectedTier: 'mid-local'
      },
      {
        label: 'tight-local',
        gpu: { name: 'NVIDIA GeForce RTX 4060', vramMB: 8188, driverVersion: '566.36', computeCap: '8.9' },
        ramGB: 16,
        diskGB: 25,
        expectedTier: 'tight-local'
      },
      {
        label: 'procedural-only-no-gpu',
        gpu: null,
        ramGB: 16,
        diskGB: 80,
        expectedTier: 'procedural-only'
      },
      {
        label: 'procedural-only-old-blackwell',
        gpu: { name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '572.83', computeCap: '12.0' },
        ramGB: 32,
        diskGB: 100,
        expectedTier: 'procedural-only'
      },
      {
        label: 'procedural-only-unknown-disk',
        gpu: { name: 'NVIDIA GeForce RTX 4060', vramMB: 8188, driverVersion: '566.36', computeCap: null },
        ramGB: 32,
        diskGB: null,
        expectedTier: 'procedural-only'
      }
    ]

    for (const c of cases) {
      const env = await makeTempEnv({ gpu: c.gpu })
      const now = new Date('2026-11-28T19:00:00.000Z')
      const evaluation = await runPcCheck(
        env.ctx.host,
        env.paths.dataDir,
        now,
        {
          totalmem: () => c.ramGB * 1024 ** 3,
          cpuModel: () => 'AMD Ryzen 7 7800X3D',
          freeDiskGB: async () => c.diskGB
        },
        env.ctx.redact
      )
      const id = newPcReportId(now)
      const wire = serializePcReport(id, evaluation, env.ctx.redact)
      expect(Buffer.byteLength(wire, 'utf8'), c.label).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
      const checked = await validateWithRelay(wire, id)
      expect(checked.ok, c.label).toBe(true)
      expect(checked.report?.pick.tier, c.label).toBe(c.expectedTier)
    }
  })

  it('keeps even worst-case 120-char GPU/CPU reports strictly under 1 KB and valid for relay/pc-report.mjs', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'N'.repeat(120), vramMB: 8151, driverVersion: '576.57', computeCap: '12.0' }
    })
    const now = new Date('2026-11-28T19:00:00.000Z')
    const evaluation = await runPcCheck(env.ctx.host, env.paths.dataDir, now, {
      totalmem: () => 12_345 * 1024 ** 3,
      cpuModel: () => 'C'.repeat(120),
      freeDiskGB: async () => 99_999.9
    })
    const id = newPcReportId(now)
    const wire = serializePcReport(id, evaluation)
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
    expect((await validateWithRelay(wire, id)).ok).toBe(true)
  })
})
