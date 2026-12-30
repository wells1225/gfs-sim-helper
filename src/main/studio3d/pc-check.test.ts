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
import type { Studio3dAddonResult, Studio3dAddonStatus, Studio3dComponentStatus } from '../../shared/model.ts'
import { reportAddonOutcome, runStartupPcCheck, studio3dHandlers } from './handlers.ts'
import {
  ADDON_OUTCOME_COMPONENT_IDS,
  ADDON_OUTCOME_COMPONENT_STATES,
  addonOutcomeFrom,
  MAX_PC_REPORT_WIRE_BYTES,
  PC_REPORT_FILE,
  hardwareFingerprint,
  newPcReportId,
  runPcCheck,
  serializePcReport,
  type PcAddonOutcome,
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
    probeDeps,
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


type RelayOutcome = { ok: boolean; reason?: string; report?: { addonOutcome?: PcAddonOutcome } }
async function validateOutcomeWithRelay(raw: string, expectedId: string): Promise<RelayOutcome> {
  return (await validateWithRelay(raw, expectedId)) as unknown as RelayOutcome
}

function addonStatus(components: Studio3dComponentStatus[]): Studio3dAddonStatus {
  return {
    ready: true,
    tier: 'mid-local',
    components,
    totalDownloadBytes: 0,
    freeDiskBytes: null,
    enoughDisk: true,
    interrupted: false,
    busy: false
  }
}

function component(id: Studio3dComponentStatus['id'], state: Studio3dComponentStatus['state']): Studio3dComponentStatus {
  return {
    id,
    name: 'C:\\Users\\Lila\\name',
    version: '1',
    installedVersion: null,
    state,
    downloadBytes: 1,
    detail: 'C:\\Users\\Lila\\AppData\\detail'
  }
}

const AT = new Date('2026-11-28T19:30:00.000Z')

describe('studio3d install outcome in the PC report', () => {
  it('maps each install answer to enum codes, copies no detail or name, and never claims a smoke test ran', () => {
    const comps = [component('blender', 'installed'), component('trellis-cpp', 'failed')]
    const cases: Array<[Studio3dAddonResult, string, string]> = [
      [{ status: 'done', addon: addonStatus(comps) }, 'installed', 'none'],
      [{ status: 'cancelled', addon: addonStatus(comps) }, 'cancelled', 'none'],
      [{ status: 'nothing-running', addon: addonStatus(comps) }, 'failed', 'nothing-running'],
      [{ status: 'refused', why: 'offline', message: 'C:\\Users\\Lila', addon: addonStatus(comps) }, 'failed', 'offline']
    ]
    for (const [result, expectedResult, expectedReason] of cases) {
      const outcome = addonOutcomeFrom('install-all', result, AT)
      expect(outcome).toEqual({
        at: AT.toISOString(),
        by: 'install-all',
        result: expectedResult,
        reason: expectedReason,
        smokeTest: 'not-run',
        components: [
          { id: 'blender', state: 'installed' },
          { id: 'trellis-cpp', state: 'failed' }
        ]
      })
      expect(JSON.stringify(outcome)).not.toContain('Lila')
    }
    const many = Array.from({ length: 14 }, () => component('blender', 'installed'))
    expect(addonOutcomeFrom('update', { status: 'done', addon: addonStatus(many) }, AT)?.components).toHaveLength(10)
    expect(addonOutcomeFrom('bogus' as never, { status: 'done', addon: addonStatus([]) }, AT)).toBeNull()
    // A second click while one install runs is not an install that ended, so nothing is sent.
    expect(addonOutcomeFrom('install-all', { status: 'refused', why: 'busy', message: 'busy', addon: addonStatus(comps) }, AT)).toBeNull()
  })

  it('carries a real smoke test result only for an install that finished', () => {
    const comps = [component('blender', 'installed')]
    const done: Studio3dAddonResult = { status: 'done', addon: addonStatus(comps) }
    expect(addonOutcomeFrom('install-all', done, AT, 'passed')?.smokeTest).toBe('passed')
    expect(addonOutcomeFrom('install-all', done, AT, 'failed')?.smokeTest).toBe('failed')
    expect(addonOutcomeFrom('install-all', done, AT, 'not-run')?.smokeTest).toBe('not-run')
    expect(addonOutcomeFrom('install-all', done, AT)?.smokeTest).toBe('not-run')
    // An install that did not finish never says a smoke test ran, whatever the caller passes.
    const unfinished: Studio3dAddonResult[] = [
      { status: 'cancelled', addon: addonStatus(comps) },
      { status: 'nothing-running', addon: addonStatus(comps) },
      { status: 'refused', why: 'offline', message: 'm', addon: addonStatus(comps) }
    ]
    for (const result of unfinished) {
      expect(addonOutcomeFrom('install-all', result, AT, 'passed')?.smokeTest).toBe('not-run')
      expect(addonOutcomeFrom('install-all', result, AT, 'failed')?.smokeTest).toBe('not-run')
    }
    // An unknown value is never passed on.
    expect(addonOutcomeFrom('install-all', done, AT, 'bogus' as never)).toBeNull()
  })

  it('keeps local pictures out of the PC report, even when installing other tools', () => {
    const addon = addonStatus([component('sd-turbo', 'installed'), component('blender', 'installed')])
    expect(addonOutcomeFrom('sd-turbo', { status: 'done', addon }, AT)).toBeNull()
    expect(addonOutcomeFrom('install-all', { status: 'done', addon }, AT)?.components).toEqual([{ id: 'blender', state: 'installed' }])
  })

  it('every component id and state the app knows passes relay/pc-report.mjs', async () => {
    const env = await makeTempEnv({})
    const evaluation = await runPcCheck(env.ctx.host, env.paths.dataDir, AT, env.probeDeps)
    const id = newPcReportId(AT)
    const plain = JSON.parse(serializePcReport(id, evaluation)) as Record<string, unknown>
    for (const state of ADDON_OUTCOME_COMPONENT_STATES) {
      const outcome = addonOutcomeFrom(
        'continue',
        { status: 'done', addon: addonStatus(ADDON_OUTCOME_COMPONENT_IDS.map((cid) => component(cid, state))) },
        AT
      )!
      expect(outcome.components).toHaveLength(ADDON_OUTCOME_COMPONENT_IDS.length)
      // Checked against the relay's 4 KB file cap, so the app's 1 KB trim cannot hide an id the relay would refuse.
      const checked = await validateOutcomeWithRelay(JSON.stringify({ ...plain, addonOutcome: outcome }), id)
      expect(checked.ok, `${state}: ${checked.reason}`).toBe(true)
      expect(checked.report?.addonOutcome?.components).toEqual(outcome.components)
    }
  })

  it('keeps every component of a real high-local install in a real-sized report', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'NVIDIA GeForce RTX 5060 Ti', vramMB: 16303, driverVersion: '576.80', computeCap: '12.0' }
    })
    const evaluation = await runPcCheck(env.ctx.host, env.paths.dataDir, AT, {
      totalmem: () => 32 * 1024 ** 3,
      cpuModel: () => 'AMD Ryzen 7 7800X3D 8-Core Processor',
      freeDiskGB: async () => 22
    })
    expect(evaluation.recommendation.warnings.length).toBeGreaterThan(0)
    const tierComponents = (['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q8'] as const).map((cid) =>
      component(cid, 'needs-update')
    )
    const outcome = addonOutcomeFrom(
      'update',
      { status: 'refused', why: 'check-failed', message: 'x', addon: addonStatus(tierComponents) },
      AT
    )!
    const id = newPcReportId(AT)
    const wire = serializePcReport(id, evaluation, undefined, outcome)
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
    const checked = await validateOutcomeWithRelay(wire, id)
    expect(checked.ok, checked.reason).toBe(true)
    expect(checked.report?.addonOutcome).toEqual(outcome)
  })

  it('keeps the outcome codes through every trim of a maximal report, still under 1 KB and valid for the relay', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'N'.repeat(120), vramMB: 8151, driverVersion: '576.57', computeCap: '12.0' }
    })
    const base = await runPcCheck(env.ctx.host, env.paths.dataDir, AT, {
      totalmem: () => 12_345 * 1024 ** 3,
      cpuModel: () => 'C'.repeat(120),
      freeDiskGB: async () => 99_999.9
    })
    const evaluation = {
      ...base,
      recommendation: {
        ...base.recommendation,
        modelLabel: 'L'.repeat(80),
        components: Array.from({ length: 8 }, (_, i) => `${i}`.repeat(120)),
        reason: 'R'.repeat(240),
        warnings: Array.from({ length: 10 }, (_, i) => `${i}`.repeat(200))
      }
    }
    const longest = ADDON_OUTCOME_COMPONENT_IDS.map((id) => component(id, 'not-installed'))
    const outcome = addonOutcomeFrom(
      'install-all',
      { status: 'refused', why: 'download-failed', message: 'x', addon: addonStatus(longest) },
      AT
    )!
    expect(outcome.components).toHaveLength(10)

    const id = newPcReportId(AT)
    const wire = serializePcReport(id, evaluation, undefined, outcome)
    expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(MAX_PC_REPORT_WIRE_BYTES)
    const checked = await validateOutcomeWithRelay(wire, id)
    expect(checked.ok, checked.reason).toBe(true)
    expect(checked.report?.addonOutcome).toMatchObject({
      by: 'install-all',
      result: 'failed',
      reason: 'download-failed',
      smokeTest: 'not-run'
    })
    // Only the component list may shrink, from the end, and only once the pick prose is cut.
    const kept = checked.report?.addonOutcome?.components ?? []
    expect(kept.length).toBeGreaterThan(0)
    expect(kept).toEqual(outcome.components.slice(0, kept.length))

    // A real-sized report keeps a short outcome whole, and the old three-argument call has no outcome at all.
    const small = await runPcCheck(env.ctx.host, env.paths.dataDir, AT, env.probeDeps)
    const short = { ...outcome, components: outcome.components.slice(0, 2) }
    expect(JSON.parse(serializePcReport(id, small, undefined, short)).addonOutcome).toEqual(short)
    expect(JSON.parse(serializePcReport(id, small)).addonOutcome).toBeUndefined()
  })

  it('writes one report with the outcome after a PC check, skips the same outcome again, and keeps pc-check.json working', async () => {
    const env = await makeTempEnv({ connectModFolder: true })
    const reportsDir = join(env.modFolder, 'pc-reports')
    const first = await env.handlers['studio3d:pc-check']()
    expect(await readdir(reportsDir)).toHaveLength(1)
    // pc-check.json as written before PR 3D-13: no outcome key yet, and it still reads back.
    const stateFile = join(env.paths.stateDir, 'pc-check.json')
    expect(JSON.parse(await readFile(stateFile, 'utf8'))).not.toHaveProperty('reportedAddonOutcome')

    const installed = addonOutcomeFrom('install-all', { status: 'done', addon: addonStatus([component('blender', 'installed')]) }, AT)!
    env.setTime('2026-11-28T19:31:00.000Z')
    await reportAddonOutcome(env.ctx, installed, env.probeDeps)
    const afterOutcome = await readdir(reportsDir)
    expect(afterOutcome).toHaveLength(2)

    const reports = await Promise.all(
      afterOutcome.map(async (name) => ({ name, text: await readFile(join(reportsDir, name), 'utf8') }))
    )
    const withOutcome = reports.filter((r) => r.text.includes('addonOutcome'))
    expect(withOutcome).toHaveLength(1)
    const outcomeReport = withOutcome[0]!
    expect(outcomeReport.text).not.toContain('Lila')
    const checked = await validateOutcomeWithRelay(outcomeReport.text, outcomeReport.name.slice(0, -'.json'.length))
    expect(checked.ok, checked.reason).toBe(true)
    expect(checked.report?.addonOutcome).toEqual(installed)

    // The state keeps her check result and gains only the outcome key.
    const state = JSON.parse(await readFile(stateFile, 'utf8'))
    expect(state.result).toEqual(first)
    expect(typeof state.reportedAddonOutcome).toBe('string')
    expect((await env.handlers['studio3d:pc-status']()).lastCheck).toEqual(first)

    // The same outcome on the same hardware sends nothing, even after another PC check rewrote the state.
    env.setTime('2026-11-28T19:32:00.000Z')
    await env.handlers['studio3d:pc-check']()
    await reportAddonOutcome(env.ctx, { ...installed, at: '2026-11-28T19:32:00.000Z' }, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(2)

    // A different result is sent.
    const failed = { ...installed, result: 'failed' as const, reason: 'offline' as const }
    env.setTime('2026-11-28T19:33:00.000Z')
    await reportAddonOutcome(env.ctx, failed, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(3)

    // The same install with a new smoke test result is sent again, and its key replaces the old one.
    const smokePassed = { ...failed, result: 'installed' as const, reason: 'none' as const, smokeTest: 'passed' as const }
    env.setTime('2026-11-28T19:33:20.000Z')
    await reportAddonOutcome(env.ctx, smokePassed, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(4)
    const keyAfterPass = JSON.parse(await readFile(stateFile, 'utf8')).reportedAddonOutcome as string
    expect(keyAfterPass.endsWith('|installed|none|passed')).toBe(true)
    env.setTime('2026-11-28T19:33:30.000Z')
    await reportAddonOutcome(env.ctx, smokePassed, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(4)
    env.setTime('2026-11-28T19:33:40.000Z')
    await reportAddonOutcome(env.ctx, { ...smokePassed, smokeTest: 'failed' }, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(5)
    expect(JSON.parse(await readFile(stateFile, 'utf8')).reportedAddonOutcome.endsWith('|installed|none|failed')).toBe(true)
    await reportAddonOutcome(env.ctx, failed, env.probeDeps)


    env.setGpu({ name: 'NVIDIA GeForce RTX 5060', vramMB: 8151, driverVersion: '576.80', computeCap: '12.0' })
    env.setTime('2026-11-28T19:34:00.000Z')
    await reportAddonOutcome(env.ctx, failed, env.probeDeps)
    expect(await readdir(reportsDir)).toHaveLength(7)
  })

  it('never throws, and writes nothing to an unconnected Drive folder', async () => {
    const env = await makeTempEnv({ connectModFolder: false })
    await env.handlers['studio3d:pc-check']()
    const outcome = addonOutcomeFrom('install-all', { status: 'done', addon: addonStatus([]) }, AT)!
    await expect(reportAddonOutcome(env.ctx, outcome, env.probeDeps)).resolves.toBeUndefined()
    expect(await readdir(env.modFolder)).toEqual([])

    const broken = { ...env.ctx, gate: { run: async () => { throw new Error('refused') } } } as unknown as typeof env.ctx
    await writeFile(join(env.paths.stateDir, 'mod-folder.json'), JSON.stringify({ path: env.modFolder }))
    await expect(reportAddonOutcome(broken, outcome, env.probeDeps)).resolves.toBeUndefined()
    // An outcome with an unknown code is not sent at all, so it can never be recorded as sent.
    await writeFile(join(env.paths.stateDir, 'mod-folder.json'), JSON.stringify({ path: env.modFolder }))
    await reportAddonOutcome(env.ctx, { ...outcome, reason: 'C:\\Users\\Lila' as never }, env.probeDeps)
    expect(await readdir(env.modFolder)).toEqual([])
    const throwingClock = { ...env.ctx, clock: { now: () => { throw new Error('clock') } } } as unknown as typeof env.ctx
    await expect(reportAddonOutcome(throwingClock, outcome, env.probeDeps)).resolves.toBeUndefined()
  })

  it('runStartupPcCheck caches local specs silently without writing pc-reports/ even when Drive is connected, and pc-status awaits it', async () => {
    const env = await makeTempEnv({ connectModFolder: true })

    let releaseDisk!: (gb: number) => void
    let markDiskStarted!: () => void
    const diskStarted = new Promise<void>((resolve) => {
      markDiskStarted = resolve
    })
    const slowDeps: PcProbeDeps = {
      ...env.probeDeps,
      freeDiskGB: () => {
        markDiskStarted()
        return new Promise<number>((resolve) => {
          releaseDisk = resolve
        })
      }
    }

    const startupPromise = runStartupPcCheck(env.ctx, slowDeps)
    const statusPromise = env.handlers['studio3d:pc-status']()

    // Wait until the hardware probe enters freeDiskGB, then release it and verify pc-status waited.
    await diskStarted
    releaseDisk(142.5)
    const [startupResult, status] = await Promise.all([startupPromise, statusPromise])
    expect(startupResult?.tier).toBe('mid-local')
    expect(status.lastCheck).toEqual(startupResult)

    // Strictly local-only: nothing written to Sims Helper Mods/pc-reports/
    expect(await readdir(env.modFolder)).toEqual([])

    // Subsequent localOnly studio3d:pc-check also writes nothing to Sims Helper Mods/
    const localAgain = await env.handlers['studio3d:pc-check']({ localOnly: true })
    expect(localAgain.tier).toBe('mid-local')
    expect(await readdir(env.modFolder)).toEqual([])

    // Explicit non-local check still writes one deduplicated pc-report because startup never reported it.
    await env.handlers['studio3d:pc-check']()
    expect(await readdir(join(env.modFolder, 'pc-reports'))).toHaveLength(1)
  })

  it('never downgrades a saved tier when silent startup GPU probe returns null or after that tier tools are installed and disk drops', async () => {
    const env = await makeTempEnv({
      gpu: { name: 'NVIDIA GeForce RTX 5080', vramMB: 16_384, driverVersion: '580.40', computeCap: '12.0' }
    })
    const highDeps: PcProbeDeps = {
      ...env.probeDeps,
      totalmem: () => 32 * 1024 ** 3,
      freeDiskGB: async () => 45
    }
    const first = await runStartupPcCheck(env.ctx, highDeps)
    expect(first?.tier).toBe('high-local')

    // Case 1: silent startup probe times out / returns no NVIDIA GPU -> keeps saved high-local tier
    env.setGpu(null)
    const afterTimeout = await runStartupPcCheck(env.ctx, highDeps)
    expect(afterTimeout?.tier).toBe('high-local')
    expect((await env.handlers['studio3d:pc-status']()).lastCheck?.tier).toBe('high-local')

    // Case 2: GPU is present and high-local tools are installed, but free disk dropped to 8 GB -> keeps high-local
    env.setGpu({ name: 'NVIDIA GeForce RTX 5080', vramMB: 16_384, driverVersion: '580.40', computeCap: '12.0' })
    const addonDir = join(env.paths.dataDir, 'addons', 'studio3d')
    await mkdir(addonDir, { recursive: true })
    await writeFile(
      join(addonDir, 'installed.json'),
      JSON.stringify({
        format: 1,
        components: {
          blender: { version: '5.2.5', files: [] },
          autoremesher: { version: '1.2.0', files: [] },
          'trellis-cpp': { version: 'v0.8.1', files: [] },
          'trellis2-q8': { version: 'a57397bd', files: [] }
        }
      })
    )
    const lowDiskDeps: PcProbeDeps = {
      ...highDeps,
      freeDiskGB: async () => 8
    }
    const afterInstallRestart = await runStartupPcCheck(env.ctx, lowDiskDeps)
    expect(afterInstallRestart?.tier).toBe('high-local')
    const afterManualRecheck = await env.handlers['studio3d:pc-check']({ localOnly: true })
    // Explicit pc-check uses env.probeDeps (142.5 GB), test with lowDisk via runStartupPcCheck already verified above;
    // also verify stored state stayed high-local.
    expect(afterManualRecheck.tier).toBe('high-local')
    expect((await env.handlers['studio3d:pc-status']()).lastCheck?.tier).toBe('high-local')
  })
})
