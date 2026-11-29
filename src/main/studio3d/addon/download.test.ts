// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../../app-paths.ts'
import type { Gate, GateDeps } from '../../ports.ts'
import { runGate } from '../../safety/gate.ts'
import { downloadFile, partName, type Get, type GetInit } from './download.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'
import { addonPaths, type AddonPaths } from './state.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function world(): Promise<{ gate: Gate; paths: AddonPaths }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-download-test-')))
  roots.push(root)
  const desktopDir = join(root, 'Desktop')
  await mkdir(desktopDir, { recursive: true })
  const app = appPaths({ localAppData: join(root, 'Local'), desktopDir })
  const deps: GateDeps = {
    paths: app,
    gameState: async () => 'not-running',
    backupStatus: async () => ({ state: 'none' }),
    shareRoot: async () => null,
    modFolderRoot: () => null
  }
  return { gate: { run: (request) => runGate(deps, request) }, paths: addonPaths(app.dataDir) }
}

const URL_FIRST = 'https://github.com/example/tool/releases/download/v1/tool.bin'
const URL_ASSET = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/tool.bin'
const BYTES = randomBytes(5 * 1024 * 1024 + 123)
const SHA = createHash('sha256').update(BYTES).digest('hex')

function pinnedFile(overrides: Partial<AddonManifestFile> = {}): AddonManifestFile {
  return {
    name: 'tool.bin',
    url: URL_FIRST,
    mirrorUrl: null,
    bytes: BYTES.length,
    sha256: SHA,
    archive: 'none',
    unpackTo: 'tool',
    entries: null,
    unpackedBytes: null,
    treeSha256: null,
    pinNote: null,
    ...overrides
  }
}

function component(file: AddonManifestFile): AddonManifestComponent {
  return {
    id: 'autoremesher',
    name: 'Mesh Smoother',
    version: '1',
    license: 'MIT',
    files: [file],
    launcher: null,
    minNvidiaDriverMajor: null,
    deferredUntil: null
  }
}

function body(bytes: Uint8Array, chunk = 1024 * 1024): ReadableStream<Uint8Array> {
  let at = 0
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(at, at + chunk))
      at += chunk
    }
  })
}

interface Call {
  url: string
  init: GetInit
}

/** A site that redirects the release URL once, then serves `serve(call)` from the asset host. */
function site(serve: (call: Call, index: number) => Response): { get: Get; calls: Call[] } {
  const calls: Call[] = []
  let served = 0
  const get: Get = async (url, init) => {
    calls.push({ url, init })
    if (url === URL_FIRST) return new Response(null, { status: 302, headers: { location: URL_ASSET } })
    if (url === URL_ASSET) return serve({ url, init }, served++)
    throw new TypeError('no such host')
  }
  return { get, calls }
}

function whole(bytes: Uint8Array = BYTES, headers: Record<string, string> = {}): Response {
  return new Response(body(bytes), { status: 200, headers: { 'content-length': String(bytes.length), etag: '"v1"', ...headers } })
}

async function run(
  w: { gate: Gate; paths: AddonPaths },
  get: Get,
  file = pinnedFile(),
  extra: { signal?: AbortSignal; validators?: Record<string, string> } = {}
) {
  const validators = extra.validators ?? {}
  const seen: number[] = []
  const result = await downloadFile(
    {
      gate: w.gate,
      paths: w.paths,
      get,
      signal: extra.signal ?? new AbortController().signal,
      onBytes: (done) => seen.push(done),
      validator: (part) => validators[part],
      saveValidator: async (part, value) => {
        validators[part] = value
      }
    },
    component(file),
    0,
    file
  )
  return { result, validators, seen }
}

async function seedPart(w: { gate: Gate; paths: AddonPaths }, data: Uint8Array): Promise<string> {
  const part = join(w.paths.downloadsDir, partName(component(pinnedFile()), 0, pinnedFile()))
  const done = await w.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'append', path: part, data, at: 0 }] })
  expect(done.status).toBe('done')
  return part
}

