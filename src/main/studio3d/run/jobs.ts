// The job manager (PR 3D-6): one sandboxed job at a time. For each job it holds the GPU hold (GPU tools and smoke
// tests, so Play refuses), writes the outbox through the gate, asks admit.ts, starts sandbox-run.exe through the
// launcher, watches the game every 5 seconds, and clears the outbox at the end. The work folder stays until the
// caller has read the tool's output and calls cleanup(jobId); it is read without following links, skipping _sandbox.
import { join } from 'node:path'
import type { GameRunState } from '../../../shared/model.ts'
import type { Gate } from '../../ports.ts'
import type { AdmitDenial, AdmitRequest, AdmitVerdict, JobKind, PinnedFile } from './admit-types.ts'
import { gameEligibility, SAVE_AND_CLOSE, watchGame, type GuardTimers } from './guard.ts'
import { clearOutbox, outboxFolder, writeOutbox, type OutboxFile } from './outbox.ts'
import { cleanupArgs, parseRunAnswer, runArgs, type LaunchAnswer, type SandboxLauncher, type SandboxProfile } from './protocol.ts'

export interface JobHarnessFile {
  name: string // the outbox file name it was written under
  bytes: number
  sha256: string
}

export interface JobRequest {
  kind: JobKind
  toolDir: string
  exe: PinnedFile
  inputs: readonly OutboxFile[]
  harness: readonly JobHarnessFile[] // inputs that are our own code: re-hashed in the outbox before the start
  args(where: { inputDir: string; workDir: string }): string[]
  memoryMb: number
  timeSec: number
  profile: SandboxProfile
  env?: Readonly<Record<string, string>>
  vramBytesNeeded: number | null
}

export type JobOutcome =
  | { status: 'done'; jobId: string; exitCode: number; workDir: string }
  | { status: 'refused'; why: AdmitDenial | 'busy' | 'outbox-failed'; message: string }
  | { status: 'stopped'; why: 'game-started' | 'cancelled'; jobId: string; message: string }
  | { status: 'failed'; why: 'timeout' | 'memory' | 'launcher' | 'sandbox-refused'; jobId: string; detail: string; message: string }

export interface JobDeps {
  gate: Gate
  paths: { toolsDir: string; outboxDir: string; workDir: string } // studio3dPaths()
  newId(): string
  gameState(): Promise<GameRunState>
  holdGpuJob(): () => void
  launcher: SandboxLauncher
  admit(request: AdmitRequest): Promise<AdmitVerdict>
  timers?: GuardTimers
}

export interface JobManager {
  start(request: JobRequest): Promise<JobOutcome>
  cancel(): boolean // true when a job was running and is now being stopped
  running(): boolean
  cleanup(jobId: string): Promise<boolean> // removes the job's work folder through the launcher
}

// Her wording: plain, no jargon, and says what to do next.
export const JOB_MESSAGES = {
  busy: 'Another 3D job is still running. Wait for it to finish, then try again.',
  'outbox-failed': "Sims Helper couldn't get the 3D job ready. Nothing was changed. Try again.",
  'not-in-tools': 'The 3D tools need to be set up again. Open 3D Creator and choose Remove, then Install.',
  'exe-changed': 'A 3D tool file changed since it was installed. Open 3D Creator and choose Remove, then Install.',
  'harness-changed': "Sims Helper's own 3D files look changed. Restart Sims Helper and try again.",
  'bad-args': "Sims Helper couldn't start this 3D job. Nothing was changed.",
  'game-running': SAVE_AND_CLOSE,
  'game-unknown': SAVE_AND_CLOSE,
  'vram-unknown': "Sims Helper couldn't check your graphics card's memory, so it didn't start this job.",
  'vram-low':
    "Your graphics card doesn't have enough free memory right now. Save and close The Sims 4 and other open apps, then try again.",
  'game-started': 'The job stopped because The Sims 4 may be open. Save and close the game, then try again.',
  cancelled: 'Stopped. Nothing was changed.',
  timeout: 'The 3D job took too long, so it was stopped. Nothing was changed.',
  memory:
    'The 3D job ran out of memory, so it was stopped. Nothing was changed. Save and close The Sims 4 and other open apps, then try again.',
  launcher: "The 3D tools couldn't start on this PC. Nothing was changed.",
  'sandbox-refused': "The 3D tools couldn't start on this PC. Nothing was changed."
} as const

// The launcher enforces timeSec itself; this is the backstop if the launcher hangs.
const LAUNCHER_GRACE_MS = 30_000
const CLEANUP_TIMEOUT_MS = 60_000

// The boundary each profile must report; anything else (a stub build says 'none') fails closed.
const BOUNDARY: Record<SandboxProfile, string> = { appcontainer: 'appcontainer+job', restricted: 'restricted+job' }

function usesGpu(kind: JobKind): boolean {
  return kind === 'gpu-tool' || kind === 'smoke-test'
}

