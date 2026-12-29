import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CcCheckState, CcItem, CcPackage, CcSnapshotSummary, CcTrayItem } from '../../shared/ccinspector.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider } from '../nav.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { pictureMatches } from './SimilarPictures.tsx'
import { CcInspectorScreen } from './CcInspectorScreen.tsx'
import { checkStateNotice, NOT_IN_TRAY_LABEL, NOT_IN_TRAY_NOTICE } from './copy.ts'

// Records what the screen hands the townie fixer card, and how many times it mounts, without rendering any text.
const townie = vi.hoisted(() => ({
  mounts: 0,
  last: null as null | { summary: unknown; onChanged(): Promise<void> }
}))
vi.mock('../towniefixer/index.tsx', () => ({
  TownieFixerCard: (props: { summary: unknown; onChanged(): Promise<void> }) => {
    townie.last = props
    useEffect(() => {
      townie.mounts += 1
    }, [])
    return <span data-testid="townie-fixer-card" hidden />
  }
}))

const SNAP_ID = '20261203-100000-aa01'

function sampleSummary(overrides: Partial<CcSnapshotSummary> = {}): CcSnapshotSummary {
  return {
    snapshotId: SNAP_ID,
    scanId: 'scan-1',
    builtAt: '2026-12-03T10:00:00.000Z',
    packages: 3,
    items: 2,
    trayItems: 1,
    skipped: 0,
    truncated: false,
    health: { 'broken-package': 0, 'missing-mesh': 1, 'shared-key': 0 },
    meshCheck: { state: 'on' },
    notInTray: { state: 'on' },
    notInTrayPackages: 1,
    perf: { state: 'off', why: 'not-ready' },
    heavyPackages: 0,
    veryHeavyPackages: 0,
    ...overrides
  }
}

const PKG_1: CcPackage = {
  id: 'p0',
  relPath: 'Hair/♡_WavyHair.package',
  groupId: 'dir:hair',
  groupLabel: 'Hair',
  groupFileCount: 5,
  bytes: 4096,
  read: 'ok',
  itemCount: 3,
  health: ['missing-mesh'],
  trayUse: 'used',
  setAside: false,
  perf: null
}

const ITEM_1: CcItem = {
  id: 'i0',
  kind: 'cas',
  name: 'Wavy Heart Hair',
  instance: '0x1000000100000001',
  packageId: 'p0',
  health: ['missing-mesh'],
  trayUse: 'used',
  hasThumb: true,
  perf: null
}

const TRAY_1: CcTrayItem = {
  id: 't0',
  kind: 'household',
  title: 'Sunny Family',
  creator: 'BuilderA',
  modifiedAt: '2026-12-03T10:00:00.000Z',
  thumbCount: 1,
  ccItemCount: 1,
  read: 'ok'
}

function renderScreen(api: ReturnType<typeof fakeApi>) {
  return render(
    <ApiProvider value={api}>
      <NavProvider initial={{ screen: 'cc-inspector' }}>
        <CcInspectorScreen />
      </NavProvider>
    </ApiProvider>
  )
}

afterEach(() => {
  cleanup()
})

