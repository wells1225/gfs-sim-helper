import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FixOutcome, ModFile, ModGroup, Scan, ScanResult } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi, type FakeApi } from '../testing/fake-api.ts'
import { ModsScreen } from './ModsScreen.tsx'

afterEach(() => {
  toast.dismiss()
  cleanup()
})

function Harness({ api, scan, review, children }: {
  api: FakeApi
  scan: Scan | null
  review?: { scanId: string; groupIds: string[] }
  children: ReactNode
}) {
  return (
    <ApiProvider value={api}>
      <SessionProvider initialScan={scan}>
        <NavProvider initial={{ screen: 'mods', review }}>
          {children}
          <Toaster />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
}

function packageFile(relPath: string, groupId: string, bytes: number, modifiedAt: string): ModFile {
  return {
    kind: 'package',
    relPath,
    bytes,
    modifiedAt,
    hash: { status: 'not-needed' },
    groupId,
    depth: relPath.split('/').length - 1,
    dbpf: { status: 'ok', keyCount: 3 }
  }
}

/**
 * The sample scan (Wicked Wardrobe, a 48 KB script mod from Oct 10, and Hair, 1.2 MB from Nov 18) plus BuildBuy,
 * 500 KB and the oldest. The game updated on Nov 15, so BuildBuy and Wicked Wardrobe are older than the update.
 */
function explorerScan(gameUpdatedAt: string | null = '2026-11-15T17:00:00.000Z'): Scan {
  const base = sampleScan()
  const fern = packageFile('BuildBuy/Plants/fern_pot.package', 'dir:buildbuy', 500_000, '2026-09-01T08:00:00.000Z')
  const buildBuy: ModGroup = {
    id: 'dir:buildbuy',
    label: 'BuildBuy',
    source: 'folder',
    files: [fern.relPath],
    bytes: 500_000,
    hasScript: false,
    curseForge: null
  }
  return {
    ...base,
    facts: { ...base.facts, gameUpdatedAt },
    inventory: {
      ...base.inventory,
      files: [fern, ...base.inventory.files],
      groups: [...base.inventory.groups, buildBuy]
    }
  }
}

function scanWithout(scan: Scan, ...aside: string[]): ScanResult {
  const inventory = {
    ...scan.inventory,
    groups: scan.inventory.groups.filter((group) => !aside.includes(group.id)),
    files: scan.inventory.files.filter((file) => !aside.includes(file.groupId))
  }
  return { status: 'done', scan: { ...scan, inventory } }
}

function api(overrides: Parameters<typeof fakeApi>[0] = {}): FakeApi {
  return fakeApi({ 'journal:list': [], 'groups:disabled': [], ...overrides })
}

/** The order of the rows on screen, read from their switches. */
function visibleOrder(): string[] {
  return screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label') ?? '')
}

describe('Your mods: search by file name', () => {
  it('finds the group that holds a pasted .ts4script file and says which file matched', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    await user.type(await screen.findByRole('searchbox', { name: 'Search your mods' }), 'WARDROBE.ts4script')
    expect(visibleOrder()).toEqual(['Set Wicked Wardrobe aside'])
    expect(screen.getByText('Matched file: wardrobe.ts4script')).toBeInTheDocument()
  })

  it('finds the group that holds a .package file, and a subfolder name', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    const search = await screen.findByRole('searchbox', { name: 'Search your mods' })
    await user.type(search, 'cozy_braids.package')
    expect(visibleOrder()).toEqual(['Set Hair aside'])
    expect(screen.getByText('Matched file: cozy_braids.package')).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'plants')
    expect(visibleOrder()).toEqual(['Set BuildBuy aside'])
    expect(screen.getByText('Matched file: BuildBuy/Plants/fern_pot.package')).toBeInTheDocument()
  })

  it('shows no file hint when the name of the mod matched', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    await user.type(await screen.findByRole('searchbox', { name: 'Search your mods' }), 'wicked')
    expect(visibleOrder()).toEqual(['Set Wicked Wardrobe aside'])
    expect(screen.queryByText(/Matched file/)).not.toBeInTheDocument()
  })
})

