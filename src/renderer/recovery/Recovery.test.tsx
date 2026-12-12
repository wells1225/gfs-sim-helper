import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import type { SaveCopy } from '../../shared/model.ts'
import { NavProvider } from '../nav.tsx'
import { attemptSummary } from './Attempts.tsx'
import { timeline } from './Slots.tsx'
import { WorkingCard } from './WorkingCard.tsx'
import { folderKey } from './checkpoint.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('keeps a working setup through later scans until replacement is confirmed', async () => {
  const user = userEvent.setup()
  const scan = sampleScan()
  const key = await folderKey(scan.folder.path)
  const view = render(
    <NavProvider>
      <WorkingCard scan={scan} />
    </NavProvider>
  )
  await user.click(screen.getByText(/It worked before/))
  await user.click(await screen.findByText('My game worked with this setup'))
  const raw = localStorage.getItem(key)
  expect(raw).toBeTruthy()
  view.unmount()
  const next = sampleScan({ id: 'second' })
  next.inventory.groups.pop()
  next.inventory.files.pop()
  render(
    <NavProvider>
      <WorkingCard scan={next} />
    </NavProvider>
  )
  await user.click(screen.getByText(/It worked before/))
  expect(await screen.findByText(/Missing or set aside · Hair/)).toBeInTheDocument()
  await user.click(screen.getByText('My game worked with this setup'))
  expect(localStorage.getItem(key)).toEqual(raw)
  await user.click(screen.getByText('Replace my working setup'))
  expect(localStorage.getItem(key)).not.toEqual(raw)
  await user.click(screen.getByText('Forget setup'))
  expect(localStorage.getItem(key)).toBeNull()
})

it('never includes broken recovery points in the slot timeline', () => {
  const copy: SaveCopy = {
    id: 'one',
    at: '2026-10-20T00:00:00Z',
    status: 'checked',
    gameVersion: null,
    reason: 'by-hand',
    saves: [{ name: 'Slot_00000001.save', savedAt: '2026-10-19T00:00:00Z', bytes: 20, sha256: 'a'.repeat(64) }],
    trayFiles: 0,
    bytes: 20
  }
  expect(timeline([{ ...copy, status: 'broken' }, copy]).get(copy.saves[0]!.name)).toEqual([copy])
})

it('limits the shareable note to this folder and excludes paths, names and summaries', () => {
  const scan = sampleScan()
  const note = attemptSummary(scan, [
    sampleJournalEntry({ folderPath: scan.folder.path, summary: 'private summary', groupLabel: 'private mod' }),
    sampleJournalEntry({ folderPath: 'another folder' })
  ])
  expect(note).toContain('Recent actions in this folder: 1')
  expect(note).not.toContain('private')
  expect(note).not.toContain(scan.folder.path)
})
