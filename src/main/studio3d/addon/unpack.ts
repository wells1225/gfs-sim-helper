// Puts a verified download into <dataDir>\addons\studio3d\tools\ through the gate (plan section 2.1). A zip is read
// from its central directory and judged whole by verify.ts before the first byte is unpacked; then each entry is
// streamed through fflate (zip.ts). A small file is written in one go; a large one goes through a flat
// downloads\<name>.part and is moved into place, so it is never held whole in memory. The tree hash of what was
// unpacked must match the manifest. A plain file ('none') is moved from its part into its folder.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { openForRead } from '../../fs-read.ts'
import type { Gate, WriteOp } from '../../ports.ts'
import { buildPythonPthContent, PYTHON_EMBED_PIN, validatePythonPthContent } from '../local/python-runtime.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'
import { componentPartPrefix, type AddonPaths } from './state.ts'
import { checkArchiveListing, checkPinned, checkTree, type InstalledFileRecord } from './verify.ts'
import { readZipListing, unpackEntry, ZipProblem } from './zip.ts'

export interface UnpackDeps {
  gate: Gate
  paths: AddonPaths
  signal: AbortSignal
  onFile(done: number, total: number): void
}

export type UnpackResult =
  | { status: 'done'; records: InstalledFileRecord[] }
  | { status: 'refused'; why: 'check-failed' | 'gate' | 'cancelled'; detail: string }

const SMALL_FILE = 4 * 1024 * 1024 // written whole in one op
const BATCH_BYTES = 16 * 1024 * 1024 // small files sent to the gate together
const BATCH_OPS = 256
const APPEND_BYTES = 4 * 1024 * 1024

class Refusal extends Error {
  readonly why: 'check-failed' | 'gate' | 'cancelled'
  constructor(why: 'check-failed' | 'gate' | 'cancelled', detail: string) {
    super(detail)
    this.why = why
  }
}

async function run(gate: Gate, ops: WriteOp[]): Promise<void> {
  if (ops.length === 0) return
  const result = await gate.run({ reason: 'addon', folderPath: null, ops })
  if (result.status !== 'done') {
    throw new Refusal('gate', result.status === 'refused' ? `the gate refused: ${result.refusal.reason}` : result.detail)
  }
}

function under(root: string, relPath: string): string {
  return join(root, ...relPath.split('/'))
}

/** Unpacks one pinned zip into tools\<unpackTo>\, which must not be there yet (the caller clears it). */
export async function unpackZip(
  deps: UnpackDeps,
  component: AddonManifestComponent,
  file: AddonManifestFile,
  zipPath: string
): Promise<UnpackResult> {
  const root = join(deps.paths.toolsDir, ...file.unpackTo.split('/'))
  let unpackPart: string | null = null // a large file on its way, taken away if the unpack stops
  let reader
  try {
    reader = await openForRead(zipPath)
  } catch {
    return { status: 'refused', why: 'check-failed', detail: 'the downloaded zip could not be opened' }
  }
  try {
    const entries = await readZipListing(reader)
    const plan = checkArchiveListing(file, entries)
    if (!plan.ok) return { status: 'refused', why: 'check-failed', detail: plan.detail }

    await run(deps.gate, [{ op: 'mkdir', path: root }, ...plan.dirs.map((dir: string): WriteOp => ({ op: 'mkdir', path: under(root, dir) }))])

    const tree: { path: string; bytes: number; sha256: string }[] = []
    let batch: WriteOp[] = []
    let batchBytes = 0
    const sendBatch = async (): Promise<void> => {
      const ops = batch
      batch = []
      batchBytes = 0
      await run(deps.gate, ops)
    }
    const stopped = (): boolean => deps.signal.aborted
    let done = 0
    deps.onFile(0, plan.files.length)
    for (const planned of plan.files) {
      if (stopped()) throw new Refusal('cancelled', 'stopped')
      const entry = entries[planned.index]!
      const target = under(root, planned.path)
      if (planned.bytes <= SMALL_FILE) {
        const chunks: Uint8Array[] = []
        const got = await unpackEntry(reader, entry, async (chunk) => {
          chunks.push(chunk)
        }, stopped)
        const data = new Uint8Array(got.bytes)
        let at = 0
        for (const chunk of chunks) {
          data.set(chunk, at)
          at += chunk.length
        }
        batch.push({ op: 'write', path: target, data, mode: 'create' })
        batchBytes += data.length
        tree.push({ path: planned.path, ...got })
        if (batchBytes >= BATCH_BYTES || batch.length >= BATCH_OPS) await sendBatch()
      } else {
        await sendBatch()
        const part = join(deps.paths.downloadsDir, `${componentPartPrefix(component)}unpack-${planned.index}.part`)
        await run(deps.gate, [{ op: 'remove', path: part }])
        unpackPart = part
        let size = 0
        let pending: Uint8Array[] = []
        let pendingBytes = 0
        const flush = async (): Promise<void> => {
          if (pendingBytes === 0) return
          const data = new Uint8Array(pendingBytes)
          let at = 0
          for (const chunk of pending) {
            data.set(chunk, at)
            at += chunk.length
          }
          pending = []
          pendingBytes = 0
          await run(deps.gate, [{ op: 'append', path: part, data, at: size }])
          size += data.length
        }
        const got = await unpackEntry(reader, entry, async (chunk) => {
          pending.push(chunk)
          pendingBytes += chunk.length
          if (pendingBytes >= APPEND_BYTES) await flush()
        }, stopped)
        await flush()
        if (size !== got.bytes) throw new Refusal('check-failed', 'an unpacked file is not the size it should be')
        await run(deps.gate, [{ op: 'move', from: part, to: target }])
        unpackPart = null
        tree.push({ path: planned.path, ...got })
      }
      done += 1
      deps.onFile(done, plan.files.length)
    }
    await sendBatch()

    const verdict = checkTree(file, tree)
    if (!verdict.ok) return { status: 'refused', why: 'check-failed', detail: verdict.detail }
    return {
      status: 'done',
      records: tree.map((item) => ({ path: `${file.unpackTo}/${item.path}`, bytes: item.bytes, sha256: item.sha256 }))
    }
  } catch (err) {
    if (err instanceof Refusal) return { status: 'refused', why: err.why, detail: err.message }
    if (err instanceof ZipProblem) {
      return deps.signal.aborted
        ? { status: 'refused', why: 'cancelled', detail: 'stopped' }
        : { status: 'refused', why: 'check-failed', detail: err.message }
    }
    return { status: 'refused', why: 'check-failed', detail: 'the zip could not be read' }
  } finally {
    await reader.close()
    if (unpackPart !== null) await deps.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'remove', path: unpackPart }] }).catch(() => undefined)
  }
}