describe('Your mods: filters, sort and summary', () => {
  it('shows a summary of the whole folder', async () => {
    render(
      <Harness
        api={api({
          'groups:disabled': [
            { groupId: 'dir:hair', label: 'Hair', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }
          ]
        })}
        scan={explorerScan()}
      >
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText('3 mods · 1 script mod · 1.7 MB')).toBeInTheDocument()
    // The header badge shows the set-aside count once, never duplicated inside the summary line.
    expect(await screen.findAllByText(/1 set aside/)).toHaveLength(1)
  })

  it('filter buttons change which mods show', async () => {
    const user = userEvent.setup()
    render(
      <Harness
        api={api({
          'groups:disabled': [
            { groupId: 'dir:hair', label: 'Hair', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }
          ]
        })}
        scan={explorerScan()}
      >
        <ModsScreen />
      </Harness>
    )

    await screen.findByRole('switch', { name: 'Turn Hair back on' })
    expect(visibleOrder()).toEqual(['Set BuildBuy aside', 'Turn Hair back on', 'Set Wicked Wardrobe aside'])

    await user.click(screen.getByRole('button', { name: 'Script mods' }))
    expect(screen.getByRole('button', { name: 'Script mods' })).toHaveAttribute('aria-pressed', 'true')
    expect(visibleOrder()).toEqual(['Set Wicked Wardrobe aside'])

    await user.click(screen.getByRole('button', { name: 'Older than game update' }))
    expect(visibleOrder()).toEqual(['Set BuildBuy aside', 'Set Wicked Wardrobe aside'])

    await user.click(screen.getByRole('button', { name: 'Set aside' }))
    expect(visibleOrder()).toEqual(['Turn Hair back on'])

    await user.click(screen.getByRole('button', { name: 'All' }))
    expect(visibleOrder()).toHaveLength(3)
  })

  it('hides the game update filter when the update date is unknown', async () => {
    render(
      <Harness api={api()} scan={explorerScan(null)}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByRole('button', { name: 'Script mods' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Older than game update' })).not.toBeInTheDocument()
  })

  it('the sort changes the order', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    const sort = await screen.findByRole('combobox', { name: 'Sort your mods' })
    expect(visibleOrder()).toEqual(['Set BuildBuy aside', 'Set Hair aside', 'Set Wicked Wardrobe aside'])

    await user.selectOptions(sort, 'Largest first')
    expect(visibleOrder()).toEqual(['Set Hair aside', 'Set BuildBuy aside', 'Set Wicked Wardrobe aside'])

    await user.selectOptions(sort, 'Oldest first')
    expect(visibleOrder()).toEqual(['Set BuildBuy aside', 'Set Wicked Wardrobe aside', 'Set Hair aside'])

    await user.selectOptions(sort, 'Name (A-Z)')
    expect(visibleOrder()).toEqual(['Set BuildBuy aside', 'Set Hair aside', 'Set Wicked Wardrobe aside'])
  })

  it('says so calmly when a filter leaves nothing to show', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('button', { name: 'Set aside' }))
    expect(screen.queryAllByRole('switch')).toHaveLength(0)
    expect(screen.getByText('No mods match this filter.')).toBeInTheDocument()
  })
})

