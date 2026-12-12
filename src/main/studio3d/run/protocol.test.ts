import { describe, expect, it } from 'vitest'
import { cleanupArgs, mostFreeVram, parseRunAnswer, parseVramAnswer, runArgs, type SandboxRunSpec } from './protocol.ts'

const spec: SandboxRunSpec = {
  jobId: '20261129-010203-ab12',
  toolDir: 'C:\\data\\addons\\studio3d\\tools\\blender',
  exePath: 'C:\\data\\addons\\studio3d\\tools\\blender\\blender.exe',
  inputDir: 'C:\\data\\addons\\studio3d\\outbox\\20261129-010203-ab12',
  workRoot: 'C:\\local\\SimsHelperWork',
  memoryMb: 4096,
  timeSec: 600,
  profile: 'appcontainer',
  env: { OMP_NUM_THREADS: '4' },
  args: ['--background', '--factory-startup', '--', '--weird arg "x"']
}

describe('runArgs', () => {
  it('lists every option, then -- and the tool args as they are', () => {
    expect(runArgs(spec)).toEqual([
      'run', '--job', spec.jobId, '--tool-dir', spec.toolDir, '--exe', spec.exePath, '--work-root', spec.workRoot,
      '--input-dir', spec.inputDir, '--memory-mb', '4096', '--time-sec', '600', '--profile', 'appcontainer',
      '--env', 'OMP_NUM_THREADS=4', '--', '--background', '--factory-startup', '--', '--weird arg "x"'
    ])
  })

  it('leaves out --input-dir when there is none', () => {
    expect(runArgs({ ...spec, inputDir: null })).not.toContain('--input-dir')
  })

  it.each([
    [{ jobId: '..\\up' }],
    [{ jobId: '' }],
    [{ memoryMb: 10 }],
    [{ timeSec: 0 }],
    [{ timeSec: 1.5 }],
    [{ env: { 'A=B': 'x' } }],
    [{ env: { A: 'x\0y' } }]
  ])('throws on %j', (change) => {
    expect(() => runArgs({ ...spec, ...change } as SandboxRunSpec)).toThrow()
  })

  it('cleanupArgs checks the job id', () => {
    expect(cleanupArgs('abc-1', 'C:\\w')).toEqual(['cleanup', '--job', 'abc-1', '--work-root', 'C:\\w'])
    expect(() => cleanupArgs('a\\b', 'C:\\w')).toThrow()
  })
})

describe('parseRunAnswer', () => {
  it('reads each status', () => {
    expect(parseRunAnswer('{"status":"exited","boundary":"appcontainer+job","exitCode":0}\r\n')).toEqual({
      status: 'exited', exitCode: 0, boundary: 'appcontainer+job'
    })
    expect(parseRunAnswer('{"status":"timeout","boundary":"appcontainer+job"}')).toEqual({ status: 'timeout', boundary: 'appcontainer+job' })
    expect(parseRunAnswer('{"status":"memory","boundary":"appcontainer+job"}')).toEqual({ status: 'memory', boundary: 'appcontainer+job' })
    expect(parseRunAnswer('{"status":"refused","detail":"bad --job"}')).toEqual({ status: 'refused', detail: 'bad --job' })
    expect(parseRunAnswer('{"status":"failed","detail":"CreateProcessW: 5"}')).toEqual({ status: 'failed', detail: 'CreateProcessW: 5' })
  })

  it.each(['', 'Blender 5.2.5\n{"status":"exited","boundary":"x","exitCode":0}', '{"status":"exited","exitCode":0}', '[1]', '{"status":"ok"}', 'not json'])(
    'reads %j as failed',
    (stdout) => {
      expect(parseRunAnswer(stdout).status).toBe('failed')
    }
  )
})

