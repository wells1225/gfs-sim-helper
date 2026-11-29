// The add-on's install, cancel, remove and status, built on the compiled-in manifest (plan section 2.1). It only
// orchestrates: every write goes through download.ts, unpack.ts and state.ts, and every verdict through verify.ts.
// Nothing runs on its own: each step starts from her click, and a cut-off install waits for Continue or Remove.
import { readFile, statfs } from 'node:fs/promises'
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
import { defaultGet, downloadFile, type Get } from './download.ts'
import {
  diskCushionBytes,
  downloadBytes,
  isOffered,
  peakInstallBytes,
  tierComponents,
  type AddonManifest,
  type AddonManifestComponent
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
import { placeFile, unpackZip } from './unpack.ts'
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
}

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
  done: Promise<Studio3dAddonResult>
}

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
  cancel(): Promise<Studio3dAddonResult>
  remove(): Promise<Studio3dAddonResult>
}

export function createAddonInstaller(deps: InstallerDeps): AddonInstaller {
  const get = deps.get ?? defaultGet
  const freeDisk = deps.freeDiskBytes ?? defaultFreeDiskBytes
  let running: Running | null = null
  let removing = false
  const failed = new Map<Studio3dComponentId, string>()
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
    const needsDriver = components.some((component) => component.minNvidiaDriverMajor !== null)
    const have = needsDriver ? await driverVersion() : null
    const statuses: Studio3dComponentStatus[] = components.map((component) => {
      const record = state.components[component.id]
      let componentState: Studio3dComponentState = 'not-installed'
      let detail: string | null = null
      if (running?.componentId === component.id) componentState = running.stage
      else if (record !== undefined) componentState = record.version === component.version ? 'installed' : 'needs-update'
      else if (failed.has(component.id)) {
        componentState = 'failed'
        detail = failed.get(component.id) ?? null
      } else if (marker !== null && marker.components.includes(component.id) && isOffered(component)) {
        componentState = 'interrupted'
      }
      if (!isOffered(component) && record === undefined) detail = NOT_YET_DETAIL
      const min = component.minNvidiaDriverMajor
      if (min !== null && have !== null && !isDriverAtLeast(have, min, 0)) detail = DRIVER_DETAIL(min, have)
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
    const enoughDisk =
      tier !== null && free !== null && free >= peakInstallBytes(remaining) + diskCushionBytes(tier)
    return {
      ready: tier !== null,
      tier,
      components: statuses,
      totalDownloadBytes,
      freeDiskBytes: free,
      enoughDisk,
      interrupted: marker !== null,
      busy: running !== null || removing || (deps.gpuJobRunning?.() ?? false)
    }
  }

  async function refused(why: Studio3dAddonRefusal): Promise<Studio3dAddonResult> {
    return { status: 'refused', why, message: MESSAGES[why], addon: await status() }
  }

  async function enoughDiskFor(tier: Studio3dTier, rest: readonly AddonManifestComponent[]): Promise<boolean> {
    const free = await freeDisk(deps.paths.addonDir).catch(() => null)
    return free !== null && free >= peakInstallBytes(rest) + diskCushionBytes(tier)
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
    let finished = 0
    for (const [index, file] of component.files.entries()) {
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
      current.stage = file.archive === 'zip' ? 'unpacking' : 'checking'
      const placed =
        file.archive === 'zip'
          ? await unpackZip(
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
          : await placeFile(deps, file, downloaded.part)
      if (placed.status !== 'done') throw new Stop(placed.why, placed.detail)
      if (file.archive === 'zip') await gateOk(removePart(deps.gate, downloaded.part))
      records.push(...placed.records)
    }
    current.stage = 'checking'
    const after = await readInstalled(deps.paths)
    after.components[component.id] = { version: component.version, files: records }
    await gateOk(writeInstalled(deps.gate, deps.paths, after))
  }

  async function runInstall(tier: Studio3dTier, plan: AddonManifestComponent[], current: Running): Promise<Studio3dAddonResult> {
    const previous = await readMarker(deps.paths)
    if (previous?.action === 'remove') {
      // A remove was cut off: finish it, so what is installed starts clean.
      if ((await removeEverything(deps.gate, deps.paths, deps.now().toISOString())).status !== 'done') {
        return refused('gate')
      }
    }
    const marker: InstallingMarker = {
      format: 1,
      action: 'install',
      components: plan.map((component) => component.id),
      startedAt: deps.now().toISOString(),
      validators: previous?.action === 'install' ? previous.validators : {}
    }
    if ((await writeMarker(deps.gate, deps.paths, marker)).status !== 'done') return refused('gate')
    let at: AddonManifestComponent | null = null
    try {
      for (const [index, component] of plan.entries()) {
        at = component
        if (index > 0 && !(await enoughDiskFor(tier, plan.slice(index)))) throw new Stop('low-disk', 'not enough space')
        current.componentId = component.id
        failed.delete(component.id)
        await installOne(component, marker, current)
      }
      current.componentId = null
      if ((await clearMarker(deps.gate, deps.paths)).status !== 'done') return refused('gate')
      return { status: 'done', addon: await status() }
    } catch (err) {
      current.componentId = null
      const stop = err instanceof Stop ? err : new Stop('gate', 'an unexpected error')
      if (stop.why === 'cancelled') {
        // Cancel takes away the partial files of the component that was running; finished ones stay installed.
        if (at !== null) await removeComponentFiles(deps.gate, deps.paths, at)
        await clearMarker(deps.gate, deps.paths)
        return { status: 'cancelled', addon: await status() }
      }
      if (at !== null) failed.set(at.id, MESSAGES[stop.why])
      return refused(stop.why)
    }
  }

  return {
    status,

    async install(by) {
      void by // install-all, continue and update all install what is missing or out of date, in order
      if (running !== null || removing || (deps.gpuJobRunning?.() ?? false)) return refused('busy')
      const tier = await readTier(deps.stateDir)
      if (tier === null) return refused('not-ready')
      const state = await readInstalled(deps.paths)
      const plan = toInstall(tier, state)
      if (plan.length === 0) {
        if ((await readMarker(deps.paths)) !== null) await clearMarker(deps.gate, deps.paths)
        return { status: 'done', addon: await status() }
      }
      if (!(await enoughDiskFor(tier, plan))) return refused('low-disk')
      const current: Running = {
        componentId: null,
        stage: 'downloading',
        controller: new AbortController(),
        done: Promise.resolve({ status: 'nothing-running', addon: await status() })
      }
      running = current
      current.done = runInstall(tier, plan, current).finally(() => {
        running = null
      })
      return current.done
    },

    async cancel() {
      const current = running
      if (current === null) return { status: 'nothing-running', addon: await status() }
      current.controller.abort()
      return current.done
    },

    async remove() {
      if (running !== null || removing || (deps.gpuJobRunning?.() ?? false)) return refused('busy')
      removing = true
      try {
        const result = await removeEverything(deps.gate, deps.paths, deps.now().toISOString())
        failed.clear()
        if (result.status !== 'done') return refused('gate')
      } finally {
        removing = false
      }
      return { status: 'done', addon: await status() }
    }
  }
}