describe('CcInspectorScreen (PR 4)', () => {
  it('keeps each tab label and parenthesized count together as one flex item', async () => {
    renderScreen(fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': { status: 'ok', total: 0, page: 0, items: [], packages: [] }
    }))

    const tabs = await screen.findAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['My custom content (2)', 'My Library (1)'])
    for (const tab of tabs) {
      expect(tab.childNodes).toHaveLength(1)
      expect(tab.firstChild).toBeInstanceOf(HTMLSpanElement)
    }
  })

  it('never starts a build on mount, and lets the user click to inspect both tabs and set a file aside with Undo wording', async () => {
    const user = userEvent.setup()
    let setAsideDone = false
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: null },
      'ccinspector:build': { status: 'done', snapshot: sampleSummary() },
      'ccinspector:items': () => ({
        status: 'ok',
        total: setAsideDone ? 0 : 1,
        page: 0,
        items: setAsideDone ? [] : [ITEM_1],
        packages: setAsideDone ? [] : [PKG_1]
      }),
      'ccinspector:tray': (req) =>
        req.trayId
          ? { status: 'ok', trayItem: TRAY_1, items: [ITEM_1], packages: [PKG_1], truncated: false }
          : { status: 'ok', trayItems: [TRAY_1] },
      'ccinspector:thumbnail': { status: 'none' },
      'fix:apply': () => {
        setAsideDone = true
        return { status: 'done', entry: sampleJournalEntry() }
      }
    })

    renderScreen(api)
    await screen.findByRole('button', { name: 'Look at my custom content' })
    expect(api.calls.some((c) => c.channel === 'ccinspector:build')).toBe(false)

    // Click to start reading custom content
    await user.click(screen.getByRole('button', { name: 'Look at my custom content' }))
    await screen.findByText('Wavy Heart Hair')

    // Mandatory active-saves notice is ALWAYS shown whenever the Not-in-Library filter is offered (§6.4)
    expect(screen.getByText(NOT_IN_TRAY_NOTICE)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: new RegExp(NOT_IN_TRAY_LABEL.replace(/[()]/g, '\\$&')) }))
    expect(screen.getByText(NOT_IN_TRAY_NOTICE)).toBeInTheDocument()

    // Switch to My Library tab and open Sunny Family detail
    await user.click(screen.getByRole('tab', { name: /My Library/ }))
    await user.click(await screen.findByText('Sunny Family'))
    await screen.findByText(/Mods\/Hair\/♡_WavyHair\.package/)

    // Click "Set this file aside" -> dialog names the file, other items, and History/Undo
    await user.click(screen.getByRole('button', { name: 'Set this file aside' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Set this file aside?')).toBeInTheDocument()
    expect(within(dialog).getByText(/♡_WavyHair\.package/)).toBeInTheDocument()
    expect(within(dialog).getByText(/2 other custom content items/)).toBeInTheDocument()
    expect(within(dialog).getByText(/put it back anytime from History/)).toBeInTheDocument()

    // Confirm -> sends opaque IDs (never raw paths) through fix:apply
    await user.click(within(dialog).getByRole('button', { name: 'Set file aside' }))
    await waitFor(() => {
      const fixCall = api.calls.find((c) => c.channel === 'fix:apply')
      expect(fixCall?.req).toEqual({
        via: 'cc-inspector',
        fix: 'set-aside-files',
        snapshotId: SNAP_ID,
        packageIds: ['p0']
      })
    })
    expect(await screen.findByText(/A safety copy was made first/)).toBeInTheDocument()
  })

  it('offers "Run a check-up" when build answers no-scan', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: null },
      'ccinspector:build': { status: 'no-scan' }
    })

    renderScreen(api)
    await user.click(await screen.findByRole('button', { name: 'Look at my custom content' }))
    expect(await screen.findByRole('button', { name: 'Run a check-up' })).toBeInTheDocument()
  })

  it('renders plain-English notices for every off CcCheckState and hides Not-in-Library when off', async () => {
    const offStates: CcCheckState[] = [
      { state: 'off', why: 'no-game-files' },
      { state: 'off', why: 'game-files-unreadable' },
      { state: 'off', why: 'library-unreadable' },
      { state: 'off', why: 'too-many' },
      { state: 'off', why: 'decoder-unsure' }
    ]
    for (const s of offStates) {
      expect(checkStateNotice(s, 'mesh')).toBeTruthy()
      expect(checkStateNotice(s, 'not-in-tray')).toBeTruthy()
    }

    const api = fakeApi({
      'ccinspector:status': {
        status: 'ok',
        building: false,
        snapshot: sampleSummary({
          meshCheck: { state: 'off', why: 'no-game-files' },
          notInTray: { state: 'off', why: 'library-unreadable' },
          notInTrayPackages: 0
        })
      },
      'ccinspector:items': { status: 'ok', total: 0, page: 0, items: [], packages: [] }
    })

    renderScreen(api)
    expect(await screen.findByText(/could not find your Sims 4 install folder/i)).toBeInTheDocument()
    expect(screen.getByText(/saved Library item could not be read/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: new RegExp(NOT_IN_TRAY_LABEL.replace(/[()]/g, '\\$&')) })).toBeNull()
  })

  it('polls ccinspector:status when mounted mid-build and shows results once the build finishes', async () => {
    let polls = 0
    const api = fakeApi({
      'ccinspector:status': () => {
        polls += 1
        return polls < 2
          ? { status: 'ok', building: true, snapshot: null }
          : { status: 'ok', building: false, snapshot: sampleSummary() }
      },
      'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM_1], packages: [PKG_1] },
      'ccinspector:thumbnail': { status: 'none' }
    })

    renderScreen(api)
    expect(await screen.findByText('Looking through your custom content...')).toBeInTheDocument()
    expect(await screen.findByText('Wavy Heart Hair', {}, { timeout: 3000 })).toBeInTheDocument()
  })
})

