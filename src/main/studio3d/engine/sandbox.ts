// Describe it's way into the sandbox (PR 3D-8): the real job manager, admit.ts and the launcher, made only when
// first needed. Fail closed (Tyler, 2026-11-28): no Windows, no sandbox-run.exe beside the app, or no pinned
// Blender answers "off" and nothing starts. launch.ts reads process.resourcesPath when it loads, so it is loaded
// here on first use only, never in tests.
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { studio3dPaths } from '../../app-paths.ts'
import type { AppContext } from '../../ports.ts'
import { readInstalled } from '../addon/state.ts'
import { resolvePinnedBlender, runBlenderPipeline } from '../blender/pipeline.ts'
import type { BlenderPipelineRequest, BlenderPipelineResult } from '../blender/types.ts'
import { admitStart } from '../run/admit.ts'
import { readFileFacts } from '../run/facts.ts'
import { createJobManager, type JobManager } from '../run/jobs.ts'
import type { SandboxLauncher } from '../run/protocol.ts'
import { probeVram } from '../run/vram.ts'
import type { SandboxState } from './describe.ts'

export interface DescribeSandbox {
  state(): Promise<SandboxState>
  run(request: BlenderPipelineRequest): Promise<BlenderPipelineResult>
  cancel(): boolean
  /** The one job manager, shared with Photo to 3D (PR 3D-13) so only one sandboxed job ever runs. */
  jobManager(): Promise<JobManager>
}

async function isPlainFile(path: string): Promise<boolean> {
  try {
    const info = await lstat(path)
    return info.isFile() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

// One sandbox (and so one job manager) per app context: Describe, Photo to 3D and the add-on's post-install smoke
// test all share it, so only one sandboxed job ever runs at a time.
const sandboxes = new WeakMap<AppContext, DescribeSandbox>()

export function createDescribeSandbox(ctx: AppContext): DescribeSandbox {
  let sandbox = sandboxes.get(ctx)
  if (sandbox === undefined) {
    sandbox = makeDescribeSandbox(ctx)
    sandboxes.set(ctx, sandbox)
  }
  return sandbox
}

function makeDescribeSandbox(ctx: AppContext): DescribeSandbox {
  const paths = studio3dPaths(ctx.paths)
  let jobs: Promise<JobManager> | null = null
  let made: JobManager | null = null // the same manager once loaded, for the synchronous cancel()

  // The promise is kept, not the manager, so two callers on a cold start still get one manager.
  function jobManager(): Promise<JobManager> {
    jobs ??= makeJobManager().then(
      (manager) => (made = manager),
      (err: unknown) => {
        jobs = null // a failed load is tried again next time
        throw err
      }
    )
    return jobs
  }

  async function makeJobManager(): Promise<JobManager> {
    const { sandboxLauncher } = (await import('../run/launch.ts')) as { sandboxLauncher: SandboxLauncher }
    return createJobManager({
      gate: ctx.gate,
      paths: { toolsDir: paths.toolsDir, outboxDir: paths.outboxDir, workDir: paths.workDir },
      newId: () => `d${ctx.newId()}`,
      gameState: () => ctx.gameState(),
      holdGpuJob: () => ctx.holdGpuJob(),
      launcher: sandboxLauncher,
      admit: (request) => admitStart(request, { gameState: () => ctx.gameState(), fileFacts: readFileFacts, probeVram: () => probeVram(sandboxLauncher) })
    })
  }

  async function blender(): Promise<ReturnType<typeof resolvePinnedBlender>> {
    try {
      return resolvePinnedBlender(paths.toolsDir, await readInstalled(paths))
    } catch {
      return null
    }
  }

  return {
    async state() {
      const resources = (process as { resourcesPath?: unknown }).resourcesPath
      if (process.platform !== 'win32' || typeof resources !== 'string' || resources === '') return { kind: 'sandbox-off' }
      if (!(await isPlainFile(join(resources, 'sandbox-run.exe')))) return { kind: 'sandbox-off' }
      return (await blender()) === null ? { kind: 'needs-blender' } : { kind: 'ok' }
    },

    async run(request) {
      const pinned = await blender()
      if (pinned === null) {
        return { status: 'failed', jobId: null, why: 'error', message: 'The 3D tools need to be set up first.', detail: 'blender not installed' }
      }
      return runBlenderPipeline(request, { jobs: await jobManager(), blenderToolDir: pinned.toolDir, blenderExe: pinned.exe })
    },

    cancel: () => made?.cancel() ?? false,

    jobManager
  }
}
