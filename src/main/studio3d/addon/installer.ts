// The add-on's install, cancel, remove and status, built on the compiled-in manifest (plan section 2.1). It only
// orchestrates: every write goes through download.ts, unpack.ts and state.ts, and every verdict through verify.ts.
// Nothing runs on its own: each step starts from her click, and a cut-off install waits for Continue or Remove.
import { readFile, stat, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  Studio3dAddonInstallBy,
  Studio3dAddonRefusal,
  Studio3dAddonResult,
  Studio3dAddonStatus,
  Studio3dComponentId,
  Studio3dComponentState,
  Studio3dComponentStatus,
  Studio3dTier
} from '../../../shared/model.ts'
import type { Gate, OnProgress } from '../../ports.ts'
import { isDriverAtLeast } from '../model-picker.ts'
import type { PcAddonSmokeTest } from '../pc-check.ts'
import { defaultGet, downloadFile, partName, type Get } from './download.ts'
import {
  ADDON_MANIFEST,
  diskCushionBytes,
  downloadBytes,
  isOffered,
  peakInstallBytes,
  tierComponents,
  type AddonManifest,
  type AddonManifestComponent,
  type AddonManifestFile
} from './manifest.ts'
import {
  clearMarker,
  readInstalled,
  readMarker,
  removeComponentFiles,
  removeEverything,
  removePart,
  removeUnpackParts,
  writeInstalled,
  writeMarker,
  type AddonPaths,
  type InstallingMarker,
  type InstalledState
} from './state.ts'
import { SMOKE_FAILED_DETAIL, type SmokeTestReport } from './smoke-test.ts'
import { finalizePythonRuntime, placeFile, unpackZip } from './unpack.ts'
import type { InstalledFileRecord } from './verify.ts'

export interface InstallerDeps {
  gate: Gate
  paths: AddonPaths
  stateDir: string // where pc-check.json lives
  now(): Date
  emit: OnProgress
  get?: Get
  freeDiskBytes?(dir: string): Promise<number | null>
  nvidiaDriver?(): Promise<string | null> // null: no NVIDIA card, or it could not be read
  gpuJobRunning?(): boolean
  manifest?: AddonManifest // tests hand in their own; the app uses the compiled-in one
  /** The post-install smoke test (smoke-test.ts), run after a finished install. Absent: nothing is checked. */
  smokeTest?(signal: AbortSignal, onProbe?: (componentId: Studio3dComponentId) => void): Promise<SmokeTestReport>
}

/** An install's answer and what the smoke test after it found. Only a finished install is ever smoke tested. */
export interface InstallAnswer {
  result: Studio3dAddonResult
  smokeTest: PcAddonSmokeTest
}

const SMOKE_RESULTS = new Set<string>(['passed', 'failed', 'not-run'])

export const MESSAGES: Readonly<Record<Studio3dAddonRefusal, string>> = {
  'not-ready': 'The 3D tools are not available in this version yet.',
  busy: 'Something else is running in Sims Helper. Try again when it finishes.',
  'low-disk': 'There is not enough free space on this PC for the 3D tools. Free up some space, then try again.',
  'game-running': 'Close The Sims 4 first, then try again.',
  offline: 'Sims Helper could not reach the download site. Check that the internet is working, then click Continue.',
  'download-failed': 'A download stopped part-way. Click Continue to pick up where it left off.',
  'check-failed':
    'A downloaded file did not match the copy Sims Helper expects, so it was not used. Nothing else was changed. Try again later, or tell Tyler.',
  gate: 'Sims Helper could not save the 3D tools in its own folder. Nothing else was changed.'
}

const DRIVER_DETAIL = (min: number, have: string): string =>
  `Needs a newer NVIDIA graphics driver (version ${min} or newer) before it can run. This PC has ${have}.`
const NOT_YET_DETAIL = 'Not ready to download yet. It comes in a later update of Sims Helper.'
const TIERS = new Set<string>(['high-local', 'mid-local', 'tight-local', 'procedural-only'])

/** Her tier from the last finished PC check (pc-check.json), or null. */
export async function readTier(stateDir: string): Promise<Studio3dTier | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(stateDir, 'pc-check.json'), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    const result = (parsed as { format?: unknown; result?: { tier?: unknown } }).result
    if ((parsed as { format?: unknown }).format !== 1 || typeof result?.tier !== 'string') return null
    return TIERS.has(result.tier) ? (result.tier as Studio3dTier) : null
  } catch {
    return null
  }
}

