// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../../app-paths.ts'
import type { Gate, GateDeps } from '../../ports.ts'
import { runGate } from '../../safety/gate.ts'
import { validatePythonPthContent, validatePythonRuntimeLayout } from '../local/python-runtime.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'
import { addonPaths, type AddonPaths } from './state.ts'
import { finalizePythonRuntime, placeFile, unpackZip } from './unpack.ts'
import { treeSha256 } from './verify.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function world(): Promise<{ gate: Gate; paths: AddonPaths; root: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-unpack-test-')))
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
  return { gate: { run: (request) => runGate(deps, request) }, paths: addonPaths(app.dataDir), root }
}

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** A zip of `files` and the manifest entry that pins it exactly. */
function pinnedZip(files: Record<string, Uint8Array>): { zip: Uint8Array; file: AddonManifestFile } {
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, [data, { level: 6 }]])))
  const tree = Object.entries(files).map(([path, data]) => ({ path, bytes: data.length, sha256: sha(data) }))
  return {
    zip,
    file: {
      name: 'tool.zip',
      url: 'https://github.com/example/tool/releases/download/v1/tool.zip',
      mirrorUrl: null,
      bytes: zip.length,
      sha256: sha(zip),
      archive: 'zip',
      unpackTo: 'tool',
      entries: Object.keys(files).length,
      unpackedBytes: tree.reduce((sum, item) => sum + item.bytes, 0),
      treeSha256: treeSha256(tree),
      pinNote: null
    }
  }
}

const COMPONENT: AddonManifestComponent = {
  id: 'autoremesher',
  name: 'Mesh Smoother',
  version: '1',
  license: 'MIT',
  files: [],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const SMALL = new TextEncoder().encode('hello from a small file\n')
const LARGE = randomBytes(5 * 1024 * 1024 + 17) // over the 4 MB line, so it goes through a part and a move
const FILES = { 'README.txt': SMALL, 'bin/tool.exe': LARGE, 'bin/data/table.bin': randomBytes(3000) }

async function put(w: { root: string }, zip: Uint8Array): Promise<string> {
  const path = join(w.root, 'download.zip')
  await writeFile(path, zip)
  return path
}

async function unpack(w: { gate: Gate; paths: AddonPaths }, file: AddonManifestFile, zipPath: string, signal = new AbortController().signal) {
  const seen: [number, number][] = []
  const result = await unpackZip({ gate: w.gate, paths: w.paths, signal, onFile: (done, total) => seen.push([done, total]) }, COMPONENT, file, zipPath)
  return { result, seen }
}

describe('unpackZip', () => {
  it('unpacks small and large files through the gate, matches the tree hash, and leaves no unpack part', async () => {
    const w = await world()
    const { zip, file } = pinnedZip(FILES)
    const { result, seen } = await unpack(w, file, await put(w, zip))
    expect(result.status).toBe('done')
    if (result.status !== 'done') return
    const root = join(w.paths.toolsDir, 'tool')
    expect(await readFile(join(root, 'README.txt'))).toEqual(Buffer.from(SMALL))
    expect(Buffer.compare(await readFile(join(root, 'bin', 'tool.exe')), LARGE)).toBe(0)
    expect(result.records.map((record) => record.path).sort()).toEqual(['tool/README.txt', 'tool/bin/data/table.bin', 'tool/bin/tool.exe'])
    expect(result.records.find((record) => record.path === 'tool/bin/tool.exe')).toEqual({
      path: 'tool/bin/tool.exe',
      bytes: LARGE.length,
      sha256: sha(LARGE)
    })
    expect(seen[0]).toEqual([0, 3])
    expect(seen.at(-1)).toEqual([3, 3])
    expect((await readdir(w.paths.downloadsDir).catch(() => [])).filter((name) => name.includes('unpack'))).toEqual([])
  })

  it('refuses a zip whose entry count is not the pinned count before writing anything', async () => {
    const w = await world()
    const { zip, file } = pinnedZip(FILES)
    const { result } = await unpack(w, { ...file, entries: 4 }, await put(w, zip))
    expect(result).toMatchObject({ status: 'refused', why: 'check-failed' })
    await expect(stat(w.paths.toolsDir)).rejects.toThrow()
  })

  it('refuses an entry that climbs out of its folder before writing anything', async () => {
    const w = await world()
    const { zip, file } = pinnedZip({ '../escape.txt': SMALL, 'ok.txt': SMALL })
    const { result } = await unpack(w, file, await put(w, zip))
    expect(result).toMatchObject({ status: 'refused', why: 'check-failed' })
    await expect(stat(w.paths.toolsDir)).rejects.toThrow()
  })

  it('refuses when what was unpacked is not the pinned tree', async () => {
    const w = await world()
    const { zip, file } = pinnedZip(FILES)
    const other = treeSha256([{ path: 'README.txt', bytes: 1, sha256: sha(SMALL) }])
    expect((await unpack(w, { ...file, treeSha256: other }, await put(w, zip))).result).toMatchObject({
      status: 'refused',
      why: 'check-failed'
    })
  })

  it('refuses a zip whose data was damaged (CRC-32 or inflate fails)', async () => {
    const w = await world()
    const { zip, file } = pinnedZip({ 'only.bin': randomBytes(200_000) })
    const damaged = Buffer.from(zip)
    damaged[1000] = damaged[1000]! ^ 0xff // inside the compressed data, well clear of the headers
    expect((await unpack(w, file, await put(w, damaged))).result).toMatchObject({ status: 'refused', why: 'check-failed' })
  })

  it('a large file that fails part-way leaves no unpack part behind', async () => {
    const w = await world()
    const big = randomBytes(6 * 1024 * 1024)
    const { zip, file } = pinnedZip({ 'big.bin': big })
    const damaged = Buffer.from(zip)
    damaged[5 * 1024 * 1024] = damaged[5 * 1024 * 1024]! ^ 0xff
    expect((await unpack(w, file, await put(w, damaged))).result).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect((await readdir(w.paths.downloadsDir).catch(() => [])).filter((name) => name.includes('unpack'))).toEqual([])
  })

  it('answers cancelled when stopped', async () => {
    const w = await world()
    const { zip, file } = pinnedZip(FILES)
    const controller = new AbortController()
    controller.abort()
    expect((await unpack(w, file, await put(w, zip), controller.signal)).result).toMatchObject({ status: 'refused', why: 'cancelled' })
  })

  it('refuses a zip that is not pinned', async () => {
    const w = await world()
    const { zip, file } = pinnedZip(FILES)
    expect((await unpack(w, { ...file, treeSha256: null }, await put(w, zip))).result).toMatchObject({
      status: 'refused',
      why: 'check-failed'
    })
  })
})

describe('placeFile', () => {
  it('moves a plain file from its part into its folder and records it', async () => {
    const w = await world()
    const data = randomBytes(1234)
    const part = join(w.paths.downloadsDir, 'trellis2-q4--0-abc.part')
    const seeded = await w.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'append', path: part, data, at: 0 }] })
    expect(seeded.status).toBe('done')
    const file: AddonManifestFile = {
      name: 'weights.gguf',
      url: 'https://huggingface.co/example/resolve/abc/weights.gguf',
      mirrorUrl: null,
      bytes: data.length,
      sha256: sha(data),
      archive: 'none',
      unpackTo: 'trellis2',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    }
    const result = await placeFile(w, file, part)
    expect(result).toEqual({ status: 'done', records: [{ path: 'trellis2/weights.gguf', bytes: data.length, sha256: sha(data) }] })
    expect(Buffer.compare(await readFile(join(w.paths.toolsDir, 'trellis2', 'weights.gguf')), data)).toBe(0)
    await expect(stat(part)).rejects.toThrow()
  })

  it('refuses a file whose pin is malformed', async () => {
    const w = await world()
    const file = {
      name: 'weights.gguf',
      url: 'https://huggingface.co/example/resolve/abc/weights.gguf',
      mirrorUrl: null,
      bytes: 10,
      sha256: 'not-a-hash',
      archive: 'none' as const,
      unpackTo: 'trellis2',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    }
    expect(await placeFile(w, file, join(w.paths.downloadsDir, 'x.part'))).toMatchObject({ status: 'refused', why: 'check-failed' })
  })
})