describe('downloadFile', () => {
  it('follows an allowlisted redirect by hand, streams into the part through the gate, and proves size and SHA-256', async () => {
    const w = await world()
    const { get, calls } = site(() => whole())
    const { result, validators, seen } = await run(w, get)
    expect(result.status).toBe('done')
    if (result.status !== 'done') return
    expect(Buffer.compare(await readFile(result.part), BYTES)).toBe(0)
    expect(result.part.endsWith('.part')).toBe(true)
    expect(calls.map((call) => call.url)).toEqual([URL_FIRST, URL_ASSET])
    for (const call of calls) {
      expect(call.init.redirect).toBe('manual')
      expect(call.init.credentials).toBe('omit')
      expect(Object.keys(call.init.headers)).toEqual(['accept-encoding'])
      expect(call.init.headers['accept-encoding']).toBe('identity')
    }
    expect(Object.values(validators)).toEqual(['"v1"'])
    expect(seen.at(-1)).toBe(BYTES.length)
  })

  it('refuses a redirect to a host that is not allowlisted, and writes nothing', async () => {
    const w = await world()
    const get: Get = async () => new Response(null, { status: 302, headers: { location: 'https://evil.example.com/tool.bin' } })
    const { result } = await run(w, get)
    expect(result).toMatchObject({ status: 'refused', why: 'download-failed' })
    await expect(stat(w.paths.downloadsDir)).rejects.toThrow()
  })

  it('refuses a plain-http redirect even to an allowlisted host', async () => {
    const w = await world()
    const get: Get = async () =>
      new Response(null, { status: 301, headers: { location: 'http://release-assets.githubusercontent.com/x' } })
    expect((await run(w, get)).result).toMatchObject({ status: 'refused', why: 'download-failed' })
  })

  it('resumes a cut-off part: re-hashes it, asks for the rest with Range and If-Range, and proves the whole file', async () => {
    const w = await world()
    const cut = 3 * 1024 * 1024 + 7
    const part = await seedPart(w, BYTES.subarray(0, cut))
    const validators = { [partName(component(pinnedFile()), 0, pinnedFile())]: '"v1"' }
    const { get, calls } = site((call) => {
      expect(call.init.headers.range).toBe(`bytes=${cut}-`)
      expect(call.init.headers['if-range']).toBe('"v1"')
      return new Response(body(BYTES.subarray(cut)), {
        status: 206,
        headers: { 'content-range': `bytes ${cut}-${BYTES.length - 1}/${BYTES.length}`, 'content-length': String(BYTES.length - cut) }
      })
    })
    const { result, seen } = await run(w, get, pinnedFile(), { validators })
    expect(result).toEqual({ status: 'done', part })
    expect(Buffer.compare(await readFile(part), BYTES)).toBe(0)
    expect(calls).toHaveLength(2)
    expect(seen[0]).toBe(cut)
  })

  it('starts again from zero when the site answers a resume with the whole file', async () => {
    const w = await world()
    const part = await seedPart(w, BYTES.subarray(0, 1000))
    const { get } = site(() => whole())
    const { result } = await run(w, get)
    expect(result).toEqual({ status: 'done', part })
    expect(Buffer.compare(await readFile(part), BYTES)).toBe(0)
  })

  it('refuses a 206 for a different range than it asked for', async () => {
    const w = await world()
    await seedPart(w, BYTES.subarray(0, 1000))
    const { get } = site(
      () => new Response(body(BYTES.subarray(10)), { status: 206, headers: { 'content-range': `bytes 10-${BYTES.length - 1}/${BYTES.length}` } })
    )
    expect((await run(w, get)).result).toMatchObject({ status: 'refused', why: 'download-failed' })
  })

  it('takes a part already whole and right without asking the site', async () => {
    const w = await world()
    const part = await seedPart(w, BYTES)
    const { get, calls } = site(() => whole())
    expect((await run(w, get)).result).toEqual({ status: 'done', part })
    expect(calls).toHaveLength(0)
  })

  it('discards a part that does not match and tries once more from zero', async () => {
    const w = await world()
    const wrong = Buffer.from(BYTES)
    wrong[100] = wrong[100]! ^ 0xff
    const { get, calls } = site((_call, index) => whole(index === 0 ? wrong : BYTES))
    const { result } = await run(w, get)
    expect(result.status).toBe('done')
    expect(calls.filter((call) => call.url === URL_ASSET)).toHaveLength(2)
  })

  it('gives up after one retry from zero, and leaves no part behind', async () => {
    const w = await world()
    const wrong = Buffer.from(BYTES)
    wrong[5] = wrong[5]! ^ 0xff
    const { get, calls } = site(() => whole(wrong))
    const { result } = await run(w, get)
    expect(result).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect(calls.filter((call) => call.url === URL_ASSET)).toHaveLength(2)
    const part = join(w.paths.downloadsDir, partName(component(pinnedFile()), 0, pinnedFile()))
    await expect(stat(part)).rejects.toThrow()
  })

  it('stops a site that sends more than the file holds, discards what landed, and tries once more from zero', async () => {
    const w = await world()
    const longer = Buffer.concat([BYTES, Buffer.alloc(10)])
    const { get, calls } = site(() => new Response(body(longer), { status: 200 }))
    expect((await run(w, get)).result).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect(calls.filter((call) => call.url === URL_ASSET)).toHaveLength(2)
    const part = join(w.paths.downloadsDir, partName(component(pinnedFile()), 0, pinnedFile()))
    await expect(stat(part)).rejects.toThrow()
  })

  it('a second try after too much data can still succeed', async () => {
    const w = await world()
    const longer = Buffer.concat([BYTES, Buffer.alloc(10)])
    const { get } = site((_call, index) => (index === 0 ? new Response(body(longer), { status: 200 }) : whole()))
    expect((await run(w, get)).result.status).toBe('done')
  })

  it('asks the site nothing when already stopped', async () => {
    const w = await world()
    const controller = new AbortController()
    controller.abort()
    const { get, calls } = site(() => whole())
    expect((await run(w, get, pinnedFile(), { signal: controller.signal })).result).toMatchObject({ status: 'refused', why: 'cancelled' })
    expect(calls).toHaveLength(0)
  })

  it('gives up after too many redirects', async () => {
    const w = await world()
    const get: Get = async () => new Response(null, { status: 302, headers: { location: URL_FIRST } })
    expect((await run(w, get)).result).toMatchObject({ status: 'refused', why: 'download-failed' })
  })

  it('refuses a file whose SHA-256 is not pinned without asking the site', async () => {
    const w = await world()
    const { get, calls } = site(() => whole())
    const { result } = await run(w, get, pinnedFile({ sha256: null }))
    expect(result).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect(calls).toHaveLength(0)
  })

  it('refuses a first URL that is not the pinned one', async () => {
    const w = await world()
    const { get, calls } = site(() => whole())
    const file = pinnedFile({ url: 'https://evil.example.com/tool.bin' })
    expect((await run(w, get, file)).result).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect(calls).toHaveLength(0)
  })

  it('answers offline when the site cannot be reached, and download-failed on an error status', async () => {
    const w = await world()
    const offline: Get = async () => {
      throw new TypeError('getaddrinfo ENOTFOUND')
    }
    expect((await run(w, offline)).result).toMatchObject({ status: 'refused', why: 'offline' })
    const { get } = site(() => new Response('nope', { status: 404 }))
    expect((await run(w, get)).result).toMatchObject({ status: 'refused', why: 'download-failed' })
  })

  it('answers cancelled when stopped part-way and keeps what landed for a resume', async () => {
    const w = await world()
    const controller = new AbortController()
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 2) {
          controller.abort()
          c.error(new DOMException('aborted', 'AbortError'))
          return
        }
        c.enqueue(BYTES.subarray(sent * 4 * 1024 * 1024, (sent + 1) * 4 * 1024 * 1024))
        sent += 1
      }
    })
    const { get } = site(() => new Response(stream, { status: 200 }))
    const { result } = await run(w, get, pinnedFile(), { signal: controller.signal })
    expect(result).toMatchObject({ status: 'refused', why: 'cancelled' })
  })
})