describe('parseVramAnswer', () => {
  const ok = '{"status":"ok","adapters":[{"name":"RTX","vendorId":4318,"dedicatedBytes":12000,"budgetBytes":11000,"usageBytes":1000,"freeBytes":10000},{"name":"iGPU","vendorId":32902,"dedicatedBytes":128,"budgetBytes":100,"usageBytes":0,"freeBytes":100}]}'

  it('reads adapters and picks the most free memory on one GPU', () => {
    const report = parseVramAnswer(ok)
    expect(report.status).toBe('ok')
    expect(mostFreeVram(report)).toBe(10000)
  })

  it('picks the NVIDIA GPU over an AMD iGPU whose shared-memory budget reads higher (Tylers_PC)', () => {
    // Real Tylers_PC shape: the AMD Radeon iGPU reports its shared system-RAM budget as free local memory.
    const amd = { name: 'AMD Radeon(TM) Graphics', vendorId: 0x1002, dedicatedBytes: 536870912, freeBytes: 16_420_000_000 }
    const rtx = { name: 'NVIDIA GeForce RTX 5070 Ti', vendorId: 0x10de, dedicatedBytes: 17_094_934_528, freeBytes: 15_970_000_000 }
    const stdout = JSON.stringify({ status: 'ok', adapters: [amd, rtx] })
    const report = parseVramAnswer(stdout)
    expect(report.status).toBe('ok')
    expect(mostFreeVram(report)).toBe(15_970_000_000)
    // Order does not matter.
    expect(mostFreeVram(parseVramAnswer(JSON.stringify({ status: 'ok', adapters: [rtx, amd] })))).toBe(15_970_000_000)
  })

  it('takes the most free memory among several NVIDIA GPUs', () => {
    const a = { name: 'NVIDIA A', vendorId: 0x10de, dedicatedBytes: 8000, freeBytes: 7000 }
    const b = { name: 'NVIDIA B', vendorId: 0x10de, dedicatedBytes: 12000, freeBytes: 9000 }
    const igpu = { name: 'iGPU', vendorId: 0x1002, dedicatedBytes: 512, freeBytes: 20000 }
    expect(mostFreeVram(parseVramAnswer(JSON.stringify({ status: 'ok', adapters: [a, igpu, b] })))).toBe(9000)
  })

  it('keeps the plain most-free reading when no NVIDIA GPU is present', () => {
    const amd = { name: 'AMD', vendorId: 0x1002, dedicatedBytes: 512, freeBytes: 3000 }
    const intel = { name: 'Intel', vendorId: 0x8086, dedicatedBytes: 128, freeBytes: 2000 }
    expect(mostFreeVram(parseVramAnswer(JSON.stringify({ status: 'ok', adapters: [intel, amd] })))).toBe(3000)
  })

  it('never reads more free memory than the largest single adapter (the gate can only get stricter)', () => {
    const cases = [
      [{ vendorId: 0x10de, freeBytes: 5 }, { vendorId: 0x1002, freeBytes: 50 }],
      [{ vendorId: 0x1002, freeBytes: 5 }, { vendorId: 0x8086, freeBytes: 50 }],
      [{ vendorId: 0x10de, freeBytes: 60 }, { vendorId: 0x1002, freeBytes: 50 }]
    ]
    for (const adapters of cases) {
      const full = adapters.map((a, i) => ({ name: `g${i}`, dedicatedBytes: 1, ...a }))
      const report = parseVramAnswer(JSON.stringify({ status: 'ok', adapters: full }))
      expect(mostFreeVram(report)!).toBeLessThanOrEqual(Math.max(...full.map((a) => a.freeBytes)))
    }
  })

  it('accepts system-wide usage telemetry from a busy RTX 5070 Ti and returns its real free VRAM', () => {
    const mib = 1024 ** 2
    const rtx = {
      name: 'NVIDIA GeForce RTX 5070 Ti',
      vendorId: 0x10de,
      luid: '0x00000000_0x00013245',
      dedicatedBytes: 16303 * mib,
      budgetBytes: 14848 * mib,
      usageBytes: 15635 * mib, // 14,028 MiB Python + desktop/driver overhead
      processUsageBytes: 0,
      freeBytes: 668 * mib
    }
    const amd = {
      name: 'AMD Radeon(TM) Graphics',
      vendorId: 0x1002,
      luid: '0x00000000_0x00013890',
      dedicatedBytes: 512 * mib,
      budgetBytes: 16000 * mib,
      usageBytes: 120 * mib,
      processUsageBytes: 0,
      freeBytes: 392 * mib
    }
    const report = parseVramAnswer(JSON.stringify({ status: 'ok', adapters: [amd, rtx] }))
    expect(report.status).toBe('ok')
    expect(mostFreeVram(report)).toBe(668 * mib)
  })

  it('accepts zero freeBytes when system-wide usage meets or exceeds dedicated VRAM', () => {
    const stdout = JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 1000, budgetBytes: 900, usageBytes: 1200, processUsageBytes: 0, freeBytes: 0 }]
    })
    const report = parseVramAnswer(stdout)
    expect(report.status).toBe('ok')
    expect(mostFreeVram(report)).toBe(0)
  })

  it.each([
    '{"status":"unknown","reason":"no hardware GPU"}',
    '{"status":"ok","adapters":[]}',
    '{"status":"ok","adapters":[{"name":"x","vendorId":1,"dedicatedBytes":1}]}',
    '{"status":"ok","adapters":[{"name":"x","vendorId":1,"dedicatedBytes":1,"freeBytes":-5}]}',
    // Regression: calling-process-only freeBytes (14.5 GiB) conflicts with system-wide dedicated usage (15.27 GiB on 15.92 GiB GPU).
    JSON.stringify({
      status: 'ok',
      adapters: [
        {
          name: 'NVIDIA GeForce RTX 5070 Ti',
          vendorId: 0x10de,
          dedicatedBytes: 17_094_934_528,
          budgetBytes: 15_569_256_448,
          usageBytes: 16_394_485_760,
          processUsageBytes: 0,
          freeBytes: 15_569_256_448
        }
      ]
    }),
    // freeBytes exceeds per-process budget headroom.
    JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 16000, budgetBytes: 10000, usageBytes: 1000, processUsageBytes: 2000, freeBytes: 9000 }]
    }),
    // Overcommitted dedicated VRAM cannot still claim positive freeBytes.
    JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 1000, budgetBytes: 900, usageBytes: 1200, processUsageBytes: 0, freeBytes: 1 }]
    }),
    // Invalid optional memory counters fail closed as unknown.
    JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 1000, usageBytes: -1, freeBytes: 500 }]
    }),
    JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 1000, budgetBytes: null, freeBytes: 500 }]
    }),
    JSON.stringify({
      status: 'ok',
      adapters: [{ name: 'RTX', vendorId: 0x10de, dedicatedBytes: 1000, processUsageBytes: '0', freeBytes: 500 }]
    }),
    'garbage'
  ])('reads %j as unknown, which never counts as enough', (stdout) => {
    const report = parseVramAnswer(stdout)
    expect(report.status).toBe('unknown')
    expect(mostFreeVram(report)).toBeNull()
  })
})
