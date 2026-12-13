// The post-install smoke test: do Blender and the 3D Model Builder (trellis-cli) start on her PC? (The Mesh Smoother,
// autoremesher, has a launcher but no probe yet: it has no quiet flag measured to exit 0.) Each probe is
// one short sandboxed job through the shared job manager (run/jobs.ts, so admit.ts checks the pin, the game and video
// memory first). Nothing here starts a program itself.
//
// Measured on Tylers_PC (2026-11-29): `blender.exe --background --factory-startup --version` exits 0 in ~0.1 s, and
// `trellis-cli.exe --help` exits 0 in ~0.5 s without touching the GPU (trellis has no --version flag; it exits 1).
//
// The answer is 'passed' only when every probe ran and exited 0. A probe that never got a fair start (busy, the game,
// video memory, a cancel) makes it 'not-run', never a pass. A tool that started and broke makes it 'failed'.
import { join } from 'node:path'
import type { Studio3dComponentId } from '../../../shared/model.ts'
import { BLENDER_OFFLINE_ENV, resolvePinnedBlender } from '../blender/pipeline.ts'
import { SANDBOX_SAFE_PYTHON_ENV } from '../local/python-runtime.ts'
import { TRELLIS_LAUNCHER_REL, TRELLIS_RUNTIME_COMPONENT, TRELLIS_SANDBOX_ENV } from '../local/trellis.ts'
import type { PcAddonSmokeTest } from '../pc-check.ts'
import type { JobManager, JobOutcome, JobRequest } from '../run/jobs.ts'
import { manifestComponent } from './manifest.ts'
import type { InstalledState } from './state.ts'

export type SmokeJobs = Pick<JobManager, 'start' | 'cancel' | 'cleanup'>

export interface SmokeProbe {
  componentId: Studio3dComponentId
  request: JobRequest
}

export interface SmokeTestReport {
  result: PcAddonSmokeTest
  failed: Studio3dComponentId[] // the tools that started and broke; empty unless result is 'failed'
}

/** Her wording under a tool that installed but would not start. "Remove 3D Add-on" and "Install all" are the setup card's buttons. */
export const SMOKE_FAILED_DETAIL =
  "This tool was set up, but it didn't start on this PC. Click Remove 3D Add-on, then Install all to set it up again. If it still won't start, tell Tyler."

const PROBE_TIME_SEC = 60
const PROBE_MEMORY_MB = 1024
const PYTHON_PROBE_TIME_SEC = 120
const PYTHON_PROBE_MEMORY_MB = 4096
// --help loads no model and no CUDA kernels; a token floor so admit.ts still asks the game and the GPU first.
const TRELLIS_PROBE_VRAM_BYTES = 256 * 1024 * 1024
const PYTHON_PROBE_CODE = [
  'import os, sys',
  'os.environ.setdefault("USERNAME", "sandbox")',
  'os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", os.environ.get("TEMP", "."))',
  'import torch, torchvision, mcubes, numpy, scipy, trimesh, transformers, tokenizers, huggingface_hub, PIL, einops, yaml',
  'assert sys.version_info[:2] == (3, 11)',
  'assert "sm_120" in torch.cuda.get_arch_list()'
].join('; ')

const NOT_RUN: SmokeTestReport = { result: 'not-run', failed: [] }

function blenderProbe(toolsDir: string, installed: InstalledState): SmokeProbe | null {
  const pinned = resolvePinnedBlender(toolsDir, installed)
  if (pinned === null) return null
  return {
    componentId: 'blender',
    request: {
      kind: 'blender',
      toolDir: pinned.toolDir,
      exe: pinned.exe,
      inputs: [],
      harness: [],
      args: () => ['--background', '--factory-startup', '--version'],
      memoryMb: PROBE_MEMORY_MB,
      timeSec: PROBE_TIME_SEC,
      profile: 'appcontainer',
      env: BLENDER_OFFLINE_ENV,
      vramBytesNeeded: null
    }
  }
}

