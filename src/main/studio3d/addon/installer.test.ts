// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import type { Progress, Studio3dTier } from '../../../shared/model.ts'
import { appPaths } from '../../app-paths.ts'
import type { AppContext, Gate, GateDeps } from '../../ports.ts'
import { runGate } from '../../safety/gate.ts'
import type { Get } from './download.ts'
import type { PcAddonOutcome } from '../pc-check.ts'
import { studio3dAddonHandlers } from './handlers.ts'
import { createAddonInstaller, MESSAGES, type InstallerDeps } from './installer.ts'
import { SMOKE_FAILED_DETAIL, type SmokeTestReport } from './smoke-test.ts'
import { ADDON_MANIFEST, type AddonManifest, type AddonManifestComponent, type AddonManifestFile } from './manifest.ts'
import { addonPaths, MARKER_NAME, type AddonPaths } from './state.ts'
import { treeSha256 } from './verify.ts'
import { buildPythonPthContent, validatePythonRuntimeLayout } from '../local/python-runtime.ts'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

interface World {
  gate: Gate
  paths: AddonPaths
  stateDir: string
  dataDir: string
}

async function world(tier: Studio3dTier | null = 'tight-local'): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-installer-test-')))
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
  await mkdir(app.stateDir, { recursive: true })
  if (tier !== null) {
    await writeFile(join(app.stateDir, 'pc-check.json'), JSON.stringify({ format: 1, result: { tier } }))
  }
  return { gate: { run: (request) => runGate(deps, request) }, paths: addonPaths(app.dataDir), stateDir: app.stateDir, dataDir: app.dataDir }
}

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

// A small fake manifest: a zip tool, a plain-file tool, an unpinned tool, and a tool that needs a newer driver.
const ZIP_FILES = { 'blender.exe': randomBytes(4000), 'scripts/start.py': new TextEncoder().encode('print(1)\n') }
const ZIP = zipSync(Object.fromEntries(Object.entries(ZIP_FILES).map(([name, data]) => [name, [data, { level: 6 }]])))
const PLAIN = randomBytes(6000)
const DRIVER_TOOL = randomBytes(2000)

const URLS = {
  zip: 'https://download.blender.org/release/fake/blender.zip',
  plain: 'https://github.com/example/remesher/releases/download/v1/remesher.exe',
  driver: 'https://github.com/example/trellis/releases/download/v1/trellis-cli.exe'
}
// A weights-style tool: several plain files, like the 3D Model Builder's ten model files.
const WEIGHTS = [randomBytes(3000), randomBytes(3100), randomBytes(3200)]
const WEIGHT_URLS = WEIGHTS.map((_data, index) => `https://huggingface.co/example/resolve/abc/part-${index}.gguf`)
const BODIES: Record<string, Uint8Array> = {
  [URLS.zip]: ZIP,
  [URLS.plain]: PLAIN,
  [URLS.driver]: DRIVER_TOOL,
  ...Object.fromEntries(WEIGHT_URLS.map((url, index) => [url, WEIGHTS[index]!]))
}

function plainFile(url: string, name: string, data: Uint8Array, unpackTo: string): AddonManifestFile {
  return {
    name,
    url,
    mirrorUrl: null,
    bytes: data.length,
    sha256: sha(data),
    archive: 'none',
    unpackTo,
    entries: null,
    unpackedBytes: null,
    treeSha256: null,
    pinNote: null
  }
}

function component(id: AddonManifestComponent['id'], name: string, files: AddonManifestFile[], extra: Partial<AddonManifestComponent> = {}): AddonManifestComponent {
  return { id, name, version: '1.0', license: 'MIT', files, launcher: null, minNvidiaDriverMajor: null, deferredUntil: null, ...extra }
}

function manifest(versions: { blender?: string; treeSha256?: string } = {}): AddonManifest {
  const tree = Object.entries(ZIP_FILES).map(([path, data]) => ({ path, bytes: data.length, sha256: sha(data) }))
  const blender = component(
    'blender',
    'Portable Blender',
    [
      {
        name: 'blender.zip',
        url: URLS.zip,
        mirrorUrl: null,
        bytes: ZIP.length,
        sha256: sha(ZIP),
        archive: 'zip',
        unpackTo: 'blender',
        entries: tree.length,
        unpackedBytes: tree.reduce((sum, item) => sum + item.bytes, 0),
        treeSha256: versions.treeSha256 ?? treeSha256(tree),
        pinNote: null
      }
    ],
    { version: versions.blender ?? '1.0' }
  )
  const skills = component('blender-skills', 'Blender building tips', [
    { ...plainFile('https://github.com/example/skills/archive/main.zip', 'skills.zip', PLAIN, 'blender-skills'), bytes: null, sha256: null }
  ])
  const remesher = component('autoremesher', 'Mesh Smoother', [plainFile(URLS.plain, 'remesher.exe', PLAIN, 'autoremesher')])
  const trellis = component('trellis-cpp', '3D Model Builder', [plainFile(URLS.driver, 'trellis-cli.exe', DRIVER_TOOL, 'trellis-cpp')], {
    minNvidiaDriverMajor: 580
  })
  const weights = component(
    'trellis2-q4',
    'What the 3D Model Builder has learned',
    WEIGHTS.map((data, index) => plainFile(WEIGHT_URLS[index]!, `part-${index}.gguf`, data, 'trellis2-q4'))
  )
  return {
    format: 1,
    components: [blender, skills, remesher, trellis, weights],
    items: ADDON_MANIFEST.items,
    tiers: {
      'high-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp'],
      'mid-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q4'],
      'tight-local': ['blender', 'blender-skills', 'autoremesher'],
      'procedural-only': ['blender', 'blender-skills']
    }
  }
}

/** The download site: serves each pinned URL whole, or what `override` says for it. */
function site(override: (url: string, init: Parameters<Get>[1]) => Promise<Response> | null = () => null): { get: Get; asked: string[] } {
  const asked: string[] = []
  const get: Get = async (url, init) => {
    asked.push(url)
    const special = override(url, init)
    if (special !== null) return special
    const data = BODIES[url]
    if (data === undefined) return new Response('missing', { status: 404 })
    return new Response(data, { status: 200, headers: { 'content-length': String(data.length), etag: '"v1"' } })
  }
  return { get, asked }
}

