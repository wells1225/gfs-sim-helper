import type { IsoTime } from '../../shared/model.ts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { formatBytes } from '../fixes/words.ts'

export interface SaveFactPoint {
  bytes: number
  modifiedAt: IsoTime
}

export interface SaveFactSlot {
  /** 8 lowercase hex digits from Slot_XXXXXXXX. */
  slot: string
  /** Live save file stats, or null when only earlier version files exist. */
  now: SaveFactPoint | null
  /** Up to 5 entries; index N corresponds to .verN (newest to oldest). Null when absent. */
  earlier: readonly (SaveFactPoint | null)[]
  /** Optional save-copy history points (de-duplicated, newest first). Plain sizes and dates only. */
  copies?: readonly SaveFactPoint[]
}

export interface SaveFactsProps {
  /** Slots ordered newest first. Source-agnostic: works with SaveHealthReport adapter or stat-only scan facts. */
  slots: readonly SaveFactSlot[]
  /** When true, adds a plain notice that sizes may be changing while the game is open. */
  gameRunning?: boolean
  /** Optional plain folder totals line (counts and sizes only). */
  showTotals?: boolean
}

/**
 * Plain factual copy for SaveFacts (v100-opus-15 §3.7).
 * Strictly sizes, dates, and counts — zero verdicts, thresholds, or advice.
 */
export const SAVE_FACTS_COPY = {
  heading: 'Your saves over time',
  subline: 'Sizes and dates only. The app does not open your save files.',
  gameRunningNote: 'The game is open, so these sizes may still be changing.',
  emptyNote: 'No save files in this folder yet.',
  tableCaption: 'Save file sizes and dates',
  colSave: 'Save',
  colNow: 'Now',
  colEarlier: 'Earlier versions',
  colCopies: 'Saved copies',
  notThere: 'Not there',
  none: 'None',
  unknownDate: 'Unknown date'
} as const

/** Formats a hex slot id (e.g. '00000002' or '0000000a') into a plain label ('Save 2', 'Save 10'). */
export function formatSlotLabel(slot: string): string {
  const parsed = Number.parseInt(slot, 16)
  if (!Number.isFinite(parsed) || parsed < 0 || !/^[0-9a-f]+$/i.test(slot)) {
    return `Save ${slot}`
  }
  return `Save ${parsed.toLocaleString('en-US')}`
}

/** Formats an ISO timestamp as plain readable text (no slashes, never tooltip-only). */
export function formatSaveDate(iso: IsoTime): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return SAVE_FACTS_COPY.unknownDate
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date)
}

function formatVersionCount(count: number): string {
  return count === 1 ? '1 earlier version' : `${count.toLocaleString('en-US')} earlier versions`
}

function formatCopyCount(count: number): string {
  return count === 1 ? '1 saved copy' : `${count.toLocaleString('en-US')} saved copies`
}

function formatTotalsLine(slots: readonly SaveFactSlot[]): string {
  let liveCount = 0
  let liveBytes = 0
  let versionCount = 0
  let versionBytes = 0

  for (const slot of slots) {
    if (slot.now !== null) {
      liveCount += 1
      liveBytes += slot.now.bytes
    }
    for (const point of slot.earlier) {
      if (point === null) continue
      versionCount += 1
      versionBytes += point.bytes
    }
  }

  const saveWord = liveCount === 1 ? 'save' : 'saves'
  const versionWord = versionCount === 1 ? 'file' : 'files'
  if (versionCount === 0) {
    return `${liveCount.toLocaleString('en-US')} ${saveWord}, ${formatBytes(liveBytes)}.`
  }
  return `${liveCount.toLocaleString('en-US')} ${saveWord}, ${formatBytes(liveBytes)}. Earlier versions: ${versionCount.toLocaleString('en-US')} ${versionWord}, ${formatBytes(versionBytes)}.`
}

function PointText({ point }: { point: SaveFactPoint }) {
  return (
    <span className="tabular-nums">
      <span>{formatBytes(point.bytes)}</span>{' '}
      <time dateTime={point.modifiedAt} className="text-muted-foreground">
        ({formatSaveDate(point.modifiedAt)})
      </time>
    </span>
  )
}