/** Free bytes on the drive that holds `dir` (or its nearest folder that exists). */
export async function defaultFreeDiskBytes(dir: string): Promise<number | null> {
  let current = dir
  for (let depth = 0; depth < 16; depth += 1) {
    try {
      const stats = await statfs(current)
      const bytes = Number(stats.bavail) * Number(stats.bsize)
      return Number.isFinite(bytes) && bytes >= 0 ? bytes : null
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
  return null
}

interface Running {
  componentId: Studio3dComponentId | null
  stage: 'downloading' | 'unpacking' | 'checking'
  controller: AbortController
  done: Promise<InstallAnswer> | null
  smokeTest: PcAddonSmokeTest
}

/** How an install or remove ended. The status in the answer is read after it ends, so it never says busy. */
type Outcome = { status: 'done' } | { status: 'cancelled' } | { status: 'refused'; why: Studio3dAddonRefusal }

class Stop extends Error {
  readonly why: Studio3dAddonRefusal | 'cancelled'
  constructor(why: Studio3dAddonRefusal | 'cancelled', detail: string) {
    super(detail)
    this.why = why
  }
}

export interface AddonInstaller {
  status(): Promise<Studio3dAddonStatus>
  install(by: Studio3dAddonInstallBy): Promise<Studio3dAddonResult>
  installAndCheck(by: Studio3dAddonInstallBy): Promise<InstallAnswer>
  cancel(): Promise<Studio3dAddonResult>
  remove(): Promise<Studio3dAddonResult>
}

export function createAddonInstaller(deps: InstallerDeps): AddonInstaller {
  const get = deps.get ?? defaultGet
  const freeDisk = deps.freeDiskBytes ?? defaultFreeDiskBytes
  let running: Running | null = null
  let removing = false
  const failed = new Map<Studio3dComponentId, string>()
  // Tools that installed but did not start in the last smoke test. They stay installed; she is told what to do.
  const smokeFailed = new Set<Studio3dComponentId>()
  let driver: Promise<string | null> | null = null

  const driverVersion = (): Promise<string | null> => {
    driver ??= (deps.nvidiaDriver?.() ?? Promise.resolve(null)).catch(() => null)
    return driver
  }

  const isCurrent = (state: InstalledState, component: AddonManifestComponent): boolean =>
    state.components[component.id]?.version === component.version

  /** Offered tier components not installed at their pinned version, in install order. */
  const toInstall = (tier: Studio3dTier, state: InstalledState): AddonManifestComponent[] =>
    tierComponents(tier, deps.manifest).filter((component) => isOffered(component) && !isCurrent(state, component))

  async function status(): Promise<Studio3dAddonStatus> {
    const tier = await readTier(deps.stateDir)
    const [state, marker, free] = await Promise.all([
      readInstalled(deps.paths),
      readMarker(deps.paths),
      freeDisk(deps.paths.addonDir).catch(() => null)
    ])
    const components = tier === null ? [] : tierComponents(tier, deps.manifest)
    const optional = (deps.manifest ?? ADDON_MANIFEST).components.find((c) => c.id === 'sd-turbo')
    if (optional && (state.components['sd-turbo'] || running?.componentId === 'sd-turbo')) components.push(optional)
    const needsDriver = components.some((component) => component.minNvidiaDriverMajor !== null)
    const have = needsDriver ? await driverVersion() : null
    // While an install or a remove runs, its own marker is on the disk: that is not a cut-off setup.
    const active = running !== null || removing
    const statuses: Studio3dComponentStatus[] = components.map((component) => {
      const record = state.components[component.id]
      let componentState: Studio3dComponentState = 'not-installed'
      let detail: string | null = null
      if (running?.componentId === component.id) componentState = running.stage
      else if (record !== undefined) componentState = record.version === component.version ? 'installed' : 'needs-update'
      else if (failed.has(component.id)) {
        componentState = 'failed'
        detail = failed.get(component.id) ?? null
      } else if (!active && marker !== null && marker.components.includes(component.id) && isOffered(component)) {
        componentState = 'interrupted'
      }
      if (!isOffered(component) && record === undefined) detail = NOT_YET_DETAIL
      const min = component.minNvidiaDriverMajor
      if (detail === null && min !== null && have !== null && !isDriverAtLeast(have, min, 0)) detail = DRIVER_DETAIL(min, have)
      // After the driver note: an old driver is the likelier cause, and reinstalling would not fix it.
      if (detail === null && componentState === 'installed' && smokeFailed.has(component.id)) detail = SMOKE_FAILED_DETAIL
      return {
        id: component.id,
        name: component.name,
        version: component.version,
        installedVersion: record?.version ?? null,
        state: componentState,
        downloadBytes: downloadBytes(component) ?? 0,
        detail
      }
    })
    const remaining = tier === null ? [] : toInstall(tier, state)
    const totalDownloadBytes = remaining.reduce((sum, component) => sum + (downloadBytes(component) ?? 0), 0)
    const enoughDisk = tier !== null && free !== null && free >= (await bytesStillNeeded(remaining)) + diskCushionBytes(tier)
    return {
      ready: tier !== null,
      tier,
      components: statuses,
      totalDownloadBytes,
      freeDiskBytes: free,
      enoughDisk,
      interrupted: marker !== null && !active,
      busy: active || (deps.gpuJobRunning?.() ?? false)
    }
  }

  async function answer(outcome: Outcome): Promise<Studio3dAddonResult> {
    const addon = await status()
    return outcome.status === 'refused' ? { ...outcome, message: MESSAGES[outcome.why], addon } : { ...outcome, addon }
  }

  async function refused(why: Studio3dAddonRefusal): Promise<Studio3dAddonResult> {
    return answer({ status: 'refused', why })
  }

  /** Download bytes these components' parts already hold: only the parts this version's pins name, each up to its size. */
  async function bytesOnDisk(rest: readonly AddonManifestComponent[]): Promise<number> {
    let total = 0
    for (const component of rest) {
      for (const [index, file] of component.files.entries()) {
        const held = await stat(join(deps.paths.downloadsDir, partName(component, index, file))).then(
          (found) => (found.isFile() ? found.size : 0),
          () => 0
        )
        total += Math.min(held, file.bytes ?? 0)
      }
    }
    return total
  }

  /** The most the rest of an install adds to the disk, less what its downloads already hold. */
  async function bytesStillNeeded(rest: readonly AddonManifestComponent[]): Promise<number> {
    return Math.max(0, peakInstallBytes(rest) - (await bytesOnDisk(rest)))
  }

  async function enoughDiskFor(tier: Studio3dTier, rest: readonly AddonManifestComponent[]): Promise<boolean> {
    const free = await freeDisk(deps.paths.addonDir).catch(() => null)
    return free !== null && free >= (await bytesStillNeeded(rest)) + diskCushionBytes(tier)
  }

  const stopIfCancelled = (signal: AbortSignal): void => {
    if (signal.aborted) throw new Stop('cancelled', 'stopped')
  }

  async function gateOk(result: Promise<{ status: string }>): Promise<void> {
    if ((await result).status !== 'done') throw new Stop('gate', 'the gate did not finish')
  }

  async function installOne(
    component: AddonManifestComponent,
    marker: InstallingMarker,
    current: Running
  ): Promise<void> {
    const signal = current.controller.signal
    stopIfCancelled(signal)
    // A component at an old version leaves installed.json first, so a cut-off update never counts as installed.
    const before = await readInstalled(deps.paths)
    if (before.components[component.id] !== undefined) {
      const { [component.id]: _old, ...others } = before.components
      await gateOk(writeInstalled(deps.gate, deps.paths, { format: 1, components: others }))
      await gateOk(removeComponentFiles(deps.gate, deps.paths, component))
    } else {
      // Continue after a cut-off: the gate's move never overwrites, so what was unpacked goes first. Downloads stay.
      await gateOk(removeComponentFiles(deps.gate, deps.paths, component, true))
      await gateOk(removeUnpackParts(deps.gate, deps.paths, component))
    }

    const total = downloadBytes(component) ?? 0
    const records: InstalledFileRecord[] = []
    // Plain files stay as verified parts in downloads\ until every file of the component is there, so a cut-off
    // download of a many-file tool (the model files) keeps what it has for Continue.
    const plain: { file: AddonManifestFile; part: string }[] = []
    let finished = 0
    for (const [index, file] of component.files.entries()) {
      stopIfCancelled(signal)
      current.stage = 'downloading'
      const downloaded = await downloadFile(
        {
          gate: deps.gate,
          paths: deps.paths,
          get,
          signal,
          onBytes: (done) => deps.emit({ task: 'studio3d-addon', stage: 'downloading', done: finished + done, total }),
          validator: (part) => marker.validators[part],
          saveValidator: async (part, value) => {
            marker.validators[part] = value
            await writeMarker(deps.gate, deps.paths, marker)
          }
        },
        component,
        index,
        file
      )
      if (downloaded.status !== 'done') throw new Stop(downloaded.why, downloaded.detail)
      finished += file.bytes ?? 0
      if (file.archive !== 'zip') {
        plain.push({ file, part: downloaded.part })
        continue
      }
      current.stage = 'unpacking'
      const unpacked = await unpackZip(
        {
          gate: deps.gate,
          paths: deps.paths,
          signal,
          onFile: (done, files) => deps.emit({ task: 'studio3d-addon', stage: 'unpacking', done, total: files })
        },
        component,
        file,
        downloaded.part
      )
      if (unpacked.status !== 'done') {
        // The zip matched its SHA-256 but not its contents: it is no use for a retry.
        if (unpacked.why === 'check-failed') await removePart(deps.gate, downloaded.part)
        throw new Stop(unpacked.why, unpacked.detail)
      }
      await gateOk(removePart(deps.gate, downloaded.part))
      records.push(...unpacked.records)
    }
    current.stage = 'checking'
    for (const { file, part } of plain) {
      stopIfCancelled(signal)
      const placed = await placeFile(deps, file, part)
      if (placed.status !== 'done') throw new Stop(placed.why, placed.detail)
      records.push(...placed.records)
    }
    let finalRecords = records
    if (component.id === 'python') {
      stopIfCancelled(signal)
      const finalized = await finalizePythonRuntime(deps, records)
      if (finalized.status !== 'done') throw new Stop(finalized.why, finalized.detail)
      finalRecords = finalized.records
    }
    stopIfCancelled(signal)
    const after = await readInstalled(deps.paths)
    after.components[component.id] = { version: component.version, files: finalRecords }
    await gateOk(writeInstalled(deps.gate, deps.paths, after))
  }

  /**
   * Takes away what a stopped tool left half-done: its tools\ folders and unpack parts, and after a Cancel its
   * downloads too. A tool installed.json still lists is never touched: its files are the ones that work.
   */
  async function tidy(component: AddonManifestComponent, why: Studio3dAddonRefusal | 'cancelled'): Promise<boolean> {
    if ((await readInstalled(deps.paths)).components[component.id] !== undefined) return true
    const files = await removeComponentFiles(deps.gate, deps.paths, component, why !== 'cancelled')
    const parts = await removeUnpackParts(deps.gate, deps.paths, component)
    return files.status === 'done' && parts.status === 'done'
  }

  async function runInstall(tier: Studio3dTier, plan: AddonManifestComponent[], current: Running): Promise<Outcome> {
    const signal = current.controller.signal
    const previous = await readMarker(deps.paths)
    if (signal.aborted) return { status: 'cancelled' }
    if (previous?.action === 'remove') {
      // A remove was cut off: finish it, so what is installed starts clean.
      if ((await removeEverything(deps.gate, deps.paths, deps.now().toISOString())).status !== 'done') {
        return { status: 'refused', why: 'gate' }
      }
    }
    if (signal.aborted) return { status: 'cancelled' }
    const marker: InstallingMarker = {
      format: 1,
      action: 'install',
      components: plan.map((component) => component.id),
      startedAt: deps.now().toISOString(),
      validators: previous?.action === 'install' ? previous.validators : {}
    }
    if ((await writeMarker(deps.gate, deps.paths, marker)).status !== 'done') return { status: 'refused', why: 'gate' }
    let at: AddonManifestComponent | null = null
    let startedAny = false
    try {
      for (const [index, component] of plan.entries()) {
        stopIfCancelled(signal)
        if (index > 0 && !(await enoughDiskFor(tier, plan.slice(index)))) throw new Stop('low-disk', 'not enough space')
        at = component
        startedAny = true
        current.componentId = component.id
        failed.delete(component.id)
        await installOne(component, marker, current)
        at = null // finished and recorded: nothing after this may take it away
      }
      current.componentId = null
      if ((await clearMarker(deps.gate, deps.paths)).status !== 'done') return { status: 'refused', why: 'gate' }
      return { status: 'done' }
    } catch (err) {
      current.componentId = null
      const stop = err instanceof Stop ? err : new Stop('gate', 'an unexpected error')
      const tidied = at === null || (await tidy(at, stop.why))
      if (stop.why === 'cancelled') {
        // Cancel takes away the partial files of the tool that was running; finished ones stay installed. If they
        // could not all be taken away, the marker stays, so Continue or Remove finishes the job.
        // A Continue stopped before any tool started leaves the earlier cut-off as it was.
        const keepEarlierCutOff = !startedAny && previous?.action === 'install'
        if (tidied && !keepEarlierCutOff) await clearMarker(deps.gate, deps.paths)
        return { status: 'cancelled' }
      }
      if (at !== null) failed.set(at.id, MESSAGES[stop.why])
      return { status: 'refused', why: stop.why }
    }
  }

  /** The checks before the first byte, then the install. Runs with `running` already claimed. */
  async function startInstall(current: Running, by: Studio3dAddonInstallBy): Promise<Outcome> {
    const tier = await readTier(deps.stateDir)
    if (tier === null) return { status: 'refused', why: 'not-ready' }
    const state = await readInstalled(deps.paths)
    const plan =
      by === 'sd-turbo'
        ? (deps.manifest ?? ADDON_MANIFEST).components.filter((c) => c.id === 'sd-turbo' && isOffered(c) && !isCurrent(state, c))
        : toInstall(tier, state)
    if (current.controller.signal.aborted) return { status: 'cancelled' }
    if (plan.length === 0) {
      if ((await readMarker(deps.paths)) !== null && (await clearMarker(deps.gate, deps.paths)).status !== 'done') {
        return { status: 'refused', why: 'gate' }
      }
      return { status: 'done' }
    }
    if (!(await enoughDiskFor(tier, plan))) return { status: 'refused', why: 'low-disk' }
    return runInstall(tier, plan, current)
  }

  /** The smoke test after a finished install, still inside the install's claim, so Remove waits and Cancel stops it. */
  async function smokeTest(current: Running): Promise<void> {
    if (deps.smokeTest === undefined) return
    current.stage = 'checking'
    smokeFailed.clear()
    try {
      // The tool being probed shows as checking, so a screen opened part-way shows the install still running.
      const report = await deps.smokeTest(current.controller.signal, (id) => {
        current.componentId = id
      })
      if (!SMOKE_RESULTS.has(report?.result)) return
      current.smokeTest = report.result
      if (report.result === 'failed' && Array.isArray(report.failed)) for (const id of report.failed) smokeFailed.add(id)
    } catch {
      current.smokeTest = 'not-run'
    } finally {
      current.componentId = null
    }
  }

  async function installAndCheck(by: Studio3dAddonInstallBy): Promise<InstallAnswer> {
    if (running !== null || removing || (deps.gpuJobRunning?.() ?? false)) return { result: await refused('busy'), smokeTest: 'not-run' }
    // Claimed before the first await, so a second click or a Remove in the meantime answers busy.
    const current: Running = {
      componentId: null,
      stage: 'downloading',
      controller: new AbortController(),
      done: null,
      smokeTest: 'not-run'
    }
    running = current
    const ended = (async (): Promise<Outcome> => {
      try {
        const outcome = await startInstall(current, by)
        if (by !== 'sd-turbo' && outcome.status === 'done') await smokeTest(current)
        return outcome
      } catch {
        return { status: 'refused', why: 'gate' }
      } finally {
        running = null
      }
    })()
    current.done = ended.then(async (outcome) => {
      const result = await answer(outcome)
      return { result, smokeTest: result.status === 'done' ? current.smokeTest : 'not-run' }
    })
    return current.done
  }

  return {
    status,

    installAndCheck,

    async install(by) {
      return (await installAndCheck(by)).result
    },

    async cancel() {
      const current = running
      if (current === null || current.done === null) return { status: 'nothing-running', addon: await status() }
      current.controller.abort()
      return (await current.done).result
    },

    async remove() {
      if (running !== null || removing || (deps.gpuJobRunning?.() ?? false)) return refused('busy')
      removing = true
      let done = false
      try {
        done = (await removeEverything(deps.gate, deps.paths, deps.now().toISOString())).status === 'done'
        failed.clear()
        smokeFailed.clear()
      } catch {
        done = false
      } finally {
        removing = false
      }
      return answer(done ? { status: 'done' } : { status: 'refused', why: 'gate' })
    }
  }
}
