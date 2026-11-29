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

  it.each([
    '{"status":"unknown","reason":"no hardware GPU"}',
    '{"status":"ok","adapters":[]}',
    '{"status":"ok","adapters":[{"name":"x","vendorId":1,"dedicatedBytes":1}]}',
    '{"status":"ok","adapters":[{"name":"x","vendorId":1,"dedicatedBytes":1,"freeBytes":-5}]}',
    'garbage'
  ])('reads %j as unknown, which never counts as enough', (stdout) => {
    const report = parseVramAnswer(stdout)
    expect(report.status).toBe('unknown')
    expect(mostFreeVram(report)).toBeNull()
  })
})
