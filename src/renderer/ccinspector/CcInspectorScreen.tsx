// v0.8.0 Custom Content Browser & Library Inspector screen (docs/plan/v0.8.0-cc-inspector.md §5-§8).
// Gated behind CC_INSPECTOR_READY in App.tsx. Never auto-builds on mount; all changes go through fix:apply with Undo.
import { AlertTriangle, ChevronLeft, ChevronRight, Home, Layers, RefreshCw, Search, Shirt, Sofa, Users } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CC_CAPS,
  type CcHealthKind,
  type CcItem,
  type CcItemFilter,
  type CcItemKind,
  type CcPackage,
  type CcSnapshotSummary,
  type CcTrayItem
} from '../../shared/ccinspector.ts'
import type { CcItemSort } from '../../shared/ccv2.ts'
import { measuringLabel } from '../../shared/copy/ccperf.ts'
import type { FixOutcome, Progress } from '../../shared/model.ts'
import { CountPop, Skeleton, StatusText } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog.tsx'
import { Input } from '../components/ui/input.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { useNav } from '../nav.tsx'
import { TownieFixerCard } from '../towniefixer/index.tsx'
import {
  checkStateNotice,
  fileNameOf,
  formatBytes,
  healthExplanation,
  healthLabel,
  NOT_IN_TRAY_LABEL,
  NOT_IN_TRAY_NOTICE,
  trayFallbackTitle,
  trayKindLabel
} from './copy.ts'
import { CollectionEditor, CollectionShelf, useCollections, type Collections } from './Collections.tsx'
import { FileImpact, impactMessage } from './FileImpact.tsx'
import { PerfBadge, PerfControls, PerfDetail, type CcWeightFilter } from './perf/index.tsx'
import { rememberPicture, SimilarPictures } from './SimilarPictures.tsx'
import { useVisibleThumbnails, type ThumbRequest } from './thumb-queue.ts'

const PAGE_SIZE = 24

type ActiveTab = 'items' | 'library'

function refusalMessage(outcome: Extract<FixOutcome, { status: 'refused' }>): string {
  const { refusal } = outcome
  if (refusal.why === 'fifty-fifty-running') {
    return 'Finish or stop your 50/50 mod check first before setting files aside.'
  }
  if (refusal.why === 'gate' && refusal.refusal.reason === 'game-running') {
    return 'Close The Sims 4 first before setting custom content aside.'
  }
  if (refusal.why === 'out-of-date') {
    return 'Your folder changed since your last check-up. Refresh the list and try again.'
  }
  return 'Sims Helper could not set that file aside right now. Nothing was changed.'
}

function progressLabel(p: Progress | null): { label: string; pct: number | null } {
  if (!p || p.task !== 'cc-inspector') return { label: 'Getting ready...', pct: null }
  if (p.stage === 'counting') return { label: 'Counting your custom content files...', pct: null }
  if (p.stage === 'mods') {
    const pct = p.total && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
    return {
      label:
        p.total !== null
          ? `Reading custom content (${p.done.toLocaleString()} of ${p.total.toLocaleString()} files)...`
          : 'Reading custom content...',
      pct
    }
  }
  if (p.stage === 'measuring') {
    const pct = p.total && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
    return { label: measuringLabel(p.done, p.total), pct }
  }
  return { label: 'Checking your saved Library...', pct: 95 }
}

