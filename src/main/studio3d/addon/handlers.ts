import type { Handlers } from '../../../shared/ipc.ts'
import { STUDIO3D_READY, type Studio3dAddonResult, type Studio3dAddonStatus, type Studio3dComponentId } from '../../../shared/model.ts'
import type { AppContext } from '../../ports.ts'
import { createDescribeSandbox } from '../engine/sandbox.ts'
import { reportAddonOutcome, waitForStartupPcCheck } from '../handlers.ts'
import { addonOutcomeFrom, type PcAddonOutcome } from '../pc-check.ts'
import { createAddonInstaller, type InstallerDeps } from './installer.ts'
import { runSmokeTest, smokeProbes, type SmokeTestReport } from './smoke-test.ts'
import { addonPaths, readInstalled } from './state.ts'

export type Studio3dAddonChannel =
  | 'studio3d:addon-status'
  | 'studio3d:addon-install'
  | 'studio3d:addon-cancel'
  | 'studio3d:addon-remove'

const NOT_READY_MESSAGE = 'The 3D tools are not available in this version yet.'

/** What every add-on channel answers while STUDIO3D_READY is false. Nothing is read or written. */
export function notReadyAddonStatus(): Studio3dAddonStatus {
  return {
    ready: false,
    tier: null,
    components: [],
    totalDownloadBytes: 0,
    freeDiskBytes: null,
    enoughDisk: false,
    interrupted: false,
    busy: false
  }
}

function notReady(): Studio3dAddonResult {
  return { status: 'refused', why: 'not-ready', message: NOT_READY_MESSAGE, addon: notReadyAddonStatus() }
}

export interface AddonHandlerOptions {
  enabled?: boolean // defaults to STUDIO3D_READY; tests turn it on
  deps?: Partial<InstallerDeps>
  /** Sends the install outcome in a PC report; defaults to reportAddonOutcome. Tests pass probe deps through here. */
  reportOutcome?: (outcome: PcAddonOutcome) => Promise<void>
}

export function studio3dAddonHandlers(ctx: AppContext, options: AddonHandlerOptions = {}): Handlers<Studio3dAddonChannel> {
  if (!(options.enabled ?? STUDIO3D_READY)) {
    return {
      async 'studio3d:addon-status'() {
        return notReadyAddonStatus()
      },
      async 'studio3d:addon-install'() {
        return notReady()
      },
      async 'studio3d:addon-cancel'() {
        return { status: 'nothing-running', addon: notReadyAddonStatus() }
      },
      async 'studio3d:addon-remove'() {
        return notReady()
      }
    }
  }

  const paths = addonPaths(ctx.paths.dataDir)

  /** The post-install smoke test, through the one shared sandbox and job manager. No sandbox on this PC: not-run. */
  async function smokeTest(signal: AbortSignal, onProbe?: (componentId: Studio3dComponentId) => void): Promise<SmokeTestReport> {
    const sandbox = createDescribeSandbox(ctx)
    if ((await sandbox.state()).kind !== 'ok') return { result: 'not-run', failed: [] }
    const probes = smokeProbes(paths.toolsDir, await readInstalled(paths))
    return runSmokeTest(await sandbox.jobManager(), probes, signal, onProbe)
  }

  const installer = createAddonInstaller({
    gate: ctx.gate,
    paths,
    stateDir: ctx.paths.stateDir,
    now: () => ctx.clock.now(),
    emit: (progress) => ctx.emit(progress),
    nvidiaDriver: async () => (await ctx.host.probeNvidiaGpu?.())?.driverVersion ?? null,
    gpuJobRunning: () => ctx.gpuJobRunning(),
    smokeTest,
    ...options.deps
  })

  const report = options.reportOutcome ?? ((outcome: PcAddonOutcome) => reportAddonOutcome(ctx, outcome))

  /** Keeps busy() true for the whole install or remove, so an update cannot restart the app part-way. */
  const held = async <T>(work: () => Promise<T>): Promise<T> => {
    const letGo = ctx.holdBusy?.()
    try {
      return await work()
    } finally {
      letGo?.()
    }
  }

  return {
    async 'studio3d:addon-status'() {
      await waitForStartupPcCheck(ctx.paths.stateDir)
      return installer.status()
    },
    async 'studio3d:addon-install'({ by }) {
      const { result, smokeTest: smoke } = await held(() => installer.installAndCheck(by))
      if (by === 'sd-turbo') return result
      // Tyler's PC report says how the install ended. It is awaited, but it never changes or fails her answer.
      if (!(result.status === 'refused' && result.why === 'not-ready')) {
        try {
          const outcome = addonOutcomeFrom(by, result, ctx.clock.now(), smoke)
          if (outcome !== null) await report(outcome)
        } catch {
          // The report is best-effort.
        }
      }
      return result
    },
    async 'studio3d:addon-cancel'() {
      return installer.cancel()
    },
    async 'studio3d:addon-remove'() {
      return held(() => installer.remove())
    }
  }
}
