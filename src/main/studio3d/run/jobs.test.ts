import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GameRunState } from '../../../shared/model.ts'
import type { Gate, GateResult, WriteRequest } from '../../ports.ts'
import type { AdmitRequest, AdmitVerdict } from './admit-types.ts'
import type { GuardTimers } from './guard.ts'
import { createJobManager, JOB_MESSAGES, type JobDeps, type JobRequest } from './jobs.ts'
import type { LaunchAnswer, SandboxLauncher } from './protocol.ts'

const paths = { toolsDir: join('d', 'tools'), outboxDir: join('d', 'outbox'), workDir: join('l', 'SimsHelperWork') }
const JOB = '20261129-010203-ab12'

interface World {
  deps: JobDeps
  gateRequests: WriteRequest[]
  launches: Array<{ args: readonly string[]; signal: AbortSignal; timeoutMs: number }>
  admitted: AdmitRequest[]
  holds: { taken: number; released: number }
  tick(): Promise<void>
  answer(a: LaunchAnswer): void
}

function world(options: {
  verdict?: AdmitVerdict
  gate?: (r: WriteRequest) => GateResult
  game?: () => Promise<GameRunState>
  launch?: 'wait' | LaunchAnswer
  beforeAdmit?: () => void
} = {}): World {
  const gateRequests: WriteRequest[] = []
  const launches: World['launches'] = []
  const admitted: AdmitRequest[] = []
  const holds = { taken: 0, released: 0 }
  let pollers: Array<() => void> = []
  let pending: ((a: LaunchAnswer) => void) | null = null
  const gate: Gate = {
    async run(request) {
      gateRequests.push(request)
      return options.gate?.(request) ?? { status: 'done' }
    }
  }
  const launcher: SandboxLauncher = {
    start(args, opts) {
      launches.push({ args, ...opts })
      if (args[0] === 'cleanup') return Promise.resolve({ status: 'answered', stdout: '{"status":"ok"}\r\n' })
      const plan = options.launch ?? { status: 'answered', stdout: '{"status":"exited","boundary":"appcontainer+job","exitCode":0}' }
      if (plan !== 'wait') return Promise.resolve(plan)
      return new Promise((resolve) => {
        pending = resolve
        opts.signal.addEventListener('abort', () => resolve({ status: 'stopped' }))
      })
    }
  }
  const timers: GuardTimers = {
    every(_ms, fn) {
      pollers.push(fn)
      return () => {
        pollers = pollers.filter((f) => f !== fn)
      }
    }
  }
  return {
    gateRequests,
    launches,
    admitted,
    holds,
    async tick() {
      for (const fn of pollers) fn()
      await new Promise((r) => setTimeout(r, 0))
    },
    answer(a) {
      pending?.(a)
    },
    deps: {
      gate,
      paths,
      newId: () => JOB,
      gameState: options.game ?? (async () => 'not-running'),
      holdGpuJob: () => {
        holds.taken += 1
        return () => {
          holds.released += 1
        }
      },
      launcher,
      admit: async (request) => {
        options.beforeAdmit?.()
        admitted.push(request)
        return options.verdict ?? { verdict: 'allow' }
      },
      timers
    }
  }
}

function request(kind: JobRequest['kind'] = 'blender'): JobRequest {
  return {
    kind,
    toolDir: join(paths.toolsDir, 'blender'),
    exe: { path: join(paths.toolsDir, 'blender', 'blender.exe'), bytes: 10, sha256: 'a'.repeat(64) },
    inputs: [{ name: 'harness.py', data: 'print(1)' }],
    harness: [{ name: 'harness.py', bytes: 8, sha256: 'b'.repeat(64) }],
    args: ({ inputDir, workDir }) => ['--background', '--factory-startup', '--python', join(inputDir, 'harness.py'), '--', workDir],
    memoryMb: 4096,
    timeSec: 600,
    profile: 'appcontainer',
    vramBytesNeeded: null
  }
}

const inputDir = join(paths.outboxDir, JOB)
const workDir = join(paths.workDir, JOB)