function installer(w: World, extra: Partial<InstallerDeps> = {}) {
  const events: Progress[] = []
  const deps: InstallerDeps = {
    gate: w.gate,
    paths: w.paths,
    stateDir: w.stateDir,
    now: () => new Date('2026-11-28T12:00:00Z'),
    emit: (progress) => events.push(progress),
    get: site().get,
    freeDiskBytes: async () => 100e9,
    manifest: manifest(),
    ...extra
  }
  return { installer: createAddonInstaller(deps), events }
}

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

const installed = async (w: World): Promise<Record<string, { version: string }>> =>
  JSON.parse(await readFile(w.paths.installedFile, 'utf8')).components

describe('add-on installer', () => {
  it('installs the optional picture tools alone, with weights beside the executable', async () => {
    const w = await world('mid-local')
    const source = manifest()
    const zip = source.components[0]!.files[0]!
    const picture = component('sd-turbo', 'Pictures', [
      { ...zip, unpackTo: 'sd-turbo' },
      plainFile(URLS.plain, 'sd_turbo.safetensors', PLAIN, 'sd-turbo')
    ])
    const { installer: tools } = installer(w, { manifest: { ...source, components: [...source.components, picture] } })
    expect(await tools.install('sd-turbo')).toMatchObject({ status: 'done' })
    expect(Object.keys(await installed(w))).toEqual(['sd-turbo'])
    expect(await exists(join(w.paths.toolsDir, 'sd-turbo', 'sd_turbo.safetensors'))).toBe(true)
    expect((await tools.status()).components.some((c) => c.id === 'sd-turbo' && c.state === 'installed')).toBe(true)
    expect((await tools.remove()).status).toBe('done')
    expect(await exists(join(w.paths.toolsDir, 'sd-turbo'))).toBe(false)
  })

  it('is not ready before a PC check, and installs nothing', async () => {
    const w = await world(null)
    const { installer: it_ } = installer(w)
    const status = await it_.status()
    expect(status).toMatchObject({ ready: false, tier: null, components: [] })
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'not-ready', message: MESSAGES['not-ready'] })
    expect(await exists(w.paths.addonDir)).toBe(false)
  })

  it('lists the tier tools with real sizes, offers only pinned ones, and counts their download', async () => {
    const w = await world('tight-local')
    const status = await installer(w).installer.status()
    expect(status.ready).toBe(true)
    expect(status.components.map((item) => item.id)).toEqual(['blender', 'blender-skills', 'autoremesher'])
    expect(status.components.find((item) => item.id === 'blender')).toMatchObject({ state: 'not-installed', downloadBytes: ZIP.length, detail: null })
    expect(status.components.find((item) => item.id === 'blender-skills')?.detail).toMatch(/later update/)
    expect(status.totalDownloadBytes).toBe(ZIP.length + PLAIN.length)
    expect(status).toMatchObject({ enoughDisk: true, interrupted: false, busy: false })
  })

  it('Install all downloads, unpacks and records each offered tool, with progress, and leaves no marker', async () => {
    const w = await world('tight-local')
    const { installer: it_, events } = installer(w)
    const result = await it_.install('install-all')
    expect(result.status).toBe('done')
    expect(Object.keys(await installed(w)).sort()).toEqual(['autoremesher', 'blender'])
    expect(Buffer.compare(await readFile(join(w.paths.toolsDir, 'blender', 'blender.exe')), ZIP_FILES['blender.exe'])).toBe(0)
    expect(Buffer.compare(await readFile(join(w.paths.toolsDir, 'autoremesher', 'remesher.exe')), PLAIN)).toBe(0)
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(false)
    expect(await readdir(w.paths.downloadsDir)).toEqual([])
    expect(events.every((event) => event.task === 'studio3d-addon')).toBe(true)
    expect(events.some((event) => event.stage === 'downloading' && event.done === ZIP.length && event.total === ZIP.length)).toBe(true)
    expect(events.some((event) => event.stage === 'unpacking')).toBe(true)
    const after = result.addon
    expect(after.totalDownloadBytes).toBe(0)
    expect(after.components.filter((item) => item.state === 'installed').map((item) => item.id)).toEqual(['blender', 'autoremesher'])
  })

  it('refuses before the first byte when the disk is too full', async () => {
    const w = await world('tight-local')
    const { get, asked } = site()
    const { installer: it_ } = installer(w, { get, freeDiskBytes: async () => 1e9 }) // under the 15 GB cushion
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'low-disk' })
    expect(asked).toEqual([])
    expect(await exists(w.paths.addonDir)).toBe(false)
    expect((await it_.status()).enoughDisk).toBe(false)
  })

  it('refuses while a 3D job is running', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w, { gpuJobRunning: () => true })
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'busy' })
    expect(await it_.remove()).toMatchObject({ status: 'refused', why: 'busy' })
  })

  it('Cancel stops the running tool, takes away its partial files, and keeps tools already finished', async () => {
    const w = await world('tight-local')
    let started: () => void = () => {}
    const reached = new Promise<void>((resolve) => {
      started = resolve
    })
    const { get } = site((url, init) => {
      if (url !== URLS.plain) return null
      // Send half, then hang until the install is stopped.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(PLAIN.subarray(0, 3000))
          init.signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
          started()
        }
      })
      return Promise.resolve(new Response(stream, { status: 200 }))
    })
    const { installer: it_ } = installer(w, { get })
    const running = it_.install('install-all')
    await reached
    const busy = await it_.status()
    expect(busy.busy).toBe(true)
    expect(busy.components.find((item) => item.id === 'autoremesher')?.state).toBe('downloading')
    const cancelled = await it_.cancel()
    expect(cancelled.status).toBe('cancelled')
    expect((await running).status).toBe('cancelled')
    expect(Object.keys(await installed(w))).toEqual(['blender'])
    expect(await exists(join(w.paths.toolsDir, 'autoremesher'))).toBe(false)
    expect((await readdir(w.paths.downloadsDir)).filter((name) => name.startsWith('autoremesher--'))).toEqual([])
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(false)
    expect((await it_.cancel()).status).toBe('nothing-running')
  })

  it('a cut-off install shows "not finished", is never cleaned up on its own, and Continue finishes it', async () => {
    const w = await world('tight-local')
    const offline = site((url) => (url === URLS.plain ? Promise.reject(new TypeError('offline')) : null))
    const first = installer(w, { get: offline.get }).installer
    expect(await first.install('install-all')).toMatchObject({ status: 'refused', why: 'offline' })
    expect((await first.status()).components.find((item) => item.id === 'autoremesher')?.state).toBe('failed')

    // The app opens again: the marker is there, a half-unpacked folder is left, and nothing is touched by looking.
    await mkdir(join(w.paths.toolsDir, 'autoremesher'), { recursive: true })
    await writeFile(join(w.paths.toolsDir, 'autoremesher', 'half.tmp'), 'x')
    const again = installer(w).installer
    const status = await again.status()
    expect(status.interrupted).toBe(true)
    expect(status.components.find((item) => item.id === 'blender')?.state).toBe('installed')
    expect(status.components.find((item) => item.id === 'autoremesher')?.state).toBe('interrupted')
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(true)
    expect(await exists(join(w.paths.toolsDir, 'autoremesher', 'half.tmp'))).toBe(true)

    const { get, asked } = site()
    const resumed = installer(w, { get }).installer
    expect((await resumed.install('continue')).status).toBe('done')
    expect(asked).toEqual([URLS.plain]) // Blender is not downloaded again
    expect(await exists(join(w.paths.toolsDir, 'autoremesher', 'half.tmp'))).toBe(false)
    expect(Object.keys(await installed(w)).sort()).toEqual(['autoremesher', 'blender'])
    expect((await resumed.status()).interrupted).toBe(false)
  })

  it('a file that does not match its pin is not used, and the tool shows it did not finish', async () => {
    const w = await world('tight-local')
    const wrong = Buffer.from(PLAIN)
    wrong[0] = wrong[0]! ^ 0xff
    const { get } = site((url) => (url === URLS.plain ? Promise.resolve(new Response(wrong, { status: 200 })) : null))
    const { installer: it_ } = installer(w, { get })
    const result = await it_.install('install-all')
    expect(result).toMatchObject({ status: 'refused', why: 'check-failed', message: MESSAGES['check-failed'] })
    expect(await exists(join(w.paths.toolsDir, 'autoremesher'))).toBe(false)
    expect(Object.keys(await installed(w))).toEqual(['blender'])
    expect(result.addon.components.find((item) => item.id === 'autoremesher')).toMatchObject({ state: 'failed', detail: MESSAGES['check-failed'] })
  })

  it('a newer pinned version shows "needs update", and Update replaces it', async () => {
    const w = await world('procedural-only')
    expect((await installer(w).installer.install('install-all')).status).toBe('done')
    const newer = installer(w, { manifest: manifest({ blender: '1.1' }) }).installer
    const status = await newer.status()
    expect(status.components.find((item) => item.id === 'blender')).toMatchObject({ state: 'needs-update', installedVersion: '1.0' })
    expect(status.totalDownloadBytes).toBe(ZIP.length)
    expect((await newer.install('update')).status).toBe('done')
    expect((await installed(w)).blender?.version).toBe('1.1')
    expect(await exists(join(w.paths.toolsDir, 'blender', 'blender.exe'))).toBe(true)
  })

  it('Remove takes away the whole add-on and never her 3D projects', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w)
    expect((await it_.install('install-all')).status).toBe('done')
    const projects = join(w.dataDir, 'studio3d', 'projects')
    await mkdir(projects, { recursive: true })
    await writeFile(join(projects, 'chair.json'), '{}')
    const result = await it_.remove()
    expect(result.status).toBe('done')
    expect(await exists(w.paths.toolsDir)).toBe(false)
    expect(await exists(w.paths.installedFile)).toBe(false)
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(false)
    expect(await readFile(join(projects, 'chair.json'), 'utf8')).toBe('{}')
    expect(result.addon.components.every((item) => item.installedVersion === null)).toBe(true)
  })

  it('says when a tool needs a newer NVIDIA driver, and says nothing when the driver is new enough', async () => {
    const w = await world('high-local')
    const old = await installer(w, { nvidiaDriver: async () => '576.57' }).installer.status()
    expect(old.components.find((item) => item.id === 'trellis-cpp')?.detail).toMatch(/580 or newer.*576\.57/)
    expect(old.components.find((item) => item.id === 'blender')?.detail).toBeNull()
    const fresh = await installer(w, { nvidiaDriver: async () => '581.08' }).installer.status()
    expect(fresh.components.find((item) => item.id === 'trellis-cpp')?.detail).toBeNull()
  })
})