describe('CcInspectorScreen v0.10.0 seams (flags off)', () => {
  it('sends no weight filter and no sort while summary.perf is off, so main never answers bad-request', async () => {
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM_1], packages: [PKG_1] },
      'ccinspector:thumbnail': { status: 'none' }
    })

    renderScreen(api)
    await screen.findByText('Wavy Heart Hair')
    const itemCalls = api.calls.filter((c) => c.channel === 'ccinspector:items')
    expect(itemCalls.length).toBeGreaterThan(0)
    for (const call of itemCalls) {
      const req = call.req as { filter?: Record<string, unknown>; sort?: unknown }
      expect(req).not.toHaveProperty('sort')
      expect(req.filter ?? {}).not.toHaveProperty('weight')
    }
    // The stub parts render nothing: no weight chips, no badges, no townie card.
    expect(screen.queryByText(/heavy/i)).toBeNull()
    expect(screen.queryByText(/townie/i)).toBeNull()
    expect(api.calls.some((c) => c.channel.startsWith('towniefix:'))).toBe(false)
  })

  it('says it is checking how heavy the files are during the measuring stage', async () => {
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: true, snapshot: null }
    })

    renderScreen(api)
    await screen.findByText('Looking through your custom content...')
    act(() => {
      api.emitProgress({ task: 'cc-inspector', stage: 'measuring', done: 3, total: 12 })
    })
    expect(await screen.findByText(/Checking how heavy your custom content is \(3 of 12 files\)/)).toBeInTheDocument()
  })
})

describe('CcInspectorScreen townie fixer seam', () => {
  it('keeps TownieFixerCard mounted and clears the stale list when a change clears the snapshot', async () => {
    let cleared = false
    const api = fakeApi({
      'ccinspector:status': () =>
        cleared
          ? { status: 'ok', building: false, snapshot: null }
          : { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM_1], packages: [PKG_1] },
      'ccinspector:thumbnail': { status: 'none' }
    })
    Object.assign(townie, { mounts: 0, last: null })

    renderScreen(api)
    await screen.findByText('Wavy Heart Hair')
    expect(screen.getByTestId('townie-fixer-card')).toBeInTheDocument()
    expect(townie.mounts).toBe(1)
    expect(townie.last?.summary).toEqual(sampleSummary())

    // towniefix:apply / journal:undo changed Mods, so main dropped the session scan and the snapshot with it.
    cleared = true
    await act(async () => {
      await townie.last!.onChanged()
    })

    await waitFor(() => expect(screen.queryByText('Wavy Heart Hair')).toBeNull())
    expect(screen.getByText('Run a check-up first')).toBeInTheDocument()
    expect(screen.getByTestId('townie-fixer-card')).toBeInTheDocument()
    expect(townie.mounts).toBe(1)
    expect(townie.last?.summary).toBeNull()
  })
})

