// Downloads one pinned add-on file into <dataDir>\addons\studio3d\downloads\<name>.part (plan section 2.1).
// HTTPS only, to allowlisted hosts, redirects followed by hand and judged by verify.ts, no credentials. The bytes go
// to the disk through the gate's append op, a few MB at a time, so a multi-GB model is never held in memory. A part
// left by an earlier try is re-hashed and resumed with Range and If-Range. Size and SHA-256 must match the manifest,
// or the part is discarded and the file is tried once more from zero.
import { createHash, type Hash } from 'node:crypto'
import { join } from 'node:path'
import { openForRead } from '../../fs-read.ts'
import type { Gate } from '../../ports.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'
import type { AddonPaths } from './state.ts'
import { checkDownloadedFile, checkFirstUrl, checkPartSize, checkPinned, checkRedirect } from './verify.ts'

export interface GetInit {
  method: 'GET'
  redirect: 'manual'
  credentials: 'omit'
  headers: Record<string, string>
  signal: AbortSignal
}

/** The network seam: the only call out of this file. Tests hand in their own. */
export type Get = (url: string, init: GetInit) => Promise<Response>

export const defaultGet: Get = (url, init) => fetch(url, init)

export interface DownloadDeps {
  gate: Gate
  paths: AddonPaths
  get: Get
  signal: AbortSignal
  onBytes(done: number): void // bytes of this file on the disk so far
  validator(part: string): string | undefined
  saveValidator(part: string, value: string): Promise<void>
}

export type DownloadResult =
  | { status: 'done'; part: string }
  | { status: 'refused'; why: 'offline' | 'download-failed' | 'check-failed' | 'gate' | 'cancelled'; detail: string }

const MAX_HOPS = 5
const APPEND_BYTES = 4 * 1024 * 1024
const READ_BYTES = 1024 * 1024
const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** The part's name: the component, the file's place in it, and the start of its pinned hash. */
export function partName(component: AddonManifestComponent, index: number, file: AddonManifestFile): string {
  return `${component.id}--${index}-${(file.sha256 ?? 'unpinned').slice(0, 12)}.part`
}

type RefusalWhy = Exclude<DownloadResult, { status: 'done' }>['why']

class Refusal extends Error {
  readonly why: RefusalWhy
  constructor(why: RefusalWhy, detail: string) {
    super(detail)
    this.why = why
  }
}

/** The site sent bytes that cannot be the file: the part is discarded and the file tried once more from zero. */
class Mismatch extends Refusal {
  constructor(detail: string) {
    super('check-failed', detail)
  }
}

async function append(deps: DownloadDeps, part: string, data: Uint8Array, at: number): Promise<void> {
  const result = await deps.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'append', path: part, data, at }] })
  if (result.status !== 'done') {
    throw new Refusal('gate', result.status === 'refused' ? `the gate refused: ${result.refusal.reason}` : result.detail)
  }
}

async function discard(deps: DownloadDeps, part: string): Promise<void> {
  const result = await deps.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'remove', path: part }] })
  if (result.status !== 'done') throw new Refusal('gate', 'the part could not be removed')
}

/** How long the part is and the hash of what it holds; 0 and an empty hash when it is not there. */
async function measure(part: string, signal: AbortSignal): Promise<{ size: number; hash: Hash }> {
  const hash = createHash('sha256')
  let reader
  try {
    reader = await openForRead(part)
  } catch {
    return { size: 0, hash }
  }
  try {
    if (reader.identity?.isFile === false) throw new Refusal('gate', 'the part is not a plain file')
    const buffer = new Uint8Array(READ_BYTES)
    for (let at = 0; at < reader.size; ) {
      if (signal.aborted) throw new Refusal('cancelled', 'stopped')
      const got = await reader.read(buffer, at, Math.min(READ_BYTES, reader.size - at))
      if (got === 0) break
      hash.update(buffer.subarray(0, got))
      at += got
    }
    return { size: reader.size, hash }
  } finally {
    await reader.close()
  }
}

/** Asks for the file, following redirects by hand. Every hop is judged by verify.ts before it is asked. */
async function ask(deps: DownloadDeps, file: AddonManifestFile, headers: Record<string, string>): Promise<Response> {
  const first = file.url
  const verdict = checkFirstUrl(file, first)
  if (!verdict.ok) throw new Refusal('check-failed', verdict.detail)
  let url = first
  for (let hop = 0; ; hop += 1) {
    let response: Response
    try {
      response = await deps.get(url, { method: 'GET', redirect: 'manual', credentials: 'omit', headers, signal: deps.signal })
    } catch {
      if (deps.signal.aborted) throw new Refusal('cancelled', 'stopped')
      throw new Refusal('offline', 'the download site could not be reached')
    }
    if (!REDIRECTS.has(response.status)) return response
    await response.body?.cancel().catch(() => undefined)
    if (hop + 1 >= MAX_HOPS) throw new Refusal('download-failed', 'too many redirects')
    const next = checkRedirect(url, response.headers.get('location'))
    if (!next.ok) throw new Refusal('download-failed', next.detail)
    url = next.url
  }
}

