import { describe, expect, it } from 'vitest'
import type { Gate, WriteRequest } from '../../ports.ts'
import { clearOutbox, outboxFolder, writeOutbox } from './outbox.ts'
import { join } from 'node:path'

function recordingGate(): Gate & { requests: WriteRequest[] } {
  const requests: WriteRequest[] = []
  return {
    requests,
    async run(request) {
      requests.push(request)
      return { status: 'done' }
    }
  }
}

const outboxDir = join('data', 'addons', 'studio3d', 'outbox')

describe('outbox', () => {
  it('writes every input in one addon request, creating never replacing', async () => {
    const gate = recordingGate()
    await writeOutbox(gate, outboxDir, 'job-1', [
      { name: 'harness.py', data: 'print(1)' },
      { name: 'input.png', data: new Uint8Array([1, 2]) }
    ])
    expect(gate.requests).toEqual([
      {
        reason: 'addon',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: join(outboxDir, 'job-1') },
          { op: 'write', path: join(outboxDir, 'job-1', 'harness.py'), data: 'print(1)', mode: 'create' },
          { op: 'write', path: join(outboxDir, 'job-1', 'input.png'), data: new Uint8Array([1, 2]), mode: 'create' }
        ]
      }
    ])
  })

  it.each(['..', '../x', 'a/b', 'a\\b', 'con.', '', 'x:y', '.hidden', 'con', 'NUL.txt', 'com1.py'])('refuses the name %j before asking the gate', async (name) => {
    const gate = recordingGate()
    await expect(writeOutbox(gate, outboxDir, 'job-1', [{ name, data: '' }])).rejects.toThrow()
    expect(gate.requests).toEqual([])
  })

  it('refuses two names that differ only in case', async () => {
    const gate = recordingGate()
    await expect(writeOutbox(gate, outboxDir, 'job-1', [{ name: 'a.py', data: '' }, { name: 'A.py', data: '' }])).rejects.toThrow()
  })

  it('refuses a job id that is not one plain name', () => {
    expect(() => outboxFolder(outboxDir, '../x')).toThrow()
  })

  it('clears the folder with one remove', async () => {
    const gate = recordingGate()
    await clearOutbox(gate, outboxDir, 'job-1')
    expect(gate.requests).toEqual([{ reason: 'addon', folderPath: null, ops: [{ op: 'remove', path: join(outboxDir, 'job-1') }] }])
  })
})
