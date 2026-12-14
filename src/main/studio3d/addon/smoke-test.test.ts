// @vitest-environment node
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AppContext } from '../../ports.ts'
import { createDescribeSandbox } from '../engine/sandbox.ts'
import { admitStart } from '../run/admit.ts'
import type { FileFacts } from '../run/admit-types.ts'
import { createJobManager, type JobOutcome, type JobRequest } from '../run/jobs.ts'
import { NVIDIA_VENDOR_ID, type LaunchAnswer, type VramReport } from '../run/protocol.ts'
import { ADDON_MANIFEST } from './manifest.ts'
import { runSmokeTest, smokeProbes, type SmokeJobs } from './smoke-test.ts'
import type { InstalledState } from './state.ts'

// launch.ts reads process.resourcesPath when it loads; the shared-sandbox test only needs it to exist.
vi.mock('../run/launch.ts', () => ({ sandboxLauncher: { start: async () => ({ status: 'broke', detail: 'test' }) } }))

const TOOLS = join('C:', 'Users', 'lila', 'AppData', 'Local', 'SimsHelper', 'addons', 'studio3d', 'tools')
const SHA = 'a'.repeat(64)

function launcher(id: 'blender' | 'trellis-cpp' | 'python'): string {
  const path = ADDON_MANIFEST.components.find((c) => c.id === id)?.launcher
  if (!path) throw new Error(`no launcher for ${id}`)
  return path
}

function version(id: 'blender' | 'trellis-cpp' | 'python'): string {
  return ADDON_MANIFEST.components.find((c) => c.id === id)!.version
}

function installedWith(ids: readonly ('blender' | 'trellis-cpp' | 'python')[], overrides: { blenderVersion?: string } = {}): InstalledState {
  const state: InstalledState = { format: 1, components: {} }
  for (const id of ids) {
    state.components[id] = {
      version: id === 'blender' ? (overrides.blenderVersion ?? version(id)) : version(id),
      files: [{ path: launcher(id), bytes: 1234, sha256: SHA }]
    }
  }
  return state
}

/** A job manager that answers each start from a script, in order, and records what it was asked. */
function jobs(answers: (JobOutcome | ((request: JobRequest) => Promise<JobOutcome>))[]): SmokeJobs & {
  started: JobRequest[]
  cleaned: string[]
  cancels: number
} {
  const started: JobRequest[] = []
  const cleaned: string[] = []
  const fake = {
    started,
    cleaned,
    cancels: 0,
    async start(request: JobRequest) {
      started.push(request)
      const next = answers.shift()
      if (next === undefined) throw new Error('no scripted answer')
      return typeof next === 'function' ? next(request) : next
    },
    cancel() {
      fake.cancels += 1
      return true
    },
    async cleanup(jobId: string) {
      cleaned.push(jobId)
      return true
    }
  }
  return fake
}

const done = (jobId: string, exitCode = 0): JobOutcome => ({ status: 'done', jobId, exitCode, workDir: join('W', jobId) })
const signal = (): AbortSignal => new AbortController().signal