/** A site where `url` sends a little and then hangs until the install is stopped; `reached` settles once it hangs. */
function hangingSite(url: string, data: Uint8Array) {
  let started: () => void = () => {}
  const reached = new Promise<void>((resolve) => {
    started = resolve
  })
  const { get, asked } = site((asked_, init) => {
    if (asked_ !== url) return null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(data.subarray(0, Math.floor(data.length / 2)))
        init.signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
        started()
      }
    })
    return Promise.resolve(new Response(stream, { status: 200 }))
  })
  return { get, asked, reached }
}

describe('add-on installer: review round 1', () => {
  it('answers with busy false once an install is done, cancelled or refused, and once a remove is done', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w)
    expect((await it_.install('install-all')).addon.busy).toBe(false)
    expect((await it_.remove()).addon.busy).toBe(false)

    const hanging = hangingSite(URLS.plain, PLAIN)
    const second = installer(w, { get: hanging.get }).installer
    const running = second.install('install-all')
    await hanging.reached
    expect((await second.cancel()).addon.busy).toBe(false)
    expect((await running).addon.busy).toBe(false)

    const offline = site((url) => (url === URLS.plain ? Promise.reject(new TypeError('offline')) : null))
    const refused = await installer(w, { get: offline.get }).installer.install('install-all')
    expect(refused).toMatchObject({ status: 'refused', why: 'offline' })
    expect(refused.addon.busy).toBe(false)
  })

  it('lets only one install or remove start, even when both are asked for at once', async () => {
    const w = await world('tight-local')
    const hanging = hangingSite(URLS.plain, PLAIN)
    const { installer: it_ } = installer(w, { get: hanging.get })
    const first = it_.install('install-all')
    const second = it_.install('install-all')
    const remove = it_.remove()
    expect(await second).toMatchObject({ status: 'refused', why: 'busy' })
    expect(await remove).toMatchObject({ status: 'refused', why: 'busy' })
    await hanging.reached
    await it_.cancel()
    expect((await first).status).toBe('cancelled')
  })

  it('a Cancel asked for before the first download starts still stops the install', async () => {
    const w = await world('tight-local')
    const { get, asked } = site()
    const { installer: it_ } = installer(w, { get })
    const running = it_.install('install-all')
    const cancelled = await it_.cancel()
    expect(cancelled.status).toBe('cancelled')
    expect((await running).status).toBe('cancelled')
    expect(asked).toEqual([])
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(false)
  })

  it('while an install runs, it is not shown as cut off, and tools waiting their turn are not "not finished"', async () => {
    const w = await world('tight-local')
    const hanging = hangingSite(URLS.zip, ZIP)
    const { installer: it_ } = installer(w, { get: hanging.get })
    const running = it_.install('install-all')
    await hanging.reached
    const status = await it_.status()
    expect(status.interrupted).toBe(false)
    expect(status.busy).toBe(true)
    expect(status.components.find((item) => item.id === 'blender')?.state).toBe('downloading')
    expect(status.components.find((item) => item.id === 'autoremesher')?.state).toBe('not-installed')
    await it_.cancel()
    await running
  })

  it('Continue keeps the model files already downloaded, and only asks for the ones still missing', async () => {
    const w = await world('mid-local')
    // Everything else is installed; the weights stop on their last file.
    const offline = site((url) => (url === WEIGHT_URLS[2] ? Promise.reject(new TypeError('offline')) : null))
    expect(await installer(w, { get: offline.get }).installer.install('install-all')).toMatchObject({ status: 'refused', why: 'offline' })
    const { get, asked } = site()
    const result = await installer(w, { get }).installer.install('continue')
    expect(result.status).toBe('done')
    expect(asked).toEqual([WEIGHT_URLS[2]])
    for (const [index, data] of WEIGHTS.entries()) {
      expect(Buffer.compare(await readFile(join(w.paths.toolsDir, 'trellis2-q4', `part-${index}.gguf`)), data)).toBe(0)
    }
  })

  it('Continue counts what is already downloaded when it checks the free space', async () => {
    const w = await world('mid-local')
    const offline = site((url) => (url === WEIGHT_URLS[2] ? Promise.reject(new TypeError('offline')) : null))
    await installer(w, { get: offline.get }).installer.install('install-all')
    // Only the last weights file (3200 bytes) is left to get; the other two are on the disk already.
    const free = 15e9 + 3300
    const { installer: it_ } = installer(w, { freeDiskBytes: async () => free })
    expect((await it_.status()).enoughDisk).toBe(true)
    expect((await it_.install('continue')).status).toBe('done')
  })

  it('a zip that unpacks to the wrong files leaves nothing of that tool behind', async () => {
    const w = await world('procedural-only')
    const wrongTree = treeSha256([{ path: 'other.txt', bytes: 1, sha256: sha(PLAIN) }])
    const { installer: it_ } = installer(w, { manifest: manifest({ treeSha256: wrongTree }) })
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'check-failed' })
    expect(await exists(join(w.paths.toolsDir, 'blender'))).toBe(false)
    expect((await readdir(w.paths.downloadsDir).catch(() => [])).filter((name) => name.startsWith('blender--'))).toEqual([])
  })

  it('when Cancel cannot take away the partial files, the cut-off marker stays so Continue or Remove can', async () => {
    const w = await world('tight-local')
    const hanging = hangingSite(URLS.plain, PLAIN)
    let refuseRemoves = false
    const gate: Gate = {
      run: async (request) =>
        refuseRemoves && request.ops.some((op) => op.op === 'remove' && op.path.includes('autoremesher'))
          ? { status: 'failed', opsDone: 0, detail: 'locked' }
          : w.gate.run(request)
    }
    const { installer: it_ } = installer({ ...w, gate }, { get: hanging.get })
    const running = it_.install('install-all')
    await hanging.reached
    refuseRemoves = true
    await it_.cancel()
    await running
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(true)
  })

  it('running out of space between tools keeps the tool that already finished', async () => {
    const w = await world('tight-local')
    let asked = 0
    const { installer: it_ } = installer(w, { freeDiskBytes: async () => (++asked === 1 ? 100e9 : 1e9) })
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'low-disk' })
    expect(await exists(join(w.paths.toolsDir, 'blender', 'blender.exe'))).toBe(true)
    expect(Object.keys(await installed(w))).toEqual(['blender'])
  })

  it('a Cancel that lands just as a tool finishes keeps that tool', async () => {
    const w = await world('tight-local')
    let cancelOnce = true
    let stop: () => void = () => {}
    const gate: Gate = {
      run: async (request) => {
        const result = await w.gate.run(request)
        if (cancelOnce && request.ops.some((op) => op.op === 'write' && op.path === w.paths.installedFile)) {
          cancelOnce = false
          stop()
        }
        return result
      }
    }
    const { installer: it_ } = installer({ ...w, gate })
    stop = () => void it_.cancel()
    expect((await it_.install('install-all')).status).toBe('cancelled')
    expect(await exists(join(w.paths.toolsDir, 'blender', 'blender.exe'))).toBe(true)
    expect(Object.keys(await installed(w))).toEqual(['blender'])
  })

  it('a Cancel before an update starts keeps the old version working', async () => {
    const w = await world('procedural-only')
    expect((await installer(w).installer.install('install-all')).status).toBe('done')
    let stop: () => void = () => {}
    const gate: Gate = {
      run: async (request) => {
        // The update's marker is written: stop before the old version is touched.
        if (request.ops.some((op) => op.op === 'write' && op.path.endsWith(MARKER_NAME))) stop()
        return w.gate.run(request)
      }
    }
    const { installer: it_ } = installer({ ...w, gate }, { manifest: manifest({ blender: '1.1' }) })
    stop = () => void it_.cancel()
    expect((await it_.install('update')).status).toBe('cancelled')
    expect((await installed(w)).blender?.version).toBe('1.0')
    expect(await exists(join(w.paths.toolsDir, 'blender', 'blender.exe'))).toBe(true)
  })

  it('one model file that fails its check keeps the other model files already downloaded', async () => {
    const w = await world('mid-local')
    const wrong = Buffer.from(WEIGHTS[2]!)
    wrong[0] = wrong[0]! ^ 0xff
    const bad = site((url) => (url === WEIGHT_URLS[2] ? Promise.resolve(new Response(wrong, { status: 200 })) : null))
    expect(await installer(w, { get: bad.get }).installer.install('install-all')).toMatchObject({ status: 'refused', why: 'check-failed' })
    const { get, asked } = site()
    expect((await installer(w, { get }).installer.install('continue')).status).toBe('done')
    expect(asked).toEqual([WEIGHT_URLS[2]])
  })

  it('a Cancel on Continue before any tool starts keeps the earlier cut-off marker', async () => {
    const w = await world('tight-local')
    const offline = site((url) => (url === URLS.plain ? Promise.reject(new TypeError('offline')) : null))
    await installer(w, { get: offline.get }).installer.install('install-all')
    let stop: () => void = () => {}
    const gate: Gate = {
      run: async (request) => {
        if (request.ops.some((op) => op.op === 'write' && op.path.endsWith(MARKER_NAME))) stop()
        return w.gate.run(request)
      }
    }
    const { installer: it_ } = installer({ ...w, gate })
    stop = () => void it_.cancel()
    expect((await it_.install('continue')).status).toBe('cancelled')
    expect(await exists(join(w.paths.addonDir, MARKER_NAME))).toBe(true)
    expect((await it_.status()).interrupted).toBe(true)
  })

  it('a Cancel during the checks before a Continue does not finish a cut-off Remove', async () => {
    const w = await world('procedural-only')
    expect((await installer(w).installer.install('install-all')).status).toBe('done')
    await writeFile(
      join(w.paths.addonDir, MARKER_NAME),
      JSON.stringify({ format: 1, action: 'remove', components: ['blender'], startedAt: '2026-11-28T00:00:00Z', validators: {} })
    )
    // Pretend a newer pinned Blender, so there is something to install.
    let stop: () => void = () => {}
    const { installer: it_ } = installer(w, {
      manifest: manifest({ blender: '1.1' }),
      freeDiskBytes: async () => {
        stop()
        return 100e9
      }
    })
    stop = () => void it_.cancel()
    expect((await it_.install('continue')).status).toBe('cancelled')
    expect(await exists(join(w.paths.toolsDir, 'blender', 'blender.exe'))).toBe(true)
  })

  it('the space check counts only the parts this version will use', async () => {
    const w = await world('tight-local')
    const offline = site((url) => (url === URLS.plain ? Promise.reject(new TypeError('offline')) : null))
    await installer(w, { get: offline.get }).installer.install('install-all')
    // AutoRemesher still needs all 6000 bytes; a part left by an older pin must not count toward them.
    const stale = join(w.paths.downloadsDir, 'autoremesher--0-000000000000.part')
    expect((await w.gate.run({ reason: 'addon', folderPath: null, ops: [{ op: 'append', path: stale, data: new Uint8Array(6000), at: 0 }] })).status).toBe('done')
    const status = await installer(w, { freeDiskBytes: async () => 15e9 + 3000 }).installer.status()
    expect(status.enoughDisk).toBe(false)
  })

  it('keeps the reason a tool did not finish even when it also needs a newer driver', async () => {
    const w = await world('high-local')
    const offline = site((url) => (url === URLS.driver ? Promise.reject(new TypeError('offline')) : null))
    const { installer: it_ } = installer(w, { get: offline.get, nvidiaDriver: async () => '576.57' })
    const result = await it_.install('install-all')
    expect(result.addon.components.find((item) => item.id === 'trellis-cpp')?.detail).toBe(MESSAGES.offline)
  })
})

