import { AlertTriangle, ChevronRight, Code2, Info, Loader2, Package, Search, ShieldAlert, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { DisabledGroup, FixRefusal, IsoTime, JournalEntry, ModFile, ModGroup, Progress, Scan } from '../../shared/model.ts'
import { CountPop, Skeleton, StatusText } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Input } from '../components/ui/input.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { Switch } from '../components/ui/switch.tsx'
import { useNav } from '../nav.tsx'
import { useSession } from '../session.tsx'
import { FILE_LIST_CAP, applyModsView, summarizeMods, type ModsFilter, type ModsSort } from './mods-filter.ts'
import { DownloadsInbox } from './DownloadsInbox.tsx'
import { HISTORY_UNAVAILABLE, isReadableDisabledGroup, splitHistory } from './history-readability.ts'
import { useOptionalApi } from './optional-api.ts'
import {
  LOAD_FAILED_COPY,
  UNEXPECTED_COPY,
  formatBytes,
  formatEntryTimestamp,
  progressCopy,
  refusalMessage,
  setAsideRefusalMessage
} from './words.ts'

interface ModListItem {
  groupId: string
  label: string
  enabled: boolean
  hasScript: boolean
  source: ModGroup['source'] | null
  fileCount: number | null
  bytes: number | null
  disabledEntry: DisabledGroup | null
  /** A set-aside or put-back of this mod stopped partway: History sorts it out, so there is no switch. */
  needsAttention: boolean
  /** The group's files from the check-up. Empty for a row known only from History. */
  files: ModFile[]
}

// Keep file searches and sorting stable for a row just moved out of the scanned inventory.
type AsideRow = DisabledGroup & {
  details?: Pick<ModListItem, 'hasScript' | 'source' | 'fileCount' | 'bytes' | 'files'>
}

interface Toggle {
  groupId: string
  label: string
  targetEnabled: boolean
  entryId?: string
}

function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

const FILTER_LABELS: Record<ModsFilter, string> = {
  all: 'All',
  scripts: 'Script mods',
  'older-than-update': 'Older than game update',
  'set-aside': 'Set aside'
}

