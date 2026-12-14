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

  it('reads system-wide usage fields from probe-vram while preserving VramAdapter shape', async () => {
    const stdout = JSON.stringify({
      status: 'ok',
      adapters: [
        {
          name: 'NVIDIA GeForce RTX 5070 Ti',
          vendorId: 4318,
          luid: '0x00000000_0x00013245',
          dedicatedBytes: 17094934528,
          budgetBytes: 15569256448,
          usageBytes: 16394485760,
          processUsageBytes: 0,
          freeBytes: 700448768
        }
      ]
    })
    expect(await probeVram(launcher({ status: 'answered', stdout }))).toEqual({
      status: 'ok',
      adapters: [{ name: 'NVIDIA GeForce RTX 5070 Ti', vendorId: 4318, dedicatedBytes: 17094934528, freeBytes: 700448768 }]
    })
  })

  it.each<LaunchAnswer | 'throws'>([
    { status: 'answered', stdout: '{"status":"unknown","reason":"no hardware GPU"}' },
    { status: 'answered', stdout: '{"status":"unknown","reason":"missing GPU Adapter Memory counter for 0x00000000_0x00013245"}' },
    {
      status: 'answered',
      stdout: '{"status":"ok","adapters":[{"name":"RTX","vendorId":4318,"dedicatedBytes":17094934528,"budgetBytes":15569256448,"usageBytes":16394485760,"processUsageBytes":0,"freeBytes":15569256448}]}'
    },
    { status: 'broke', detail: 'exit 2' },
    { status: 'stopped' },
    'throws'
  ])('answers unknown for %j', async (answer) => {
    expect((await probeVram(launcher(answer))).status).toBe('unknown')
  })
})