/** A validator safe to send in If-Range: a strong ETag, or else Last-Modified. */
function validatorOf(response: Response): string | null {
  const etag = response.headers.get('etag')
  if (etag !== null && etag.startsWith('"')) return etag
  return response.headers.get('last-modified')
}

/** One try: resume what is on the disk (or start at zero), and stream the rest into the part. */
async function tryOnce(deps: DownloadDeps, file: AddonManifestFile, part: string, name: string): Promise<{ size: number; hash: Hash }> {
  const bytes = file.bytes as number
  if (deps.signal.aborted) throw new Refusal('cancelled', 'stopped')
  let { size, hash } = await measure(part, deps.signal)
  if (!checkPartSize(file, size).ok) {
    await discard(deps, part)
    size = 0
    hash = createHash('sha256')
  }
  deps.onBytes(size)
  if (size === bytes) return { size, hash }

  const headers: Record<string, string> = { 'accept-encoding': 'identity' }
  const validator = deps.validator(name)
  if (size > 0) {
    headers.range = `bytes=${size}-`
    if (validator !== undefined) headers['if-range'] = validator
  }
  const response = await ask(deps, file, headers)
  try {
    if (size > 0 && response.status === 206) {
      const expected = `bytes ${size}-${bytes - 1}/${bytes}`
      if (response.headers.get('content-range') !== expected) {
        throw new Refusal('download-failed', 'the site answered a different part of the file')
      }
    } else if (response.status === 200) {
      if (size > 0) {
        // The site sent the whole file: start again from zero.
        await discard(deps, part)
        size = 0
        hash = createHash('sha256')
        deps.onBytes(0)
      }
    } else {
      throw new Refusal('download-failed', `the site answered ${response.status}`)
    }
    const length = response.headers.get('content-length')
    if (length !== null && Number(length) !== bytes - size) {
      throw new Refusal('download-failed', 'the site gave a different size')
    }
    if (size === 0) {
      const fresh = validatorOf(response)
      if (fresh !== null) await deps.saveValidator(name, fresh)
    }
    if (response.body === null) throw new Refusal('download-failed', 'the site sent nothing')
  } catch (err) {
    // Nothing is read from an answer that is not used: let the connection go.
    await response.body?.cancel().catch(() => undefined)
    throw err
  }

  const reader = response.body.getReader()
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
    await append(deps, part, data, size)
    hash.update(data)
    size += data.length
    deps.onBytes(size)
  }
  try {
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>
      try {
        next = await reader.read()
      } catch {
        if (deps.signal.aborted) throw new Refusal('cancelled', 'stopped')
        throw new Refusal('download-failed', 'the download stopped part-way')
      }
      if (next.done) break
      pending.push(next.value)
      pendingBytes += next.value.length
      if (!checkPartSize(file, size + pendingBytes).ok) throw new Mismatch('the site sent more than the file holds')
      if (pendingBytes >= APPEND_BYTES) await flush()
    }
    await flush()
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    // What did land stays for a resume; after a mismatch the caller discards it.
    throw err
  }
  if (deps.signal.aborted) throw new Refusal('cancelled', 'stopped')
  return { size, hash }
}

/** Downloads one file of a component into its part and proves it against the manifest. */
export async function downloadFile(
  deps: DownloadDeps,
  component: AddonManifestComponent,
  index: number,
  file: AddonManifestFile
): Promise<DownloadResult> {
  const pinned = checkPinned(file)
  if (!pinned.ok) return { status: 'refused', why: 'check-failed', detail: pinned.detail }
  const name = partName(component, index, file)
  const part = join(deps.paths.downloadsDir, name)
  try {
    for (let attempt = 0; ; attempt += 1) {
      let detail: string
      try {
        const { size, hash } = await tryOnce(deps, file, part, name)
        const verdict = checkDownloadedFile(file, { bytes: size, sha256: hash.digest('hex') })
        if (verdict.ok) return { status: 'done', part }
        detail = verdict.detail
      } catch (err) {
        if (!(err instanceof Mismatch)) throw err
        detail = err.message
      }
      await discard(deps, part)
      if (attempt >= 1) return { status: 'refused', why: 'check-failed', detail }
    }
  } catch (err) {
    if (err instanceof Refusal) return { status: 'refused', why: err.why, detail: err.message }
    return { status: 'refused', why: 'download-failed', detail: 'an unexpected error' }
  }
}
