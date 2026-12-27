import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import {
  formatSaveDate,
  formatSlotLabel,
  SAVE_FACTS_COPY,
  SaveFacts,
  type SaveFactSlot
} from './SaveFacts.tsx'

afterEach(() => {
  vi.unstubAllEnvs()
  cleanup()
})

const BANNED_VERDICT_WORDS = [
  /\bcrash(?:es|ed|ing)?\b/i,
  /\bbroken\b/i,
  /\bbreak(?:s|ing)?\b/i,
  /\bcorrupt(?:ed|ion|s)?\b/i,
  /\bdamag(?:ed|e|ing)\b/i,
  /\bcaus(?:e|es|ed|ing)\b/i,
  /\bshould\b/i,
  /\bmust\b/i,
  /\bbad\b/i,
  /\bproblem(?:s)?\b/i,
  /\bfault(?:s)?\b/i,
  /\berror(?:s)?\b/i,
  /\bfix(?:es|ed|ing)?\b/i,
  /\bdelete(?:d|s)?\b/i,
  /\bremove(?:d|s)?\b/i,
  /\btoo big\b/i,
  /\btoo many\b/i,
  /\bgrowing\b/i,
  /\bbloat(?:ed)?\b/i,
  /\bwarn(?:ing|s)?\b/i,
  /\bdanger(?:ous)?\b/i,
  /\b(?:un)?healthy\b/i
]

const BANNED_PATH_LIKE = [/[/\\]/, /\.package\b/i, /\.save\b/i]

function collectText(root: HTMLElement): string {
  const parts: string[] = []
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent?.trim()
      if (value) parts.push(value)
      return
    }
    for (const child of node.childNodes) {
      walk(child)
    }
  }
  walk(root)
  return parts.join(' ')
}

function assertPlainFactsOnly(text: string, label: string): void {
  for (const pattern of BANNED_VERDICT_WORDS) {
    expect(text, `${label} matched banned verdict pattern ${pattern}`).not.toMatch(pattern)
  }
  for (const pattern of BANNED_PATH_LIKE) {
    expect(text, `${label} matched banned path-like pattern ${pattern}`).not.toMatch(pattern)
  }
}

const SAMPLE_SLOTS: SaveFactSlot[] = [
  {
    slot: '00000002',
    now: { bytes: 18_500_000, modifiedAt: new Date(2026, 11, 6, 12).toISOString() },
    earlier: [
      { bytes: 16_000_000, modifiedAt: new Date(2026, 11, 5, 12).toISOString() },
      { bytes: 14_200_000, modifiedAt: new Date(2026, 11, 4, 12).toISOString() },
      null,
      null,
      null
    ],
    copies: [{ bytes: 12_000_000, modifiedAt: '2026-11-10T09:00:00.000Z' }]
  },
  {
    slot: '0000000a',
    now: null,
    earlier: [{ bytes: 5_242_880, modifiedAt: '2026-12-01T10:00:00.000Z' }, null, null, null, null]
  }
]