describe('add-on installer: the post-install smoke test', () => {
  it('an old graphics driver is named before the reinstall advice on a tool that did not start', async () => {
    const w = await world('high-local')
    const { installer: it_ } = installer(w, {
      nvidiaDriver: async () => '576.57',
      smokeTest: async () => ({ result: 'failed', failed: ['trellis-cpp', 'blender'] })
    })
    const answer = await it_.installAndCheck('install-all')
    const trellis = answer.result.addon.components.find((c) => c.id === 'trellis-cpp')
    expect(trellis).toMatchObject({ state: 'installed' })
    expect(trellis?.detail).toMatch(/580 or newer.*576\.57/)
    expect(answer.result.addon.components.find((c) => c.id === 'blender')?.detail).toBe(SMOKE_FAILED_DETAIL)
  })

  it('while a probe runs, its tool shows as checking, so coming back to the screen shows Cancel', async () => {
    const w = await world('tight-local')
    const states: (string | undefined)[] = []
    let it_!: ReturnType<typeof createAddonInstaller>
    ;({ installer: it_ } = installer(w, {
      smokeTest: async (_signal, onProbe) => {
        onProbe?.('blender')
        states.push((await it_.status()).components.find((c) => c.id === 'blender')?.state)
        onProbe?.('autoremesher')
        states.push((await it_.status()).components.find((c) => c.id === 'autoremesher')?.state)
        return { result: 'passed', failed: [] }
      }
    }))
    const answer = await it_.installAndCheck('install-all')
    expect(states).toEqual(['checking', 'checking'])
    expect(answer.result.addon.components.find((c) => c.id === 'blender')?.state).toBe('installed')
  })

  function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }

  it('runs once after a finished install, with installed.json written and the cut-off marker gone', async () => {
    const w = await world('tight-local')
    const seen: { installed: string[]; marker: boolean }[] = []
    const { installer: it_ } = installer(w, {
      smokeTest: async () => {
        seen.push({ installed: Object.keys(await installed(w)), marker: await exists(join(w.paths.addonDir, MARKER_NAME)) })
        return { result: 'passed', failed: [] }
      }
    })
    const answer = await it_.installAndCheck('install-all')
    expect(answer.result.status).toBe('done')
    expect(answer.smokeTest).toBe('passed')
    expect(seen).toEqual([{ installed: ['blender', 'autoremesher'], marker: false }])
    expect(answer.result.addon.components.every((c) => c.detail === null || /later update/.test(c.detail))).toBe(true)
  })

  it('is not-run without a smoke test, and install() still answers as before', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w)
    expect(await it_.installAndCheck('install-all')).toMatchObject({ result: { status: 'done' }, smokeTest: 'not-run' })
    expect((await installer(await world('tight-local')).installer.install('install-all')).status).toBe('done')
  })

  it('never runs after an install that did not finish', async () => {
    const w = await world('tight-local')
    let calls = 0
    const smokeTest = async (): Promise<SmokeTestReport> => {
      calls += 1
      return { result: 'passed', failed: [] }
    }
    const low = installer(w, { freeDiskBytes: async () => 1, smokeTest }).installer
    expect(await low.installAndCheck('install-all')).toMatchObject({ result: { status: 'refused', why: 'low-disk' }, smokeTest: 'not-run' })
    const offline = installer(await world('tight-local'), {
      get: async () => {
        throw new TypeError('network down')
      },
      smokeTest
    }).installer
    const answer = await offline.installAndCheck('install-all')
    expect(answer.result.status).toBe('refused')
    expect(answer.smokeTest).toBe('not-run')
    expect(calls).toBe(0)
  })

  it('a failed probe keeps the tool installed and tells her what to do under it', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w, { smokeTest: async () => ({ result: 'failed', failed: ['blender'] }) })
    const answer = await it_.installAndCheck('install-all')
    expect(answer.smokeTest).toBe('failed')
    expect(answer.result.status).toBe('done')
    const blender = answer.result.addon.components.find((c) => c.id === 'blender')
    expect(blender).toMatchObject({ state: 'installed', detail: SMOKE_FAILED_DETAIL })
    expect(answer.result.addon.components.find((c) => c.id === 'autoremesher')?.detail).toBeNull()
    expect(SMOKE_FAILED_DETAIL).toMatch(/Remove 3D Add-on/)
    expect(SMOKE_FAILED_DETAIL).toMatch(/Install all/)
    expect(SMOKE_FAILED_DETAIL).not.toMatch(/exit|code|sandbox|binary|\.exe/i)
    // Remove takes the message away with the tool.
    await it_.remove()
    expect((await it_.status()).components.find((c) => c.id === 'blender')?.detail).toBeNull()
  })

  it('a later passing check clears the message', async () => {
    const w = await world('tight-local')
    let next: SmokeTestReport = { result: 'failed', failed: ['blender'] }
    const { installer: it_ } = installer(w, { smokeTest: async () => next })
    await it_.installAndCheck('install-all')
    next = { result: 'passed', failed: [] }
    const again = await it_.installAndCheck('install-all')
    expect(again.smokeTest).toBe('passed')
    expect(again.result.addon.components.find((c) => c.id === 'blender')?.detail).toBeNull()
  })

  it('a smoke test that throws is not-run and never changes the install answer', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w, {
      smokeTest: async () => {
        throw new Error('boom')
      }
    })
    expect(await it_.installAndCheck('install-all')).toMatchObject({ result: { status: 'done' }, smokeTest: 'not-run' })
  })

  it('a smoke test that answers something unknown is not-run', async () => {
    const w = await world('tight-local')
    const { installer: it_ } = installer(w, { smokeTest: async () => ({ result: 'bogus' as never, failed: [] }) })
    expect((await it_.installAndCheck('install-all')).smokeTest).toBe('not-run')
  })

  it('holds busy while it runs, so Remove and a second install wait, and Cancel stops it', async () => {
    const w = await world('tight-local')
    const started = deferred<AbortSignal>()
    const { installer: it_ } = installer(w, {
      smokeTest: (signal) =>
        new Promise<SmokeTestReport>((resolve) => {
          started.resolve(signal)
          signal.addEventListener('abort', () => resolve({ result: 'not-run', failed: [] }), { once: true })
        })
    })
    const running = it_.installAndCheck('install-all')
    const signal = await started.promise
    expect((await it_.status()).busy).toBe(true)
    expect(await it_.remove()).toMatchObject({ status: 'refused', why: 'busy' })
    expect(await it_.install('install-all')).toMatchObject({ status: 'refused', why: 'busy' })
    expect(signal.aborted).toBe(false)
    const cancelled = await it_.cancel()
    expect(signal.aborted).toBe(true)
    // The tools were already installed when the check began; a Cancel of the check leaves them installed.
    expect(cancelled.status).toBe('done')
    expect(await running).toMatchObject({ result: { status: 'done' }, smokeTest: 'not-run' })
    expect(Object.keys(await installed(w))).toEqual(['blender', 'autoremesher'])
    expect((await it_.status()).busy).toBe(false)
  })
})