describe('custom content bookmarks and Library impact', () => {
  afterEach(() => localStorage.removeItem('sims-helper.cc.collections.v1'))

  function withScan(item = ITEM_1, pkg = PKG_1) {
    return fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': { status: 'ok', page: 0, total: 1, items: [item], packages: [pkg] },
      'ccinspector:thumbnail': { status: 'none' },
      'ccinspector:tray': (req) => req.trayId
        ? { status: 'ok', trayItem: TRAY_1, items: [{ ...item, id: 'i5' }], packages: [pkg], truncated: true }
        : { status: 'ok', trayItems: [TRAY_1] }
    })
  }

  it('keeps collections across changed scan ids and lets her filter and remove bookmarks independently', async () => {
    const user = userEvent.setup()
    const first = renderScreen(withScan())
    await user.click(await screen.findByRole('button', { name: /Wavy Heart Hair/ }))
    await user.click(screen.getByRole('button', { name: '♥ Favorites' }))
    await user.type(screen.getByLabelText('New collection name'), 'Wedding')
    await user.click(screen.getByRole('button', { name: 'Create and add' }))
    first.unmount()
    renderScreen(withScan({ ...ITEM_1, id: 'i8', packageId: 'p6' }, { ...PKG_1, id: 'p6' }))
    await user.click(await screen.findByRole('button', { name: /Wavy Heart Hair/ }))
    expect(screen.getByRole('button', { name: 'Wedding' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByText('Favorites and collections (1)'))
    await user.selectOptions(screen.getByLabelText('Collection'), 'Wedding')
    await user.selectOptions(screen.getByLabelText('Saved item type'), 'object')
    expect(screen.getByText('No saved items match this view.')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Saved item type'), 'cas')
    await user.click(screen.getByRole('button', { name: 'Remove bookmark from Wedding' }))
    expect(screen.getByRole('button', { name: '♥ Favorites' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Find file' }))
    expect(screen.getByLabelText('Search custom content')).toHaveValue('♡_WavyHair.package')
  })

  it('warns about another item in the same file, partial checks and restoration before moving it', async () => {
    const user = userEvent.setup()
    renderScreen(withScan())
    await user.click(await screen.findByRole('button', { name: /Wavy Heart Hair/ }))
    expect(screen.getByText(/original mesh/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Find Library matches' }))
    expect(await screen.findByText('Sunny Family')).toBeInTheDocument()
    expect(screen.getByText(/Some Library matches may be missing/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Set this file aside' }))
    expect(within(screen.getByRole('dialog')).getByText(/Your Library references this file/)).toBeInTheDocument()
  })
})

it('ranks only similar loaded thumbnails of the same type and never compares the item to itself', () => {
  const near = { ...ITEM_1, id: 'i1' }
  const nearest = { ...ITEM_1, id: 'i2' }
  const different = { ...ITEM_1, id: 'i3' }
  const furniture: CcItem = { ...ITEM_1, id: 'i4', kind: 'object' }
  const unavailable = { ...ITEM_1, id: 'i5' }
  const samples = new WeakMap<CcItem, Uint8ClampedArray>()
  for (const [item, value] of [[ITEM_1, 100], [near, 110], [nearest, 101], [different, 200], [furniture, 100]] as const) {
    samples.set(item, new Uint8ClampedArray(256).fill(value))
  }
  expect(pictureMatches(ITEM_1, [ITEM_1, near, nearest, different, furniture, unavailable], samples)).toEqual([nearest, near])
})

describe('CcInspectorScreen list sequencing and error handling', () => {
  it('ignores out-of-order ccinspector:items replies so an older filter never overwrites a newer one', async () => {
    const user = userEvent.setup()
    let resolveFirst!: (value: {
      status: 'ok'
      total: number
      page: number
      items: (typeof ITEM_1)[]
      packages: (typeof PKG_1)[]
    }) => void
    const secondItem = { ...ITEM_1, id: 'item-2', name: 'Braided Crown' }
    let calls = 0
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': (req) => {
        calls += 1
        if (calls === 1) {
          return new Promise((resolve) => {
            resolveFirst = resolve
          })
        }
        if (req.filter?.text === 'b') {
          return { status: 'ok', total: 1, page: 0, items: [secondItem], packages: [PKG_1] }
        }
        return { status: 'ok', total: 0, page: 0, items: [], packages: [] }
      },
      'ccinspector:thumbnail': { status: 'none' }
    })

    renderScreen(api)
    const search = await screen.findByRole('textbox', { name: 'Search custom content' })
    await user.type(search, 'b')
    expect(await screen.findByText('Braided Crown')).toBeInTheDocument()

    resolveFirst({ status: 'ok', total: 1, page: 0, items: [ITEM_1], packages: [PKG_1] })
    await new Promise((r) => setTimeout(r, 10))
    expect(screen.getByText('Braided Crown')).toBeInTheDocument()
    expect(screen.queryByText('Wavy Heart Hair')).not.toBeInTheDocument()
  })

  it('handles a rejected ccinspector:items load gracefully with a calm notice', async () => {
    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: sampleSummary() },
      'ccinspector:items': () => Promise.reject(new Error('disk busy')),
      'ccinspector:thumbnail': { status: 'none' }
    })

    renderScreen(api)
    expect(await screen.findByText(/could not load/i)).toBeInTheDocument()
  })
})
