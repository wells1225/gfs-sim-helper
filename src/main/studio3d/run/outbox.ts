// One job's inputs, written through the gate into <addonDir>\outbox\<jobId>\ (v0.6.0-3d-creator.md, Folders). The
// sandbox reads this folder and writes nothing here. An 'addon' copy needs both ends in the add-on folder, so the
// caller hands the bytes in and this file writes them (ownership.md, "Files the gate lint names").
import { join } from 'node:path'
import type { Gate, GateResult } from '../../ports.ts'

export interface OutboxFile {
  name: string // one plain file name: no folders
  data: string | Uint8Array
}

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/

export function outboxFolder(outboxDir: string, jobId: string): string {
  if (!JOB_ID.test(jobId)) throw new Error(`bad job id: ${jobId}`)
  return join(outboxDir, jobId)
}

/** Writes every input of one job in one gate request; the folder must not hold them already. */
export async function writeOutbox(gate: Gate, outboxDir: string, jobId: string, files: readonly OutboxFile[]): Promise<GateResult> {
  const folder = outboxFolder(outboxDir, jobId)
  const seen = new Set<string>()
  for (const file of files) {
    const folded = file.name.toLowerCase()
    if (!PLAIN_NAME.test(file.name) || DEVICE_NAME.test(file.name) || file.name.endsWith('.') || seen.has(folded)) throw new Error(`bad outbox name: ${file.name}`)
    seen.add(folded)
  }
  return await gate.run({
    reason: 'addon',
    folderPath: null,
    ops: [
      { op: 'mkdir', path: folder },
      ...files.map((file) => ({ op: 'write' as const, path: join(folder, file.name), data: file.data, mode: 'create' as const }))
    ]
  })
}

/** Removes one job's outbox folder after the job ends. */
export async function clearOutbox(gate: Gate, outboxDir: string, jobId: string): Promise<GateResult> {
  return await gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'remove', path: outboxFolder(outboxDir, jobId) }] })
}