describe('add-on handlers', () => {
  function context(w: World, held: string[]): AppContext {
    return {
      gate: w.gate,
      paths: { dataDir: w.dataDir, stateDir: w.stateDir },
      clock: { now: () => new Date('2026-11-28T12:00:00Z') },
      emit: () => {},
      host: {},
      gpuJobRunning: () => false,
      holdBusy: () => {
        held.push('hold')
        return () => held.push('let-go')
      }
    } as unknown as AppContext
  }

  // PR 3D-4 turned STUDIO3D_READY on, so the switched-off path is asked for by name.
  it('answers not ready when switched off, without reading or writing anything', async () => {
    const w = await world('tight-local')
    const handlers = studio3dAddonHandlers(context(w, []), { enabled: false })
    expect(await handlers['studio3d:addon-status']()).toMatchObject({ ready: false })
    expect(await handlers['studio3d:addon-install']({ by: 'install-all' })).toMatchObject({ status: 'refused', why: 'not-ready' })
    expect(await exists(w.paths.addonDir)).toBe(false)
  })

  it('when switched on, installs through the installer and holds busy for the whole install and remove', async () => {
    const w = await world('tight-local')
    const held: string[] = []
    const handlers = studio3dAddonHandlers(context(w, held), {
      enabled: true,
      deps: { get: site().get, freeDiskBytes: async () => 100e9, manifest: manifest() }
    })
    expect((await handlers['studio3d:addon-status']()).ready).toBe(true)
    expect((await handlers['studio3d:addon-install']({ by: 'install-all' })).status).toBe('done')
    expect((await handlers['studio3d:addon-remove']()).status).toBe('done')
    expect(held).toEqual(['hold', 'let-go', 'hold', 'let-go'])
    expect((await handlers['studio3d:addon-cancel']()).status).toBe('nothing-running')
  })

  it('sends how the install ended to the PC report, after the install and before it answers', async () => {
    const w = await world('tight-local')
    const held: string[] = []
    const sent: PcAddonOutcome[] = []
    const handlers = studio3dAddonHandlers(context(w, held), {
      enabled: true,
      deps: { get: site().get, freeDiskBytes: async () => 100e9, manifest: manifest() },
      reportOutcome: async (outcome) => {
        held.push('report')
        sent.push(outcome)
      }
    })
    const answer = await handlers['studio3d:addon-install']({ by: 'install-all' })
    expect(answer.status).toBe('done')
    expect(held).toEqual(['hold', 'let-go', 'report'])
    expect(sent).toEqual([
      {
        at: '2026-11-28T12:00:00.000Z',
        by: 'install-all',
        result: 'installed',
        reason: 'none',
        smokeTest: 'not-run',
        components: answer.addon.components.map((c) => ({ id: c.id, state: c.state }))
      }
    ])

    const refused = studio3dAddonHandlers(context(await world('tight-local'), []), {
      enabled: true,
      deps: { get: site().get, freeDiskBytes: async () => 1, manifest: manifest() },
      reportOutcome: async (outcome) => {
        sent.push(outcome)
      }
    })
    expect(await refused['studio3d:addon-install']({ by: 'update' })).toMatchObject({ status: 'refused', why: 'low-disk' })
    expect(sent.at(-1)).toMatchObject({ by: 'update', result: 'failed', reason: 'low-disk', smokeTest: 'not-run' })
  })

  it('sends the smoke test result with a finished install', async () => {
    const sent: PcAddonOutcome[] = []
    const handlers = studio3dAddonHandlers(context(await world('tight-local'), []), {
      enabled: true,
      deps: {
        get: site().get,
        freeDiskBytes: async () => 100e9,
        manifest: manifest(),
        smokeTest: async () => ({ result: 'failed', failed: ['blender'] })
      },
      reportOutcome: async (outcome) => {
        sent.push(outcome)
      }
    })
    const answer = await handlers['studio3d:addon-install']({ by: 'install-all' })
    expect(answer.status).toBe('done')
    expect(answer.addon.components.find((c) => c.id === 'blender')?.detail).toBe(SMOKE_FAILED_DETAIL)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ result: 'installed', reason: 'none', smokeTest: 'failed' })
  })

  it('with no 3D sandbox on this PC, the default smoke test is not-run', async () => {
    const sent: PcAddonOutcome[] = []
    const handlers = studio3dAddonHandlers(context(await world('tight-local'), []), {
      enabled: true,
      deps: { get: site().get, freeDiskBytes: async () => 100e9, manifest: manifest() },
      reportOutcome: async (outcome) => {
        sent.push(outcome)
      }
    })
    expect((await handlers['studio3d:addon-install']({ by: 'install-all' })).status).toBe('done')
    expect(sent[0]?.smokeTest).toBe('not-run')
  })

  it('a report that fails or throws never changes the install answer', async () => {
    const w = await world('tight-local')
    const options = { enabled: true, deps: { get: site().get, freeDiskBytes: async () => 100e9, manifest: manifest() } }
    const plain = await studio3dAddonHandlers(context(w, []), options)['studio3d:addon-install']({ by: 'install-all' })
    const w2 = await world('tight-local')
    const throwing = studio3dAddonHandlers(context(w2, []), {
      ...options,
      reportOutcome: async () => {
        throw new Error('report failed')
      }
    })
    const answer = await throwing['studio3d:addon-install']({ by: 'install-all' })
    expect(answer.status).toBe(plain.status)
    expect(answer.addon.components.map((c) => c.state)).toEqual(plain.addon.components.map((c) => c.state))
  })

  it('sends nothing when the 3D tools are not ready', async () => {
    const sent: PcAddonOutcome[] = []
    const reportOutcome = async (outcome: PcAddonOutcome) => {
      sent.push(outcome)
    }
    const w = await world(null)
    const noCheck = studio3dAddonHandlers(context(w, []), { enabled: true, deps: { manifest: manifest() }, reportOutcome })
    expect(await noCheck['studio3d:addon-install']({ by: 'install-all' })).toMatchObject({ status: 'refused', why: 'not-ready' })
    const off = studio3dAddonHandlers(context(w, []), { enabled: false, reportOutcome })
    expect(await off['studio3d:addon-install']({ by: 'install-all' })).toMatchObject({ status: 'refused', why: 'not-ready' })
    expect(sent).toEqual([])
  })
})

