// Component, screen-integration, and plain-language copy tests for v0.10.0 PR-1 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.6, §6, §7).
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CcItem, CcPackage, CcSnapshotSummary } from '../../../shared/ccinspector.ts'
import type { CcPerfFacts, CcPerfState } from '../../../shared/ccv2.ts'
import * as perfCopy from '../../../shared/copy/ccperf.ts'
import { ApiProvider } from '../../api.tsx'
import { NavProvider } from '../../nav.tsx'
import { fakeApi } from '../../testing/fake-api.ts'
import { CcInspectorScreen } from '../CcInspectorScreen.tsx'
import { PerfBadge, PerfControls, PerfDetail } from './index.tsx'

afterEach(() => {
  cleanup()
})

function makeSummary(overrides: Partial<CcSnapshotSummary> = {}): CcSnapshotSummary {
  return {
    snapshotId: '20261206-120000-aa01',
    scanId: 'scan-1',
    builtAt: '2026-12-06T12:00:00.000Z',
    packages: 10,
    items: 9,
    trayItems: 0,
    skipped: 0,
    truncated: false,
    health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
    meshCheck: { state: 'on' },
    notInTray: { state: 'off', why: 'library-unreadable' },
    notInTrayPackages: 0,
    perf: { state: 'on', partial: false },
    heavyPackages: 6,
    veryHeavyPackages: 2,
    ...overrides
  }
}

function makePkg(perf: CcPerfFacts | null, overrides: Partial<CcPackage> = {}): CcPackage {
  return {
    id: 'p0',
    relPath: 'Hair/AlphaHair.package',
    groupId: 'dir:hair',
    groupLabel: 'Hair',
    groupFileCount: 3,
    bytes: 4_500_000,
    read: 'ok',
    itemCount: 1,
    health: [],
    trayUse: 'unknown',
    setAside: false,
    perf,
    ...overrides
  }
}

function makeItem(perf: CcPerfFacts | null, overrides: Partial<CcItem> = {}): CcItem {
  return {
    id: 'i0',
    kind: 'cas',
    name: 'Layered Waves Hair',
    instance: '0x1000000100000001',
    packageId: 'p0',
    health: [],
    trayUse: 'unknown',
    hasThumb: false,
    perf,
    ...overrides
  }
}

