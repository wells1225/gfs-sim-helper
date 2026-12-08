// State, effects, IPC loaders, and actions for CcInspectorScreen.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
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
import type { Progress } from '../../shared/model.ts'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { useCollections } from './Collections.tsx'
import { checkStateNotice, fileNameOf } from './copy.ts'
import type { CcWeightFilter } from './perf/index.tsx'
import { refusalMessage } from './screen-logic.ts'
import { PAGE_SIZE, thumbRequestsFor, type ActiveTab, type TrayDetail } from './thumb-plan.ts'
import { useVisibleThumbnails, type ThumbRequest } from './thumb-queue.ts'
import { useVisibleTiles } from './useVisibleTiles.ts'

export function useCcInspector(containerRef: RefObject<HTMLDivElement | null>) {
  const api = useOptionalApi()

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
  const [trayDetail, setTrayDetail] = useState<TrayDetail | null>(null)

  const [confirmPkg, setConfirmPkg] = useState<CcPackage | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionBanner, setActionBanner] = useState<{ variant: 'ok' | 'warn'; text: string } | null>(null)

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
  const visibleKeys = useVisibleTiles(containerRef, [summary?.snapshotId, tab, items, trayItems, trayDetail])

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
  const thumbRequests: ThumbRequest[] = useMemo(
    () =>
      thumbRequestsFor({
        summary,
        tab,
        items,
        trayItems,
        trayDetail,
        visibleKeys,
        selectedItem
      }),
    [summary, tab, items, trayItems, trayDetail, visibleKeys, selectedItem]
  )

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

  const findSavedFile = (file: string) => {
    setSearchText(file.slice(0, CC_CAPS.maxFilterTextChars))
    setKindFilter(undefined)
    setHealthFilter(undefined)
    setWeightFilter(undefined)
    setNotInTrayOnly(false)
    setPage(0)
    setSelectedItem(null)
  }
  const setSearch = (text: string) => {
    setSearchText(text)
    setPage(0)
  }
  const setKind = (k: CcItemKind | undefined) => {
    setKindFilter(k)
    setPage(0)
  }
  const toggleHealth = (h: CcHealthKind) => {
    setHealthFilter(healthFilter === h ? undefined : h)
    setPage(0)
  }
  const toggleNotInTray = () => {
    setNotInTrayOnly(!notInTrayOnly)
    setPage(0)
  }
  const setWeight = (w: CcWeightFilter | undefined) => {
    setWeightFilter(w)
    setPage(0)
  }
  const setSortBy = (s: CcItemSort) => {
    setSort(s)
    setPage(0)
  }
  const prevPage = () => setPage((p) => Math.max(0, p - 1))
  const nextPage = () => setPage((p) => Math.min(totalPages - 1, p + 1))
  const closeTray = () => {
    setSelectedTrayId(null)
    setTrayDetail(null)
  }

  const isThumbLoading = (key: string) => visibleKeys.has(key) && !(key in thumbs)

  return {
    notReady,
    building,
    buildProgress,
    buildMessage,
    needsScan,
    summary,
    tab,
    setTab,
    itemsTab: {
      saved,
      onFind: findSavedFile,
      searchText,
      kindFilter,
      healthFilter,
      notInTrayOnly,
      weightFilter,
      sort,
      onSearch: setSearch,
      onKind: setKind,
      onToggleHealth: toggleHealth,
      onToggleNotInTray: toggleNotInTray,
      onWeight: setWeight,
      onSort: setSortBy,
      itemsTotal,
      items,
      page,
      totalPages,
      onPrev: prevPage,
      onNext: nextPage,
      packagesById,
      thumbs,
      isThumbLoading,
      selectedItem,
      onSelect: setSelectedItem,
      onCloseDetail: () => setSelectedItem(null),
      onSetAside: setConfirmPkg
    },
    libraryTab: {
      trayItems,
      selectedTrayId,
      trayDetail,
      thumbs,
      isThumbLoading,
      onOpenTray: setSelectedTrayId,
      onBack: closeTray,
      onSetAside: setConfirmPkg
    },
    confirmPkg,
    setConfirmPkg,
    actionBusy,
    actionBanner,
    meshNotice,
    trayNotice,
    startBuild,
    cancelBuild,
    confirmSetAsideFile,
    reloadAfterChange
  }
}