describe('job manager', () => {
  it('writes the outbox, asks admit with the outbox harness paths, starts, then clears the outbox', async () => {
    const w = world()
    const manager = createJobManager(w.deps)
    const outcome = await manager.start(request())
    expect(outcome).toEqual({ status: 'done', jobId: JOB, exitCode: 0, workDir })
    expect(w.gateRequests.map((r) => r.ops.map((op) => op.op))).toEqual([['mkdir', 'write'], ['remove']])
    expect(w.admitted[0]).toMatchObject({
      kind: 'blender',
      toolsDir: paths.toolsDir,
      harness: [{ path: join(inputDir, 'harness.py'), bytes: 8, sha256: 'b'.repeat(64) }],
      args: ['--background', '--factory-startup', '--python', join(inputDir, 'harness.py'), '--', workDir]
    })
    const args = w.launches[0]!.args
    expect(args.slice(0, 3)).toEqual(['run', '--job', JOB])
    expect(args).toContain('--input-dir')
    expect(args.slice(args.indexOf('--') + 1)).toEqual(w.admitted[0]!.args)
    expect(w.launches[0]!.timeoutMs).toBe(600_000 + 30_000)
    expect(w.holds).toEqual({ taken: 0, released: 0 }) // a Blender job uses no GPU
    expect(manager.running()).toBe(false)
  })

  it('refuses with her message and never starts when admit denies, and still clears the outbox', async () => {
    const w = world({ verdict: { verdict: 'deny', why: 'game-running' } })
    const outcome = await createJobManager(w.deps).start(request('gpu-tool'))
    expect(outcome).toEqual({ status: 'refused', why: 'game-running', message: JOB_MESSAGES['game-running'] })
    expect(w.launches).toEqual([])
    expect(w.gateRequests.at(-1)!.ops[0]!.op).toBe('remove')
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('never asks admit or starts when the outbox write is refused', async () => {
    const w = world({ gate: (r) => (r.ops[0]!.op === 'mkdir' ? { status: 'refused', refusal: 'outside' as never } : { status: 'done' }) })
    const outcome = await createJobManager(w.deps).start(request())
    expect(outcome).toMatchObject({ status: 'refused', why: 'outbox-failed' })
    expect(w.admitted).toEqual([])
    expect(w.launches).toEqual([])
  })

  it('holds the GPU for a GPU job until it ends, and refuses a second job meanwhile', async () => {
    const w = world({ launch: 'wait' })
    const manager = createJobManager(w.deps)
    const first = manager.start(request('gpu-tool'))
    await vi.waitFor(() => expect(w.launches.length).toBe(1))
    expect(w.holds).toEqual({ taken: 1, released: 0 })
    expect(manager.running()).toBe(true)
    expect(await manager.start(request())).toEqual({ status: 'refused', why: 'busy', message: JOB_MESSAGES.busy })
    w.answer({ status: 'answered', stdout: '{"status":"exited","boundary":"appcontainer+job","exitCode":3}' })
    expect(await first).toEqual({ status: 'done', jobId: JOB, exitCode: 3, workDir })
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('stops a GPU job when the game starts, and says so', async () => {
    let state: GameRunState = 'not-running'
    const w = world({ launch: 'wait', game: async () => state })
    const job = createJobManager(w.deps).start(request('smoke-test'))
    await vi.waitFor(() => expect(w.launches.length).toBe(1))
    await w.tick()
    state = 'running'
    await w.tick()
    expect(w.launches[0]!.signal.aborted).toBe(true)
    expect(await job).toEqual({ status: 'stopped', why: 'game-started', jobId: JOB, message: JOB_MESSAGES['game-started'] })
    expect(w.holds.released).toBe(1)
  })

  it.each(['running', 'unknown'] as const)('checks again after admission when state is %s', async state => {
    const w = world({ game: async () => state })
    const result = await createJobManager(w.deps).start(request('gpu-tool'))
    expect(result).toMatchObject({ status: 'refused', why: 'game-running' })
    expect(w.launches).toHaveLength(0)
    expect(w.holds).toEqual({ taken: 1, released: 1 })
  })

  it('stops Blender too when the game state becomes unknown', async () => {
    let state: GameRunState = 'not-running'
    const w = world({ launch: 'wait', game: async () => state })
    const job = createJobManager(w.deps).start(request('blender'))
    await vi.waitFor(() => expect(w.launches.length).toBe(1))
    state = 'unknown'
    await w.tick()
    expect(await job).toMatchObject({ status: 'stopped', why: 'game-started' })
    expect(w.launches[0]!.signal.aborted).toBe(true)
  })

  it('cancel stops the running job', async () => {
    const w = world({ launch: 'wait' })
    const manager = createJobManager(w.deps)
    expect(manager.cancel()).toBe(false)
    const job = manager.start(request())
    await vi.waitFor(() => expect(w.launches.length).toBe(1))
    expect(manager.cancel()).toBe(true)
    expect(await job).toEqual({ status: 'stopped', why: 'cancelled', jobId: JOB, message: JOB_MESSAGES.cancelled })
  })

  it.each<[LaunchAnswer, string]>([
    [{ status: 'answered', stdout: '{"status":"timeout","boundary":"appcontainer+job"}' }, 'timeout'],
    [{ status: 'answered', stdout: '{"status":"memory","boundary":"appcontainer+job"}' }, 'memory'],
    [{ status: 'answered', stdout: '{"status":"refused","detail":"exe is not inside the tool folder"}' }, 'sandbox-refused'],
    [{ status: 'answered', stdout: '{"status":"failed","detail":"CreateProcessW: 5"}' }, 'launcher'],
    [{ status: 'answered', stdout: 'Blender says hi' }, 'launcher'],
    [{ status: 'broke', detail: 'ENOENT' }, 'launcher']
  ])('reads %j as failed %s with her message', async (answer, why) => {
    const w = world({ launch: answer })
    const outcome = await createJobManager(w.deps).start(request())
    expect(outcome).toMatchObject({ status: 'failed', why, message: JOB_MESSAGES[why as keyof typeof JOB_MESSAGES] })
  })

  it('removes the work folder after a stopped job, so no later job can use its grant', async () => {
    const w = world({ launch: 'wait' })
    const manager = createJobManager(w.deps)
    const job = manager.start(request())
    await vi.waitFor(() => expect(w.launches.length).toBe(1))
    manager.cancel()
    expect((await job).status).toBe('stopped')
    expect(w.launches.map((l) => l.args[0])).toEqual(['run', 'cleanup'])
  })

  it.each<LaunchAnswer>([
    { status: 'answered', stdout: '{"status":"timeout","boundary":"appcontainer+job"}' },
    { status: 'broke', detail: 'killed' }
  ])('removes the work folder after a failed job (%j)', async (answer) => {
    const w = world({ launch: answer })
    expect((await createJobManager(w.deps).start(request())).status).toBe('failed')
    expect(w.launches.map((l) => l.args[0])).toEqual(['run', 'cleanup'])
  })

  it('keeps the work folder after a done job, for the caller to read', async () => {
    const w = world()
    expect((await createJobManager(w.deps).start(request())).status).toBe('done')
    expect(w.launches.map((l) => l.args[0])).toEqual(['run'])
  })

  it.each(['none', 'restricted+job', ''])('fails closed when the launcher says the boundary was %j', async (boundary) => {
    const w = world({ launch: { status: 'answered', stdout: JSON.stringify({ status: 'exited', boundary, exitCode: 0 }) } })
    expect(await createJobManager(w.deps).start(request())).toMatchObject({ status: 'failed', why: 'launcher' })
  })

  it('honours a cancel that comes while admit is still checking, and never starts', async () => {
    let manager: ReturnType<typeof createJobManager> | null = null
    const w = world({ beforeAdmit: () => manager!.cancel(), verdict: { verdict: 'deny', why: 'vram-low' } })
    manager = createJobManager(w.deps)
    expect(await manager.start(request())).toEqual({ status: 'stopped', why: 'cancelled', jobId: JOB, message: JOB_MESSAGES.cancelled })
    expect(w.launches).toEqual([])
  })

  it('honours a cancel that comes while the outbox is written', async () => {
    let manager: ReturnType<typeof createJobManager> | null = null
    const w = world({
      gate: (r) => {
        if (r.ops[0]!.op === 'mkdir') manager!.cancel()
        return { status: 'done' }
      }
    })
    manager = createJobManager(w.deps)
    expect((await manager.start(request())).status).toBe('stopped')
    expect(w.admitted).toEqual([])
    expect(w.launches).toEqual([])
    expect(w.gateRequests.at(-1)!.ops[0]!.op).toBe('remove')
  })

  it('refuses a harness file that is not one of the inputs', async () => {
    const w = world()
    const odd = { ...request(), harness: [{ name: '..\\x.py', bytes: 1, sha256: 'b'.repeat(64) }] }
    expect(await createJobManager(w.deps).start(odd)).toMatchObject({ status: 'refused', why: 'harness-changed' })
    expect(w.gateRequests).toEqual([])
  })

  it('cleanup asks the launcher to remove the work folder', async () => {
    const w = world()
    expect(await createJobManager(w.deps).cleanup(JOB)).toBe(true)
    expect(w.launches[0]!.args).toEqual(['cleanup', '--job', JOB, '--work-root', paths.workDir])
  })

  it('does not wedge busy forever when holdGpuJob throws', async () => {
    const w = world()
    let failHold = true
    const manager = createJobManager({
      ...w.deps,
      holdGpuJob: () => {
        if (failHold) throw new Error('hold failed')
        return () => undefined
      }
    })
    await expect(manager.start(request('gpu-tool'))).rejects.toThrow('hold failed')
    expect(manager.running()).toBe(false)
    failHold = false
    expect((await manager.start(request())).status).toBe('done')
  })

  it('fails closed and cleans up work when an exited answer reports an ACL grant revocation failure', async () => {
    const w = world({
      launch: {
        status: 'answered',
        stdout: JSON.stringify({
          status: 'exited',
          boundary: 'appcontainer+job',
          exitCode: 0,
          detail: 'note: a job folder grant could not be removed (UnauthorizedAccessException)'
        })
      }
    })
    const outcome = await createJobManager(w.deps).start(request())
    expect(outcome).toMatchObject({ status: 'failed', why: 'launcher' })
    expect(w.launches.map((l) => l.args[0])).toEqual(['run', 'cleanup'])
  })
})