function trellisProbe(toolsDir: string, installed: InstalledState): SmokeProbe | null {
  const component = manifestComponent(TRELLIS_RUNTIME_COMPONENT)
  const record = installed.components[TRELLIS_RUNTIME_COMPONENT]
  if (component === undefined || record === undefined || record.version !== component.version) return null
  const exe = record.files.find((file) => file.path === TRELLIS_LAUNCHER_REL)
  if (exe === undefined) return null
  return {
    componentId: TRELLIS_RUNTIME_COMPONENT,
    request: {
      kind: 'smoke-test',
      toolDir: join(toolsDir, 'trellis-cpp'),
      exe: { path: join(toolsDir, ...exe.path.split('/')), bytes: exe.bytes, sha256: exe.sha256 },
      inputs: [],
      harness: [],
      args: () => ['--help'],
      memoryMb: PROBE_MEMORY_MB,
      timeSec: PROBE_TIME_SEC,
      profile: 'appcontainer',
      env: TRELLIS_SANDBOX_ENV,
      vramBytesNeeded: TRELLIS_PROBE_VRAM_BYTES
    }
  }
}

function pythonProbe(toolsDir: string, installed: InstalledState): SmokeProbe | null {
  const component = manifestComponent('python')
  const record = installed.components.python
  if (component === undefined || component.launcher === null || record === undefined || record.version !== component.version) {
    return null
  }
  const exe = record.files.find((file) => file.path === component.launcher)
  if (exe === undefined) return null
  const topFolder = component.launcher.split('/')[0]!
  return {
    componentId: 'python',
    request: {
      kind: 'smoke-test',
      toolDir: join(toolsDir, topFolder),
      exe: { path: join(toolsDir, ...exe.path.split('/')), bytes: exe.bytes, sha256: exe.sha256 },
      inputs: [],
      harness: [],
      args: () => ['-I', '-c', PYTHON_PROBE_CODE],
      memoryMb: PYTHON_PROBE_MEMORY_MB,
      timeSec: PYTHON_PROBE_TIME_SEC,
      profile: 'appcontainer',
      env: SANDBOX_SAFE_PYTHON_ENV,
      vramBytesNeeded: TRELLIS_PROBE_VRAM_BYTES
    }
  }
}

/** One probe per installed tool the app starts, at its pinned version, in install order. */
export function smokeProbes(toolsDir: string, installed: InstalledState): SmokeProbe[] {
  return [blenderProbe(toolsDir, installed), trellisProbe(toolsDir, installed), pythonProbe(toolsDir, installed)].filter(
    (probe) => probe !== null
  )
}

type Verdict = 'passed' | 'failed' | 'not-run'

function verdictOf(outcome: JobOutcome): Verdict {
  switch (outcome.status) {
    case 'done':
      return outcome.exitCode === 0 ? 'passed' : 'failed'
    case 'failed':
      return 'failed' // timeout, memory, launcher, sandbox-refused: it started (or tried to) and broke
    case 'refused':
      // The installed exe is not the one that was pinned, or not where the add-on keeps it: the install is not usable.
      return outcome.why === 'exe-changed' || outcome.why === 'not-in-tools' ? 'failed' : 'not-run'
    case 'stopped':
      return 'not-run'
  }
}

/** Runs each probe in turn. A cancel stops the running probe and starts no more. */
export async function runSmokeTest(
  jobs: SmokeJobs,
  probes: readonly SmokeProbe[],
  signal: AbortSignal,
  onProbe?: (componentId: Studio3dComponentId) => void
): Promise<SmokeTestReport> {
  if (probes.length === 0) return NOT_RUN
  const failed: Studio3dComponentId[] = []
  let allRan = true
  for (const probe of probes) {
    if (signal.aborted) return failed.length > 0 ? { result: 'failed', failed } : NOT_RUN
    const stop = (): void => {
      jobs.cancel()
    }
    signal.addEventListener('abort', stop, { once: true })
    let verdict: Verdict = 'not-run'
    let outcome: JobOutcome | null = null
    try {
      onProbe?.(probe.componentId)
      outcome = await jobs.start(probe.request)
      verdict = verdictOf(outcome)
    } catch {
      verdict = 'not-run'
    } finally {
      // Taken off as soon as the probe ends: a later Cancel must never reach the next job the manager runs.
      signal.removeEventListener('abort', stop)
    }
    if (outcome?.status === 'done') await jobs.cleanup(outcome.jobId).catch(() => false)
    if (verdict === 'failed') failed.push(probe.componentId)
    else if (verdict === 'not-run') allRan = false
  }
  if (failed.length > 0) return { result: 'failed', failed }
  return allRan ? { result: 'passed', failed: [] } : NOT_RUN
}
