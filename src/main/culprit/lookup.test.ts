// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import * as reader from '../ccinspector/package/reader.ts'
import { packDbpf } from '../maker/pack.ts'
import { clearLookupCache, type LookupPackage, lookUpProbes } from './lookup.ts'

let modsDir = ''

beforeEach(async () => {
  clearLookupCache()
  modsDir = join(await mkdtemp(join(tmpdir(), 'culprit-lookup-')), 'Mods')
  await mkdir(modsDir, { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dirname(modsDir), { recursive: true, force: true })
})

async function pkg(relPath: string, keys: { type: number; instance: bigint }[]): Promise<LookupPackage> {
  const bytes = packDbpf(keys.map((k) => ({ ...k, group: 0, data: new Uint8Array([1, 2, 3]) })))
  const full = join(modsDir, ...relPath.split('/'))
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, bytes)
  return { relPath, bytes: bytes.length, modifiedAt: '2026-11-01T00:00:00.000Z' }
}

describe('lookUpProbes', () => {
  it('keeps only matched probe ids per package, matching type only when the probe names one', async () => {
    const a = await pkg('A/a.package', [
      { type: 0x545ac67a, instance: 0x8e6a3f0c1a2b3c4dn },
      { type: 0x0333406c, instance: 0x1111111111111111n }
    ])
    const b = await pkg('b.package', [{ type: 0x0333406c, instance: 0x2222222222222222n }])
    const result = await lookUpProbes({
      modsDir,
      packages: [a, b],
      probes: [
        { id: 'any', instance: 0x8e6a3f0c1a2b3c4dn, type: null },
        { id: 'typed-hit', instance: 0x1111111111111111n, type: 0x0333406c },
        { id: 'typed-miss', instance: 0x2222222222222222n, type: 0x545ac67a }
      ]
    })
    expect(result.status).toBe('done')
    if (result.status !== 'done') return
    expect([...result.matches.keys()]).toEqual(['A/a.package'])
    expect([...result.matches.get('A/a.package')!].sort()).toEqual(['any', 'typed-hit'])
    expect(result.packagesRead).toBe(2)
    expect(result.packagesSkipped).toBe(0)
  })

  it('reads the index only and never a resource body', async () => {
    const spy = vi.spyOn(reader, 'readResourceRange')
    const a = await pkg('a.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    await lookUpProbes({ modsDir, packages: [a], probes: [{ id: 'x', instance: 0x8e6a3f0c1a2b3c4dn, type: null }] })
    expect(spy).not.toHaveBeenCalled()
  })

  it('counts a broken package as skipped (not uncertain) and a missing one as skipped and uncertain', async () => {
    const full = join(modsDir, 'broken.package')
    await writeFile(full, Buffer.from('not a package at all, far too short'))
    const broken: LookupPackage = { relPath: 'broken.package', bytes: 35, modifiedAt: '2026-11-01T00:00:00.000Z' }
    const gone: LookupPackage = { relPath: 'gone.package', bytes: 10, modifiedAt: '2026-11-01T00:00:00.000Z' }
    const result = await lookUpProbes({ modsDir, packages: [broken, gone], probes: [{ id: 'x', instance: 5n, type: null }] })
    expect(result).toMatchObject({ status: 'done', packagesRead: 0, packagesSkipped: 2, uncertain: 1 })
  })

  it('skips a package over CORE_CAPS.maxIndexEntries as uncertain', async () => {
    const big = await pkg('big.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    vi.spyOn(reader, 'scanPackageIndexFromHandle').mockResolvedValue({
      status: 'too-big',
      entryCount: CORE_CAPS.maxIndexEntries + 1
    })
    const result = await lookUpProbes({ modsDir, packages: [big], probes: [{ id: 'x', instance: 0x8e6a3f0c1a2b3c4dn, type: null }] })
    expect(result).toMatchObject({ status: 'done', packagesRead: 0, packagesSkipped: 1, uncertain: 1 })
    if (result.status === 'done') expect(result.matches.size).toBe(0)
  })

  it('stops on the time cap and returns no match at all', async () => {
    const packages = [
      await pkg('a.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }]),
      await pkg('b.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }]),
      await pkg('c.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    ]
    let clock = 0
    const now = () => {
      clock += CORE_CAPS.maxLookupMs / 2 + 1 // the third reading is over the cap
      return clock
    }
    const result = await lookUpProbes(
      { modsDir, packages, probes: [{ id: 'x', instance: 0x8e6a3f0c1a2b3c4dn, type: null }] },
      { now, concurrency: 1 }
    )
    expect(result.status).toBe('out-of-time')
    expect(result).not.toHaveProperty('matches')
  })

  it('memoises results in memory for the session, keyed by path, size and date', async () => {
    const a = await pkg('a.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    const probes = [{ id: 'x', instance: 0x8e6a3f0c1a2b3c4dn, type: null }]
    await lookUpProbes({ modsDir, packages: [a], probes })
    const spy = vi.spyOn(reader, 'scanPackageIndexFromHandle')
    const again = await lookUpProbes({ modsDir, packages: [a], probes })
    expect(spy).not.toHaveBeenCalled()
    expect(again.status === 'done' && again.matches.has('a.package')).toBe(true)
    await lookUpProbes({ modsDir, packages: [{ ...a, modifiedAt: '2026-11-02T00:00:00.000Z' }], probes })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('keys cache by sha256 and modsDir, and never caches transient uncertain skips (Ember #3 M4)', async () => {
    const a = await pkg('a.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    const probes = [{ id: 'x', instance: 0x8e6a3f0c1a2b3c4dn, type: null }]
    await lookUpProbes({ modsDir, packages: [{ ...a, sha256: 'hash-v1' }], probes })

    const spy = vi.spyOn(reader, 'scanPackageIndexFromHandle')
    // Same path/size/mtime but different sha256 -> cache miss, re-reads index
    await lookUpProbes({ modsDir, packages: [{ ...a, sha256: 'hash-v2' }], probes })
    expect(spy).toHaveBeenCalledTimes(1)

    // Same relative path/size/mtime in a different modsDir -> cache miss
    const otherMods = join(await mkdtemp(join(tmpdir(), 'culprit-lookup-other-')), 'Mods')
    try {
      await mkdir(otherMods, { recursive: true })
      const otherBytes = packDbpf([{ type: 1, group: 0, instance: 0x9999999999999999n, data: new Uint8Array([1, 2, 3]) }])
      await writeFile(join(otherMods, 'a.package'), otherBytes)
      const otherRes = await lookUpProbes({
        modsDir: otherMods,
        packages: [{ relPath: 'a.package', bytes: a.bytes, modifiedAt: a.modifiedAt, sha256: 'hash-v1' }],
        probes
      })
      expect(otherRes.status === 'done' && otherRes.matches.has('a.package')).toBe(false)
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      await rm(dirname(otherMods), { recursive: true, force: true })
    }

    // Transient uncertain skip (e.g. missing/locked file) is not cached once the file becomes readable
    const transient: LookupPackage = { relPath: 'transient.package', bytes: a.bytes, modifiedAt: a.modifiedAt }
    const firstMissing = await lookUpProbes({ modsDir, packages: [transient], probes })
    expect(firstMissing).toMatchObject({ status: 'done', uncertain: 1 })
    await pkg('transient.package', [{ type: 1, instance: 0x8e6a3f0c1a2b3c4dn }])
    const nowPresent = await lookUpProbes({ modsDir, packages: [transient], probes })
    expect(nowPresent.status === 'done' && nowPresent.matches.has('transient.package')).toBe(true)
  })

  it('distinguishes probes sharing instLow with different instHigh and matches high-bit-set uint64 instances', async () => {
    const a = await pkg('a.package', [
      { type: 0xc0db5ae7, instance: 0xfedcba9812345678n },
      { type: 0x0333406c, instance: 0x0000000112345678n }
    ])
    const res = await lookUpProbes({
      modsDir,
      packages: [a],
      probes: [
        { id: 'match-high-bit', instance: 0xfedcba9812345678n, type: 0xc0db5ae7 },
        { id: 'same-low-diff-high', instance: 0x0000000212345678n, type: null },
        { id: 'match-second', instance: 0x0000000112345678n, type: null }
      ]
    })
    expect(res.status).toBe('done')
    if (res.status === 'done') {
      expect([...res.matches.get('a.package')!].sort()).toEqual(['match-high-bit', 'match-second'])
    }
  })
})
