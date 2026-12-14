import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sampleFinding, sampleScan } from '../../shared/testing/sample.ts'
import { PerformanceCard } from './PerformanceCard.tsx'
import { compareModList, exportModList, MAX_LIST_BYTES, storageFacts } from './performance.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Mod storage and migration', () => {
  it('distinguishes unknown disk space from an estimate too low for another copy', () => {
    const view = render(<PerformanceCard scan={sampleScan()} />)
    expect(screen.queryByText(/Free on the Mods drive/)).toBeNull()
    view.rerender(<PerformanceCard scan={sampleScan({ modsFreeBytes: 0 })} />)
    expect(screen.getByText(/would not fit here/)).toBeInTheDocument()
  })

  it('shows the largest five and counts only extra copies and archives separately', () => {
    const scan = sampleScan()
    const file = scan.inventory.files[1]!
    scan.inventory.files = Array.from({ length: 8 }, (_, i) => ({ ...file, bytes: i + 1, relPath: i + '.package' }))
    scan.inventory.files.push({ ...file, kind: 'archive', bytes: 100, relPath: 'a.zip' })
    scan.findings = [
      sampleFinding({
        rule: 'duplicate-files',
        files: ['1.package', '2.package'],
        fixes: [{ fix: 'set-aside-files', files: ['2.package'] }]
      })
    ]
    const facts = storageFacts(scan)
    expect(facts).toMatchObject({ mods: 8, bytes: 36, duplicateBytes: 3, archiveBytes: 100 })
    expect(facts.largest.map((f) => f.bytes)).toEqual([8, 7, 6, 5, 4])
  })

  it('preserves mod names without including absolute paths, other files, logs or save data', () => {
    const scan = sampleScan()
    scan.inventory.files.push({ ...scan.inventory.files[0]!, kind: 'other', relPath: 'private-notes.txt' })
    const data = exportModList(scan)
    expect(data).not.toContain('private-notes')
    expect(data).not.toContain('Users')
    expect(data).toContain('cozy_braids.package')
    expect(Object.keys(JSON.parse(data))).toEqual(['format', 'incomplete', 'files'])
    expect(compareModList(scan, data)).toEqual({ missing: [], changed: [], added: [], incomplete: false })
  })

  it('distinguishes missing, new, differently sized and differently hashed files, case-insensitively', () => {
    const scan = sampleScan()
    const file = scan.inventory.files[1]!
    scan.inventory.files.push({ ...file, relPath: 'h.package', hash: { status: 'hashed', sha256: 'a'.repeat(64) } })
    const data = exportModList(scan)
    scan.inventory.files[0]!.relPath = 'new.ts4script'
    file.bytes++
    scan.inventory.files[2]!.relPath = 'H.package'
    scan.inventory.files[2]!.hash = { status: 'hashed', sha256: 'b'.repeat(64) }
    scan.inventory.skipped.push({ relPath: 'old', detail: 'unknown' })
    expect(compareModList(scan, data)).toEqual({
      missing: ['Gameplay/WickedWardrobe/Scripts/wardrobe.ts4script'],
      added: ['new.ts4script'],
      changed: ['Hair/cozy_braids.package', 'h.package'],
      incomplete: true
    })
  })

  it('rejects unrecognized, ambiguous or oversized lists', () => {
    const scan = sampleScan()
    const data = JSON.parse(exportModList(scan))
    const row = data.files[0]
    for (const files of [[row, row], [['../a.package', 0, null]], [['bad.exe', 1, null]], [['a.package', -1, null]]]) {
      expect(() => compareModList(scan, JSON.stringify({ ...data, files }))).toThrow()
    }
    expect(() => compareModList(scan, '{}')).toThrow()
    expect(() => compareModList(scan, ' '.repeat(MAX_LIST_BYTES + 1))).toThrow()
  })

  it('reads a list only after selection, clears stale results, and downloads only on request', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const scan = sampleScan()
    render(<PerformanceCard scan={scan} />)
    fireEvent.click(screen.getByText(/Moving to another PC/))
    const input = screen.getByLabelText(/Compare an old list/)
    fireEvent.change(input, { target: { files: [new File([exportModList(scan)], 'old.json')] } })
    expect(await screen.findByText('Missing here · 0')).toBeVisible()
    fireEvent.change(input, { target: { files: [new File(['{}'], 'bad.json')] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not compare')
    expect(screen.queryByText('Missing here · 0')).toBeNull()
    expect(click).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Export mod list'))
    expect(click).toHaveBeenCalledOnce()
  })
})
