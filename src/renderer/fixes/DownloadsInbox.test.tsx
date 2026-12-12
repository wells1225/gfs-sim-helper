import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { zipSync } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { DownloadsInbox } from './DownloadsInbox.tsx'
import { inspectDownload } from './download-inspection.ts'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

function zip(names: string[]) {
  const bytes = zipSync(Object.fromEntries(names.map((name) => [name, new Uint8Array([1, 2])])))
  return new File([new Uint8Array(bytes)], 'things.zip')
}

it('compares names without claiming two files are identical', async () => {
  const header = new Uint8Array(96)
  header.set([68, 66, 80, 70, 2, 0, 0, 0, 1])
  const result = await inspectDownload(new File([header], 'Hair.package'), new Set(['hair.package']))
  expect(result.summary).toContain('Matches a Sims 4 package header')
  expect(result.notes.join()).toContain('contents may differ')
  expect((await inspectDownload(new File([new Uint8Array(96)], 'other.package'), null)).summary).toContain(
    'does not match'
  )
})

it('flags suspicious metadata and script depth, even after the display limit', async () => {
  const file = zip([
    ...Array.from({ length: 31 }, (_, i) => `${i}.package`),
    '../setup.EXE',
    'Dir/Mods/Test.ts4script',
    'Dir/Hair.package'
  ])
  const result = await inspectDownload(file, new Set(['hair.package']))
  expect(result.names).toHaveLength(30)
  expect(result.notes.join()).toMatch(/Unusual file paths/)
  expect(result.notes.join()).toContain('Do not run')
  expect(result.notes.join()).toContain('too deep')
  expect(result.notes.join()).toContain('Hair.package')
})

it('rejects broken, oversized or unsupported directories without reading unbounded data', async () => {
  const file = zip(['hair.package'])
  const data = await file.arrayBuffer()
  const view = new DataView(data)
  view.setUint16(data.byteLength - 14, 1001, true)
  view.setUint16(data.byteLength - 12, 1001, true)
  expect((await inspectDownload(new File([data], 'many.zip'), null)).summary).toContain('Could not inspect')
  const sliced = vi.fn(() => new Blob([new Uint8Array(65557)]))
  const large = { name: 'huge.zip', size: 5_000_000_000, slice: sliced } as unknown as File
  expect((await inspectDownload(large, null)).summary).toContain('Could not inspect')
  expect(sliced).toHaveBeenCalledExactlyOnceWith(large.size - 65557, large.size)
})

it('supports dropping or selecting files, caps batches and clears recent names', async () => {
  render(<DownloadsInbox files={null} />)
  fireEvent.click(screen.getByText('Downloads inbox'))
  const input = screen.getByLabelText(/Drop .package/)
  fireEvent.drop(input, { dataTransfer: { files: [zip(['blue.package'])] } })
  expect(await screen.findByText('blue.package')).toBeInTheDocument()
  const files = Array.from({ length: 13 }, (_, i) => new File(['a'], `item${i}.package`))
  fireEvent.change(input, { target: { files } })
  expect(await screen.findByText(/Only the first 12/)).toBeInTheDocument()
  expect(await screen.findAllByText('item11.package')).toHaveLength(2)
  expect(screen.queryByText('item12.package')).toBeNull()
  fireEvent.click(screen.getByText('Recently selected in this window'))
  fireEvent.click(screen.getByRole('button', { name: 'Clear list' }))
  expect(screen.queryByText('item11.package')).toBeNull()
})