describe('add-on installer: tight-local python + triposr layout', () => {
  function zipOf(entries: Record<string, Uint8Array>): { bytes: Uint8Array; file: (url: string, name: string, unpackTo: string) => AddonManifestFile } {
    const bytes = zipSync(Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, [data, { level: 6 }]])))
    const tree = Object.entries(entries).map(([path, data]) => ({ path, bytes: data.length, sha256: sha(data) }))
    return {
      bytes,
      file: (url, name, unpackTo) => ({
        name,
        url,
        mirrorUrl: null,
        bytes: bytes.length,
        sha256: sha(bytes),
        archive: 'zip',
        unpackTo,
        entries: tree.length,
        unpackedBytes: tree.reduce((sum, item) => sum + item.bytes, 0),
        treeSha256: treeSha256(tree),
        pinNote: null
      })
    }
  }

  it('installs python + triposr into tools/triposr/, finalizes python311._pth, keeps updates isolated, and cleans up on remove', async () => {
    const w = await world('tight-local')
    const enc = (s: string) => new TextEncoder().encode(s)
    const pyEmbedZip = zipOf({
      'python.exe': enc('fake-python-exe'),
      'python311.dll': enc('fake-python-dll'),
      'python311.zip': enc('fake-stdlib-zip'),
      'python311._pth': enc('python311.zip\r\n.\r\n#import site\r\n')
    })
    const wheelZip = zipOf({
      'torch/__init__.py': enc('__version__ = "2.11.0+cu128"\n'),
      'mcubes/__init__.py': enc('def marching_cubes(v, t): return ([], [])\n')
    })
    const tsrSystem = enc('class TSR: pass\n')
    const modelCkpt = enc('fake-weights-payload')
    const modelCfg = enc('cond_image_size: 512\n')
    const dinoCfg = enc('{"architectures": ["ViTModel"]}\n')

    const pyUrl = 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip'
    const wheelUrl = 'https://download-r2.pytorch.org/whl/cu128/torch-2.11.0%2Bcu128-cp311-cp311-win_amd64.whl'
    const tsrUrl = 'https://raw.githubusercontent.com/VAST-AI-Research/TripoSR/107cefdc244c39106fa830359024f6a2f1c78871/tsr/system.py'
    const ckptUrl = 'https://huggingface.co/stabilityai/TripoSR/resolve/main/model.ckpt'
    const cfgUrl = 'https://huggingface.co/stabilityai/TripoSR/resolve/main/config.yaml'
    const dinoUrl = 'https://huggingface.co/facebook/dino-vitb16/resolve/main/config.json'

    const bodies: Record<string, Uint8Array> = {
      [pyUrl]: pyEmbedZip.bytes,
      [wheelUrl]: wheelZip.bytes,
      [tsrUrl]: tsrSystem,
      [ckptUrl]: modelCkpt,
      [cfgUrl]: modelCfg,
      [dinoUrl]: dinoCfg
    }

    function makeTightManifest(versions: { python?: string; triposr?: string } = {}): AddonManifest {
      const pyComp = component(
        'python',
        '3D Helper Runtime',
        [
          pyEmbedZip.file(pyUrl, 'python-3.11.9-embed-amd64.zip', 'triposr/python'),
          wheelZip.file(wheelUrl, 'torch-2.11.0+cu128-cp311-cp311-win_amd64.whl', 'triposr/python/Lib/site-packages')
        ],
        { version: versions.python ?? '3.11.9', launcher: 'triposr/python/python.exe', minNvidiaDriverMajor: 576 }
      )
      const triposrComp = component(
        'triposr',
        'Lightweight 3D Builder',
        [
          plainFile(tsrUrl, 'system.py', tsrSystem, 'triposr/tsr'),
          plainFile(ckptUrl, 'model.ckpt', modelCkpt, 'triposr/weights'),
          plainFile(cfgUrl, 'config.yaml', modelCfg, 'triposr/weights'),
          plainFile(dinoUrl, 'config.json', dinoCfg, 'triposr/weights/dino-vitb16')
        ],
        { version: versions.triposr ?? '107cefdc244c39106fa830359024f6a2f1c78871' }
      )
      return {
        format: 1,
        components: [pyComp, triposrComp],
        items: ADDON_MANIFEST.items,
        tiers: {
          'high-local': ['python', 'triposr'],
          'mid-local': ['python', 'triposr'],
          'tight-local': ['python', 'triposr'],
          'procedural-only': []
        }
      }
    }

    const asked: string[] = []
    const get: Get = async (url) => {
      asked.push(url)
      const data = bodies[url]
      if (!data) return new Response('missing', { status: 404 })
      return new Response(data, { status: 200, headers: { 'content-length': String(data.length), etag: '"v1"' } })
    }

    const first = installer(w, { get, manifest: makeTightManifest() }).installer
    expect((await first.install('install-all')).status).toBe('done')

    // Verify canonical AppContainer layout under tools/triposr/
    const pyDir = join(w.paths.toolsDir, 'triposr', 'python')
    expect(await validatePythonRuntimeLayout(pyDir)).toMatchObject({ ok: true })
    const pthText = await readFile(join(pyDir, 'python311._pth'), 'utf8')
    expect(pthText).toBe(buildPythonPthContent())
    expect(await exists(join(pyDir, 'Lib', 'site-packages', 'torch', '__init__.py'))).toBe(true)
    expect(await exists(join(w.paths.toolsDir, 'triposr', 'tsr', 'system.py'))).toBe(true)
    expect(await exists(join(w.paths.toolsDir, 'triposr', 'weights', 'model.ckpt'))).toBe(true)
    expect(await exists(join(w.paths.toolsDir, 'triposr', 'weights', 'dino-vitb16', 'config.json'))).toBe(true)

    // installed.json records updated sha256 for python311._pth after finalization
    const rawState = JSON.parse(await readFile(w.paths.installedFile, 'utf8'))
    const pthRecord = rawState.components.python.files.find((f: { path: string }) => f.path === 'triposr/python/python311._pth')
    expect(pthRecord).toMatchObject({ bytes: Buffer.byteLength(pthText, 'utf8'), sha256: sha(enc(pthText)) })

    // Updating triposr alone must NOT delete or re-download triposr/python/
    asked.length = 0
    const updateTripo = installer(w, { get, manifest: makeTightManifest({ triposr: '107cefdc244c39106fa830359024f6a2f1c78871-v2' }) }).installer
    expect((await updateTripo.install('update')).status).toBe('done')
    expect(asked).toEqual([tsrUrl, ckptUrl, cfgUrl, dinoUrl])
    expect(await exists(join(pyDir, 'python.exe'))).toBe(true)
    expect(await exists(join(pyDir, 'Lib', 'site-packages', 'torch', '__init__.py'))).toBe(true)

    // Updating python alone must NOT delete or re-download triposr/tsr or triposr/weights
    asked.length = 0
    const updatePy = installer(w, { get, manifest: makeTightManifest({ python: '3.11.9-r2', triposr: '107cefdc244c39106fa830359024f6a2f1c78871-v2' }) }).installer
    expect((await updatePy.install('update')).status).toBe('done')
    expect(asked).toEqual([pyUrl, wheelUrl])
    expect(await exists(join(w.paths.toolsDir, 'triposr', 'weights', 'model.ckpt'))).toBe(true)
    expect(await exists(join(w.paths.toolsDir, 'triposr', 'tsr', 'system.py'))).toBe(true)
    expect(await validatePythonRuntimeLayout(pyDir)).toMatchObject({ ok: true })

    // Remove cleans up tools/triposr completely
    expect((await updatePy.remove()).status).toBe('done')
    expect(await exists(join(w.paths.toolsDir, 'triposr'))).toBe(false)
  })
})