const SORT_LABELS: Record<ModsSort, string> = {
  name: 'Name (A-Z)',
  largest: 'Largest first',
  oldest: 'Oldest first'
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

function formatFileDate(iso: IsoTime): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

/** The id of a row's file list. The row's place keeps it unique: two group ids can differ only in punctuation. */
function fileListId(index: number): string {
  return `mods-files-${index}`
}

function dismissModUndos() {
  for (const { id } of toast.getToasts()) {
    if (typeof id === 'string' && id.startsWith('mods-undo-')) toast.dismiss(id)
  }
}

export function ModsScreen() {
  const api = useOptionalApi()
  const { scan, setScan } = useSession()
  const { go, route } = useNav()

  const [disabled, setDisabled] = useState<AsideRow[]>([])
  /** Every set-aside entry for one group: the stuck ones get a row, and the done ones give a script mark. */
  const [groupEntries, setGroupEntries] = useState<JournalEntry[]>([])
  const [unavailable, setUnavailable] = useState<JournalEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [query, setQuery] = useState(route.screen === 'mods' ? route.query ?? '' : '')
  const [filter, setFilter] = useState<ModsFilter>('all')
  const [sort, setSort] = useState<ModsSort>('name')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [refusalState, setRefusalState] = useState<(Toggle & { refusal: FixRefusal | 'unexpected' }) | null>(null)
  const stale = refusalState?.refusal !== 'unexpected' && refusalState?.refusal.why === 'out-of-date'

  const mountedRef = useRef(true)
  const busyRef = useRef<{ scan: Scan | null } | null>(null)
  const latest = useRef({ scan, disabled, stale })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const recoveryRef = useRef<HTMLButtonElement>(null)
  const refusalRef = useRef<HTMLDivElement>(null)
  const focusAfterRef = useRef<string | null>(null)
  const undoButtonRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const { scan: leaving, stale } = latest.current
      // A different screen must not use the old inventory while a change or its check-up is pending.
      if (leaving && (busyRef.current?.scan === leaving || stale)) {
        setScan((prev) => (prev === leaving ? null : prev))
      }
      dismissModUndos()
    }
  }, [setScan])

  const loadDisabled = useCallback(async () => {
    if (!api) {
      setLoading(false)
      return
    }
    const start = latest.current.scan
    try {
      // Each half is kept on its own: a failed load must never look like an empty list, or hide the half that loaded.
      const [list, journal] = await Promise.allSettled([api.invoke('groups:disabled'), api.invoke('journal:list')])
      if (!mountedRef.current || latest.current.scan !== start) return
      if (list.status === 'fulfilled') {
        setDisabled(list.value)
      }
      if (journal.status === 'fulfilled') {
        const history = splitHistory(journal.value)
        setGroupEntries(history.readable.filter((e) => e.action === 'disable-group' && typeof e.groupId === 'string'))
        setUnavailable(history.unavailable)
      }
      setLoadFailed(list.status === 'rejected' || journal.status === 'rejected')
    } finally {
      if (mountedRef.current && latest.current.scan === start) {
        setLoading(false)
      }
    }
  }, [api])

  // A toast can outlive several switches. Use the latest committed check-up and entry for Undo.
  useLayoutEffect(() => {
    const previous = latest.current.scan
    latest.current = { scan, disabled, stale }
    if (scan && !sameFolder(scan.folder.path, previous?.folder.path ?? '')) {
      dismissModUndos()
      focusAfterRef.current = null
      undoButtonRef.current = null
      setDisabled([])
      setGroupEntries([])
      setRefusalState(null)
      setRefreshFailed(false)
      setLoading(true)
      void loadDisabled()
    }
  }, [scan, disabled, stale, loadDisabled])

  useEffect(() => {
    void loadDisabled()
  }, [loadDisabled])

  // A button that was just used can go away (Try again, a row that moved back to Mods), so keep keyboard focus.
  useEffect(() => {
    const target = focusAfterRef.current
    if (target === null || busyGroupId !== null || loading) return
    focusAfterRef.current = null
    const active = document.activeElement
    // Sonner keeps the clicked Undo focused while it fades. Only that button belongs to this refusal.
    const fromUndo = refusalState !== null && active === undoButtonRef.current
    undoButtonRef.current = null
    // Some runtimes leave focus on the now-disabled switch. Respect a move to any usable control.
    if (active && active !== document.body && !active.matches(':disabled') && !fromUndo) return
    if (recoveryRef.current && (stale || refreshFailed)) {
      recoveryRef.current.focus()
      return
    }
    const control = target ? document.getElementById(`mods-control-${target}`) : null
    if (control instanceof HTMLElement && !control.hasAttribute('disabled')) control.focus({ preventScroll: fromUndo })
    else headingRef.current?.focus()
  }, [busyGroupId, loading, loadFailed, disabled, groupEntries, stale, refreshFailed, refusalState])

  // Reveal a new refusal once, without moving focus to Try again or following later filter changes.
  useEffect(() => {
    const alert = refusalRef.current
    if (!refusalState || !alert) return
    const active = document.activeElement
    const onSwitch = active?.id === `mods-control-${refusalState.groupId}`
    if (active && active !== document.body && active !== headingRef.current && !onSwitch && !alert.contains(active)) return
    const { top, bottom } = alert.getBoundingClientRect()
    if (top < 0 || bottom > window.innerHeight) {
      alert.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
  }, [refusalState])

  useEffect(() => {
    if (!api || !busyGroupId) {
      setProgress(null)
      return
    }
    return api.onProgress((p) => {
      if (mountedRef.current && (p.task === 'backup' || p.task === 'fix')) {
        setProgress(p)
      }
    })
  }, [api, busyGroupId])

  const { items, incomplete } = useMemo(() => {
    const entriesById = new Map(groupEntries.map((e) => [e.id, e]))
    const disabledById = new Map<string, AsideRow>()
    // Neither the scan nor the set-aside list should reintroduce a switch for
    // a change we can't read. A finished undo no longer affects the mod.
    const unavailableIds = new Set(unavailable.map((entry) => entry.id))
    const unavailableGroups = new Set<string>()
    let incomplete = unavailable.length > 0
    for (const entry of disabled) {
      if (!isReadableDisabledGroup(entry) || unavailableIds.has(entry.entryId)) {
        incomplete = true
        if (typeof entry?.groupId === 'string') unavailableGroups.add(entry.groupId)
      } else {
        disabledById.set(entry.groupId, entry)
      }
    }
    for (const entry of unavailable) {
      if (entry.action !== 'disable-group' || typeof entry.groupId !== 'string' || entry.status === 'undone') continue
      const current = disabledById.get(entry.groupId)
      const folder = scan?.folder.path ?? (current && entriesById.get(current.entryId)?.folderPath)
      if (folder && typeof entry.folderPath === 'string' && !sameFolder(entry.folderPath, folder)) continue
      unavailableGroups.add(entry.groupId)
    }

    const stuckById = new Map<string, JournalEntry>()
    for (const entry of groupEntries) {
      if (entry.status !== 'needs-attention' && entry.status !== 'in-progress') continue
      if (entry.groupId === null || stuckById.has(entry.groupId)) continue
      if (scan && !sameFolder(entry.folderPath, scan.folder.path)) continue
      stuckById.set(entry.groupId, entry)
    }

    const combined: ModListItem[] = []
    const seen = new Set<string>()

    if (scan) {
      const filesByGroup = new Map<string, ModFile[]>()
      for (const file of scan.inventory.files) {
        const list = filesByGroup.get(file.groupId)
        if (list) list.push(file)
        else filesByGroup.set(file.groupId, [file])
      }
      for (const group of scan.inventory.groups) {
        if (unavailableGroups.has(group.id)) continue
        seen.add(group.id)
        const disabledEntry = disabledById.get(group.id) ?? null
        combined.push({
          groupId: group.id,
          label: group.label,
          enabled: disabledEntry === null,
          hasScript: group.hasScript,
          source: group.source,
          fileCount: group.files.length,
          bytes: group.bytes,
          disabledEntry,
          needsAttention: stuckById.has(group.id),
          files: filesByGroup.get(group.id) ?? []
        })
      }
    }

    for (const entry of disabledById.values()) {
      if (seen.has(entry.groupId) || unavailableGroups.has(entry.groupId)) continue
      combined.push({
        groupId: entry.groupId,
        label: entry.label,
        enabled: false,
        hasScript: entriesById.get(entry.entryId)?.hasScript ?? false,
        source: entry.groupId.startsWith('cf:') ? 'curseforge' : null,
        fileCount: null,
        bytes: null,
        disabledEntry: entry,
        needsAttention: stuckById.has(entry.groupId),
        files: [],
        ...entry.details
      })
      seen.add(entry.groupId)
    }

    for (const [groupId, entry] of stuckById) {
      if (seen.has(groupId)) continue
      combined.push({
        groupId,
        label: entry.groupLabel ?? 'A mod',
        enabled: false,
        hasScript: entry.hasScript,
        source: groupId.startsWith('cf:') ? 'curseforge' : null,
        fileCount: null,
        bytes: null,
        disabledEntry: null,
        needsAttention: true,
        files: []
      })
    }

    return { items: combined, incomplete }
  }, [disabled, scan, groupEntries, unavailable])

  const gameUpdatedAt = scan?.facts.gameUpdatedAt ?? null
  // The update filter is only offered when the update date is known; a filter that went away falls back to All.
  const activeFilter: ModsFilter = filter === 'older-than-update' && gameUpdatedAt === null ? 'all' : filter
  const filterChoices: ModsFilter[] =
    gameUpdatedAt === null ? ['all', 'scripts', 'set-aside'] : ['all', 'scripts', 'older-than-update', 'set-aside']

  const review = route.screen === 'mods' ? route.review : undefined
  const [reviewScanId, setReviewScanId] = useState(review?.scanId)
  const reviewIds = useMemo(() => review && reviewScanId && reviewScanId === scan?.id
    ? new Set(review.groupIds) : null, [reviewScanId, review, scan?.id])
  const rows = useMemo(
    () => applyModsView(reviewIds ? items.filter(item => reviewIds.has(item.groupId)) : items, { query, filter: activeFilter, sort, gameUpdatedAt }),
    [items, query, activeFilter, sort, gameUpdatedAt, reviewIds]
  )
  const summary = useMemo(() => summarizeMods(items), [items])

  const toggleFiles = useCallback((groupId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }, [])

  const activeCount = items.filter((i) => i.enabled).length
  const setAsideCount = items.filter((i) => !i.enabled).length

  async function refreshScan(start: Scan | null): Promise<Scan | null> {
    if (!api || !start?.folder.path) return null
    setRefreshing(true)
    try {
      const result = await api.invoke('scan:run', { folderPath: start.folder.path, symptom: start.symptom })
      if (result.status === 'done' && sameFolder(result.scan.folder.path, start.folder.path)) return result.scan
    } catch {
      // The change already happened. Offer a new check-up, never another attempt at the change.
    }
    return null
  }

  async function toggleGroup(item: Toggle, mode: 'toggle' | 'refresh' = 'toggle') {
    if (!api || busyRef.current || !mountedRef.current) return
    const { scan: start, stale } = latest.current
    if (stale && mode !== 'refresh') return
    const stillHere = () => mountedRef.current && latest.current.scan === start
    busyRef.current = { scan: start }
    setRefusalState(null)
    setProgress(null)
    focusAfterRef.current = item.groupId
    setBusyGroupId(item.groupId)

    try {
      const outcome =
        mode === 'refresh'
          ? null
          : item.targetEnabled && item.entryId
            ? await api.invoke('journal:undo', { entryId: item.entryId })
            : await api.invoke('fix:apply', {
                via: 'group',
                fix: item.targetEnabled ? 'enable-group' : 'disable-group',
                groupId: item.groupId
              })
      if (!stillHere()) return
      if (outcome?.status === 'refused') {
        setRefusalState({ ...item, refusal: outcome.refusal })
        return
      }

      // Undo invalidates main's scan. Set-aside can leave it populated with the old inventory.
      // Keep the switches locked and publish the new list and session together in either case.
      const fresh = await refreshScan(start)
      if (!stillHere()) return
      if (!outcome || outcome.status === 'stopped-part-way') {
        await loadDisabled()
        if (!stillHere()) return
      }
      setScan((prev) => (prev === start ? fresh : prev))
      // Carry an active comparison filter only through our own same-folder refresh.
      setReviewScanId((id) => (id && id === start?.id ? fresh?.id : undefined))
      setRefreshFailed(!!start && !fresh)
      if (!outcome) return

      if (outcome.status === 'stopped-part-way') {
        const action = item.targetEnabled ? `putting ${item.label} back` : `setting aside ${item.label}`
        toast.warning(`Stopped partway while ${action}`, {
          description: outcome.detail || 'Open History to review what moved.'
        })
        return
      }
      if (item.targetEnabled) {
        setDisabled((prev) => prev.filter((d) => d.groupId !== item.groupId))
        if (item.entryId) toast.dismiss(`mods-undo-${item.entryId}`)
        toast(`Put ${item.label} back in Mods`)
        return
      }

      const { entry } = outcome
      const row = items.find((i) => i.groupId === item.groupId)
      const aside: AsideRow = {
        groupId: item.groupId,
        label: entry.groupLabel ?? item.label,
        entryId: entry.id,
        at: entry.at,
        origin: entry.origin.by,
        details: row && {
          hasScript: row.hasScript,
          source: row.source,
          fileCount: row.fileCount,
          bytes: row.bytes,
          files: row.files
        }
      }
      setDisabled((prev) => [aside, ...prev.filter((d) => d.groupId !== item.groupId)])
      toast(`Set aside ${item.label}`, {
        id: `mods-undo-${entry.id}`,
        duration: 7000,
        description: 'Moved safely out of Mods. You can turn it back on anytime.',
        action: {
          label: 'Undo',
          onClick: (event) => {
            if (busyRef.current || latest.current.stale) {
              event.preventDefault()
              return
            }
            if (!latest.current.disabled.some((d) => d.entryId === entry.id)) return
            const button = event.currentTarget
            if (document.activeElement === button) {
              // Let Sonner restore its previous control now, before the player can move elsewhere.
              // Re-enter Undo from the body so its later blur or dismissal has no focus target to restore.
              button.blur()
              const restored = document.activeElement
              if (restored instanceof HTMLElement && restored !== document.body) restored.blur()
              button.focus({ preventScroll: true })
            }
            undoButtonRef.current = button
            void toggleGroup({ ...item, targetEnabled: true, entryId: entry.id })
          }
        }
      })
    } catch {
      if (stillHere()) setRefusalState({ ...item, refusal: 'unexpected' })
    } finally {
      busyRef.current = null
      if (mountedRef.current) {
        setRefreshing(false)
        setBusyGroupId(null)
      }
    }
  }

  const progressText = refreshing
    ? { heading: 'Refreshing your mod list…', detail: null, percent: null }
    : progressCopy(progress)

  const refusalInRows = refusalState !== null && rows.some(({ item }) => item.groupId === refusalState.groupId)

  function renderRefusal() {
    if (!refusalState) return null
    const copy =
      refusalState.refusal === 'unexpected'
        ? UNEXPECTED_COPY
        : refusalState.targetEnabled
          ? refusalMessage(refusalState.refusal)
          : setAsideRefusalMessage(refusalState.refusal, refusalState.label)
    const variant =
      copy.tone === 'destructive' ? 'destructive' : copy.tone === 'info' ? 'info' : 'warn'
    const Icon =
      copy.tone === 'destructive' ? ShieldAlert : copy.tone === 'info' ? Info : AlertTriangle
    return (
      <Alert ref={refusalRef} variant={variant} className={refusalInRows ? 'mt-2.5 scroll-my-2' : 'scroll-my-2'}>
        <div className="flex items-start gap-2.5">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-2 wrap-anywhere">
            <AlertTitle>{copy.title}</AlertTitle>
            <AlertDescription>{copy.detail}</AlertDescription>
            {stale && scan && (
              <div>
                <Button
                  ref={recoveryRef}
                  variant="outline"
                  size="sm"
                  onClick={() => void toggleGroup(refusalState, 'refresh')}
                >
                  Refresh mod list
                </Button>
              </div>
            )}
            {copy.canRetry && (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void toggleGroup({
                      groupId: refusalState.groupId,
                      label: refusalState.label,
                      targetEnabled: refusalState.targetEnabled,
                      entryId: refusalState.entryId
                    })
                  }
                >
                  Try again
                </Button>
              </div>
            )}
          </div>
        </div>
      </Alert>
    )
  }

  return (
    <main className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight text-foreground"
          >
            Your mods
          </h1>
          <p className="text-[0.9375rem] text-muted-foreground">
            Switch any mod off to set it aside safely outside your Sims folder. Nothing is ever deleted.
          </p>
        </div>

        {!loading && items.length > 0 && (
          <div className="flex items-center gap-2 tabular-nums">
            {scan && (
              <CountPop value={activeCount}>
                <Badge variant="ok">{activeCount} active</Badge>
              </CountPop>
            )}
            {setAsideCount > 0 && (
              <CountPop value={setAsideCount}>
                <Badge variant="warn">{setAsideCount} set aside</Badge>
              </CountPop>
            )}
          </div>
        )}
      </div>

      {incomplete && (
        <Alert variant="warn">
          <AlertTitle>{HISTORY_UNAVAILABLE}</AlertTitle>
          <AlertDescription>
            We couldn’t read some changes. Mods affected by those changes may be missing from this list.
          </AlertDescription>
        </Alert>
      )}

      <DownloadsInbox key={scan?.id} files={scan?.inventory.files ?? null} />

      {!scan && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-5 text-primary" aria-hidden="true" />
              {refreshFailed ? 'We couldn’t refresh your mod list' : 'Run a check-up to see all your mods'}
            </CardTitle>
            <CardDescription>
              {refreshFailed
                ? 'Run a check-up to see which mods are on before making another change.'
                : 'Run a quick check-up first so we can list every mod in your Mods folder. Any mods you already set aside are listed below so you can put them back anytime.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div>
              <Button ref={recoveryRef} onClick={() => go({ screen: 'check-up' })}>Run check-up</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {busyGroupId && (
        <div
          aria-live="polite"
          className="motion-expand-enter flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
            <StatusText text={progressText.heading} />
            {progressText.detail && (
              <span className="tabular-nums text-muted-foreground">{progressText.detail}</span>
            )}
          </div>
          <ProgressBar value={progressText.percent} aria-label={progressText.heading} />
        </div>
      )}

      {!refusalInRows && renderRefusal()}

      {loadFailed && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{LOAD_FAILED_COPY.title}</AlertTitle>
              <AlertDescription>
                We could not check which mods are set aside.{' '}
                {rows.some(({ item }) => item.needsAttention) ? (
                  'Open History'
                ) : (
                  <Button
                    variant="link"
                    size="sm"
                    className="min-h-6 px-0 underline"
                    onClick={() => go({ screen: 'history' })}
                  >
                    Open History
                  </Button>
                )}{' '}
                to check the changes we could read.
              </AlertDescription>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading || busyGroupId !== null || stale}
                  onClick={() => {
                    focusAfterRef.current = ''
                    setLoading(true)
                    void loadDisabled()
                  }}
                >
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {items.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">
            {[
              plural(summary.groups, 'mod', 'mods'),
              plural(summary.scripts, 'script mod', 'script mods'),
              ...(scan ? [formatBytes(summary.bytes)] : [])
            ].join(' · ')}
          </p>

          {reviewIds && <div className="grid gap-2 rounded border p-3 text-sm">
            <p>Only new groups from your working setup comparison are shown. Review each before switching it off.
              Other mods may depend on it. Use a test save and put groups back through History.</p>
            <Button variant="outline" onClick={() => setReviewScanId(undefined)}>Show all groups</Button>
          </div>}
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your mods or paste a file name…"
              aria-label="Search your mods"
              className="pl-9"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="Show" className="flex flex-wrap items-center gap-1.5">
              {filterChoices.map((choice) => (
                <Button
                  key={choice}
                  variant={activeFilter === choice ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={activeFilter === choice}
                  onClick={() => setFilter(choice)}
                >
                  {FILTER_LABELS[choice]}
                </Button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>Sort by</span>
              <select
                aria-label="Sort your mods"
                value={sort}
                onChange={(e) => setSort(e.target.value as ModsSort)}
                className="h-8 rounded-md border border-control-border bg-card px-2 text-sm text-foreground shadow-xs outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
              >
                {(Object.keys(SORT_LABELS) as ModsSort[]).map((choice) => (
                  <option key={choice} value={choice}>
                    {SORT_LABELS[choice]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}

      {loading && items.length === 0 && (
        <div className="flex flex-col gap-2.5" aria-busy="true" data-testid="mods-loading-skeleton">
          <span className="sr-only">Loading your mods…</span>
          {[0, 1, 2].map((idx) => (
            <Card key={idx} className="gap-2 px-4 py-3.5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3.5 w-28" />
                </div>
                <Skeleton className="h-6 w-11 rounded-full" />
              </div>
            </Card>
          ))}
        </div>
      )}

      {!loading && !loadFailed && !incomplete && items.length === 0 && scan && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Package className="size-5 text-muted-foreground" aria-hidden="true" />
              No mods found in this check-up
            </CardTitle>
            <CardDescription>
              Your Mods folder had no mod packages or scripts during the last check-up.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {!loading && !loadFailed && !incomplete && !scan && items.length === 0 && (
        <p className="text-sm text-muted-foreground">No mods are currently set aside.</p>
      )}

      {rows.length > 0 && (
        <section
          aria-label={!scan ? 'Mods currently set aside' : 'Installed and set-aside mods'}
          className="flex flex-col gap-2.5"
        >
          {!scan && (
            <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
              Currently set aside
            </h2>
          )}

          {rows.map(({ item, matchedFile }, index) => {
            const isBusy = busyGroupId === item.groupId
            const isOpen = expanded.has(item.groupId)
            const listId = fileListId(index)
            return (
              <Card key={item.groupId} aria-busy={isBusy || undefined} className="gap-0 px-4 py-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[0.9375rem] font-semibold text-foreground">
                        {item.label}
                      </span>
                      {item.hasScript && (
                        <Badge variant="info">
                          <Code2 className="size-3.5" aria-hidden="true" />
                          Script mod
                        </Badge>
                      )}
                      {item.source === 'curseforge' && (
                        <Badge variant="secondary">CurseForge</Badge>
                      )}
                      {item.needsAttention ? (
                        <Badge variant="warn">Needs attention</Badge>
                      ) : (
                        !item.enabled && (
                          <Badge variant="warn">
                            {item.disabledEntry?.origin === 'play-set' ? 'Set aside by play set' : 'Set aside'}
                          </Badge>
                        )
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
                      {item.fileCount !== null && (
                        <span>
                          {item.fileCount === 1 ? '1 file' : `${item.fileCount.toLocaleString()} files`}
                        </span>
                      )}
                      {item.bytes !== null && <span>· {formatBytes(item.bytes)}</span>}
                      {item.needsAttention ? (
                        <span>A change to this mod stopped partway. History can put it right.</span>
                      ) : (
                        item.disabledEntry && (
                          <span>Set aside {formatEntryTimestamp(item.disabledEntry.at)}</span>
                        )
                      )}
                    </div>

                    {matchedFile !== null && (
                      <p className="text-sm text-muted-foreground">Matched file: {matchedFile}</p>
                    )}
                  </div>

                  {item.needsAttention ? (
                    <Button
                      id={`mods-control-${item.groupId}`}
                      variant="outline"
                      size="sm"
                      aria-label={`Open History for ${item.label}`}
                      onClick={() => go({ screen: 'history' })}
                    >
                      Open History
                    </Button>
                  ) : (
                    <Switch
                      id={`mods-control-${item.groupId}`}
                      checked={item.enabled}
                      disabled={loading || busyGroupId !== null || stale}
                      aria-label={item.enabled ? `Set ${item.label} aside` : `Turn ${item.label} back on`}
                      onCheckedChange={(checked) => {
                        if (isBusy) return
                        void toggleGroup({
                          groupId: item.groupId,
                          label: item.label,
                          targetEnabled: checked,
                          entryId: item.disabledEntry?.entryId
                        })
                      }}
                    />
                  )}
                </div>

                {/* Keep feedback beside the switch when the live banner is above the viewport. */}
                {isBusy && (
                  <div aria-hidden="true" data-testid="mods-row-progress" className="mt-2 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-sm wrap-anywhere">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium">
                        <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" />
                        {progressText.heading}
                      </span>
                      {progressText.detail && (
                        <span className="text-muted-foreground tabular-nums">{progressText.detail}</span>
                      )}
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                      <div
                        className={`h-full rounded-full bg-primary ${progressText.percent === null ? 'motion-progress-indeterminate' : ''}`}
                        style={progressText.percent === null ? undefined : {
                          width: `${Math.max(0, Math.min(100, progressText.percent))}%`
                        }}
                      />
                    </div>
                  </div>
                )}

                {refusalState?.groupId === item.groupId && renderRefusal()}

                {item.files.length > 0 && (
                  <div className="mt-2 flex flex-col gap-1.5">
                    <div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="-ml-2 text-muted-foreground"
                        aria-expanded={isOpen}
                        aria-controls={listId}
                        aria-label={`Files (${item.files.length.toLocaleString()}) in ${item.label}`}
                        onClick={() => toggleFiles(item.groupId)}
                      >
                        <ChevronRight
                          className={`transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`}
                          aria-hidden="true"
                        />
                        Files ({item.files.length.toLocaleString()})
                      </Button>
                    </div>
                    {isOpen && (
                      <div id={listId} className="motion-expand-enter flex flex-col gap-1 pl-6">
                        <ul aria-label={`Files in ${item.label}`} className="flex flex-col gap-1">
                          {item.files.slice(0, FILE_LIST_CAP).map((file) => (
                            <li
                              key={file.relPath}
                              className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm"
                            >
                              <span className="min-w-0 break-all text-foreground">{file.relPath}</span>
                              <span className="shrink-0 text-muted-foreground tabular-nums">
                                {`${formatBytes(file.bytes)} · ${formatFileDate(file.modifiedAt)}`}
                              </span>
                            </li>
                          ))}
                        </ul>
                        {item.files.length > FILE_LIST_CAP && (
                          <p className="text-sm text-muted-foreground">
                            and {(item.files.length - FILE_LIST_CAP).toLocaleString()} more
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            )
          })}
        </section>
      )}

      {items.length > 0 && rows.length === 0 && (
        <p className="py-4 text-center text-sm text-muted-foreground">
          {query.trim() ? `No mods match “${query.trim()}”.` : 'No mods match this filter.'}
        </p>
      )}
    </main>
  )
}
