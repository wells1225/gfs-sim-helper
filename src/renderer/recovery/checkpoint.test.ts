import { describe, expect, it } from 'vitest'
import { sampleScan } from '../../shared/testing/sample.ts'
import { checkpoint, folderKey, investigate, parseCheckpoint } from './checkpoint.ts'

describe('working setup', () => {
  it('keeps folder paths out of storage keys and isolates folders', async () => {
    const name = await folderKey('C:\\Lila\\Sims')
    expect(name).not.toContain('Lila')
    expect(name).toBe(await folderKey('c:/lila/sims/'))
    expect(name).not.toBe(await folderKey('D:/Lila/Sims'))
  })
  it('finds additions, missing groups and changed metadata with scan clues first', () => {
    const scan = sampleScan()
    const before = checkpoint(scan)
    before.groups.pop()
    before.groups.push(['gone', 'Missing hair', 'old'])
    scan.inventory.files[0]!.modifiedAt = '2026-12-01T11:34:00.000Z'
    const diff = investigate(scan, parseCheckpoint(JSON.stringify(before)), checkpoint(scan))
    expect(diff.removed).toEqual(['Missing hair'])
    expect(diff.changed.map((g) => g.change)).toEqual(['Changed', 'Added'])
    expect(diff.changed[0]!.reasons.length).toBeGreaterThan(0)
  })
  it('ignores incidental hash availability and never saves absolute game paths', () => {
    const scan = sampleScan()
    const before = checkpoint(scan)
    expect(JSON.stringify(before)).not.toContain(JSON.stringify(scan.folder.path).slice(1, -1))
    scan.inventory.files[0]!.hash = { status: 'hashed', sha256: 'a'.repeat(64) }
    expect(investigate(scan, before, checkpoint(scan))).toEqual({ changed: [], removed: [] })
  })
  it('rejects malformed storage', () => {
    expect(() => parseCheckpoint('{"groups":[]}')).toThrow()
    const before = checkpoint(sampleScan())
    before.groups.push(before.groups[0]!)
    expect(() => parseCheckpoint(JSON.stringify(before))).toThrow()
  })
})
