// @vitest-environment node
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppContext } from '../../ports.ts'
import { createDescribeSandbox } from '../engine/sandbox.ts'
import type { JobOutcome, JobRequest } from '../run/jobs.ts'
import { ADDON_MANIFEST } from './manifest.ts'
import { runSmokeTest, smokeProbes, type SmokeJobs } from './smoke-test.ts'
import type { InstalledState } from './state.ts'

const TOOLS = join('C:', 'Users', 'lila', 'AppData', 'Local', 'SimsHelper', 'addons', 'studio3d', 'tools')
const SHA = 'a'.repeat(64)

function launcher(id: 'blender' | 'trellis-cpp'): string {
  const path = ADDON_MANIFEST.components.find((c) => c.id === id)?.launcher
  if (!path) throw new Error(`no launcher for ${id}`)
  return path
}

function version(id: 'blender' | 'trellis-cpp'): string {
  return ADDON_MANIFEST.components.find((c) => c.id === id)!.version
}

function installedWith(ids: readonly ('blender' | 'trellis-cpp')[], overrides: { blenderVersion?: string } = {}): InstalledState {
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
})
