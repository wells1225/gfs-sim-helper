// @vitest-environment node
// Orchestrator & CcInspectorService integration tests for v0.10.0 PR-1 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1, §7).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeRawDbpf } from '../../../../scripts/fixtures/dbpf.ts'
import { generateFixture, loadSpec } from '../../../../scripts/fixtures/make-fixture.ts'
import { RESOURCE_TYPES, writeGeomResource, writeRle } from '../../../../scripts/fixtures/resources.ts'
import type { Progress } from '../../../shared/model.ts'
import { sampleScan } from '../../../shared/testing/sample.ts'
import { appPaths } from '../../app-paths.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import { buildInventory } from '../../inventory/index.ts'
import type { Host } from '../../locate/host.ts'
import { createContext } from '../../services.ts'
import { readPackageIndexFromHandle } from '../package/reader.ts'
import { CcInspectorService } from '../service.ts'
import { itemPerf, packagePerf, startPerfRun } from './index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeFakeHost(root: string): Host {
  return {
    env: { USERPROFILE: root, LOCALAPPDATA: join(root, 'local'), APPDATA: join(root, 'roaming') },
    documentsDir: join(root, 'Documents'),
    async fileVersion() {
      return undefined
    },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    }
  }
}

function memoryFile(bytes: Uint8Array): ReadOnlyFile {
  return {
    size: bytes.byteLength,
    async read(buffer: Uint8Array, position: number, length: number = buffer.byteLength): Promise<number> {
      const avail = Math.min(length, buffer.byteLength, Math.max(0, bytes.byteLength - position))
      buffer.set(bytes.subarray(position, position + avail), 0)
      return avail
    },
    async close(): Promise<void> {}
  }
}

describe('perf/index (caps, time limit, cancel)', () => {
  it('marks partial and leaves a file unmeasured when maxMeasuredPerPackage is exceeded', async () => {
    const pkg = writeRawDbpf([
      { key: { type: RESOURCE_TYPES.RLE2, group: 0, instance: 1n }, payload: writeRle('RLE2', { width: 4096, height: 4096 }) },
      { key: { type: RESOURCE_TYPES.RLE2, group: 0, instance: 2n }, payload: writeRle('RLE2', { width: 4096, height: 4096 }) },
      { key: { type: RESOURCE_TYPES.RLE2, group: 0, instance: 3n }, payload: writeRle('RLE2', { width: 4096, height: 4096 }) }
    ])
    const fh = memoryFile(pkg.bytes)
    const idx = await readPackageIndexFromHandle(fh)
    if (idx.status !== 'ok') throw new Error('expected ok index')

    const run = startPerfRun(new AbortController().signal, { maxMeasuredPerPackage: 2 })
    const res = await run.measure(fh, idx.entries, [])
    expect(packagePerf(res)?.weight).toBeNull()
    expect(run.state()).toEqual({ state: 'on', partial: true })
  })

  it('marks partial when maxMeasured run-wide budget runs out across packages', async () => {
    const pkg = writeRawDbpf([
      { key: { type: RESOURCE_TYPES.GEOM, group: 0, instance: 1n }, payload: writeGeomResource({ vertexCount: 25_000 }), compression: 'zlib' }
    ])
    const fh = memoryFile(pkg.bytes)
    const idx = await readPackageIndexFromHandle(fh)
    if (idx.status !== 'ok') throw new Error('expected ok index')

    const run = startPerfRun(new AbortController().signal, { maxMeasured: 1 })
    const first = await run.measure(fh, idx.entries, [])
    expect(packagePerf(first)?.weight).toBe('heavy')
    expect(run.state()).toEqual({ state: 'on', partial: false })

    const second = await run.measure(fh, idx.entries, [])
    expect(packagePerf(second)?.weight).toBeNull()
    expect(run.state()).toEqual({ state: 'on', partial: true })
  })

  it('marks partial when maxMillis elapses and returns cancelled when AbortSignal aborts', async () => {
    const pkg = writeRawDbpf([
      { key: { type: RESOURCE_TYPES.RLE2, group: 0, instance: 1n }, payload: writeRle('RLE2', { width: 4096, height: 4096 }) }
    ])
    const fh = memoryFile(pkg.bytes)
    const idx = await readPackageIndexFromHandle(fh)
    if (idx.status !== 'ok') throw new Error('expected ok index')

    let clock = 1000
    const controller = new AbortController()
    const run = startPerfRun(controller.signal, { maxMillis: 500, now: () => clock })
    expect(packagePerf(await run.measure(fh, idx.entries, []))?.weight).toBe('heavy')
    expect(run.state()).toEqual({ state: 'on', partial: false })

    clock = 1500
    expect(packagePerf(await run.measure(fh, idx.entries, []))?.weight).toBeNull()
    expect(run.state()).toEqual({ state: 'on', partial: true })

    controller.abort()
    expect(await run.measure(fh, idx.entries, [])).toBeNull()
    expect(run.state()).toEqual({ state: 'off', why: 'cancelled' })
    expect(packagePerf(null)).toBeNull()
    expect(itemPerf(null, 0)).toBeNull()
  })
})