export function createJobManager(deps: JobDeps): JobManager {
  type Job = { controller: AbortController; stopWhy: 'game-started' | 'cancelled' | null }
  let current: Job | null = null

  function stopped(job: Job, jobId: string): JobOutcome {
    const why = job.stopWhy ?? 'cancelled'
    return { status: 'stopped', why, jobId, message: JOB_MESSAGES[why] }
  }

  async function runJob(request: JobRequest, job: Job, jobId: string): Promise<JobOutcome> {
    const inputDir = outboxFolder(deps.paths.outboxDir, jobId)
    const workDir = join(deps.paths.workDir, jobId)
    const written = await writeOutbox(deps.gate, deps.paths.outboxDir, jobId, request.inputs)
    if (written.status !== 'done' && job.stopWhy === null) {
      if (written.status === 'failed') await clearOutbox(deps.gate, deps.paths.outboxDir, jobId).catch(() => undefined)
      return { status: 'refused', why: 'outbox-failed', message: JOB_MESSAGES['outbox-failed'] }
    }
    let launched = false
    let outcome: JobOutcome | null = null
    try {
      if (job.stopWhy !== null) return (outcome = stopped(job, jobId))
      const args = request.args({ inputDir, workDir })
      const verdict = await deps.admit({
        kind: request.kind,
        toolsDir: deps.paths.toolsDir,
        toolDir: request.toolDir,
        exe: request.exe,
        harness: request.harness.map((file) => ({ path: join(inputDir, file.name), bytes: file.bytes, sha256: file.sha256 })),
        args,
        vramBytesNeeded: request.vramBytesNeeded
      })
      if (job.stopWhy !== null) return (outcome = stopped(job, jobId))
      if (verdict.verdict !== 'allow') return (outcome = { status: 'refused', why: verdict.why, message: JOB_MESSAGES[verdict.why] })

      // Refresh after hashing and the VRAM probe, including Blender cleanup and paid builds.
      const game = await gameEligibility(deps)
      if (job.stopWhy !== null) return (outcome = stopped(job, jobId))
      if (game.kind === 'game-running') return { status: 'refused', why: game.kind, message: SAVE_AND_CLOSE }
      const stopWatching = watchGame(
        deps.gameState,
        () => {
          job.stopWhy ??= 'game-started'
          job.controller.abort()
        },
        deps.timers
      )
      try {
        const launchArgs = runArgs({
          jobId,
          toolDir: request.toolDir,
          exePath: request.exe.path,
          inputDir,
          workRoot: deps.paths.workDir,
          memoryMb: request.memoryMb,
          timeSec: request.timeSec,
          profile: request.profile,
          env: request.env ?? {},
          args
        })
        launched = true
        const answer = await deps.launcher.start(launchArgs, {
          signal: job.controller.signal,
          timeoutMs: request.timeSec * 1000 + LAUNCHER_GRACE_MS
        })
        outcome = readAnswer(answer, job, jobId, workDir, request.profile)
        return outcome
      } finally {
        stopWatching()
      }
    } finally {
      await clearOutbox(deps.gate, deps.paths.outboxDir, jobId).catch(() => undefined)
      // Every job shares one sandbox identity, so a work folder a job leaves behind would stay writable by the next
      // one. Only a done job keeps its folder, for the caller to read and then clean up.
      if (launched && outcome?.status !== 'done') await cleanupWork(jobId).catch(() => false)
    }
  }

  function readAnswer(answer: LaunchAnswer, job: Job, jobId: string, workDir: string, profile: SandboxProfile): JobOutcome {
    if (job.stopWhy !== null) return stopped(job, jobId)
    if (answer.status !== 'answered') {
      const detail = answer.status === 'broke' ? answer.detail : 'stopped'
      return { status: 'failed', why: 'launcher', jobId, detail, message: JOB_MESSAGES.launcher }
    }
    const outcome = parseRunAnswer(answer.stdout)
    switch (outcome.status) {
      case 'exited':
        if (outcome.boundary !== BOUNDARY[profile]) {
          return { status: 'failed', why: 'launcher', jobId, detail: `boundary ${outcome.boundary}`, message: JOB_MESSAGES.launcher }
        }
        if (outcome.detail !== undefined && outcome.detail !== '') {
          return { status: 'failed', why: 'launcher', jobId, detail: outcome.detail, message: JOB_MESSAGES.launcher }
        }
        return { status: 'done', jobId, exitCode: outcome.exitCode, workDir }
      case 'timeout':
      case 'memory':
        return { status: 'failed', why: outcome.status, jobId, detail: outcome.boundary, message: JOB_MESSAGES[outcome.status] }
      case 'refused':
        return { status: 'failed', why: 'sandbox-refused', jobId, detail: outcome.detail, message: JOB_MESSAGES['sandbox-refused'] }
      case 'failed':
        return { status: 'failed', why: 'launcher', jobId, detail: outcome.detail, message: JOB_MESSAGES.launcher }
    }
  }

  async function cleanupWork(jobId: string): Promise<boolean> {
    const answer = await deps.launcher.start(cleanupArgs(jobId, deps.paths.workDir), {
      signal: new AbortController().signal,
      timeoutMs: CLEANUP_TIMEOUT_MS
    })
    if (answer.status !== 'answered') return false
    try {
      const line: unknown = JSON.parse(answer.stdout.trim())
      return typeof line === 'object' && line !== null && (line as { status?: unknown }).status === 'ok'
    } catch {
      return false
    }
  }

  return {
    async start(request) {
      if (current !== null) return { status: 'refused', why: 'busy', message: JOB_MESSAGES.busy }
      const inputNames = new Set(request.inputs.map((file) => file.name))
      if (!request.harness.every((file) => inputNames.has(file.name))) {
        return { status: 'refused', why: 'harness-changed', message: JOB_MESSAGES['harness-changed'] }
      }
      const job: Job = { controller: new AbortController(), stopWhy: null }
      current = job
      let letGo: () => void = () => undefined
      try {
        if (usesGpu(request.kind)) letGo = deps.holdGpuJob()
        return await runJob(request, job, deps.newId())
      } finally {
        letGo()
        current = null
      }
    },
    cancel() {
      if (current === null) return false
      current.stopWhy ??= 'cancelled'
      current.controller.abort()
      return true
    },
    running() {
      return current !== null
    },
    cleanup(jobId) {
      return cleanupWork(jobId)
    }
  }
}