describe('finalizePythonRuntime and nested unpackTo', () => {
  it('unpacks Python into a nested folder, rewrites python311._pth through the gate, and updates its record', async () => {
    const w = await world()
    const pyFiles = {
      'python.exe': new TextEncoder().encode('exe'),
      'python311.dll': new TextEncoder().encode('dll'),
      'python311.zip': new TextEncoder().encode('zip'),
      'python311._pth': new TextEncoder().encode('python311.zip\r\n.\r\n#import site\r\n')
    }
    const { zip, file } = pinnedZip(pyFiles)
    const nested = { ...file, unpackTo: 'triposr/python' }
    const { result } = await unpack(w, nested, await put(w, zip))
    expect(result.status).toBe('done')
    if (result.status !== 'done') return

    const finalized = await finalizePythonRuntime(w, result.records)
    expect(finalized.status).toBe('done')
    if (finalized.status !== 'done') return

    const pyDir = join(w.paths.toolsDir, 'triposr', 'python')
    expect(await validatePythonRuntimeLayout(pyDir)).toEqual({ ok: true })
    const pthDisk = await readFile(join(pyDir, 'python311._pth'))
    expect(validatePythonPthContent(pthDisk.toString('utf8')).ok).toBe(true)
    const pthRecord = finalized.records.find((r) => r.path === 'triposr/python/python311._pth')
    expect(pthRecord).toEqual({
      path: 'triposr/python/python311._pth',
      bytes: pthDisk.byteLength,
      sha256: sha(pthDisk)
    })
  })

  it('refuses finalizePythonRuntime when python311._pth was not unpacked', async () => {
    const w = await world()
    expect(await finalizePythonRuntime(w, [{ path: 'triposr/python/python.exe', bytes: 3, sha256: sha(SMALL) }])).toMatchObject({
      status: 'refused',
      why: 'check-failed'
    })
  })
})