describe('CcInspectorService integration with v010-cc-perf fixture (perfEnabled: true)', () => {
  it('measures CAS, object, and texture weights, reports measuring progress, and filters/sorts via items()', async () => {
    const dir = await makeTempDir('cc-perf-int-')
    const specPath = join(import.meta.dirname, '../../../../scripts/fixtures/specs/v010-cc-perf.json')
    await generateFixture(await loadSpec(specPath), dir)

    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')
    const inv = await buildInventory({ modsDir: join(simsFolder, 'Mods'), curseForgeInstanceFile: null })

    const progressEvents: Progress[] = []
    const ctx = createContext({
      host: makeFakeHost(dir),
      paths: appPaths({
        localAppData: join(dir, 'local'),
        appData: join(dir, 'roaming'),
        desktopDir: join(dir, 'desktop'),
        env: {}
      }),
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: (p) => progressEvents.push(p),
      reveal: () => {}
    })

    const baseScan = sampleScan()
    ctx.session.scan = {
      ...baseScan,
      id: 'scan-v010-perf',
      folder: { ...baseScan.folder, path: simsFolder },
      game: { path: gameInstall, version: '1.130.60.1030', packs: ['EP01', 'GP02'] },
      inventory: inv
    }

    const service = new CcInspectorService(ctx, { perfEnabled: true })
    const built = await service.build(false)
    expect(built.status).toBe('done')
    if (built.status !== 'done') return

    // Progress stage reported as 'measuring'
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'measuring')).toBe(true)
    expect(progressEvents.some((p) => p.task === 'cc-inspector' && p.stage === 'mods')).toBe(false)

    // Summary counts: 6 heavy-or-very-heavy files (3 heavy + 3 very-heavy)
    expect(built.snapshot.perf).toEqual({ state: 'on', partial: false })
    expect(built.snapshot.heavyPackages).toBe(6)
    expect(built.snapshot.veryHeavyPackages).toBe(3)

    const snapshotId = built.snapshot.snapshotId
    const allPage = service.items({ snapshotId, page: 0, pageSize: 50 })
    expect(allPage.status).toBe('ok')
    if (allPage.status !== 'ok') return

    const pkgById = new Map(allPage.packages.map((p) => [p.id, p]))
    const itemByName = new Map(allPage.items.map((i) => [i.name, i]))

    // CAS normal
    const normalTee = itemByName.get('Everyday Cotton Tee')!
    expect(normalTee.perf?.weight).toBe('normal')
    expect(normalTee.perf?.meshPoints).toBe(3_200)
    expect(pkgById.get(normalTee.packageId)?.perf?.weight).toBe('normal')
    expect(pkgById.get(normalTee.packageId)?.perf?.pictureSide).toBe(1024)

    // CAS heavy: max of 28,000 and 8,000 (never summed to 36,000!)
    const heavyHair = itemByName.get('Alpha Layered Hair')!
    expect(heavyHair.perf?.weight).toBe('heavy')
    expect(heavyHair.perf?.meshPoints).toBe(28_000)
    expect(pkgById.get(heavyHair.packageId)?.perf).toMatchObject({
      weight: 'heavy',
      why: ['mesh'],
      meshPoints: 28_000,
      pictureSide: 2048
    })

    // CAS very-heavy + 4096 LRLE
    const gown = itemByName.get('Detailed Ruffle Gown')!
    expect(gown.perf?.weight).toBe('very-heavy')
    expect(gown.perf?.meshPoints).toBe(62_000)
    expect(pkgById.get(gown.packageId)?.perf).toMatchObject({
      weight: 'very-heavy',
      why: ['mesh'],
      meshPoints: 62_000,
      pictureSide: 4096
    })

    // Texture-only bands (DST 4096x4096 = heavy; RLES 8192x4096 = very-heavy)
    const blush = itemByName.get('4K Glossy Blush')!
    expect(blush.perf).toBeNull() // EA mesh ref not in this file; item perf is mesh-only
    expect(pkgById.get(blush.packageId)?.perf).toMatchObject({
      weight: 'heavy',
      why: ['picture'],
      pictureSide: 4096
    })

    const skin = itemByName.get('8K Skin Overlay')!
    expect(pkgById.get(skin.packageId)?.perf).toMatchObject({
      weight: 'very-heavy',
      why: ['picture'],
      pictureSide: 8192
    })

    // Object heavy: MODL -> lowest lodId (0) -> 72,000 triangles (ignores LOD1 4,000)
    const sofa = itemByName.get('Plush Heavy Sofa')!
    expect(sofa.kind).toBe('object')
    expect(sofa.perf).toMatchObject({ weight: 'heavy', why: ['mesh'], triangles: 72_000 })
    expect(pkgById.get(sofa.packageId)?.perf).toMatchObject({ weight: 'heavy', why: ['mesh'], triangles: 72_000 })

    // Object very-heavy: multi-mesh MLOD sums 95,000 + 65,000 = 160,000 triangles
    const chandelier = itemByName.get('Grand Crystal Chandelier')!
    expect(chandelier.kind).toBe('object')
    expect(chandelier.perf).toMatchObject({ weight: 'very-heavy', why: ['mesh'], triangles: 160_000 })
    expect(pkgById.get(chandelier.packageId)?.perf).toMatchObject({ weight: 'very-heavy', why: ['mesh'], triangles: 160_000 })

    // RefPack-only and corrupt GEOM header are unmeasured (weight: null, non-null perf object)
    for (const name of ['RefPack Skipped Shoes', 'Bad Header Jacket']) {
      const it = itemByName.get(name)!
      expect(it.perf).toBeNull()
      expect(pkgById.get(it.packageId)?.perf).toEqual({
        weight: null,
        why: [],
        meshPoints: null,
        triangles: null,
        pictureSide: null,
        pictureBytes: null
      })
    }

    // Weight filter: 'heavy' includes heavy AND very-heavy (6 items)
    const heavyFiltered = service.items({ snapshotId, page: 0, pageSize: 50, filter: { weight: 'heavy' } })
    expect(heavyFiltered.status).toBe('ok')
    if (heavyFiltered.status === 'ok') {
      expect(heavyFiltered.total).toBe(6)
    }

    // Weight filter: 'very-heavy' includes only very-heavy (3 items)
    const veryHeavyFiltered = service.items({ snapshotId, page: 0, pageSize: 50, filter: { weight: 'very-heavy' } })
    expect(veryHeavyFiltered.status).toBe('ok')
    if (veryHeavyFiltered.status === 'ok') {
      expect(veryHeavyFiltered.total).toBe(3)
      expect(veryHeavyFiltered.items.map((i) => i.name).sort()).toEqual([
        '8K Skin Overlay',
        'Detailed Ruffle Gown',
        'Grand Crystal Chandelier'
      ])
    }

    // Sort: 'heaviest' orders very-heavy -> heavy -> normal -> unmeasured
    const sorted = service.items({ snapshotId, page: 0, pageSize: 50, sort: 'heaviest' })
    expect(sorted.status).toBe('ok')
    if (sorted.status === 'ok') {
      const sortedPkgs = new Map(sorted.packages.map((p) => [p.id, p]))
      const bands = sorted.items.map((i) => sortedPkgs.get(i.packageId)?.perf?.weight ?? null)
      expect(bands).toEqual([
        'very-heavy',
        'very-heavy',
        'very-heavy',
        'heavy',
        'heavy',
        'heavy',
        'normal',
        null,
        null
      ])
    }
  })
})
