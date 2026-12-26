// @vitest-environment node
// PR 3 tests for read-only EA game-install key index (docs/plan/v0.8.0-cc-inspector.md §4.6).
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeDbpf } from '../../../scripts/fixtures/dbpf.ts'
import { CC_TYPES } from '../../shared/ccinspector.ts'
import { buildEaKeyIndex, EaKeyIndexCache, hasEaKey } from './ea-index.ts'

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

describe('buildEaKeyIndex & EaKeyIndexCache (§4.6)', () => {
  it('indexes Client*Build*.package files into sorted BigUint64Arrays and verifies ClientFullBuild0 + minEaGeomKeys', async () => {
    const install = await makeTempDir('cc-ea-')
    await mkdir(join(install, 'Data', 'Client'), { recursive: true })
    await mkdir(join(install, 'Delta', 'EP01'), { recursive: true })
    // Depth 5 should NOT be walked
    await mkdir(join(install, 'a', 'b', 'c', 'd', 'e'), { recursive: true })

    const baseKeys = [
      { type: CC_TYPES.GEOM, group: 0, instance: 0x0000000400000002n },
      { type: CC_TYPES.GEOM, group: 0, instance: 0x0000000400000001n },
      { type: CC_TYPES.GEOM, group: 0, instance: 0x0000000400000001n }, // duplicate deduped
      { type: CC_TYPES.CASP, group: 0, instance: 0x0000000500000001n },
      { type: CC_TYPES.MODL, group: 0, instance: 0x0000000700000001n }
    ]
    await writeFile(join(install, 'Data', 'Client', 'ClientFullBuild0.package'), writeDbpf({ keys: baseKeys }))
    await writeFile(
      join(install, 'Delta', 'EP01', 'ClientDeltaBuild0.package'),
      writeDbpf({
        keys: [
          { type: CC_TYPES.GEOM, group: 0, instance: 0x0000000400000003n },
          { type: CC_TYPES.OBJD, group: 0, instance: 0x0000000600000001n }
        ]
      })
    )
    // SimulationFullBuild0.package must be ignored (does not match Client*Build*)
    await writeFile(
      join(install, 'Delta', 'EP01', 'SimulationFullBuild0.package'),
      writeDbpf({ keys: [{ type: CC_TYPES.GEOM, group: 0, instance: 0x9999999999999999n }] })
    )
    // Depth 5 file ignored
    await writeFile(
      join(install, 'a', 'b', 'c', 'd', 'e', 'ClientFullBuild9.package'),
      writeDbpf({ keys: [{ type: CC_TYPES.GEOM, group: 0, instance: 0x8888888888888888n }] })
    )

    // With default minEaGeomKeys=1000, 3 GEOMs is unavailable
    expect(await buildEaKeyIndex(install, '1.130.60.1030')).toEqual({
      status: 'unavailable',
      why: 'game-files-unreadable'
    })

    // With minEaGeomKeys=3, index is complete and binary search works
    const res = await buildEaKeyIndex(install, '1.130.60.1030', { minEaGeomKeys: 3 })
    expect(res.status).toBe('complete')
    if (res.status === 'complete') {
      expect(res.packageCount).toBe(2)
      expect(res.tables.geom.length).toBe(3)
      expect(hasEaKey(res.tables, CC_TYPES.GEOM, 0x0000000400000001n)).toBe(true)
      expect(hasEaKey(res.tables, CC_TYPES.GEOM, 0x0000000400000003n)).toBe(true)
      expect(hasEaKey(res.tables, CC_TYPES.GEOM, 0x9999999999999999n)).toBe(false)
      expect(hasEaKey(res.tables, CC_TYPES.GEOM, 0x8888888888888888n)).toBe(false)
      expect(hasEaKey(res.tables, CC_TYPES.CASP, 0x0000000500000001n)).toBe(true)
      expect(hasEaKey(res.tables, CC_TYPES.OBJD, 0x0000000600000001n)).toBe(true)
      expect(hasEaKey(res.tables, CC_TYPES.MODL, 0x0000000700000001n)).toBe(true)
    }

    // Missing install path -> no-game-files
    expect(await buildEaKeyIndex(null, '')).toEqual({ status: 'unavailable', why: 'no-game-files' })

    // Cap enforcement: maxEaPackages and maxEaKeys return too-many
    expect(await buildEaKeyIndex(install, '1.130.60.1030', { maxEaPackages: 1, minEaGeomKeys: 1 })).toEqual({
      status: 'unavailable',
      why: 'too-many'
    })
    expect(await buildEaKeyIndex(install, '1.130.60.1030', { maxEaKeys: 2, minEaGeomKeys: 1 })).toEqual({
      status: 'unavailable',
      why: 'too-many'
    })

    // Cache hit for same (install, version) and rebuild on version change
    const cache = new EaKeyIndexCache()
    const first = await cache.getOrBuild(install, '1.130.60.1030', { minEaGeomKeys: 3 })
    const second = await cache.getOrBuild(install, '1.130.60.1030', { minEaGeomKeys: 3 })
    expect(second).toBe(first)
    const third = await cache.getOrBuild(install, '1.131.0.1030', { minEaGeomKeys: 3 })
    expect(third).not.toBe(first)

    // Symlinked Client*Build*.package makes EA index unavailable rather than silently complete
    const targetFile = join(install, 'outside_client.package')
    await writeFile(targetFile, writeDbpf({ keys: baseKeys }))
    await symlink(targetFile, join(install, 'Data', 'Client', 'ClientFullBuild99.package'))
    expect(await buildEaKeyIndex(install, '1.130.60.1030', { minEaGeomKeys: 3 })).toEqual({
      status: 'unavailable',
      why: 'game-files-unreadable'
    })
  })

  it('grows BigUint64Array buckets across >256 keys with high-bit uint64 instances, deduplicates, and scans many pack dirs', async () => {
    const install = await makeTempDir('cc-ea-grow-')
    await mkdir(join(install, 'Data', 'Client'), { recursive: true })
    for (let i = 1; i <= 12; i += 1) {
      const packDir = join(install, `EP${String(i).padStart(2, '0')}`)
      await mkdir(packDir, { recursive: true })
      await writeFile(join(packDir, 'SimulationFullBuild0.package'), writeDbpf({ keys: [] }))
    }

    const keys: Array<{ type: number; group: number; instance: bigint }> = []
    // Add 320 GEOM keys (forcing bucket growth past initial capacity 256) in reverse order with duplicates & boundary uint64s
    const boundaryInstances = [0n, 1n, 0x00000000ffffffffn, 0x8000000000000000n, 0xfedcba9887654321n, 0xffffffffffffffffn]
    for (const inst of boundaryInstances) {
      keys.push({ type: CC_TYPES.GEOM, group: 0, instance: inst })
      keys.push({ type: CC_TYPES.GEOM, group: 0, instance: inst }) // duplicate
    }
    for (let i = 320; i >= 1; i -= 1) {
      keys.push({ type: CC_TYPES.GEOM, group: 0, instance: (BigInt(0x80000000 + i) << 32n) | BigInt(i * 7) })
    }
    // Non-EA entries should be ignored completely
    for (let i = 0; i < 50; i += 1) {
      keys.push({ type: CC_TYPES.STBL, group: 0, instance: BigInt(i + 1) })
    }

    await writeFile(join(install, 'Data', 'Client', 'ClientFullBuild0.package'), writeDbpf({ keys }))

    const res = await buildEaKeyIndex(install, '1.130.60.1030', { minEaGeomKeys: 300 })
    expect(res.status).toBe('complete')
    if (res.status === 'complete') {
      expect(res.packageCount).toBe(1)
      expect(res.tables.geom.length).toBe(320 + boundaryInstances.length)
      expect(res.totalKeys).toBe(320 + boundaryInstances.length)
      // Verify strict ascending order
      for (let i = 1; i < res.tables.geom.length; i += 1) {
        expect(res.tables.geom[i]! > res.tables.geom[i - 1]!).toBe(true)
      }
      for (const inst of boundaryInstances) {
        expect(hasEaKey(res.tables, CC_TYPES.GEOM, inst)).toBe(true)
      }
      expect(hasEaKey(res.tables, CC_TYPES.GEOM, 0x7fffffffffffffffn)).toBe(false)
    }
  })

  it('enforces maxEaKeys synchronously across concurrent EA package scans', async () => {
    const install = await makeTempDir('cc-ea-cap-')
    await mkdir(join(install, 'Data', 'Client'), { recursive: true })

    for (let pkg = 0; pkg < 6; pkg += 1) {
      const keys = Array.from({ length: 10 }, (_, idx) => ({
        type: CC_TYPES.GEOM,
        group: 0,
        instance: BigInt(pkg * 100 + idx + 1)
      }))
      await writeFile(join(install, 'Data', 'Client', `ClientFullBuild${pkg}.package`), writeDbpf({ keys }))
    }

    const atCap = await buildEaKeyIndex(install, '1.130.60.1030', { minEaGeomKeys: 60, maxEaKeys: 60 })
    expect(atCap.status).toBe('complete')
    if (atCap.status === 'complete') {
      expect(atCap.totalKeys).toBe(60)
    }

    const overCap = await buildEaKeyIndex(install, '1.130.60.1030', { minEaGeomKeys: 10, maxEaKeys: 59 })
    expect(overCap).toEqual({ status: 'unavailable', why: 'too-many' })
  })
})