describe('PerfControls', () => {
  it('renders nothing whenever summary.perf.state is not on', () => {
    const offStates: CcPerfState[] = [
      { state: 'off', why: 'not-ready' },
      { state: 'off', why: 'cancelled' },
      { state: 'off', why: 'error' }
    ]
    for (const perf of offStates) {
      const { container } = render(
        <PerfControls summary={makeSummary({ perf })} weight={undefined} sort="default" onWeight={() => {}} onSort={() => {}} />
      )
      expect(container.firstChild).toBeNull()
      cleanup()
    }
  })

  it('renders filter chips with counts, sort toggle, and optional partial notice', async () => {
    const user = userEvent.setup()
    const onWeight = vi.fn()
    const onSort = vi.fn()

    const { rerender } = render(
      <PerfControls
        summary={makeSummary({ heavyPackages: 6, veryHeavyPackages: 2, perf: { state: 'on', partial: false } })}
        weight={undefined}
        sort="default"
        onWeight={onWeight}
        onSort={onSort}
      />
    )

    const heavyBtn = screen.getByRole('button', { name: 'Heavy files (6)' })
    const veryHeavyBtn = screen.getByRole('button', { name: 'Very heavy files (2)' })
    const sortBtn = screen.getByRole('button', { name: 'Heaviest first' })
    expect(screen.queryByText(perfCopy.PERF_PARTIAL_NOTICE)).toBeNull()

    await user.click(heavyBtn)
    expect(onWeight).toHaveBeenLastCalledWith('heavy')

    await user.click(veryHeavyBtn)
    expect(onWeight).toHaveBeenLastCalledWith('very-heavy')

    await user.click(sortBtn)
    expect(onSort).toHaveBeenLastCalledWith('heaviest')

    // Toggling active chips clears them; partial notice appears when partial === true
    rerender(
      <PerfControls
        summary={makeSummary({ heavyPackages: 6, veryHeavyPackages: 2, perf: { state: 'on', partial: true } })}
        weight="heavy"
        sort="heaviest"
        onWeight={onWeight}
        onSort={onSort}
      />
    )
    expect(screen.getByText(perfCopy.PERF_PARTIAL_NOTICE)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Heavy files (6)' }))
    expect(onWeight).toHaveBeenLastCalledWith(undefined)
    await user.click(screen.getByRole('button', { name: 'Heaviest first' }))
    expect(onSort).toHaveBeenLastCalledWith('default')
  })
})

describe('PerfBadge', () => {
  it('shows Heavy and Very heavy badges and renders nothing for normal, unmeasured, or perf-off packages', () => {
    const item = makeItem(null)

    const heavyRender = render(
      <PerfBadge
        item={item}
        pkg={makePkg({ weight: 'heavy', why: ['mesh'], meshPoints: 28_000, triangles: null, pictureSide: null, pictureBytes: null })}
      />
    )
    expect(screen.getByText('Heavy')).toBeInTheDocument()
    heavyRender.unmount()

    const veryHeavyRender = render(
      <PerfBadge
        item={item}
        pkg={makePkg({ weight: 'very-heavy', why: ['picture'], meshPoints: null, triangles: null, pictureSide: 8192, pictureBytes: 12000 })}
      />
    )
    expect(screen.getByText('Very heavy')).toBeInTheDocument()
    veryHeavyRender.unmount()

    for (const pkg of [
      undefined,
      makePkg(null),
      makePkg({ weight: null, why: [], meshPoints: null, triangles: null, pictureSide: null, pictureBytes: null }),
      makePkg({ weight: 'normal', why: [], meshPoints: 3_000, triangles: null, pictureSide: 1024, pictureBytes: 5000 })
    ]) {
      const { container } = render(<PerfBadge item={item} pkg={pkg} />)
      expect(container.firstChild).toBeNull()
      cleanup()
    }
  })
})

describe('PerfDetail', () => {
  it('renders nothing when perf is off (both pkg.perf and item.perf are null)', () => {
    const { container } = render(<PerfDetail item={makeItem(null)} pkg={makePkg(null)} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows the plain unmeasured note when perf is on but weight is null', () => {
    const unmeasured: CcPerfFacts = {
      weight: null,
      why: [],
      meshPoints: null,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    }
    render(<PerfDetail item={makeItem(null)} pkg={makePkg(unmeasured)} />)
    expect(screen.getByText(perfCopy.PERF_UNMEASURED_TEXT)).toBeInTheDocument()
  })

  it('shows plain-language weight details, formatted points, triangles, and picture sizes without duplicating equal counts', () => {
    const itemFacts: CcPerfFacts = {
      weight: 'very-heavy',
      why: ['mesh'],
      meshPoints: 84_000,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    }
    const pkgFacts: CcPerfFacts = {
      weight: 'very-heavy',
      why: ['mesh'],
      meshPoints: 84_000,
      triangles: null,
      pictureSide: 4096,
      pictureBytes: 5_242_880
    }

    const { rerender } = render(<PerfDetail item={makeItem(itemFacts)} pkg={makePkg(pkgFacts)} />)
    expect(screen.getByText(/This file is very heavy\./)).toBeInTheDocument()
    expect(screen.getByText("This item's shape: about 84,000 points")).toBeInTheDocument()
    expect(screen.queryByText(/Largest shape in this file/)).toBeNull()
    expect(screen.getByText('Largest picture: 4096 × 4096')).toBeInTheDocument()
    expect(screen.getByText('Pictures in this file: 5.0 MB')).toBeInTheDocument()

    // Merged object file where the file's heaviest object has more triangles than the selected item
    rerender(
      <PerfDetail
        item={makeItem(
          { weight: 'normal', why: [], meshPoints: null, triangles: 4_000, pictureSide: null, pictureBytes: null },
          { kind: 'object', name: 'Side Table' }
        )}
        pkg={makePkg({
          weight: 'heavy',
          why: ['mesh'],
          meshPoints: null,
          triangles: 32_000,
          pictureSide: 2048,
          pictureBytes: 1_048_576
        })}
      />
    )
    expect(screen.getByText(/This file is heavy\./)).toBeInTheDocument()
    expect(screen.getByText("This item's shape: about 4,000 triangles")).toBeInTheDocument()
    expect(screen.getByText('Largest object shape in this file: about 32,000 triangles')).toBeInTheDocument()
  })
})

describe('CcInspectorScreen integration with perf on', () => {
  it('wires PerfControls to ccinspector:items weight/sort params and renders PerfBadge and PerfDetail', async () => {
    const user = userEvent.setup()
    const heavyPkg = makePkg({
      weight: 'heavy',
      why: ['mesh'],
      meshPoints: 28_000,
      triangles: null,
      pictureSide: 4096,
      pictureBytes: 2_097_152
    })
    const heavyItem = makeItem({
      weight: 'heavy',
      why: ['mesh'],
      meshPoints: 28_000,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    })

    const api = fakeApi({
      'ccinspector:status': { status: 'ok', building: false, snapshot: makeSummary() },
      'ccinspector:items': {
        status: 'ok',
        total: 1,
        page: 0,
        items: [heavyItem],
        packages: [heavyPkg]
      },
      'ccinspector:thumbnail': { status: 'none' }
    })

    render(
      <ApiProvider value={api}>
        <NavProvider initial={{ screen: 'cc-inspector' }}>
          <CcInspectorScreen />
        </NavProvider>
      </ApiProvider>
    )

    await screen.findByText('Layered Waves Hair')
    expect(screen.getByText('Heavy')).toBeInTheDocument()

    // Filter by heavy files
    await user.click(screen.getByRole('button', { name: 'Heavy files (6)' }))
    await waitFor(() => {
      const last = api.calls.filter((c) => c.channel === 'ccinspector:items').at(-1)
      expect(last?.req).toMatchObject({ filter: { weight: 'heavy' } })
    })

    // Filter by very heavy files
    await user.click(screen.getByRole('button', { name: 'Very heavy files (2)' }))
    await waitFor(() => {
      const last = api.calls.filter((c) => c.channel === 'ccinspector:items').at(-1)
      expect(last?.req).toMatchObject({ filter: { weight: 'very-heavy' } })
    })

    // Toggle heaviest first sort
    await user.click(screen.getByRole('button', { name: 'Heaviest first' }))
    await waitFor(() => {
      const last = api.calls.filter((c) => c.channel === 'ccinspector:items').at(-1)
      expect(last?.req).toMatchObject({ sort: 'heaviest' })
    })

    // Click item tile to inspect PerfDetail
    await user.click(screen.getByText('Layered Waves Hair'))
    expect(await screen.findByText(/This file is heavy\./)).toBeInTheDocument()
    expect(screen.getByText(/test one change in a copy of your save/)).toBeInTheDocument()
    expect(screen.getByText("This item's shape: about 28,000 points")).toBeInTheDocument()
    expect(screen.getByText('Largest picture: 4096 × 4096')).toBeInTheDocument()
  })
})

describe('copy/ccperf plain-language & banned-word rules (§6)', () => {
  it('contains zero banned technical jargon, file paths, or broken/crash wording across every string', () => {
    const samples: string[] = [
      perfCopy.measuringLabel(5, 20),
      perfCopy.measuringLabel(5, null),
      perfCopy.PERF_HEAVY_FILTER_LABEL,
      perfCopy.PERF_VERY_HEAVY_FILTER_LABEL,
      perfCopy.PERF_SORT_HEAVIEST_LABEL,
      perfCopy.PERF_PARTIAL_NOTICE,
      perfCopy.PERF_UNMEASURED_TEXT,
      perfCopy.weightBadgeLabel('heavy')!,
      perfCopy.weightBadgeLabel('very-heavy')!,
      perfCopy.weightSummary('normal', []),
      perfCopy.weightSummary('heavy', ['mesh']),
      perfCopy.weightSummary('heavy', ['picture']),
      perfCopy.weightSummary('heavy', ['mesh', 'picture']),
      perfCopy.weightSummary('very-heavy', ['mesh']),
      perfCopy.weightSummary('very-heavy', ['picture']),
      perfCopy.weightSummary('very-heavy', ['mesh', 'picture']),
      perfCopy.formatMeshPoints(84_000),
      perfCopy.formatTriangles(32_000),
      perfCopy.formatPictureSide(4096),
      perfCopy.formatPictureBytes(512),
      perfCopy.formatPictureBytes(20_480),
      perfCopy.formatPictureBytes(12_500_000),
      perfCopy.itemShapePointsLine(84_000),
      perfCopy.fileShapePointsLine(84_000),
      perfCopy.itemShapeTrianglesLine(32_000),
      perfCopy.fileShapeTrianglesLine(32_000),
      perfCopy.largestPictureLine(4096),
      perfCopy.pictureStorageLine(12_500_000)
    ]

    const bannedPatterns: Array<[RegExp, string]> = [
      [/\bgeom\b/i, 'GEOM'],
      [/\bmlod\b/i, 'MLOD'],
      [/\bmodl\b/i, 'MODL'],
      [/\blrle\b/i, 'LRLE'],
      [/\brle2\b/i, 'RLE2'],
      [/\brles\b/i, 'RLES'],
      [/\bdst\b/i, 'DST'],
      [/\bdbpf\b/i, 'DBPF'],
      [/\bcasp\b/i, 'CASP'],
      [/polygon\s+buffer/i, 'polygon buffer'],
      [/\bvert(?:ex|ices)\b/i, 'vertex'],
      [/\blod\b/i, 'LOD'],
      [/\bindex\b/i, 'index'],
      [/\bflag\b/i, 'flag'],
      [/\bbit\b/i, 'bit'],
      [/\bhash\b/i, 'hash'],
      [/\bjournal\b/i, 'journal'],
      [/\bstaging\b/i, 'staging'],
      [/\b(?:broken|bad|crash(?:es|ing)?|corrupt(?:ed)?|fault)\b/i, 'broken/bad/crash'],
      [/[\\/]/, 'path separator']
    ]

    for (const text of samples) {
      for (const [rx, label] of bannedPatterns) {
        expect(rx.test(text), `"${text}" matched banned pattern ${label}`).toBe(false)
      }
    }
  })
})
