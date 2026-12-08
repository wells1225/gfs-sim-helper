// State, effects, IPC loaders, and actions for CcInspectorScreen.
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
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

  // Observe visible tiles first (effect #1) so thumbnails load only for tiles on screen (plan §8).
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
      const res = await api.invoke('ccinspector:items', {
        snapshotId: snap.snapshotId,
        page: pageNum,
        pageSize: PAGE_SIZE,
        filter,
        ...(itemSort !== 'default' && snap.perf.state === 'on' ? { sort: itemSort } : {})
      })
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
    },
    [api]
  )

  const loadTrayList = useCallback(
    async (snap: CcSnapshotSummary) => {
      if (!api) return
      const res = await api.invoke('ccinspector:tray', { snapshotId: snap.snapshotId })
      if (res.status === 'ok' && 'trayItems' in res) {
        setTrayItems(res.trayItems)
      } else if (res.status === 'stale') {
        setSummary(null)
      }
    },
    [api]
  )

  const loadTrayDetail = useCallback(
    async (snap: CcSnapshotSummary, trayId: string) => {
      if (!api) return
      const res = await api.invoke('ccinspector:tray', { snapshotId: snap.snapshotId, trayId })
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

  // Load current tab data whenever snapshot, tab, page, or filter changes.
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
    if (!api || building) return
    setBuilding(true)
    setBuildProgress(null)
    setBuildMessage(null)
    setNeedsScan(false)
    setActionBanner(null)
    try {
      const res = await api.invoke('ccinspector:build', { refresh })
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
    } finally {
      setBuilding(false)
      setBuildProgress(null)
    }
  }

  const cancelBuild = async () => {
    if (!api) return
    await api.invoke('ccinspector:cancel')
  }

  const confirmSetAsideFile = async () => {
    if (!api || !summary || !confirmPkg || actionBusy) return
    setActionBusy(true)
    setActionBanner(null)
    try {
      const outcome = await api.invoke('fix:apply', {
        via: 'cc-inspector',
        fix: 'set-aside-files',
        snapshotId: summary.snapshotId,
        packageIds: [confirmPkg.id]
      })
      if (outcome.status === 'done') {
        const name = fileNameOf(confirmPkg.relPath)
        setConfirmPkg(null)
        setSelectedItem(null)
        setActionBanner({
          variant: 'ok',
          text: `Set aside "${name}". A safety copy was made first, and you can put it back anytime from History.`
        })
        const statusRes = await api.invoke('ccinspector:status')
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
    } finally {
      setActionBusy(false)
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

  return {
    notReady,
    building,
    buildProgress,
    buildMessage,
    needsScan,
    summary,
    tab,
    setTab,
    page,
    setPage,
    prevPage,
    nextPage,
    searchText,
    kindFilter,
    healthFilter,
    notInTrayOnly,
    weightFilter,
    sort,
    setSearch,
    setKind,
    toggleHealth,
    toggleNotInTray,
    setWeight,
    setSortBy,
    itemsTotal,
    items,
    packagesById,
    selectedItem,
    setSelectedItem,
    trayItems,
    selectedTrayId,
    openTray: setSelectedTrayId,
    closeTray,
    trayDetail,
    confirmPkg,
    setConfirmPkg,
    actionBusy,
    actionBanner,
    thumbs,
    totalPages,
    meshNotice,
    trayNotice,
    startBuild,
    cancelBuild,
    confirmSetAsideFile,
    reloadAfterChange
  }
}