describe('Your mods: the file list', () => {
  it('expanding a row lists its files with size and date', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    const toggle = await screen.findByRole('button', { name: 'Files (1) in Hair' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Hair/cozy_braids.package')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('list', { name: 'Files in Hair' })
    expect(within(list).getByText('Hair/cozy_braids.package')).toBeInTheDocument()
    expect(within(list).getByText('1.2 MB · Nov 18, 2026')).toBeInTheDocument()

    await user.click(toggle)
    expect(screen.queryByText('Hair/cozy_braids.package')).not.toBeInTheDocument()
  })

  it('lists 25 files at most and says how many more there are', async () => {
    const user = userEvent.setup()
    const base = sampleScan()
    const files = Array.from({ length: 30 }, (_, i) =>
      packageFile(`CC Pack/item_${String(i).padStart(2, '0')}.package`, 'dir:cc pack', 1000, '2026-11-01T10:00:00.000Z')
    )
    const scan: Scan = {
      ...base,
      inventory: {
        ...base.inventory,
        files,
        groups: [
          {
            id: 'dir:cc pack',
            label: 'CC Pack',
            source: 'folder',
            files: files.map((f) => f.relPath),
            bytes: 30_000,
            hasScript: false,
            curseForge: null
          }
        ]
      }
    }

    render(
      <Harness api={api()} scan={scan}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('button', { name: 'Files (30) in CC Pack' }))
    const list = screen.getByRole('list', { name: 'Files in CC Pack' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(25)
    expect(within(list).getByText('CC Pack/item_24.package')).toBeInTheDocument()
    expect(within(list).queryByText('CC Pack/item_25.package')).not.toBeInTheDocument()
    expect(screen.getByText('and 5 more')).toBeInTheDocument()
  })

  it('a set-aside row known only from History has no file list', async () => {
    render(
      <Harness
        api={api({
          'groups:disabled': [
            { groupId: 'cf:901234', label: 'Wicked Wardrobe', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }
          ]
        })}
        scan={null}
      >
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Files/ })).not.toBeInTheDocument()
  })
})

describe('Your mods: refreshing the check-up after a switch', () => {
  const cas = sampleJournalEntry({ id: 'd-cas', action: 'disable-group', groupId: 'dir:cas', groupLabel: 'CAS' })
  const build = sampleJournalEntry({ id: 'd-build', action: 'disable-group', groupId: 'dir:buildbuy', groupLabel: 'BuildBuy' })
  const off = { groupId: 'dir:cas', label: 'CAS', entryId: cas.id, at: cas.at, origin: cas.origin.by }
  const restored = { status: 'done', entry: { ...cas, status: 'undone' } } as const
  const all = explorerScan()
  const file = packageFile('CAS/top.package', 'dir:cas', 420, cas.at)
  all.inventory.files.push(file)
  all.inventory.groups.push({
    id: file.groupId, label: 'CAS', source: 'folder', files: [file.relPath],
    bytes: file.bytes, hasScript: false, curseForge: null
  })
  const other = sampleScan({ id: 'other', folder: { ...all.folder, path: 'D:\\Other' } })

  function fresh(id: string, ...aside: string[]): ScanResult {
    return scanWithout({ ...all, id }, ...aside)
  }

  function SessionView() {
    const { scan, setScan } = useSession()
    const { route, go } = useNav()
    return <>
      <span data-testid="session">{scan ? `${scan.id}: ${scan.inventory.groups.length} on` : 'no scan'}</span>
      <button onClick={() => go({ screen: 'play-sets' })}>Play sets</button>
      <button onClick={() => setScan(other)}>Change folder</button>
      {route.screen === 'mods' && <ModsScreen />}
    </>
  }

  function open(fake: FakeApi, scan: Scan = all) {
    render(<Harness api={fake} scan={scan}><SessionView /></Harness>)
    return userEvent.setup()
  }

  function pending<T>() {
    let resolve!: (result: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }

  it('shows progress beside only the busy switch from Space through backup and refresh', async () => {
    const write = pending<FixOutcome>()
    const read = pending<ScanResult>()
    const fake = api({ 'fix:apply': () => write.promise, 'scan:run': () => read.promise })
    const user = open(fake)
    const toggle = await screen.findByRole('switch', { name: 'Set CAS aside' })
    const card = toggle.closest<HTMLElement>('[data-slot="card"]')!
    const otherToggle = screen.getByRole('switch', { name: 'Set BuildBuy aside' })
    const otherCard = otherToggle.closest<HTMLElement>('[data-slot="card"]')!
    const main = screen.getByRole('main')
    // The Downloads inbox already has a separate live region for file inspections.
    const liveRegions = () => Array.from(main.querySelectorAll('[aria-live="polite"]'))
    const before = liveRegions()
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeDisabled()
    act(() => fake.emitProgress({ task: 'backup', stage: 'copying', done: 386, total: 1039 }))

    const strip = within(card).getByTestId('mods-row-progress')
    expect(card).toHaveAttribute('aria-busy', 'true')
    expect(strip).toHaveAttribute('aria-hidden', 'true')
    expect(strip).toHaveTextContent('Making a safety copy first…')
    expect(strip).toHaveTextContent('Copying 386 of 1,039 files')
    expect(otherCard).not.toHaveAttribute('aria-busy')
    expect(within(otherCard).queryByTestId('mods-row-progress')).toBeNull()
    const progressBar = within(main).getByRole('progressbar')
    expect(progressBar).toHaveAttribute('aria-valuenow', '37')
    const added = liveRegions().filter((region) => !before.includes(region))
    expect(added).toHaveLength(1)
    expect(added[0]).toContainElement(progressBar)
    // Disabling a focused switch can leave focus on it or return it to the body.
    expect([toggle, document.body]).toContain(document.activeElement)

    await act(async () => write.resolve({ status: 'done', entry: cas }))
    expect(strip).toHaveTextContent('Refreshing your mod list…')
    expect(strip).not.toHaveTextContent('Copying')
    expect([toggle, document.body]).toContain(document.activeElement)
    await act(async () => read.resolve(fresh('aside', 'dir:cas')))
    expect(screen.queryByTestId('mods-row-progress')).toBeNull()
    expect(card).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('switch', { name: 'Turn CAS back on' })).toHaveFocus()
  })

  it('respects a move to search while the active row shows progress', async () => {
    const read = pending<ScanResult>()
    const fake = api({ 'fix:apply': { status: 'done', entry: cas }, 'scan:run': () => read.promise })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    const search = screen.getByRole('searchbox')
    await user.type(search, 'CAS')
    expect(screen.getByTestId('mods-row-progress')).toHaveTextContent('Refreshing your mod list…')
    expect(search).toHaveFocus()
    await act(async () => read.resolve(fresh('aside', 'dir:cas')))
    expect(search).toHaveFocus()
  })

  it('publishes 3 on / 1 set aside, then 4 on, before the very next switch', async () => {
    const second = pending<ScanResult>()
    const results = [fresh('aside', 'dir:cas'), second.promise, fresh('next', 'dir:buildbuy')]
    const fake = api({
      'fix:apply': req => ({ status: 'done', entry: req.via === 'group' && req.groupId === 'dir:cas' ? cas : build }),
      'journal:undo': restored,
      'scan:run': () => results.shift()!
    })
    const user = open(fake)
    await user.selectOptions(await screen.findByRole('combobox'), 'Largest first')
    await user.click(screen.getByRole('switch', { name: 'Set CAS aside' }))
    const turnOn = await screen.findByRole('switch', { name: 'Turn CAS back on' })
    expect(screen.getByTestId('session')).toHaveTextContent('aside: 3 on')
    expect(screen.getByText('1 set aside')).toBeVisible()
    await user.click(turnOn)
    expect(turnOn).toBeDisabled()
    expect(screen.getByRole('progressbar', { name: 'Refreshing your mod list…' })).toBeVisible()
    const next = screen.getByRole('switch', { name: 'Set BuildBuy aside' })
    expect(next).toBeDisabled()
    await user.click(next)
    expect(fake.calls.filter(c => c.channel === 'fix:apply')).toHaveLength(1)
    await act(async () => second.resolve(fresh('back')))
    expect(screen.getByTestId('session')).toHaveTextContent('back: 4 on')
    expect(screen.getByRole('combobox')).toHaveValue('largest')
    expect(screen.getByRole('switch', { name: 'Set CAS aside' })).toHaveFocus()
    await user.click(next)
    expect(await screen.findByRole('switch', { name: 'Turn BuildBuy back on' })).toBeEnabled()
    await user.click(screen.getByText('Play sets'))
    expect(screen.getByTestId('session')).toHaveTextContent('next: 3 on')
    expect(fake.calls.filter(c => c.channel === 'scan:run').map(c => c.req)).toEqual(
      Array(3).fill({ folderPath: all.folder.path, symptom: all.symptom })
    )
  })

  it('brings back a row that was already set aside before this check-up', async () => {
    const fake = api({ 'groups:disabled': [off], 'journal:undo': restored, 'scan:run': fresh('back') })
    const user = open(fake, explorerScan())
    await user.type(await screen.findByRole('searchbox'), 'cas')
    await user.click(screen.getByRole('switch', { name: 'Turn CAS back on' }))
    expect(await screen.findByRole('switch', { name: 'Set CAS aside' })).toHaveFocus()
    expect(screen.getByRole('searchbox')).toHaveValue('cas')
    expect(screen.getByTestId('session')).toHaveTextContent('back: 4 on')
  })

  it('keeps the working setup review limited to the chosen groups across the refresh', async () => {
    const user = userEvent.setup()
    const fake = api({ 'fix:apply': { status: 'done', entry: cas }, 'scan:run': fresh('aside', 'dir:cas') })
    render(
      <Harness api={fake} scan={all} review={{ scanId: all.id, groupIds: ['dir:cas'] }}>
        <ModsScreen />
      </Harness>
    )
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    expect(visibleOrder()).toEqual(['Turn CAS back on'])
    await user.click(screen.getByRole('button', { name: 'Show all groups' }))
    expect(visibleOrder()).toHaveLength(4)
  })

  it('uses the current check-up for an older toast Undo after another switch', async () => {
    const results = [fresh('first', 'dir:cas'), fresh('second', 'dir:cas', 'dir:buildbuy'), fresh('back', 'dir:buildbuy')]
    const fake = api({
      'fix:apply': req => ({ status: 'done', entry: req.via === 'group' && req.groupId === 'dir:cas' ? cas : build }),
      'journal:undo': restored,
      'scan:run': () => results.shift()!
    })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    await user.click(screen.getByRole('switch', { name: 'Set BuildBuy aside' }))
    await user.click(undo)
    expect(await screen.findByText('Put CAS back in Mods')).toBeVisible()
    expect(screen.getByTestId('session')).toHaveTextContent('back: 3 on')
    expect(screen.getByRole('switch', { name: 'Turn BuildBuy back on' })).toBeEnabled()
  })

  it.each(['mouse', 'keyboard', 'search'])('handles an off-screen refusal from toast Undo: %s', async (source) => {
    const undo = pending<FixOutcome>()
    const fake = api({
      'fix:apply': { status: 'done', entry: cas },
      'scan:run': fresh('aside', 'dir:cas'),
      'journal:undo': () => undo.promise
    })
    const user = open(fake)
    const search = await screen.findByRole('searchbox')
    await user.type(search, 'CAS')
    await user.click(screen.getByRole('switch', { name: 'Set CAS aside' }))
    const action = await screen.findByRole('button', { name: 'Undo' })
    if (source === 'keyboard') {
      action.focus()
      await user.keyboard('{Enter}')
    } else {
      await user.click(action)
    }
    expect(action).toHaveFocus()
    if (source === 'search') await user.click(search)

    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, window.innerHeight + 200, 400, 140))
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    try {
      await act(async () => undo.resolve({ status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }))
      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent('The Sims 4 is still open')
      expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveFocus()
      if (source === 'search') {
        expect(search).toHaveFocus()
        expect(scroll).not.toHaveBeenCalled()
      } else {
        expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: 'instant' })
        expect(scroll.mock.contexts[0]).toBe(alert)
        expect(screen.getByRole('switch', { name: 'Turn CAS back on' })).toHaveFocus()
      }
      expect(fake.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(1)
    } finally {
      scroll.mockRestore()
      measure.mockRestore()
    }
  })

  it.each(['prior search', 'after dismissal', 'older toast', 'return to search'])(
    'distinguishes earlier focus from a move after toast Undo: %s',
    async (scenario) => {
      const undo = pending<FixOutcome>()
      const scans = [fresh('first', 'dir:cas'), fresh('second', 'dir:cas', 'dir:buildbuy')]
      const fake = api({
        'fix:apply': (req) => ({ status: 'done', entry: req.via === 'group' && req.groupId === 'dir:cas' ? cas : build }),
        'scan:run': () => scans.shift()!,
        'journal:undo': () => undo.promise
      })
      const user = open(fake)
      await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
      const action = await screen.findByRole('button', { name: 'Undo' })
      const search = screen.getByRole('searchbox')
      if (scenario === 'older toast') {
        await user.click(screen.getByRole('switch', { name: 'Set BuildBuy aside' }))
        await waitFor(() => expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2))
      } else {
        await user.type(search, 'CAS')
      }
      const prior = scenario === 'older toast' ? screen.getByRole('switch', { name: 'Turn BuildBuy back on' }) : search
      expect(prior).toHaveFocus()
      if (scenario === 'prior search') {
        action.focus()
        await user.keyboard('{Enter}')
      } else {
        await user.click(action)
      }

      // Chromium can drop the switch focus request if Sonner refocuses the old control during blur.
      const restorePrior = vi.spyOn(prior, 'focus')
      const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(0, window.innerHeight + 10, 400, 140))
      const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
      try {
        if (scenario === 'after dismissal') await waitFor(() => expect(action).not.toBeInTheDocument())
        if (scenario === 'return to search') await user.click(search)
        await act(async () => undo.resolve({
          status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } }
        }))
        const alert = screen.getByRole('alert')
        if (scenario === 'return to search') {
          expect(search).toHaveFocus()
          expect(scroll).not.toHaveBeenCalled()
        } else {
          expect(restorePrior).not.toHaveBeenCalled()
          expect(screen.getByRole('switch', { name: 'Turn CAS back on' })).toHaveFocus()
          expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: 'instant' })
          expect(scroll.mock.contexts[0]).toBe(alert)
        }
        expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveFocus()
        expect(fake.calls.filter((c) => c.channel === 'journal:undo').map((c) => c.req)).toEqual([{ entryId: cas.id }])
      } finally {
        scroll.mockRestore()
        measure.mockRestore()
        restorePrior.mockRestore()
      }
    }
  )

  it.each([
    ['game-running', 'Set CAS aside'],
    ['game-state-unknown', 'Set CAS aside'],
    ['game-running', 'Turn CAS back on'],
    ['game-state-unknown', 'Turn CAS back on']
  ] as const)('shows one inline %s refusal for %s and waits for an explicit retry', async (reason, name) => {
    const restore = name === 'Turn CAS back on'
    const refused: FixOutcome = { status: 'refused', refusal: { why: 'gate', refusal: { reason } } }
    let closed = false
    const fake = api({
      'groups:disabled': restore ? [off] : [],
      'fix:apply': () => closed ? { status: 'done', entry: cas } : refused,
      'journal:undo': () => closed ? restored : refused,
      'scan:run': restore ? fresh('back') : fresh('aside', 'dir:cas')
    })
    const user = open(fake, restore ? explorerScan() : all)
    const toggle = await screen.findByRole('switch', { name })
    if (reason === 'game-running') {
      toggle.focus()
      await user.keyboard(' ')
    } else {
      await user.click(toggle)
    }
    const alert = screen.getByRole('alert')
    const retry = screen.getByRole('button', { name: 'Try again' })
    expect(toggle.closest('[data-slot="card"]')).toContainElement(alert)
    expect(alert).toContainElement(retry)
    expect(alert).toHaveTextContent(
      reason === 'game-running' ? 'The Sims 4 is still open' : 'Could not check whether The Sims 4 is open'
    )
    expect(toggle).toHaveFocus()
    closed = true
    await user.tab()
    expect(retry).toHaveFocus()
    const writes = () => fake.calls.filter((c) => c.channel === 'fix:apply' || c.channel === 'journal:undo')
    const expected = restore
      ? { channel: 'journal:undo', req: { entryId: cas.id } }
      : { channel: 'fix:apply', req: { via: 'group', fix: 'disable-group', groupId: cas.groupId } }
    expect(writes()).toEqual([expected])
    await user.click(retry)
    expect(writes()).toEqual([expected, expected])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('switch', { name: restore ? 'Set CAS aside' : 'Turn CAS back on' })).toHaveFocus()
  })

  it('moves the single refusal above the list only while search hides its row', async () => {
    const fake = api({ 'fix:apply': { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } } })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    const search = screen.getByRole('searchbox')
    await user.type(search, 'BuildBuy')
    expect(screen.queryByRole('switch', { name: 'Set CAS aside' })).toBeNull()
    const fallback = screen.getByRole('alert')
    expect(fallback.closest('[data-slot="card"]')).toBeNull()
    expect(fallback).toContainElement(screen.getByRole('button', { name: 'Try again' }))
    expect(search).toHaveFocus()
    await user.clear(search)
    const card = screen.getByRole('switch', { name: 'Set CAS aside' }).closest('[data-slot="card"]')
    expect(card).toContainElement(screen.getByRole('alert'))
    expect(card).toContainElement(screen.getByRole('button', { name: 'Try again' }))
    expect(search).toHaveFocus()
  })

  it.each(['below', 'above', 'visible', 'editing'])('reveals a new refusal only when needed: %s', async position => {
    const write = pending<FixOutcome>()
    const user = open(api({ 'fix:apply': () => write.promise }))
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    const search = screen.getByRole('searchbox')
    if (position === 'editing') await user.type(search, 'CAS')
    const top = position === 'above' ? -20 : position === 'visible' ? 10 : window.innerHeight - 20
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 400, 120))
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    try {
      await act(async () => write.resolve({ status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }))
      const alert = screen.getByRole('alert')
      if (position === 'editing' || position === 'visible') {
        expect(scroll).not.toHaveBeenCalled()
      } else {
        expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: 'instant' })
        expect(scroll.mock.contexts[0]).toBe(alert)
      }
      if (position === 'editing') expect(search).toHaveFocus()
    } finally {
      scroll.mockRestore()
      measure.mockRestore()
    }
  })

  it.each(['no-scan', 'file-changed', 'unknown-group'] as const)('refreshes on request without replay for %s', async detail => {
    const fake = api({
      'fix:apply': { status: 'refused', refusal: { why: 'out-of-date', detail } },
      'scan:run': fresh('checked')
    })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    const refresh = screen.getByRole('button', { name: 'Refresh mod list' })
    expect(screen.getByRole('switch', { name: 'Set CAS aside' }).closest('[data-slot="card"]')).toContainElement(refresh)
    expect(fake.calls.some(c => c.channel === 'scan:run')).toBe(false)
    expect(refresh).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('session')).toHaveTextContent('checked: 4 on')
    expect(screen.getByRole('switch', { name: 'Set CAS aside' })).toHaveFocus()
    expect(fake.calls.filter(c => c.channel === 'fix:apply')).toHaveLength(1)
  })

  it.each(['failed', 'threw', 'wrong folder'] as const)('clears the stale scan and offers Check-up when refresh %s', async failure => {
    const fake = api({
      'groups:disabled': [off],
      'journal:undo': restored,
      'scan:run': () => {
        if (failure === 'threw') throw new Error('offline')
        if (failure === 'wrong folder') return { status: 'done', scan: other }
        return { status: 'failed', why: 'folder-unreadable', detail: '' }
      }
    })
    const user = open(fake, explorerScan())
    await user.click(await screen.findByRole('switch', { name: 'Turn CAS back on' }))
    expect(screen.getByTestId('session')).toHaveTextContent('no scan')
    expect(screen.getByRole('button', { name: 'Run check-up' })).toHaveFocus()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByText('Try again')).toBeNull()
    expect(fake.calls.filter(c => c.channel === 'journal:undo')).toHaveLength(1)
  })

  it('updates the scan and shows History for a partial change', async () => {
    let stopped = false
    const stuck = { ...cas, status: 'needs-attention' } as const
    const fake = api({
      'fix:apply': () => {
        stopped = true
        return { status: 'stopped-part-way', entry: stuck, detail: '' }
      },
      'journal:list': () => stopped ? [stuck] : [],
      'scan:run': fresh('partial', 'dir:cas')
    })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    expect(await screen.findByRole('button', { name: 'Open History for CAS' })).toBeEnabled()
    expect(screen.getByTestId('session')).toHaveTextContent('partial: 3 on')
  })

  it('invalidates the old scan on leaving during a write and never starts a late refresh', async () => {
    const write = pending<FixOutcome>()
    const fake = api({ 'fix:apply': () => write.promise })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    await user.click(screen.getByText('Play sets'))
    expect(screen.getByTestId('session')).toHaveTextContent('no scan')
    await act(async () => write.resolve({ status: 'done', entry: cas }))
    expect(fake.calls.some(c => c.channel === 'scan:run')).toBe(false)
  })

  it('leaves the replacement folder intact if she moves on before the old refresh finishes', async () => {
    const read = pending<ScanResult>()
    let changed = false
    const fake = api({
      'groups:disabled': () => changed ? [] : [off],
      'journal:undo': restored,
      'scan:run': () => read.promise
    })
    const user = open(fake, explorerScan())
    await user.click(await screen.findByRole('switch', { name: 'Turn CAS back on' }))
    changed = true
    await user.click(screen.getByText('Change folder'))
    expect(screen.queryByRole('switch', { name: 'Turn CAS back on' })).toBeNull()
    await user.click(screen.getByText('Play sets'))
    await act(async () => read.resolve(fresh('late')))
    expect(screen.getByTestId('session')).toHaveTextContent('other: 2 on')
  })

  it.each(['Play sets', 'Change folder'])('ignores the late refresh after %s', async destination => {
    const read = pending<ScanResult>()
    const fake = api({ 'fix:apply': { status: 'done', entry: cas }, 'scan:run': () => read.promise })
    const user = open(fake)
    await user.click(await screen.findByRole('switch', { name: 'Set CAS aside' }))
    expect(fake.calls.some(c => c.channel === 'scan:run')).toBe(true)
    await user.click(screen.getByText(destination))
    const expected = destination === 'Play sets' ? 'no scan' : 'other: 2 on'
    expect(screen.getByTestId('session')).toHaveTextContent(expected)
    await act(async () => read.resolve(fresh('late', 'dir:cas')))
    expect(screen.getByTestId('session')).toHaveTextContent(expected)
    expect(screen.queryByText('Set aside CAS')).toBeNull()
  })
})