describe('smokeProbes', () => {
  it('probes nothing when nothing with a launcher is installed', () => {
    expect(smokeProbes(TOOLS, { format: 1, components: {} })).toEqual([])
  })

  it('probes Blender on the CPU with --version, pinned to its installed record', () => {
    const [probe, ...rest] = smokeProbes(TOOLS, installedWith(['blender']))
    expect(rest).toEqual([])
    expect(probe!.componentId).toBe('blender')
    const request = probe!.request
    expect(request.kind).toBe('blender')
    expect(request.vramBytesNeeded).toBeNull()
    expect(request.toolDir).toBe(join(TOOLS, 'blender'))
    expect(request.exe).toEqual({ path: join(TOOLS, ...launcher('blender').split('/')), bytes: 1234, sha256: SHA })
    expect(request.args({ inputDir: 'I', workDir: 'W' })).toContain('--version')
    expect(request.inputs).toEqual([])
    expect(request.harness).toEqual([])
    expect(request.profile).toBe('appcontainer')
    expect(request.timeSec).toBeLessThanOrEqual(120)
  })

  it('skips a Blender at another version than the pinned one', () => {
    expect(smokeProbes(TOOLS, installedWith(['blender'], { blenderVersion: '0.0.1' }))).toEqual([])
  })

  it('probes the 3D Model Builder as a GPU smoke test that asks for free video memory', () => {
    const probes = smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp']))
    expect(probes.map((p) => p.componentId)).toEqual(['blender', 'trellis-cpp'])
    const request = probes[1]!.request
    expect(request.kind).toBe('smoke-test')
    expect(request.vramBytesNeeded).toBeGreaterThan(0)
    expect(request.toolDir).toBe(join(TOOLS, 'trellis-cpp'))
    expect(request.exe.path).toBe(join(TOOLS, ...launcher('trellis-cpp').split('/')))
    expect(request.args({ inputDir: 'I', workDir: 'W' })).toEqual(['--help'])
  })

  it('probes the embeddable Python runtime inside tools/triposr with isolated mode and sm_120 check', () => {
    const probes = smokeProbes(TOOLS, installedWith(['blender', 'python']))
    expect(probes.map((p) => p.componentId)).toEqual(['blender', 'python'])
    const request = probes[1]!.request
    expect(request.kind).toBe('smoke-test')
    expect(request.vramBytesNeeded).toBeGreaterThan(0)
    expect(request.toolDir).toBe(join(TOOLS, 'triposr'))
    expect(request.exe.path).toBe(join(TOOLS, 'triposr', 'python', 'python.exe'))
    const args = request.args({ inputDir: 'I', workDir: 'W' })
    expect(args[0]).toBe('-I')
    expect(args[1]).toBe('-c')
    const code = args[2]!
    expect(code).toContain('os.environ.setdefault("USERNAME", "sandbox")')
    expect(code).toContain('os.environ.setdefault("TORCHINDUCTOR_CACHE_DIR", os.environ.get("TEMP", "."))')
    expect(code.indexOf('setdefault("USERNAME"')).toBeLessThan(code.indexOf('import torch'))
    expect(code.indexOf('setdefault("TORCHINDUCTOR_CACHE_DIR"')).toBeLessThan(code.indexOf('import torch'))
    expect(code).toContain('sm_120')
    expect(code).toContain('mcubes')
    expect(code).toContain('yaml')
    expect(request.memoryMb).toBe(4096)
    expect(request.env?.HF_HUB_OFFLINE).toBe('1')
  })
})