function EarlierList({ earlier }: { earlier: readonly (SaveFactPoint | null)[] }) {
  const present = earlier.filter((point): point is SaveFactPoint => point !== null)
  if (present.length === 0) {
    return <span className="text-muted-foreground">{SAVE_FACTS_COPY.none}</span>
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground tabular-nums">
        {formatVersionCount(present.length)}
      </span>
      <ul className="flex flex-col gap-0.5 text-sm">
        {present.map((point, index) => (
          <li key={`${point.modifiedAt}-${point.bytes}-${index}`}>
            <PointText point={point} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function CopiesList({ copies }: { copies: readonly SaveFactPoint[] | undefined }) {
  if (copies === undefined || copies.length === 0) {
    return <span className="text-muted-foreground">{SAVE_FACTS_COPY.none}</span>
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground tabular-nums">
        {formatCopyCount(copies.length)}
      </span>
      <ul className="flex flex-col gap-0.5 text-sm">
        {copies.map((point, index) => (
          <li key={`${point.modifiedAt}-${point.bytes}-${index}`}>
            <PointText point={point} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Verdict-free save facts display (v100-opus-15 §3.7).
 * Shows plain sizes, dates, earlier `.ver` counts, and optional saved-copy points ONLY.
 * Makes zero IPC calls; renders a semantic `<table>` at >= 520px and `<dl>` cards below 520px.
 */
export function SaveFacts({ slots, gameRunning = false, showTotals = false }: SaveFactsProps) {
  const hasCopies = slots.some((slot) => (slot.copies?.length ?? 0) > 0)

  return (
    <Card data-testid="save-facts">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{SAVE_FACTS_COPY.heading}</CardTitle>
        <CardDescription>{SAVE_FACTS_COPY.subline}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 pt-0">
        {gameRunning && (
          <p className="text-sm text-muted-foreground" data-testid="save-facts-game-running">
            {SAVE_FACTS_COPY.gameRunningNote}
          </p>
        )}

        {showTotals && slots.length > 0 && (
          <p className="text-sm text-muted-foreground tabular-nums" data-testid="save-facts-totals">
            {formatTotalsLine(slots)}
          </p>
        )}

        {slots.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="save-facts-empty">
            {SAVE_FACTS_COPY.emptyNote}
          </p>
        ) : (
          <>
            {/* Wide layout (>= 520px): accessible semantic table */}
            <div className="hidden min-[520px]:block">
              <table className="w-full border-collapse text-left text-sm" data-testid="save-facts-table">
                <caption className="sr-only">{SAVE_FACTS_COPY.tableCaption}</caption>
                <thead>
                  <tr className="border-b border-border text-xs font-medium text-muted-foreground">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {SAVE_FACTS_COPY.colSave}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {SAVE_FACTS_COPY.colNow}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {SAVE_FACTS_COPY.colEarlier}
                    </th>
                    {hasCopies && (
                      <th scope="col" className="py-2 font-medium">
                        {SAVE_FACTS_COPY.colCopies}
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {slots.map((slot) => (
                    <tr key={slot.slot} className="align-top">
                      <th scope="row" className="py-2.5 pr-3 font-medium whitespace-nowrap">
                        {formatSlotLabel(slot.slot)}
                      </th>
                      <td className="py-2.5 pr-3">
                        {slot.now !== null ? (
                          <PointText point={slot.now} />
                        ) : (
                          <span className="text-muted-foreground">{SAVE_FACTS_COPY.notThere}</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3">
                        <EarlierList earlier={slot.earlier} />
                      </td>
                      {hasCopies && (
                        <td className="py-2.5">
                          <CopiesList copies={slot.copies} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Narrow layout (< 520px): stacked definition lists, zero horizontal overflow */}
            <div className="flex flex-col gap-3 min-[520px]:hidden" data-testid="save-facts-list">
              {slots.map((slot) => (
                <dl
                  key={slot.slot}
                  className="flex flex-col gap-1.5 rounded-md border border-border p-3 text-sm"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <dt className="text-xs font-medium text-muted-foreground">{SAVE_FACTS_COPY.colSave}</dt>
                    <dd className="font-medium">{formatSlotLabel(slot.slot)}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs font-medium text-muted-foreground">{SAVE_FACTS_COPY.colNow}</dt>
                    <dd>
                      {slot.now !== null ? (
                        <PointText point={slot.now} />
                      ) : (
                        <span className="text-muted-foreground">{SAVE_FACTS_COPY.notThere}</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs font-medium text-muted-foreground">{SAVE_FACTS_COPY.colEarlier}</dt>
                    <dd>
                      <EarlierList earlier={slot.earlier} />
                    </dd>
                  </div>
                  {hasCopies && (
                    <div className="flex flex-col gap-0.5">
                      <dt className="text-xs font-medium text-muted-foreground">{SAVE_FACTS_COPY.colCopies}</dt>
                      <dd>
                        <CopiesList copies={slot.copies} />
                      </dd>
                    </div>
                  )}
                </dl>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