describe('Your mods: what was there stays the same', () => {
  it('the switch still sets a mod aside through the same call, with a filter and sort in use', async () => {
    const user = userEvent.setup()
    const fake = api({
      'scan:run': scanWithout(explorerScan(), 'dir:hair'),
      'fix:apply': () => ({
        status: 'done',
        entry: sampleJournalEntry({ id: 'd-hair', action: 'disable-group', groupId: 'dir:hair', status: 'done' })
      })
    })
    render(
      <Harness api={fake} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Sort your mods' }), 'Largest first')
    await user.type(screen.getByRole('searchbox', { name: 'Search your mods' }), 'braids')
    await user.click(screen.getByRole('switch', { name: 'Set Hair aside' }))

    expect(await screen.findByRole('switch', { name: 'Turn Hair back on' })).toHaveAttribute('aria-checked', 'false')
    await waitFor(() =>
      expect(fake.calls.filter((c) => c.channel === 'fix:apply').map((c) => c.req)).toEqual([
        { via: 'group', fix: 'disable-group', groupId: 'dir:hair' }
      ])
    )
  })

  it('uses no long dashes anywhere, with every file list open', async () => {
    const user = userEvent.setup()
    render(
      <Harness api={api()} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    await screen.findByRole('button', { name: 'Files (1) in Hair' })
    for (const toggle of screen.getAllByRole('button', { name: /^Files \(/ })) {
      await user.click(toggle)
    }
    await user.type(screen.getByRole('searchbox', { name: 'Search your mods' }), 'fern')
    expect(document.body.textContent ?? '').not.toMatch(/[\u2013\u2014]/)
    for (const option of screen.getAllByRole('option')) {
      expect(option.textContent ?? '').not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('ignores toast Undo while another mod toggle is already in flight', async () => {
    const user = userEvent.setup()
    let resolveSecond!: (value: { status: 'done'; entry: ReturnType<typeof sampleJournalEntry> }) => void
    let applyCount = 0
    const fake = api({
      'scan:run': () => applyCount === 1
        ? scanWithout(explorerScan(), 'dir:hair')
        : scanWithout(explorerScan(), 'dir:hair', 'dir:buildbuy'),
      'fix:apply': (req) => {
        applyCount += 1
        if (applyCount === 1) {
          return {
            status: 'done',
            entry: sampleJournalEntry({
              id: 'd-hair',
              action: 'disable-group',
              groupId: req.via === 'group' ? req.groupId : null,
              status: 'done'
            })
          }
        }
        return new Promise((resolve) => {
          resolveSecond = resolve
        })
      },
      'journal:undo': () => ({
        status: 'done',
        entry: sampleJournalEntry({ id: 'd-hair', action: 'disable-group', groupId: 'dir:hair', status: 'undone' })
      })
    })
    render(
      <Harness api={fake} scan={explorerScan()}>
        <ModsScreen />
      </Harness>
    )

    // 1. Set aside Hair -> toast with Undo appears.
    await user.click(await screen.findByRole('switch', { name: 'Set Hair aside' }))
    const undoBtn = await screen.findByRole('button', { name: 'Undo' })

    // 2. Start toggling a second mod (stays pending).
    await user.click(screen.getByRole('switch', { name: 'Set BuildBuy aside' }))
    await waitFor(() => expect(fake.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(2))

    // 3. Click the still-visible toast Undo while the second toggle is running.
    await user.click(undoBtn)
    expect(fake.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(0)

    // Cleanly finish the pending toggle.
    resolveSecond({
      status: 'done',
      entry: sampleJournalEntry({ id: 'd-buildbuy', action: 'disable-group', groupId: 'dir:buildbuy', status: 'done' })
    })
    expect(await screen.findByRole('switch', { name: 'Turn BuildBuy back on' })).toBeInTheDocument()
  })
})