/** Moves a verified plain file from its part to tools\<unpackTo>\<name>. */
export async function placeFile(
  deps: Pick<UnpackDeps, 'gate' | 'paths'>,
  file: AddonManifestFile,
  part: string
): Promise<UnpackResult> {
  const pinned = checkPinned(file)
  if (!pinned.ok || file.bytes === null || file.sha256 === null) {
    return { status: 'refused', why: 'check-failed', detail: 'the file is not pinned' }
  }
  const folder = join(deps.paths.toolsDir, ...file.unpackTo.split('/'))
  try {
    await run(deps.gate, [
      { op: 'mkdir', path: folder },
      { op: 'move', from: part, to: join(folder, file.name) }
    ])
  } catch (err) {
    return { status: 'refused', why: 'gate', detail: err instanceof Error ? err.message : 'the gate failed' }
  }
  return { status: 'done', records: [{ path: `${file.unpackTo}/${file.name}`, bytes: file.bytes, sha256: file.sha256 }] }
}

/**
 * Enables `Lib\site-packages` and `import site` in the unpacked embeddable Python's `python311._pth` through the
 * gate, ensures `Lib\site-packages` exists, and updates the matching installed-file record to the finalized bytes
 * and SHA-256 so isolated `python.exe -I` discovers all unpacked wheels cleanly.
 */
export async function finalizePythonRuntime(
  deps: Pick<UnpackDeps, 'gate' | 'paths'>,
  records: readonly InstalledFileRecord[]
): Promise<UnpackResult> {
  const suffix = `/${PYTHON_EMBED_PIN.pthFilename}`
  const index = records.findIndex((record) => record.path.endsWith(suffix))
  if (index < 0) {
    return { status: 'refused', why: 'check-failed', detail: `${PYTHON_EMBED_PIN.pthFilename} was not unpacked` }
  }
  const pthRecord = records[index]!
  const pythonRelDir = pthRecord.path.slice(0, -suffix.length)
  const content = buildPythonPthContent()
  const checked = validatePythonPthContent(content)
  if (!checked.ok) {
    return { status: 'refused', why: 'check-failed', detail: checked.detail }
  }
  const data = new TextEncoder().encode(content)
  const sha256 = createHash('sha256').update(data).digest('hex')
  const pythonDir = join(deps.paths.toolsDir, ...pythonRelDir.split('/'))
  const sitePackagesDir = join(pythonDir, ...PYTHON_EMBED_PIN.sitePackagesRelPath.split('/'))
  const pthPath = join(pythonDir, PYTHON_EMBED_PIN.pthFilename)
  try {
    await run(deps.gate, [
      { op: 'mkdir', path: sitePackagesDir },
      { op: 'write', path: pthPath, data, mode: 'replace' }
    ])
  } catch (err) {
    return { status: 'refused', why: 'gate', detail: err instanceof Error ? err.message : 'the gate failed' }
  }
  const updated = [...records]
  updated[index] = { path: pthRecord.path, bytes: data.byteLength, sha256 }
  return { status: 'done', records: updated }
}