export function CcInspectorScreen() {
  const api = useOptionalApi()
  const { go } = useNav()

  const [notReady, setNotReady] = useState(false)
  const [building, setBuilding] = useState(false)
  const [buildProgress, setBuildProgress] = useState<Progress | null>(null)
  const [buildMessage, setBuildMessage] = useState<string | null>(null)
  const [needsScan, setNeedsScan] = useState(false)
  const [summary, setSummary] = useState<CcSnapshotSummary | null>(null)

  const saved = useCollections()
  const [tab, setTab] = useState<ActiveTab>('items')
  const [page, setPage] = useState(0)
  const [searchText, setSearchText] = useState('')
  const [kindFilter, setKindFilter] = useState<CcItemKind | undefined>(undefined)
  const [healthFilter, setHealthFilter] = useState<CcHealthKind | undefined>(undefined)
  const [notInTrayOnly, setNotInTrayOnly] = useState(false)
  // v0.10.0: sent only while summary.perf is on; main refuses both otherwise.
  const [weightFilter, setWeightFilter] = useState<CcWeightFilter | undefined>(undefined)
  const [sort, setSort] = useState<CcItemSort>('default')

  const [itemsTotal, setItemsTotal] = useState(0)
  const [items, setItems] = useState<CcItem[]>([])
  const [packagesById, setPackagesById] = useState<Record<string, CcPackage>>({})
  const [selectedItem, setSelectedItem] = useState<CcItem | null>(null)

  const [trayItems, setTrayItems] = useState<CcTrayItem[]>([])
  const [selectedTrayId, setSelectedTrayId] = useState<string | null>(null)
  const [trayDetail, setTrayDetail] = useState<{
    trayItem: CcTrayItem
    items: CcItem[]
    packages: Record<string, CcPackage>
    truncated: boolean
  } | null>(null)

  const [confirmPkg, setConfirmPkg] = useState<CcPackage | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionBanner, setActionBanner] = useState<{ variant: 'ok' | 'warn'; text: string } | null>(null)
  const [visibleKeys, setVisibleKeys] = useState<ReadonlySet<string>>(() => new Set())
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const buildBusyRef = useRef(false)
  const cancelBusyRef = useRef(false)
  const actionBusyRef = useRef(false)
  const itemsSeqRef = useRef(0)
  const trayListSeqRef = useRef(0)
  const trayDetailSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Observe visible tiles so thumbnails are fetched only for tiles on screen (plan §8).
  useEffect(() => {
    const root = containerRef.current
    if (!root) {
      setVisibleKeys(new Set())
      return
    }
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-thumb-key]'))
    if (nodes.length === 0) {
      setVisibleKeys(new Set())
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      const all = new Set<string>()
      for (const el of nodes) {
        if (el.dataset.thumbKey) all.add(el.dataset.thumbKey)
      }
      setVisibleKeys(all)
      return
    }
    const visible = new Set<string>()
    const observer = new IntersectionObserver((obsEntries) => {
      let changed = false
      for (const entry of obsEntries) {
        const key = (entry.target as HTMLElement).dataset.thumbKey
        if (!key) continue
        if (entry.isIntersecting) {
          if (!visible.has(key)) {
            visible.add(key)
            changed = true
          }
        } else if (visible.delete(key)) {
          changed = true
        }
      }
      if (changed) setVisibleKeys(new Set(visible))
    })
    for (const el of nodes) observer.observe(el)
    return () => observer.disconnect()
  }, [summary?.snapshotId, tab, items, trayItems, trayDetail])

  // Read-only status check on mount (never starts a build automatically).
  useEffect(() => {
    if (!api) return
    let cancelled = false
    api
      .invoke('ccinspector:status')
      .then((res) => {
        if (cancelled) return
        if (res.status === 'not-ready') {
          setNotReady(true)
          return
        }
        setBuilding(res.building)
        setSummary(res.snapshot)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [api])

  // Subscribe to progress events AND poll status while building (handles returning to the screen mid-build).
  useEffect(() => {
    if (!api || !building) return
    let cancelled = false
    const unsubscribe = api.onProgress((p) => {
      if (p.task === 'cc-inspector') setBuildProgress(p)
    })
    const timer = setInterval(() => {
      api
        .invoke('ccinspector:status')
        .then((res) => {
          if (cancelled || res.status !== 'ok') return
          if (!res.building) {
            setBuilding(false)
            setBuildProgress(null)
            if (res.snapshot) setSummary(res.snapshot)
          }
        })
        .catch(() => {})
    }, 500)
    return () => {
      cancelled = true
      clearInterval(timer)
      unsubscribe()
    }
  }, [api, building])

  const loadItemsPage = useCallback(
    async (snap: CcSnapshotSummary, pageNum: number, filter: CcItemFilter, itemSort: CcItemSort) => {
      if (!api) return
      const seq = ++itemsSeqRef.current
      try {
        const res = await api.invoke('ccinspector:items', {
          snapshotId: snap.snapshotId,
          page: pageNum,
          pageSize: PAGE_SIZE,
          filter,
          ...(itemSort !== 'default' && snap.perf.state === 'on' ? { sort: itemSort } : {})
        })
        if (!mountedRef.current || itemsSeqRef.current !== seq) return
        if (res.status === 'ok') {
          setItemsTotal(res.total)
          setItems(res.items)
          const map: Record<string, CcPackage> = {}
          for (const p of res.packages) map[p.id] = p
          setPackagesById(map)
        } else if (res.status === 'stale') {
          setSummary(null)
          setBuildMessage('A new check-up ran. Click below to refresh your custom content list.')
        }
      } catch {
        if (!mountedRef.current || itemsSeqRef.current !== seq) return
        setActionBanner({
          variant: 'warn',
          text: 'Could not load this page of custom content right now. Try refreshing in a moment.'
        })
      }
    },
    [api]
  )

  const loadTrayList = useCallback(
    async (snap: CcSnapshotSummary) => {
      if (!api) return
      const seq = ++trayListSeqRef.current
      try {
        const res = await api.invoke('ccinspector:tray', { snapshotId: snap.snapshotId })
        if (!mountedRef.current || trayListSeqRef.current !== seq) return
        if (res.status === 'ok' && 'trayItems' in res) {
          setTrayItems(res.trayItems)
        } else if (res.status === 'stale') {
          setSummary(null)
        }
      } catch {
        if (!mountedRef.current || trayListSeqRef.current !== seq) return
        setActionBanner({
          variant: 'warn',
          text: 'Could not load your saved Library list right now. Try refreshing in a moment.'
        })
      }
    },
    [api]
  )

  const loadTrayDetail = useCallback(
    async (snap: CcSnapshotSummary, trayId: string) => {
      if (!api) return
      const seq = ++trayDetailSeqRef.current
      try {
        const res = await api.invoke('ccinspector:tray', { snapshotId: snap.snapshotId, trayId })
        if (!mountedRef.current || trayDetailSeqRef.current !== seq) return
        if (res.status === 'ok' && 'trayItem' in res) {
          const map: Record<string, CcPackage> = {}
          for (const p of res.packages) map[p.id] = p
          setTrayDetail({
            trayItem: res.trayItem,
            items: res.items,
            packages: map,
            truncated: res.truncated
          })
        } else if (res.status === 'stale') {
          setSummary(null)
          setSelectedTrayId(null)
          setTrayDetail(null)
          setBuildMessage('A new check-up ran. Click below to refresh your custom content list.')
        }
      } catch {
        if (!mountedRef.current || trayDetailSeqRef.current !== seq) return
        setActionBanner({
          variant: 'warn',
          text: 'Could not load the details for that Library item right now. Try again in a moment.'
        })
      }
    },
    [api]
  )

  const activeFilter: CcItemFilter = useMemo(() => {
    const f: CcItemFilter = {}
    const trimmed = searchText.trim().slice(0, CC_CAPS.maxFilterTextChars)
    if (trimmed.length > 0) f.text = trimmed
    if (kindFilter) f.kind = kindFilter
    if (healthFilter) f.health = healthFilter
    if (notInTrayOnly && summary?.notInTray.state === 'on') f.tray = 'not-in-tray'
    if (weightFilter && summary?.perf.state === 'on') f.weight = weightFilter
    return f
  }, [searchText, kindFilter, healthFilter, notInTrayOnly, weightFilter, summary])

  // Fetch current tab data whenever snapshot, tab, page, or filter changes.
  useEffect(() => {
    if (!summary) return
    if (tab === 'items') {
      void loadItemsPage(summary, page, activeFilter, sort)
    } else {
      void loadTrayList(summary)
      if (selectedTrayId) {
        void loadTrayDetail(summary, selectedTrayId)
      }
    }
  }, [summary, tab, page, activeFilter, sort, selectedTrayId, loadItemsPage, loadTrayList, loadTrayDetail])

  // Build visible-only thumbnail requests for concurrency-2 queue (plan §8: only tiles on screen).
  const thumbRequests: ThumbRequest[] = useMemo(() => {
    if (!summary) return []
    const candidates: ThumbRequest[] = []
    if (tab === 'items') {
      for (const it of items) {
        candidates.push({ key: `item:${it.id}`, target: { of: 'item', itemId: it.id } })
      }
    } else if (trayDetail) {
      const thumbCap = Math.min(trayDetail.trayItem.thumbCount, 8)
      for (let idx = 0; idx < thumbCap; idx += 1) {
        candidates.push({
          key: `tray:${trayDetail.trayItem.id}:${idx}`,
          target: { of: 'tray', trayId: trayDetail.trayItem.id, index: idx }
        })
      }
      for (const it of trayDetail.items.slice(0, PAGE_SIZE)) {
        candidates.push({ key: `item:${it.id}`, target: { of: 'item', itemId: it.id } })
      }
    } else {
      for (const t of trayItems.slice(0, PAGE_SIZE)) {
        candidates.push({
          key: `tray:${t.id}:0`,
          target: { of: 'tray', trayId: t.id, index: 0 }
        })
      }
    }
    return candidates.filter((c) => visibleKeys.has(c.key) || (selectedItem !== null && c.key === `item:${selectedItem.id}`))
  }, [summary, tab, items, trayItems, trayDetail, visibleKeys, selectedItem])

  const thumbs = useVisibleThumbnails(api, summary?.snapshotId ?? null, thumbRequests)

  const startBuild = async (refresh: boolean) => {
    if (!api || buildBusyRef.current || building) return
    buildBusyRef.current = true
    setBuilding(true)
    setBuildProgress(null)
    setBuildMessage(null)
    setNeedsScan(false)
    setActionBanner(null)
    try {
      const res = await api.invoke('ccinspector:build', { refresh })
      if (!mountedRef.current) return
      if (res.status === 'not-ready') {
        setNotReady(true)
      } else if (res.status === 'no-scan') {
        setNeedsScan(true)
      } else if (res.status === 'done') {
        setSummary(res.snapshot)
        setPage(0)
        setSelectedItem(null)
        setSelectedTrayId(null)
        setTrayDetail(null)
      } else if (res.status === 'cancelled') {
        setBuildMessage('Stopped looking through your custom content.')
      } else if (res.status === 'busy') {
        setBuildMessage('Sims Helper is already reading your custom content.')
      } else {
        setBuildMessage('Sims Helper could not read your custom content right now. Try again in a moment.')
      }
    } catch {
      if (mountedRef.current) {
        setBuildMessage('Sims Helper could not read your custom content right now. Try again in a moment.')
      }
    } finally {
      buildBusyRef.current = false
      if (mountedRef.current) {
        setBuilding(false)
        setBuildProgress(null)
      }
    }
  }

  const cancelBuild = async () => {
    if (!api || cancelBusyRef.current) return
    cancelBusyRef.current = true
    try {
      await api.invoke('ccinspector:cancel')
    } catch {
      // Ignore cancel errors; the running build resolves with its own final status.
    } finally {
      cancelBusyRef.current = false
    }
  }

  const confirmSetAsideFile = async () => {
    if (!api || !summary || !confirmPkg || actionBusyRef.current || actionBusy) return
    actionBusyRef.current = true
    setActionBusy(true)
    setActionBanner(null)
    try {
      const outcome = await api.invoke('fix:apply', {
        via: 'cc-inspector',
        fix: 'set-aside-files',
        snapshotId: summary.snapshotId,
        packageIds: [confirmPkg.id]
      })
      if (!mountedRef.current) return
      if (outcome.status === 'done') {
        const name = fileNameOf(confirmPkg.relPath)
        setConfirmPkg(null)
        setSelectedItem(null)
        setActionBanner({
          variant: 'ok',
          text: `Set aside "${name}". A safety copy was made first, and you can put it back anytime from History.`
        })
        const statusRes = await api.invoke('ccinspector:status')
        if (!mountedRef.current) return
        const nextSnap = statusRes.status === 'ok' && statusRes.snapshot ? statusRes.snapshot : summary
        if (statusRes.status === 'ok' && statusRes.snapshot) {
          setSummary(statusRes.snapshot)
        }
        const nextTotalPages = Math.max(1, Math.ceil(Math.max(0, itemsTotal - confirmPkg.itemCount) / PAGE_SIZE))
        const clampedPage = Math.min(page, nextTotalPages - 1)
        if (clampedPage !== page) setPage(clampedPage)
        await loadItemsPage(nextSnap, clampedPage, activeFilter, sort)
        if (selectedTrayId) {
          await loadTrayList(nextSnap)
          await loadTrayDetail(nextSnap, selectedTrayId)
        }
      } else if (outcome.status === 'stopped-part-way') {
        setConfirmPkg(null)
        setActionBanner({
          variant: 'warn',
          text: 'That change stopped part way. Open History to check or undo it.'
        })
      } else {
        setConfirmPkg(null)
        setActionBanner({ variant: 'warn', text: refusalMessage(outcome) })
      }
    } catch {
      if (mountedRef.current) {
        setConfirmPkg(null)
        setActionBanner({
          variant: 'warn',
          text: 'Could not set that file aside right now. Close The Sims 4 and try again.'
        })
      }
    } finally {
      actionBusyRef.current = false
      if (mountedRef.current) setActionBusy(false)
    }
  }

  // After a change made from a mounted card (v0.10.0 townie fixer): take the newest snapshot; a new summary reloads
  // the list through the effect above. A change to Mods drops the session scan (§5.2.6 item 7), so the snapshot can
  // come back null: then clear the stale list and ask for a check-up.
  const reloadAfterChange = async () => {
    if (!api) return
    const statusRes = await api.invoke('ccinspector:status')
    if (statusRes.status !== 'ok') return
    setSummary(statusRes.snapshot)
    setSelectedItem(null)
    if (!statusRes.snapshot) {
      setItems([])
      setItemsTotal(0)
      setPackagesById({})
      setTrayItems([])
      setSelectedTrayId(null)
      setTrayDetail(null)
      setNeedsScan(true)
    }
  }

  const totalPages = Math.max(1, Math.ceil(itemsTotal / PAGE_SIZE))
  const meshNotice = summary ? checkStateNotice(summary.meshCheck, 'mesh') : null
  const trayNotice = summary ? checkStateNotice(summary.notInTray, 'not-in-tray') : null

  if (notReady) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Custom content &amp; Library</CardTitle>
          <CardDescription>This screen is not turned on yet.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <div ref={containerRef} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Custom content &amp; Library</h1>
          <p className="text-sm text-muted-foreground">
            See your custom content with pictures, see what each saved Sim, lot, or room uses, and set unwanted files aside safely.
          </p>
        </div>
        {summary && !building && (
          <Button variant="outline" size="sm" onClick={() => void startBuild(true)}>
            <RefreshCw className="mr-1.5 size-4" />
            Refresh
          </Button>
        )}
      </div>

      {actionBanner && (
        <Alert variant={actionBanner.variant === 'ok' ? 'ok' : 'warn'}>
          <AlertDescription>{actionBanner.text}</AlertDescription>
        </Alert>
      )}

      {building && (
        <Card className="motion-expand-enter">
          <CardHeader>
            <CardTitle>Looking through your custom content...</CardTitle>
            <CardDescription>
              <StatusText text={progressLabel(buildProgress).label} />
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ProgressBar value={progressLabel(buildProgress).pct ?? 20} />
            <div>
              <Button variant="outline" size="sm" onClick={() => void cancelBuild()}>
                Stop
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Mounted outside the summary block so its "Done ... Undo" card survives the snapshot clearing after a change. */}
      {!building && <TownieFixerCard summary={summary} onChanged={reloadAfterChange} />}

      {!summary && !building && (
        <Card>
          <CardHeader>
            <CardTitle>Ready when you are</CardTitle>
            <CardDescription>
              Sims Helper only reads your Mods and Library folders here. Nothing in your saves or Library is ever changed.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {needsScan && (
              <Alert variant="info">
                <AlertTitle>Run a check-up first</AlertTitle>
                <AlertDescription>
                  Sims Helper needs a check-up from this session so it knows where your Mods folder is.
                </AlertDescription>
              </Alert>
            )}
            {buildMessage && (
              <Alert variant="info">
                <AlertDescription>{buildMessage}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void startBuild(false)}>Look at my custom content</Button>
              {needsScan && (
                <Button variant="outline" onClick={() => go({ screen: 'check-up' })}>
                  Run a check-up
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {summary && !building && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" aria-label="Custom content views" className="flex gap-1">
              <Button
                role="tab"
                aria-selected={tab === 'items'}
                variant={tab === 'items' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setTab('items')}
              >
                My custom content (
                <CountPop value={summary.items}>{summary.items.toLocaleString()}</CountPop>)
              </Button>
              <Button
                role="tab"
                aria-selected={tab === 'library'}
                variant={tab === 'library' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setTab('library')}
              >
                My Library (
                <CountPop value={summary.trayItems}>{summary.trayItems.toLocaleString()}</CountPop>)
              </Button>
            </div>
            <div className="text-xs text-muted-foreground">
              {summary.packages.toLocaleString()} files checked
              {summary.skipped > 0 ? ` · ${summary.skipped.toLocaleString()} skipped` : ''}
            </div>
          </div>

          {(meshNotice || trayNotice) && (
            <Alert variant="info">
              <AlertDescription className="flex flex-col gap-1">
                {meshNotice && <p>{meshNotice}</p>}
                {trayNotice && <p>{trayNotice}</p>}
              </AlertDescription>
            </Alert>
          )}

          {tab === 'items' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <CollectionShelf saved={saved} onFind={(file) => {
                  setSearchText(file.slice(0, CC_CAPS.maxFilterTextChars))
                  setKindFilter(undefined)
                  setHealthFilter(undefined)
                  setWeightFilter(undefined)
                  setNotInTrayOnly(false)
                  setPage(0)
                  setSelectedItem(null)
                }} />
                <div className="relative">
                  <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
                  <Input
                    aria-label="Search custom content"
                    placeholder="Search by item name, file name, or folder..."
                    className="pl-9"
                    maxLength={CC_CAPS.maxFilterTextChars}
                    value={searchText}
                    onChange={(e) => {
                      setSearchText(e.target.value)
                      setPage(0)
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant={kindFilter === undefined ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setKindFilter(undefined)
                      setPage(0)
                    }}
                  >
                    All types
                  </Button>
                  <Button
                    size="sm"
                    variant={kindFilter === 'cas' ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setKindFilter('cas')
                      setPage(0)
                    }}
                  >
                    <Shirt className="mr-1 size-3.5" />
                    Create-a-Sim
                  </Button>
                  <Button
                    size="sm"
                    variant={kindFilter === 'object' ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setKindFilter('object')
                      setPage(0)
                    }}
                  >
                    <Sofa className="mr-1 size-3.5" />
                    Build &amp; Buy
                  </Button>

                  <span className="mx-1 text-muted-foreground">·</span>

                  <Button
                    size="sm"
                    variant={healthFilter === 'broken-package' ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setHealthFilter(healthFilter === 'broken-package' ? undefined : 'broken-package')
                      setPage(0)
                    }}
                  >
                    Broken file ({summary.health['broken-package']})
                  </Button>
                  <Button
                    size="sm"
                    variant={healthFilter === 'missing-mesh' ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setHealthFilter(healthFilter === 'missing-mesh' ? undefined : 'missing-mesh')
                      setPage(0)
                    }}
                  >
                    Missing base shape ({summary.health['missing-mesh']})
                  </Button>
                  <Button
                    size="sm"
                    variant={healthFilter === 'shared-key' ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setHealthFilter(healthFilter === 'shared-key' ? undefined : 'shared-key')
                      setPage(0)
                    }}
                  >
                    Shared item ({summary.health['shared-key']})
                  </Button>

                  {summary.notInTray.state === 'on' && (
                    <Button
                      size="sm"
                      variant={notInTrayOnly ? 'default' : 'outline'}
                      onClick={() => {
                        setNotInTrayOnly(!notInTrayOnly)
                        setPage(0)
                      }}
                    >
                      {NOT_IN_TRAY_LABEL} ({summary.notInTrayPackages})
                    </Button>
                  )}
                </div>

                {summary.notInTray.state === 'on' && (
                  <Alert variant={notInTrayOnly ? 'warn' : 'info'}>
                    <AlertTitle>{NOT_IN_TRAY_LABEL}</AlertTitle>
                    <AlertDescription>{NOT_IN_TRAY_NOTICE}</AlertDescription>
                  </Alert>
                )}

                <PerfControls
                  summary={summary}
                  weight={weightFilter}
                  sort={sort}
                  onWeight={(next) => {
                    setWeightFilter(next)
                    setPage(0)
                  }}
                  onSort={(next) => {
                    setSort(next)
                    setPage(0)
                  }}
                />
              </div>

              {items.length === 0 ? (
                <Card>
                  <CardContent className="py-8 text-center text-sm text-muted-foreground">
                    No custom content matched your filters.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {items.map((item) => {
                    const pkg = packagesById[item.packageId]
                    const label = item.name ?? (pkg ? fileNameOf(pkg.relPath) : 'Custom item')
                    const thumbUrl = thumbs[`item:${item.id}`] ?? null
                    const isSelected = selectedItem?.id === item.id
                    return (
                      <button
                        key={item.id}
                        data-thumb-key={`item:${item.id}`}
                        type="button"
                        onClick={() => setSelectedItem(item)}
                        className={`flex flex-col overflow-hidden rounded-xl border text-left transition-colors cursor-pointer ${
                          isSelected ? 'border-primary ring-2 ring-primary/30' : 'border-border bg-card hover:bg-accent/40'
                        }`}
                      >
                        <div className="motion-thumb-slot relative flex aspect-square w-full items-center justify-center bg-muted/40">
                          {visibleKeys.has(`item:${item.id}`) && !(`item:${item.id}` in thumbs) && (
                            <Skeleton className="absolute inset-0 z-10 rounded-none" />
                          )}
                          {thumbUrl ? (
                            <img src={thumbUrl} alt={label} onLoad={(e) => rememberPicture(item, e.currentTarget)} className="size-full object-cover" />
                          ) : item.kind === 'cas' ? (
                            <Shirt className="size-8 text-muted-foreground/60" />
                          ) : (
                            <Sofa className="size-8 text-muted-foreground/60" />
                          )}
                        </div>
                        <div className="flex flex-col gap-1 p-2.5">
                          <span className="line-clamp-2 text-xs font-medium leading-snug">{label}</span>
                          <div className="flex flex-wrap gap-1">
                            {pkg && saved.listsFor(item, pkg).map((name) => (
                              <Badge key={name} variant="secondary" className="max-w-full truncate text-[10px]">
                                {name === 'Favorites' ? '♥ Favorites' : name}
                              </Badge>
                            ))}
                            {item.health.map((h) => (
                              <Badge key={h} variant={h === 'shared-key' ? 'secondary' : 'destructive'} className="text-[10px]">
                                {healthLabel(h)}
                              </Badge>
                            ))}
                            {item.trayUse === 'used' && (
                              <Badge variant="outline" className="text-[10px]">
                                In Library
                              </Badge>
                            )}
                            <PerfBadge item={item} pkg={pkg} />
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}

              {itemsTotal > PAGE_SIZE && (
                <div className="flex items-center justify-between pt-1">
                  <Button size="sm" variant="outline" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                    <ChevronLeft className="mr-1 size-4" />
                    Previous
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Page {page + 1} of {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page + 1 >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  >
                    Next
                    <ChevronRight className="ml-1 size-4" />
                  </Button>
                </div>
              )}

              {selectedItem && items.includes(selectedItem) && packagesById[selectedItem.packageId] && (
                <ItemDetailCard
                  key={summary.snapshotId + ':' + selectedItem.id}
                  saved={saved}
                  related={<SimilarPictures item={selectedItem} page={items} packages={packagesById} onPick={setSelectedItem} />}
                  summary={summary}
                  item={selectedItem}
                  pkg={packagesById[selectedItem.packageId]!}
                  thumbUrl={thumbs[`item:${selectedItem.id}`] ?? null}
                  onClose={() => setSelectedItem(null)}
                  onSetAside={(pkg) => setConfirmPkg(pkg)}
                />
              )}
            </div>
          )}

          {tab === 'library' && (
            <div className="flex flex-col gap-4">
              {selectedTrayId && trayDetail ? (
                <div className="flex flex-col gap-3">
                  <div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedTrayId(null)
                        setTrayDetail(null)
                      }}
                    >
                      <ChevronLeft className="mr-1 size-4" />
                      Back to My Library
                    </Button>
                  </div>

                  <Card>
                    <CardHeader>
                      <CardTitle>
                        {trayDetail.trayItem.title ??
                          trayFallbackTitle(trayDetail.trayItem.kind, trayDetail.trayItem.modifiedAt)}
                      </CardTitle>
                      <CardDescription>
                        {trayKindLabel(trayDetail.trayItem.kind)}
                        {trayDetail.trayItem.creator ? ` · By ${trayDetail.trayItem.creator}` : ''} ·{' '}
                        {trayDetail.items.length.toLocaleString()} custom content item
                        {trayDetail.items.length === 1 ? '' : 's'} found
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-4">
                      {trayDetail.trayItem.thumbCount > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {Array.from({ length: Math.min(trayDetail.trayItem.thumbCount, 8) }, (_, idx) => {
                            const key = `tray:${trayDetail.trayItem.id}:${idx}`
                            const url = thumbs[key] ?? null
                            return (
                              <div
                                key={idx}
                                data-thumb-key={key}
                                className="flex size-20 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40"
                              >
                                {url ? <img src={url} alt="" className="size-full object-cover" /> : null}
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {trayDetail.truncated && (
                        <Alert variant="info">
                          <AlertDescription>
                            Showing the first {trayDetail.items.length.toLocaleString()} custom content items used here.
                          </AlertDescription>
                        </Alert>
                      )}

                      {trayDetail.items.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No custom content from your Mods folder matched this Library item.
                        </p>
                      ) : (
                        <div className="flex flex-col gap-2">
                          {trayDetail.items.map((it) => {
                            const pkg = trayDetail.packages[it.packageId]
                            const title = it.name ?? (pkg ? fileNameOf(pkg.relPath) : 'Custom item')
                            const thumbUrl = thumbs[`item:${it.id}`] ?? null
                            return (
                              <div
                                key={it.id}
                                data-thumb-key={`item:${it.id}`}
                                className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5"
                              >
                                <div className="flex min-w-0 items-center gap-3">
                                  <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted/50">
                                    {thumbUrl ? (
                                      <img src={thumbUrl} alt={title} className="motion-image-reveal size-full object-cover" />
                                    ) : visibleKeys.has(`item:${it.id}`) && !(`item:${it.id}` in thumbs) ? (
                                      <Skeleton className="size-full rounded-none" />
                                    ) : it.kind === 'cas' ? (
                                      <Shirt className="size-5 text-muted-foreground" />
                                    ) : (
                                      <Sofa className="size-5 text-muted-foreground" />
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-medium">{title}</p>
                                    {pkg && (
                                      <p className="truncate text-xs text-muted-foreground">Mods/{pkg.relPath}</p>
                                    )}
                                    <PerfBadge item={it} pkg={pkg} />
                                  </div>
                                </div>
                                {pkg && (
                                  <Button size="sm" variant="outline" onClick={() => setConfirmPkg(pkg)}>
                                    Set this file aside
                                  </Button>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              ) : trayItems.length === 0 ? (
                <Card>
                  <CardContent className="py-8 text-center text-sm text-muted-foreground">
                    No saved households, lots, or rooms were found in your Library folder.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {trayItems.map((t) => {
                    const thumbUrl = thumbs[`tray:${t.id}:0`] ?? null
                    const label = t.title ?? trayFallbackTitle(t.kind, t.modifiedAt)
                    return (
                      <button
                        key={t.id}
                        data-thumb-key={`tray:${t.id}:0`}
                        type="button"
                        onClick={() => setSelectedTrayId(t.id)}
                        className="flex items-center gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent/40 cursor-pointer"
                      >
                        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/50">
                          {thumbUrl ? (
                            <img src={thumbUrl} alt={label} className="motion-image-reveal size-full object-cover" />
                          ) : visibleKeys.has(`tray:${t.id}:0`) && !(`tray:${t.id}:0` in thumbs) ? (
                            <Skeleton className="size-full rounded-none" />
                          ) : t.kind === 'household' ? (
                            <Users className="size-6 text-muted-foreground" />
                          ) : t.kind === 'lot' ? (
                            <Home className="size-6 text-muted-foreground" />
                          ) : (
                            <Layers className="size-6 text-muted-foreground" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{label}</p>
                          <p className="text-xs text-muted-foreground">
                            {trayKindLabel(t.kind)}
                            {t.creator ? ` · By ${t.creator}` : ''}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {t.ccItemCount.toLocaleString()} custom content item{t.ccItemCount === 1 ? '' : 's'}
                          </p>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <Dialog open={confirmPkg !== null} onOpenChange={(open) => !open && !actionBusy && setConfirmPkg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set this file aside?</DialogTitle>
            <DialogDescription>
              {confirmPkg && (
                <>
                  Sims Helper will move <strong>{fileNameOf(confirmPkg.relPath)}</strong> out of your Mods folder.{' '}
                  {confirmPkg.itemCount > 1
                    ? `This file also holds ${(confirmPkg.itemCount - 1).toLocaleString()} other custom content item${
                        confirmPkg.itemCount - 1 === 1 ? '' : 's'
                      }. `
                    : 'This is the only item in this file. '}
                  {impactMessage(confirmPkg)}{' '}
                  A safety copy is made first, and you can put it back anytime from History.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={actionBusy} onClick={() => setConfirmPkg(null)}>
              Cancel
            </Button>
            <Button disabled={actionBusy} onClick={() => void confirmSetAsideFile()}>
              {actionBusy ? 'Setting aside...' : 'Set file aside'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ItemDetailCard({
  related,
  saved,
  summary,
  item,
  pkg,
  thumbUrl,
  onClose,
  onSetAside
}: {
  related: React.ReactNode
  saved: Collections
  summary: CcSnapshotSummary
  item: CcItem
  pkg: CcPackage
  thumbUrl: string | null
  onClose: () => void
  onSetAside: (pkg: CcPackage) => void
}) {
  const title = item.name ?? fileNameOf(pkg.relPath)
  const otherItems = Math.max(0, pkg.itemCount - 1)

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/50">
            {thumbUrl ? (
              <img src={thumbUrl} alt={title} className="size-full object-cover" />
            ) : item.kind === 'cas' ? (
              <Shirt className="size-6 text-muted-foreground" />
            ) : (
              <Sofa className="size-6 text-muted-foreground" />
            )}
          </div>
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>
              {item.kind === 'cas' ? 'Create-a-Sim' : 'Build & Buy'} · {formatBytes(pkg.bytes)}
              {otherItems > 0 ? ` · ${otherItems.toLocaleString()} other item${otherItems === 1 ? '' : 's'} in this file` : ''}
            </CardDescription>
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {item.health.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {item.health.map((h) => (
              <Alert key={h} variant={h === 'shared-key' ? 'info' : 'warn'}>
                <AlertTitle className="flex items-center gap-1.5 text-sm">
                  <AlertTriangle className="size-3.5" />
                  {healthLabel(h)}
                </AlertTitle>
                <AlertDescription>{healthExplanation(h)}</AlertDescription>
              </Alert>
            ))}
          </div>
        )}

        <div className="rounded-lg bg-muted/40 p-3 text-xs">
          <p className="font-medium text-foreground">File in your Mods folder</p>
          <p className="mt-0.5 break-all select-all text-muted-foreground">Mods/{pkg.relPath}</p>
          <p className="mt-1 text-muted-foreground">
            Folder: {pkg.groupLabel} ({pkg.groupFileCount.toLocaleString()} file{pkg.groupFileCount === 1 ? '' : 's'})
          </p>
        </div>

        <CollectionEditor item={item} pkg={pkg} saved={saved} />
        {related}
        <PerfDetail item={item} pkg={pkg} />
        <FileImpact pkg={pkg} summary={summary} />

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onSetAside(pkg)}>
            Set this file aside
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