describe('SaveFacts (v100-opus-15 §3.7)', () => {
  it('renders plain sizes, dates, .ver counts, and copy points with semantic table and narrow dl markup', () => {
    render(<SaveFacts slots={SAMPLE_SLOTS} showTotals />)

    expect(screen.getByText(SAVE_FACTS_COPY.heading)).toBeTruthy()
    expect(
      screen.getByText('This check reads file sizes and dates only. It does not open your save files.')
    ).toBeTruthy()

    const table = screen.getByTestId('save-facts-table')
    expect(table.querySelector('caption')?.textContent).toBe(SAVE_FACTS_COPY.tableCaption)

    const colHeaders = [...table.querySelectorAll('thead th[scope="col"]')].map((th) => th.textContent)
    expect(colHeaders).toEqual(['Save', 'Now', 'Earlier versions', 'Saved copies'])

    const rowHeaders = [...table.querySelectorAll('tbody th[scope="row"]')].map((th) => th.textContent)
    expect(rowHeaders).toEqual(['Save 2', 'Save 10'])

    const tableQueries = within(table)
    expect(tableQueries.getByText('17.6 MB')).toBeTruthy()
    expect(tableQueries.getByText('(Dec 6, 2026)')).toBeTruthy()
    expect(tableQueries.getByText('2 earlier versions')).toBeTruthy()
    expect(tableQueries.getByText('1 saved copy')).toBeTruthy()
    expect(tableQueries.getByText('Not there')).toBeTruthy()
    expect(tableQueries.getByText('1 earlier version')).toBeTruthy()

    // Dates are rendered as visible <time> text, never tooltip-only title attributes
    const times = table.querySelectorAll('time')
    expect(times.length).toBeGreaterThanOrEqual(4)
    for (const el of times) {
      expect(el.getAttribute('dateTime')).toBeTruthy()
      expect(el.textContent?.trim().length).toBeGreaterThan(0)
      expect(el.getAttribute('title')).toBeNull()
    }

    // Narrow <dl> markup also renders one <dl> per slot
    const list = screen.getByTestId('save-facts-list')
    expect(list.querySelectorAll('dl')).toHaveLength(2)

    // Plain folder totals line
    expect(screen.getByTestId('save-facts-totals').textContent).toContain('1 save, 17.6 MB.')
    expect(screen.getByTestId('save-facts-totals').textContent).toContain('Earlier versions: 3 files')
  })

  it('makes zero IPC calls when mounted inside ApiProvider', () => {
    const api = fakeApi()
    render(
      <ApiProvider value={api}>
        <SaveFacts slots={SAMPLE_SLOTS} gameRunning showTotals />
      </ApiProvider>
    )
    expect(api.calls).toEqual([])
  })

  it('shows the calm game-running line when gameRunning is true and an empty note when slots is empty', () => {
    const { rerender } = render(<SaveFacts slots={SAMPLE_SLOTS} gameRunning />)
    expect(screen.getByTestId('save-facts-game-running').textContent).toBe(SAVE_FACTS_COPY.gameRunningNote)

    rerender(<SaveFacts slots={[]} gameRunning={false} />)
    expect(screen.queryByTestId('save-facts-game-running')).toBeNull()
    expect(screen.getByTestId('save-facts-empty').textContent).toBe(SAVE_FACTS_COPY.emptyNote)
    expect(screen.queryByTestId('save-facts-table')).toBeNull()
  })

  it('omits the Saved copies column when no slot carries copy points', () => {
    const withoutCopies: SaveFactSlot[] = [
      {
        slot: '00000002',
        now: { bytes: 10_485_760, modifiedAt: '2026-12-06T12:00:00.000Z' },
        earlier: [null, null, null, null, null]
      }
    ]
    render(<SaveFacts slots={withoutCopies} />)
    const table = screen.getByTestId('save-facts-table')
    const colHeaders = [...table.querySelectorAll('thead th[scope="col"]')].map((th) => th.textContent)
    expect(colHeaders).toEqual(['Save', 'Now', 'Earlier versions'])
    expect(within(table).getByText('None')).toBeTruthy()
  })

  it('formats slot labels and dates cleanly', () => {
    expect(formatSlotLabel('00000002')).toBe('Save 2')
    expect(formatSlotLabel('0000000a')).toBe('Save 10')
    expect(formatSaveDate(new Date(2026, 11, 6, 12).toISOString())).toBe('Dec 6, 2026')
    expect(formatSaveDate('not-a-date')).toBe(SAVE_FACTS_COPY.unknownDate)
  })

  it('shows the local calendar day for an evening save after midnight UTC', () => {
    vi.stubEnv('TZ', 'America/Denver')
    expect(formatSaveDate('2026-12-07T02:00:00.000Z')).toBe('Dec 6, 2026')
  })

  it('contains zero verdict or blame words across all static copy and rendered states', () => {
    for (const [key, value] of Object.entries(SAVE_FACTS_COPY)) {
      assertPlainFactsOnly(value, `SAVE_FACTS_COPY.${key}`)
    }

    const { container, rerender } = render(<SaveFacts slots={SAMPLE_SLOTS} gameRunning showTotals />)
    assertPlainFactsOnly(collectText(container), 'rendered SaveFacts with slots + gameRunning + totals')

    rerender(<SaveFacts slots={[]} />)
    assertPlainFactsOnly(collectText(container), 'rendered SaveFacts empty state')

    // Verify the banned-word list itself catches verdicts and raw filenames
    for (const sample of [
      'This save may crash the game',
      'This save is broken',
      'Possible corrupt save',
      'Your save looks damaged',
      'Large saves cause lag',
      'You should delete old saves',
      'Slot_00000002.save'
    ]) {
      expect(() => assertPlainFactsOnly(sample, sample)).toThrow()
    }
  })
})