describe('runSmokeTest', () => {
  it('passes when every probe exits 0, and cleans up every work folder', async () => {
    const fake = jobs([done('j1'), done('j2')])
    const report = await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp'])), signal())
    expect(report).toEqual({ result: 'passed', failed: [] })
    expect(fake.cleaned).toEqual(['j1', 'j2'])
  })

  it('is not-run when there is nothing to probe (never an invented pass)', async () => {
    const fake = jobs([])
    expect(await runSmokeTest(fake, [], signal())).toEqual({ result: 'not-run', failed: [] })
    expect(fake.started).toEqual([])
  })

  it('fails on a non-zero exit, names that tool, and still cleans up', async () => {
    const fake = jobs([done('j1', 3)])
    const report = await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender'])), signal())
    expect(report).toEqual({ result: 'failed', failed: ['blender'] })
    expect(fake.cleaned).toEqual(['j1'])
  })

  it.each<JobOutcome>([
    { status: 'failed', why: 'timeout', jobId: 'j1', detail: 'x', message: 'm' },
    { status: 'failed', why: 'memory', jobId: 'j1', detail: 'x', message: 'm' },
    { status: 'failed', why: 'launcher', jobId: 'j1', detail: 'x', message: 'm' },
    { status: 'failed', why: 'sandbox-refused', jobId: 'j1', detail: 'x', message: 'm' },
    { status: 'refused', why: 'exe-changed', message: 'm' },
    { status: 'refused', why: 'not-in-tools', message: 'm' }
  ])('fails when the job answers $status/$why', async (outcome) => {
    const report = await runSmokeTest(jobs([outcome]), smokeProbes(TOOLS, installedWith(['blender'])), signal())
    expect(report).toEqual({ result: 'failed', failed: ['blender'] })
  })

  it.each<JobOutcome>([
    { status: 'refused', why: 'busy', message: 'm' },
    { status: 'refused', why: 'outbox-failed', message: 'm' },
    { status: 'refused', why: 'game-running', message: 'm' },
    { status: 'refused', why: 'game-unknown', message: 'm' },
    { status: 'refused', why: 'vram-unknown', message: 'm' },
    { status: 'refused', why: 'vram-low', message: 'm' },
    { status: 'refused', why: 'harness-changed', message: 'm' },
    { status: 'refused', why: 'bad-args', message: 'm' },
    { status: 'stopped', why: 'game-started', jobId: 'j1', message: 'm' },
    { status: 'stopped', why: 'cancelled', jobId: 'j1', message: 'm' }
  ])('is not-run when the job answers $status/$why (the tool never got a fair start)', async (outcome) => {
    const report = await runSmokeTest(jobs([outcome]), smokeProbes(TOOLS, installedWith(['blender'])), signal())
    expect(report).toEqual({ result: 'not-run', failed: [] })
  })

  it('is not-run, not passed, when Blender passes but the GPU probe could not start', async () => {
    const fake = jobs([done('j1'), { status: 'refused', why: 'vram-low', message: 'm' }])
    const report = await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp'])), signal())
    expect(report).toEqual({ result: 'not-run', failed: [] })
  })

  it('a failure wins over a probe that could not start', async () => {
    const fake = jobs([{ status: 'refused', why: 'game-running', message: 'm' }, done('j2', 1)])
    const report = await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp'])), signal())
    expect(report).toEqual({ result: 'failed', failed: ['trellis-cpp'] })
  })

  it('a job manager that throws counts as not-run for that probe, never as a pass', async () => {
    const fake = jobs([
      async () => {
        throw new Error('boom')
      }
    ])
    expect(await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender'])), signal())).toEqual({ result: 'not-run', failed: [] })
  })

  it('a cancel stops the running probe through the job manager and starts no more', async () => {
    const controller = new AbortController()
    const fake = jobs([
      async (request) => {
        controller.abort()
        return { status: 'stopped', why: 'cancelled', jobId: 'j1', message: 'm' }
      },
      done('j2')
    ])
    const report = await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp'])), controller.signal)
    expect(report).toEqual({ result: 'not-run', failed: [] })
    expect(fake.cancels).toBe(1)
    expect(fake.started).toHaveLength(1)
  })

  it('a Cancel after the probe ended never cancels whatever job runs next', async () => {
    const controller = new AbortController()
    const fake = jobs([done('j1')])
    const cleanup = fake.cleanup
    fake.cleanup = async (jobId: string) => {
      controller.abort() // her Cancel lands while the finished probe's folder is being cleaned up
      return cleanup(jobId)
    }
    await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender'])), controller.signal)
    expect(fake.cancels).toBe(0)
    expect(fake.cleaned).toEqual(['j1'])
  })

  it('says which tool it is probing as each probe starts', async () => {
    const seen: string[] = []
    const fake = jobs([done('j1'), done('j2')])
    await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp'])), signal(), (id) => seen.push(`${id}@${fake.started.length}`))
    expect(seen).toEqual(['blender@0', 'trellis-cpp@1'])
  })

  it('an already-cancelled signal starts nothing', async () => {
    const controller = new AbortController()
    controller.abort()
    const fake = jobs([done('j1')])
    expect(await runSmokeTest(fake, smokeProbes(TOOLS, installedWith(['blender'])), controller.signal)).toEqual({
      result: 'not-run',
      failed: []
    })
    expect(fake.started).toEqual([])
  })
})

describe('the shared sandbox', () => {
  it('is one per app context, so the smoke test and the creator share one job manager', () => {
    const ctx = { paths: { dataDir: join('C:', 'data') } } as unknown as AppContext
    const other = { paths: { dataDir: join('C:', 'data') } } as unknown as AppContext
    expect(createDescribeSandbox(ctx)).toBe(createDescribeSandbox(ctx))
    expect(createDescribeSandbox(other)).not.toBe(createDescribeSandbox(ctx))
  })

  it('hands out one job manager even when two callers ask for it at the same moment', async () => {
    const ctx = { paths: { dataDir: join('C:', 'data') }, newId: () => 'x' } as unknown as AppContext
    const sandbox = createDescribeSandbox(ctx)
    const [a, b] = await Promise.all([sandbox.jobManager(), sandbox.jobManager()])
    expect(a).toBe(b)
    expect(await sandbox.jobManager()).toBe(a)
  })
})

describe('runSmokeTest through the real job manager and admit.ts', () => {
  const OUTBOX = join(TOOLS, '..', 'outbox')
  const WORK = join('C:', 'Users', 'lila', 'AppData', 'Local', 'SimsHelperWork')

  function real(options: { exit?: number; boundary?: string; vram?: VramReport; facts?: FileFacts | null } = {}) {
    const launches: (readonly string[])[] = []
    let holds = 0
    let n = 0
    const manager = createJobManager({
      gate: { run: async () => ({ status: 'done' }) },
      paths: { toolsDir: TOOLS, outboxDir: OUTBOX, workDir: WORK },
      newId: () => `s${(n += 1)}`,
      gameState: async () => 'not-running',
      holdGpuJob: () => {
        holds += 1
        return () => undefined
      },
      launcher: {
        async start(args): Promise<LaunchAnswer> {
          launches.push(args)
          if (args[0] === 'cleanup') return { status: 'answered', stdout: '{"status":"ok"}' }
          const boundary = options.boundary ?? 'appcontainer+job'
          return { status: 'answered', stdout: JSON.stringify({ status: 'exited', boundary, exitCode: options.exit ?? 0 }) }
        }
      },
      admit: (request) =>
        admitStart(request, {
          gameState: async () => 'not-running',
          fileFacts: async () => (options.facts === undefined ? { isFile: true, links: 1, bytes: 1234, sha256: SHA } : options.facts),
          probeVram: async () =>
            options.vram ?? { status: 'ok', adapters: [{ name: 'RTX', vendorId: NVIDIA_VENDOR_ID, dedicatedBytes: 16e9, freeBytes: 15e9 }] }
        })
    })
    return { manager, launches, holds: () => holds }
  }

  const probes = () => smokeProbes(TOOLS, installedWith(['blender', 'trellis-cpp']))

  it('admit.ts allows both probes, the launcher gets their exact arguments, and both work folders are cleaned up', async () => {
    const r = real()
    expect(await runSmokeTest(r.manager, probes(), signal())).toEqual({ result: 'passed', failed: [] })
    const runs = r.launches.filter((args) => args[0] === 'run')
    expect(runs).toHaveLength(2)
    expect(runs[0]!.slice(runs[0]!.indexOf('--'))).toEqual(['--', '--background', '--factory-startup', '--version'])
    expect(runs[1]!.slice(runs[1]!.indexOf('--'))).toEqual(['--', '--help'])
    for (const args of runs) expect(args[args.indexOf('--profile') + 1]).toBe('appcontainer')
    expect(r.launches.filter((args) => args[0] === 'cleanup').map((args) => args[args.indexOf('--job') + 1])).toEqual(['s1', 's2'])
    expect(r.holds()).toBe(1) // only the GPU probe holds the GPU, so Play refuses while it runs
  })

  it('a tool that exits non-zero fails', async () => {
    expect(await runSmokeTest(real({ exit: 1 }).manager, probes(), signal())).toEqual({
      result: 'failed',
      failed: ['blender', 'trellis-cpp']
    })
  })

  it('a launcher without the sandbox boundary fails closed', async () => {
    expect((await runSmokeTest(real({ boundary: 'none' }).manager, probes(), signal())).result).toBe('failed')
  })

  it('an installed exe that no longer matches its pin fails', async () => {
    const changed = { isFile: true, links: 1, bytes: 999, sha256: SHA }
    expect((await runSmokeTest(real({ facts: changed }).manager, probes(), signal())).result).toBe('failed')
  })

  it('no video memory reading leaves the GPU probe not-run, so the whole check is not-run', async () => {
    const r = real({ vram: { status: 'unknown', reason: 'no reading' } })
    expect(await runSmokeTest(r.manager, probes(), signal())).toEqual({ result: 'not-run', failed: [] })
    expect(r.launches.filter((args) => args[0] === 'run')).toHaveLength(1) // Blender still ran
  })
})
