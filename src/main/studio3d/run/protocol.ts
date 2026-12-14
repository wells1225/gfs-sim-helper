// What the app says to sandbox-run.exe and what it answers (native/sandbox-run/src/Program.cs). Every launcher mode
// prints exactly one JSON line; anything else is read as a failed start, never as success.

export type SandboxProfile = 'appcontainer' | 'restricted'

export interface SandboxRunSpec {
  jobId: string
  toolDir: string // read + execute inside the sandbox
  exePath: string // inside toolDir
  inputDir: string | null // the job's outbox folder: read only inside the sandbox
  workRoot: string // studio3dPaths().workDir; the launcher makes <workRoot>\<jobId> fresh and the tool writes only there
  memoryMb: number
  timeSec: number
  profile: SandboxProfile
  env: Readonly<Record<string, string>>
  args: readonly string[]
}

export type SandboxOutcome =
  | { status: 'exited'; exitCode: number; boundary: string; detail?: string }
  | { status: 'timeout'; boundary: string }
  | { status: 'memory'; boundary: string }
  | { status: 'refused'; detail: string }
  | { status: 'failed'; detail: string }

export interface VramAdapter {
  name: string
  vendorId: number
  dedicatedBytes: number
  freeBytes: number
}

export type VramReport = { status: 'ok'; adapters: VramAdapter[] } | { status: 'unknown'; reason: string }

/** What one start of the launcher gave back: its stdout, or why it gave none. */
export type LaunchAnswer = { status: 'answered'; stdout: string } | { status: 'stopped' } | { status: 'broke'; detail: string }

/** The one thing that starts sandbox-run.exe (launch.ts in the app, a fake in tests). */
export interface SandboxLauncher {
  start(args: readonly string[], options: { signal: AbortSignal; timeoutMs: number }): Promise<LaunchAnswer>
}

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The launcher's arguments for one sandboxed start. Throws on a spec the launcher would refuse anyway. */
export function runArgs(spec: SandboxRunSpec): string[] {
  if (!JOB_ID.test(spec.jobId)) throw new Error(`bad job id: ${spec.jobId}`)
  if (!Number.isInteger(spec.memoryMb) || spec.memoryMb < 64 || spec.memoryMb > 65536) throw new Error('bad memoryMb')
  if (!Number.isInteger(spec.timeSec) || spec.timeSec < 1 || spec.timeSec > 7200) throw new Error('bad timeSec')
  const args = ['run', '--job', spec.jobId, '--tool-dir', spec.toolDir, '--exe', spec.exePath, '--work-root', spec.workRoot]
  if (spec.inputDir !== null) args.push('--input-dir', spec.inputDir)
  args.push('--memory-mb', String(spec.memoryMb), '--time-sec', String(spec.timeSec), '--profile', spec.profile)
  for (const [key, value] of Object.entries(spec.env)) {
    if (!ENV_KEY.test(key) || value.includes('\0')) throw new Error(`bad env entry: ${key}`)
    args.push('--env', `${key}=${value}`)
  }
  args.push('--', ...spec.args)
  return args
}

export function cleanupArgs(jobId: string, workRoot: string): string[] {
  if (!JOB_ID.test(jobId)) throw new Error(`bad job id: ${jobId}`)
  return ['cleanup', '--job', jobId, '--work-root', workRoot]
}

/** The single JSON object a launcher mode printed, or null when it printed anything else. */
function oneObject(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length !== 1) return null
  try {
    const value: unknown = JSON.parse(lines[0]!)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function optionalCount(value: unknown): number | null | undefined {
  return value === undefined ? undefined : count(value)
}

export function parseRunAnswer(stdout: string): SandboxOutcome {
  const line = oneObject(stdout)
  if (line === null) return { status: 'failed', detail: 'the launcher gave no readable answer' }
  const status = line.status
  const boundary = text(line.boundary)
  const detail = text(line.detail) ?? ''
  if (status === 'exited' && boundary !== null && typeof line.exitCode === 'number' && Number.isInteger(line.exitCode)) {
    return detail === '' ? { status: 'exited', exitCode: line.exitCode, boundary } : { status: 'exited', exitCode: line.exitCode, boundary, detail }
  }
  if ((status === 'timeout' || status === 'memory') && boundary !== null) return { status, boundary }
  if (status === 'refused') return { status: 'refused', detail }
  if (status === 'failed') return { status: 'failed', detail }
  return { status: 'failed', detail: 'the launcher gave an answer it should not give' }
}

/** A missing, odd or partial reading is 'unknown', and 'unknown' never lets a GPU job start. */
export function parseVramAnswer(stdout: string): VramReport {
  const line = oneObject(stdout)
  if (line === null) return { status: 'unknown', reason: 'the launcher gave no readable answer' }
  if (line.status !== 'ok') return { status: 'unknown', reason: text(line.reason) ?? 'no reading' }
  if (!Array.isArray(line.adapters) || line.adapters.length === 0) return { status: 'unknown', reason: 'no adapters' }
  const adapters: VramAdapter[] = []
  for (const raw of line.adapters as unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { status: 'unknown', reason: 'odd adapter entry' }
    const entry = raw as Record<string, unknown>
    const name = text(entry.name)
    const vendorId = count(entry.vendorId)
    const dedicatedBytes = count(entry.dedicatedBytes)
    const freeBytes = count(entry.freeBytes)
    const budgetBytes = optionalCount(entry.budgetBytes)
    const usageBytes = optionalCount(entry.usageBytes)
    const processUsageBytes = optionalCount(entry.processUsageBytes)
    if (
      name === null ||
      vendorId === null ||
      dedicatedBytes === null ||
      freeBytes === null ||
      budgetBytes === null ||
      usageBytes === null ||
      processUsageBytes === null
    ) {
      return { status: 'unknown', reason: 'odd adapter entry' }
    }
    if (usageBytes !== undefined && freeBytes > Math.max(0, dedicatedBytes - usageBytes)) {
      return { status: 'unknown', reason: 'inconsistent adapter memory reading' }
    }
    if (budgetBytes !== undefined) {
      const budgetHeadroom = processUsageBytes !== undefined ? Math.max(0, budgetBytes - processUsageBytes) : budgetBytes
      if (freeBytes > budgetHeadroom) return { status: 'unknown', reason: 'inconsistent adapter memory reading' }
    }
    adapters.push({ name, vendorId, dedicatedBytes, freeBytes })
  }
  return { status: 'ok', adapters }
}

/** PCI vendor id of NVIDIA. Every GPU tool the app runs (trellis.cpp, TripoSR) is CUDA-only. */
export const NVIDIA_VENDOR_ID = 0x10de

/**
 * The most free video memory on any one GPU the jobs can use, or null when the reading is unknown.
 * When an NVIDIA GPU is present only NVIDIA GPUs count: an AMD or Intel iGPU reports its shared system-RAM budget as
 * local memory (16.42 GB on Tylers_PC, above the RTX 5070 Ti's 15.97 GB), and CUDA can't use it anyway.
 * The result is never above the plain per-adapter maximum, so this only ever makes the admit gate stricter.
 */
export function mostFreeVram(report: VramReport): number | null {
  if (report.status !== 'ok' || report.adapters.length === 0) return null
  const nvidia = report.adapters.filter((adapter) => adapter.vendorId === NVIDIA_VENDOR_ID)
  const usable = nvidia.length > 0 ? nvidia : report.adapters
  return Math.max(...usable.map((adapter) => adapter.freeBytes))
}
