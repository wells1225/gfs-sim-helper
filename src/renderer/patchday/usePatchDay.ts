import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DisabledGroup, FixOutcome, JournalEntry, Progress, WaitingOnMod } from '../../shared/model.ts'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { usePatchGuardStore } from '../patchguard/store.ts'
import { clearHoldingRefusalCopy } from '../patchguard/words.ts'
import { useSession } from '../session.tsx'
import {
  buildScriptItems,
  splitScriptItems,
  type BulkMode,
  type BusyState,
  type Problem,
  type ScriptItem,
  type WaitingNotice
} from './parts/script-items.ts'

export function usePatchDay() {
  const api = useOptionalApi()
  const { scan } = useSession()
  const { store, state: guardState } = usePatchGuardStore(api)

  const [disabled, setDisabled] = useState<DisabledGroup[]>([])
  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [waiting, setWaiting] = useState<WaitingOnMod[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState<BusyState | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [success, setSuccess] = useState<{ mode: BulkMode; count: number } | null>(null)
  const [waitingBusyId, setWaitingBusyId] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState<WaitingOnMod | null>(null)
  const [waitingNotice, setWaitingNotice] = useState<WaitingNotice | null>(null)
  const [readyBusy, setReadyBusy] = useState(false)

  const mountedRef = useRef(true)
  const busyRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hasScan = scan !== null

  useEffect(() => {
    if (!store) return
    void store.loadWatch()
  }, [store])

  // Step 1: automatically save a copy of saves once when opening this screen after an update.
  const watchChanged = guardState.watch?.changed === true
  const watchCurrent = guardState.watch?.current ?? null
  useEffect(() => {
    if (!store || !watchChanged || watchCurrent === null) return
    void store.runSaveCopyForUpdate(watchCurrent, false)
  }, [store, watchChanged, watchCurrent])

  // Reads only. Nothing here changes a file until she clicks (except Step 1 once after an update).
  const load = useCallback(async () => {
    if (!api) {
      setLoading(false)
      return
    }
    try {
      if (hasScan) {
        // Each half is kept on its own: a failed load must never look like an empty list.
        const [list, journal, waitingRes] = await Promise.allSettled([
          api.invoke('groups:disabled'),
          api.invoke('journal:list'),
          api.invoke('patchguard:waiting')
        ])
        if (!mountedRef.current) return
        if (list.status === 'fulfilled') setDisabled(list.value)
        if (journal.status === 'fulfilled') setEntries(journal.value)
        if (waitingRes.status === 'fulfilled') setWaiting(waitingRes.value)
        setLoadFailed(list.status === 'rejected' || journal.status === 'rejected')
      } else {
        const waitingRes = await api.invoke('patchguard:waiting').catch(() => null)
        if (!mountedRef.current) return
        if (waitingRes !== null) setWaiting(waitingRes)
      }
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [api, hasScan])

  useEffect(() => {
    void load()
  }, [load])

  const isBusy = busy !== null || waitingBusyId !== null || readyBusy
  useEffect(() => {
    if (!api || !busy) {
      setProgress(null)
      return
    }
    return api.onProgress((p) => {
      if (mountedRef.current && (p.task === 'backup' || p.task === 'fix')) setProgress(p)
    })
  }, [api, busy])

  const items = useMemo<ScriptItem[]>(() => buildScriptItems(scan, disabled, entries), [scan, disabled, entries])
  const { inMods, setAside, canPutBack, byFiftyFifty, needsAttention } = splitScriptItems(items)

  const runAll = useCallback(
    async (mode: BulkMode, targets: ScriptItem[]) => {
      if (!api || busyRef.current || targets.length === 0) return
      busyRef.current = true
      setProblem(null)
      setSuccess(null)
      let doneCount = 0
      try {
        for (const [i, target] of targets.entries()) {
          if (!mountedRef.current) return
          setProgress(null)
          setBusy({ mode, index: i + 1, total: targets.length, label: target.label })
          let outcome: FixOutcome
          try {
            outcome = await api.invoke('fix:apply', {
              via: 'group',
              fix: mode === 'set-aside' ? 'disable-group' : 'enable-group',
              groupId: target.groupId
            })
          } catch {
            if (mountedRef.current) setProblem({ kind: 'unexpected', mode, doneCount })
            return
          }
          if (!mountedRef.current) return
          if (outcome.status === 'done') {
            doneCount++
            continue
          }
          if (outcome.status === 'refused') {
            setProblem({ kind: 'refused', mode, label: target.label, refusal: outcome.refusal, doneCount })
            return
          }
          setProblem({ kind: 'stopped', mode, label: target.label, detail: outcome.detail, doneCount })
          return
        }
        setSuccess({ mode, count: doneCount })
      } finally {
        try {
          if (mountedRef.current) {
            await load()
          }
        } finally {
          busyRef.current = false
          if (mountedRef.current) {
            setBusy(null)
          }
        }
      }
    },
    [api, load]
  )

  const handleTurnBackOn = useCallback(
    async (mod: WaitingOnMod) => {
      if (!api || busyRef.current) return
      busyRef.current = true
      setWaitingBusyId(mod.entryId)
      setWaitingNotice(null)
      try {
        let outcome = await api.invoke('fix:apply', {
          via: 'group',
          fix: 'enable-group',
          groupId: mod.groupId
        })
        if (
          !hasScan &&
          outcome.status === 'refused' &&
          outcome.refusal.why === 'out-of-date' &&
          outcome.refusal.detail === 'no-scan'
        ) {
          const fallback = await api.invoke('journal:undo', { entryId: mod.entryId }).catch(() => null)
          if (fallback !== null) outcome = fallback
        }
        if (!mountedRef.current) return
        if (outcome.status === 'done') {
          setWaitingNotice({ kind: 'enabled', label: mod.label })
        } else if (outcome.status === 'refused') {
          setWaitingNotice({ kind: 'fix-refused', refusal: outcome.refusal })
        } else {
          setWaitingNotice({ kind: 'stopped', detail: outcome.detail || 'Open History to check what moved.' })
        }
        await load()
      } catch {
        if (mountedRef.current) setWaitingNotice({ kind: 'unexpected' })
      } finally {
        busyRef.current = false
        if (mountedRef.current) setWaitingBusyId(null)
      }
    },
    [api, hasScan, load]
  )

  const handleConfirmClearHolding = useCallback(
    async (mod: WaitingOnMod) => {
      if (!api || busyRef.current) return
      busyRef.current = true
      setWaitingBusyId(mod.entryId)
      setWaitingNotice(null)
      setConfirmClear(null)
      try {
        const result = await api.invoke('patchguard:clear-holding', { entryId: mod.entryId })
        if (!mountedRef.current) return
        if (result.kind === 'done') {
          setWaitingNotice({ kind: 'cleared', label: mod.label })
        } else {
          setWaitingNotice({ kind: 'refused', copy: clearHoldingRefusalCopy(result.why) })
        }
        await load()
      } catch {
        if (mountedRef.current) setWaitingNotice({ kind: 'unexpected' })
      } finally {
        busyRef.current = false
        if (mountedRef.current) setWaitingBusyId(null)
      }
    },
    [api, load]
  )

  // Step 1's save copy must finish before the game can start.
  const savingCopy = guardState.autoSaveCopy.status === 'running'

  const handleReadyAndPlay = useCallback(async () => {
    if (!store || readyBusy || savingCopy) return
    setReadyBusy(true)
    try {
      await store.markSeen()
      await store.play(true)
    } finally {
      if (mountedRef.current) setReadyBusy(false)
    }
  }, [store, readyBusy, savingCopy])

  const showThreeStepFlow = watchChanged || guardState.autoSaveCopy.status !== 'idle'

  return {
    scan,
    store,
    guardState,
    loading,
    loadFailed,
    busy,
    progress,
    problem,
    success,
    waiting,
    waitingNotice,
    waitingBusyId,
    confirmClear,
    readyBusy,
    items,
    inMods,
    setAside,
    canPutBack,
    byFiftyFifty,
    needsAttention,
    isBusy,
    savingCopy,
    showThreeStepFlow,
    watchCurrent,
    retryLoad: () => {
      setLoading(true)
      void load()
    },
    runAll,
    handleTurnBackOn,
    handleConfirmClearHolding,
    handleReadyAndPlay,
    askClear: setConfirmClear,
    cancelClear: () => setConfirmClear(null),
    retrySaveCopy: () => void store?.runSaveCopyForUpdate(watchCurrent, true)
  }
}
