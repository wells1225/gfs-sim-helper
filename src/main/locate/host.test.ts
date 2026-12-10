// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { extractVersion } from './game-install.ts'
import { createWindowsHost, parseNvidiaSmiCsv } from './host.ts'
import type { ExecRunner } from './host.ts'
import { checkGameRunning } from './process.ts'

interface Call {
  file: string
  args: readonly string[]
  timeout: number | undefined
  env: Record<string, string | undefined> | undefined
}

function fakeRunner(respond: (call: Call) => string | Error): { run: ExecRunner; calls: Call[] } {
  const calls: Call[] = []
  const run: ExecRunner = async (file, args, options) => {
    const call = { file, args, timeout: options.timeout, env: options.env }
    calls.push(call)
    const out = respond(call)
    if (out instanceof Error) throw out
    return { stdout: out }
  }
  return { run, calls }
}

function exitError(code: number): Error {
  return Object.assign(new Error(`Command failed with exit code ${code}`), { code })
}

describe('Windows host', () => {
  it('returns undefined when reg query exits 1 for a missing key, with a timeout set', async () => {
    const { run, calls } = fakeRunner(() => exitError(1))
    const host = createWindowsHost('C:\\Users\\Player\\Documents', {}, run)

    expect(await host.readRegistry('HKLM\\SOFTWARE\\WOW6432Node\\Maxis\\The Sims 4', 'Install Dir')).toBeUndefined()
    expect(calls[0]?.file).toBe('reg')
    expect(calls[0]?.args).toEqual(['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Maxis\\The Sims 4', '/v', 'Install Dir'])
    expect(calls[0]?.timeout).toBeGreaterThan(0)
  })

  it('rejects listProcesses when tasklist fails or lists nothing, so the game state is unknown, not "not running"', async () => {
    const failing = createWindowsHost('', {}, fakeRunner(() => exitError(1)).run)
    await expect(failing.listProcesses()).rejects.toThrow()
    expect(await checkGameRunning(failing)).toBe('unknown')

    const empty = createWindowsHost('', {}, fakeRunner(() => 'INFO: No tasks are running.\r\n').run)
    await expect(empty.listProcesses()).rejects.toThrow()
    expect(await checkGameRunning(empty)).toBe('unknown')

    const { run, calls } = fakeRunner(
      () => '"System Idle Process","0","Services","0","8 K"\r\n"TS4_x64.exe","4820","Console","1","1 842 100 Ko"\r\n'
    )
    const ok = createWindowsHost('', {}, run)
    expect(await checkGameRunning(ok)).toBe('running')
    expect(calls[0]?.file).toBe('tasklist')
    expect(calls[0]?.args).toEqual(['/fo', 'csv', '/nh'])
    expect(calls[0]?.timeout).toBeGreaterThan(0)

    const notRunning = createWindowsHost('', {}, fakeRunner(() => '"explorer.exe","1","Console","1","9 K"\r\n').run)
    expect(await checkGameRunning(notRunning)).toBe('not-running')
  })

  it('passes the exe path to PowerShell only through the environment, with -NoProfile and a timeout', async () => {
    const exePath = "C:\\Games\\The Sims 4'; Remove-Item -Recurse C:\\ ;'\\Game\\Bin\\TS4_x64.exe"
    const { run, calls } = fakeRunner(() => '1.129.39.1030\r\n1.129.39.1030\r\n')
    const host = createWindowsHost('', {}, run)

    expect(extractVersion(await host.fileVersion(exePath))).toBe('1.129.39.1030')
    const call = calls[0]!
    expect(call.file).toBe('powershell.exe')
    expect(call.args).toContain('-NoProfile')
    expect(call.args).toContain('-NonInteractive')
    expect(call.args.join(' ')).not.toContain(exePath)
    expect(call.env?.['SIMS_HELPER_VERSION_PATH']).toBe(exePath)
    expect(call.timeout).toBeGreaterThan(0)
  })

  it('prints the numeric file version after the version string, so a comma-style string still yields a version', async () => {
    const { run, calls } = fakeRunner(() => '1, 129, 39, 1030\r\n1.129.39.1030\r\n')
    const host = createWindowsHost('', {}, run)
    expect(extractVersion(await host.fileVersion('C:\\x\\TS4_x64.exe'))).toBe('1.129.39.1030')

    const script = calls[0]!.args.at(-1)!
    // The numeric line must not depend on the string being empty.
    expect(script).not.toMatch(/elseif/i)
    expect(script).toMatch(/FileVersion\b[\s\S]*FileMajorPart/)
  })

  it('returns undefined when PowerShell fails or times out', async () => {
    const host = createWindowsHost('', {}, fakeRunner(() => Object.assign(new Error('timed out'), { killed: true })).run)
    expect(await host.fileVersion('C:\\x\\TS4_x64.exe')).toBeUndefined()
  })

  it('probes NVIDIA GPU via nvidia-smi with 5s timeout and falls back across candidate paths', async () => {
    const { run, calls } = fakeRunner((call) => {
      if (call.file === 'C:\\Windows\\System32\\nvidia-smi.exe') {
        return Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      if (call.file === 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe') {
        return 'NVIDIA GeForce RTX 5060, 8151, 576.57, 12.0\r\n'
      }
      return Object.assign(new Error('unexpected'), { code: 'ENOENT' })
    })
    const host = createWindowsHost('', {}, run)
    const gpu = await host.probeNvidiaGpu?.()
    expect(gpu).toEqual({
      name: 'NVIDIA GeForce RTX 5060',
      vramMB: 8151,
      driverVersion: '576.57',
      computeCap: '12.0'
    })
    expect(calls.map((c) => c.file)).toEqual([
      'C:\\Windows\\System32\\nvidia-smi.exe',
      'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'
    ])
    expect(calls[0]?.args).toEqual([
      '--query-gpu=name,memory.total,driver_version,compute_cap',
      '--format=csv,noheader,nounits'
    ])
    expect(calls[0]?.timeout).toBe(5_000)
  })

  it('returns null gracefully when nvidia-smi is absent or times out without retrying after timeout', async () => {
    const absent = fakeRunner(() => Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    const absentHost = createWindowsHost('', {}, absent.run)
    expect(await absentHost.probeNvidiaGpu?.()).toBeNull()
    expect(absent.calls.map((c) => c.file)).toEqual([
      'C:\\Windows\\System32\\nvidia-smi.exe',
      'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
      'nvidia-smi.exe'
    ])

    const timedOut = fakeRunner(() => Object.assign(new Error('timed out'), { killed: true }))
    const timedOutHost = createWindowsHost('', {}, timedOut.run)
    expect(await timedOutHost.probeNvidiaGpu?.()).toBeNull()
    expect(timedOut.calls).toHaveLength(1)
  })

  it('parseNvidiaSmiCsv picks the largest-VRAM GPU and handles [N/A] compute_cap', () => {
    const multi = [
      'NVIDIA Quadro P400, 2048, 566.36, 6.1',
      'NVIDIA GeForce RTX 5060 Ti, 16303, 576.80, 12.0'
    ].join('\n')
    expect(parseNvidiaSmiCsv(multi)).toEqual({
      name: 'NVIDIA GeForce RTX 5060 Ti',
      vramMB: 16303,
      driverVersion: '576.80',
      computeCap: '12.0'
    })

    expect(parseNvidiaSmiCsv('NVIDIA GeForce GTX 1060, 6144, 560.94, [N/A]\n')).toEqual({
      name: 'NVIDIA GeForce GTX 1060',
      vramMB: 6144,
      driverVersion: '560.94',
      computeCap: null
    })

    expect(parseNvidiaSmiCsv('')).toBeNull()
    expect(parseNvidiaSmiCsv('not-a-gpu-line')).toBeNull()
    expect(parseNvidiaSmiCsv('NVIDIA GeForce RTX 4060, 8188, bad-driver, 8.9')).toBeNull()
  })

  it('falls back to a 3-column nvidia-smi query without compute_cap on older drivers', async () => {
    const { run, calls } = fakeRunner((call) => {
      if (call.file === 'C:\\Windows\\System32\\nvidia-smi.exe' && call.args[0]?.includes('compute_cap')) {
        return exitError(2)
      }
      if (call.file === 'C:\\Windows\\System32\\nvidia-smi.exe' && !call.args[0]?.includes('compute_cap')) {
        return 'NVIDIA GeForce RTX 3060, 12288, 536.23\r\n'
      }
      return Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })
    const host = createWindowsHost('', {}, run)
    expect(await host.probeNvidiaGpu?.()).toEqual({
      name: 'NVIDIA GeForce RTX 3060',
      vramMB: 12288,
      driverVersion: '536.23',
      computeCap: null
    })
    expect(calls).toHaveLength(2)
    expect(calls[1]?.args).toEqual(['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'])
  })

  it('passes the host injected env to fileVersion (Ember #2 L4) and expands REG_EXPAND_SZ values (L9)', async () => {
    const customEnv = { CUSTOM_MARKER: 'only-from-host', ProgramFiles: 'D:\\Apps' }
    const { run, calls } = fakeRunner((call) => {
      if (call.file === 'reg') {
        return [
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Maxis\\The Sims 4',
          '    Install Dir    REG_EXPAND_SZ    %ProgramFiles%\\EA Games\\The Sims 4\\'
        ].join('\r\n')
      }
      return '1.129.39.1030\r\n'
    })
    const host = createWindowsHost('', customEnv, run)

    expect(await host.readRegistry('HKLM\\SOFTWARE\\WOW6432Node\\Maxis\\The Sims 4', 'Install Dir')).toBe(
      'D:\\Apps\\EA Games\\The Sims 4\\'
    )

    await host.fileVersion('D:\\Apps\\TS4_x64.exe')
    const psCall = calls.find((c) => c.file === 'powershell.exe')!
    expect(psCall.env?.['CUSTOM_MARKER']).toBe('only-from-host')
    expect(psCall.env?.['PATH']).toBeUndefined()
  })
})
