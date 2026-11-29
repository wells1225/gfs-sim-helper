import { describe, expect, it } from 'vitest'
import type { LaunchAnswer, SandboxLauncher } from './protocol.ts'
import { probeVram } from './vram.ts'

function launcher(answer: LaunchAnswer | 'throws', seen: Array<readonly string[]> = []): SandboxLauncher {
  return {
    async start(args) {
      seen.push(args)
      if (answer === 'throws') throw new Error('spawn failed')
      return answer
    }
  }
}

describe('probeVram', () => {
  it('asks the launcher for probe-vram and reads its answer', async () => {
    const seen: Array<readonly string[]> = []
    const stdout = '{"status":"ok","adapters":[{"name":"GPU","vendorId":4318,"dedicatedBytes":100,"freeBytes":80}]}'
    expect(await probeVram(launcher({ status: 'answered', stdout }, seen))).toEqual({
      status: 'ok',
      adapters: [{ name: 'GPU', vendorId: 4318, dedicatedBytes: 100, freeBytes: 80 }]
    })
    expect(seen).toEqual([['probe-vram']])
  })

  it.each<LaunchAnswer | 'throws'>([
    { status: 'answered', stdout: '{"status":"unknown","reason":"no hardware GPU"}' },
    { status: 'broke', detail: 'exit 2' },
    { status: 'stopped' },
    'throws'
  ])('answers unknown for %j', async (answer) => {
    expect((await probeVram(launcher(answer))).status).toBe('unknown')
  })
})
