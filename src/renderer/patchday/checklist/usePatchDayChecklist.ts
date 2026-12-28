import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PATCH_DAY_COPY, patchDayPhaseOf } from '../../../shared/copy/patchday.ts'
import type { Progress, WaitingOnMod } from '../../../shared/model.ts'
import {
  PATCH_DAY_STEPS,
  type PatchDayAck,
  type PatchDayOpenPage,
  type PatchDayPageKind,
  type PatchDayRefusal,
  type PatchDaySetAsidePreview,
  type PatchDayState,
  type PatchDayStep,
  type PatchDayStepId
} from '../../../shared/patchday.ts'
import { useOptionalApi } from '../../fixes/optional-api.ts'
import { usePatchGuardStore } from '../../patchguard/store.ts'
import { useSession } from '../../session.tsx'
import { sameFolder, type WaitingNotice } from '../parts/script-items.ts'
import type { CacheStepResult } from './CacheStep.tsx'
import type { SetAsideResult, UndoSetAsideNotice } from './SetAsideStep.tsx'
import { createPatchDayActions } from './actions.ts'
import { runClearWaitingHolding, runEnableWaitingMod, runPutBackAllWaiting } from './waiting-actions.ts'

function stepOf(state: PatchDayState | null, id: PatchDayStepId): PatchDayStep {
  return (
    state?.steps.find((s) => s.id === id) ?? {
      id,
      state: 'not-yet',
      at: null,
      runId: null,
      blockedBy: null
    }
  )
}

export function usePatchDayChecklist(enabled: boolean) {
  const api = useOptionalApi()
  const { scan, setScan } = useSession()
  const { store, state: guardState } = usePatchGuardStore(api)
  const actions = useMemo(() => (api ? createPatchDayActions(api) : null), [api])

  const [state, setState] = useState<PatchDayState | null>(null)
  const [waiting, setWaiting] = useState<WaitingOnMod[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [waitingFailed, setWaitingFailed] = useState(false)

  const [preview, setPreview] = useState<PatchDaySetAsidePreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewRefusal, setPreviewRefusal] = useState<PatchDayRefusal | null>(null)
  const [selectedStepIds, setSelectedStepIds] = useState<Set<string>>(() => new Set())

  const [setAsideBusy, setSetAsideBusy] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [cacheBusy, setCacheBusy] = useState(false)
  const [playBusy, setPlayBusy] = useState(false)
  const [ackBusy, setAckBusy] = useState(false)
  const [waitingBusyId, setWaitingBusyId] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)

  const [setAsideResult, setSetAsideResult] = useState<SetAsideResult | null>(null)
  const [undoNotice, setUndoNotice] = useState<UndoSetAsideNotice | null>(null)
  const [cacheResult, setCacheResult] = useState<CacheStepResult | null>(null)
  const [failedPage, setFailedPage] = useState<PatchDayOpenPage['which'] | null>(null)
  const [refusedAck, setRefusedAck] = useState<PatchDayAck | null>(null)
  const [waitingNotice, setWaitingNotice] = useState<WaitingNotice | null>(null)
  const [confirmClear, setConfirmClear] = useState<WaitingOnMod | null>(null)

  const mountedRef = useRef(true)
  const busyRef = useRef(false)
  const loadSeqRef = useRef(0)
  const previewSeqRef = useRef(0)
  const openingPageRef = useRef(false)
  const prevCopyRef = useRef(guardState.autoSaveCopy)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadSeqRef.current++
      previewSeqRef.current++
    }
  }, [])

  useEffect(() => {
    if (!enabled || !store) return
    void store.loadWatch()
  }, [enabled, store])

  const loadAll = useCallback(async () => {
    if (!enabled || !actions) {
      setLoading(false)
      return
    }
    const seq = ++loadSeqRef.current
    try {
      const [stateRes, waitingRes] = await Promise.allSettled([actions.getState(), actions.getWaiting()])
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      if (stateRes.status === 'fulfilled') {
        setState(stateRes.value)
        setLoadFailed(false)
      } else {
        setLoadFailed(true)
      }
      if (waitingRes.status === 'fulfilled') {
        setWaiting(waitingRes.value)
        setConfirmClear((current) =>
          waitingRes.value.find((row) => row.entryId === current?.entryId && row.state === 'back-in-mods') ?? null
        )
        setWaitingFailed(false)
      } else {
        setConfirmClear(null)
        setWaitingFailed(true)
      }
      return stateRes.status === 'fulfilled' ? stateRes.value : null
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) setLoading(false)
    }
  }, [enabled, actions])

  useEffect(() => {
    if (!enabled) return
    void loadAll()
  }, [enabled, loadAll])

  const savesStep = stepOf(state, 'saves-copied')
  const setAsideStep = stepOf(state, 'set-aside')
  const cacheStep = stepOf(state, 'caches-cleared')
  const playStep = stepOf(state, 'played')
  const putBackStep = stepOf(state, 'put-back')

  const waitForEa = state?.note?.kind === 'wait-for-ea'
  const episodeVersion = state?.episode && state.episode.closedAt === null ? state.episode.toVersion : null

  // The launch request returns before the game writes its version file. Read again
  // on return, keeping older reads from replacing a newer action or acknowledgement.
  useEffect(() => {
    if (!enabled || !episodeVersion) return
    const refresh = () => {
      if (!busyRef.current) void loadAll()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [enabled, episodeVersion, loadAll])

  // Step 1: auto-run save copy once when an update episode is open and saves are not copied yet.
  useEffect(() => {
    if (!enabled || !store || !state?.ready || !episodeVersion) return
    if (savesStep.state !== 'not-yet') return
    void store.runSaveCopyForUpdate(episodeVersion, false)
  }, [enabled, store, state?.ready, episodeVersion, savesStep.state])

  // Reload authoritative state whenever a save copy finishes in this session.
  useEffect(() => {
    const copy = guardState.autoSaveCopy
    const changed = prevCopyRef.current !== copy
    prevCopyRef.current = copy
    if (enabled && changed && copy.status === 'done') void loadAll()
  }, [enabled, guardState.autoSaveCopy, loadAll])

  const loadPreview = useCallback(
    async (scanId: string, holdPreTicks: boolean) => {
      if (!actions) return
      const seq = ++previewSeqRef.current
      setPreview(null)
      setPreviewLoading(true)
      setPreviewRefusal(null)
      try {
        const answer = await actions.previewSetAside(scanId)
        if (!mountedRef.current || previewSeqRef.current !== seq) return
        if (answer.ok) {
          setPreview(answer.value)
          setSelectedStepIds(
            holdPreTicks
              ? new Set()
              : new Set(answer.value.rows.filter((r) => r.preTicked).map((r) => r.stepId))
          )
        } else {
          setPreview(null)
          setPreviewRefusal(answer.refusal)
        }
      } catch {
        if (!mountedRef.current || previewSeqRef.current !== seq) return
        setPreview(null)
        setPreviewRefusal({ why: 'out-of-date' })
      } finally {
        if (mountedRef.current && previewSeqRef.current === seq) {
          setPreviewLoading(false)
        }
      }
    },
    [actions]
  )

  const scanId = scan?.id ?? null
  useEffect(() => {
    if (!enabled || !state?.ready || !scanId || setAsideStep.state === 'not-needed') {
      previewSeqRef.current++
      setPreviewLoading(false)
      setPreview(null)
      setPreviewRefusal(null)
      setSelectedStepIds(new Set())
      return
    }
    void loadPreview(scanId, waitForEa)
  }, [enabled, state?.ready, scanId, episodeVersion, setAsideStep.state, waitForEa, loadPreview])

  const isBusy =
    setAsideBusy || undoBusy || cacheBusy || playBusy || ackBusy || waitingBusyId !== null

  useEffect(() => {
    if (!api || (!setAsideBusy && !cacheBusy)) {
      setProgress(null)
      return
    }
    return api.onProgress((p) => {
      if (mountedRef.current && (p.task === 'backup' || p.task === 'fix')) setProgress(p)
    })
  }, [api, setAsideBusy, cacheBusy])

  const toggleRow = useCallback((stepId: string) => {
    setSelectedStepIds((prev) => {
      const next = new Set(prev)
      if (next.has(stepId)) next.delete(stepId)
      else next.add(stepId)
      return next
    })
  }, [])

  const openPage = useCallback(
    async (req: PatchDayOpenPage) => {
      if (!actions || openingPageRef.current) return
      openingPageRef.current = true
      setFailedPage(null)
      try {
        const result = await actions.openPage(req).catch(() => 'refused')
        if (mountedRef.current && result !== 'opened') setFailedPage(req.which)
      } finally {
        openingPageRef.current = false
      }
    },
    [actions]
  )

  const handleOpenRowPage = useCallback(
    (groupId: string, which: PatchDayPageKind) => {
      if (!scanId) return
      void openPage({ which, scanId, groupId })
    },
    [scanId, openPage]
  )

  const handleOpenNoteSource = useCallback(() => {
    void openPage({ which: 'update-note' })
  }, [openPage])

  const handleConfirmSetAside = useCallback(
    async (stepIds: string[]) => {
      if (!actions || !preview || preview.scanId !== scan?.id || busyRef.current || stepIds.length === 0) return
      busyRef.current = true
      setSetAsideBusy(true)
      setSetAsideResult(null)
      setUndoNotice(null)
      const startedScanId = preview.scanId
      try {
        const outcome = await actions.applySetAside(preview.scanId, preview.planId, stepIds)
        if (!mountedRef.current) return
        if (!outcome.ok) {
          setSetAsideResult({ kind: 'refused', refusal: outcome.refusal })
          return
        }
        const run = outcome.run
        if (run.status === 'done') {
          setScan((prev) => (prev?.id === startedScanId ? run.scan : prev))
          setSetAsideResult({ kind: 'done', count: run.entries.length, runId: run.runId })
          await loadAll()
        } else if (run.status === 'refused') {
          setSetAsideResult({ kind: 'fix-refused', refusal: run.refusal })
        } else {
          if (run.scan || run.entries.length > 0) {
            setScan((prev) => (prev?.id === startedScanId ? run.scan : prev))
          }
          setSetAsideResult({ kind: 'stopped', detail: run.detail, runId: run.runId })
          await loadAll()
        }
      } catch {
        if (mountedRef.current) setSetAsideResult({ kind: 'unexpected' })
      } finally {
        busyRef.current = false
        if (mountedRef.current) setSetAsideBusy(false)
      }
    },
    [actions, preview, scan, setScan, loadAll]
  )

  const handleUndoAll = useCallback(
    async (runId: string) => {
      if (!actions || busyRef.current) return
      busyRef.current = true
      setUndoBusy(true)
      setUndoNotice(null)
      const startedFolderPath = scan?.folder.path ?? null
      try {
        // A manual update may have arrived while this page stayed in focus.
        const fresh = await loadAll()
        if (!fresh?.ready || stepOf(fresh, 'set-aside').runId !== runId) return
        const undone = await actions.undoSetAside(runId)
        if (!mountedRef.current) return
        if (undone.status === 'done' || (undone.status === 'stopped-part-way' && undone.entries.length > 0)) {
          const restoredFolders =
            undone.entries.length > 0
              ? undone.entries.map((e) => e.folderPath)
              : startedFolderPath
                ? [startedFolderPath]
                : []
          setScan((prev) =>
            prev && prev.id === scan?.id && restoredFolders.some((fp) => sameFolder(prev.folder.path, fp)) ? null : prev
          )
        }
        if (undone.status === 'done') {
          setSetAsideResult(null)
          const refreshed = await loadAll()
          if (refreshed) setUndoNotice({ kind: 'done' })
        } else if (undone.status === 'refused') {
          setUndoNotice({ kind: 'refused', refusal: undone.refusal })
        } else {
          setUndoNotice({ kind: 'stopped', detail: undone.detail })
          await loadAll()
        }
      } catch {
        if (mountedRef.current) setUndoNotice({ kind: 'unexpected' })
      } finally {
        busyRef.current = false
        if (mountedRef.current) setUndoBusy(false)
      }
    },
    [actions, scan, setScan, loadAll]
  )

  const sendAck = useCallback(
    async (ack: PatchDayAck): Promise<boolean> => {
      if (!actions || !episodeVersion || busyRef.current) return false
      busyRef.current = true
      setAckBusy(true)
      setRefusedAck(null)
      try {
        // The player may click before the focus refresh sees a newly installed hotfix.
        const fresh = await loadAll()
        if (!fresh?.ready || fresh.episode?.toVersion !== episodeVersion || fresh.episode.closedAt !== null) {
          if (mountedRef.current) setRefusedAck(ack)
          return false
        }
        // A finish click only applies to the warning and episode she saw.
        // loadAll has already refreshed the checklist for her next choice.
        if (ack === 'all-done' && (
          fresh.episode.noticedAt !== state?.episode?.noticedAt ||
          stepOf(fresh, 'put-back').blockedBy !== putBackStep.blockedBy
        )) {
          setRefusedAck(ack)
          return false
        }
        const answer = await actions.ack(ack)
        if (answer.ok && ack === 'all-done') void store?.loadWatch(true)
        if (!mountedRef.current) return false
        if (answer.ok) {
          loadSeqRef.current++
          setLoading(false)
          setState(answer.value)
          return true
        }
        if (answer.refusal.why === 'no-episode' || answer.refusal.why === 'out-of-date') await loadAll()
        if (mountedRef.current) setRefusedAck(ack)
        return false
      } catch {
        if (mountedRef.current) setRefusedAck(ack)
        return false
      } finally {
        busyRef.current = false
        if (mountedRef.current) setAckBusy(false)
      }
    },
    [actions, store, episodeVersion, state?.episode?.noticedAt, putBackStep.blockedBy, loadAll]
  )

  const handleClearCaches = useCallback(
    async (findingId: string): Promise<boolean> => {
      if (!actions || busyRef.current || loadFailed) return false
      busyRef.current = true
      setCacheBusy(true)
      setCacheResult(null)
      try {
        const outcome = await actions.clearCaches(findingId)
        if (!mountedRef.current) return false
        if (outcome.status === 'done') {
          setCacheResult({ kind: 'done' })
          const fresh = await loadAll()
          // Clear and play must not launch against a new episode or a newly blocked step.
          return (
            !!fresh?.ready &&
            fresh.gameVersion === state?.gameVersion &&
            fresh.episode?.closedAt === state?.episode?.closedAt &&
            stepOf(fresh, 'played').state !== 'blocked'
          )
        }
        if (outcome.status === 'refused') {
          setCacheResult({ kind: 'refused', refusal: outcome.refusal })
          return false
        }
        setCacheResult({ kind: 'stopped', detail: outcome.detail })
        await loadAll()
        return false
      } catch {
        if (mountedRef.current) setCacheResult({ kind: 'unexpected' })
        return false
      } finally {
        busyRef.current = false
        if (mountedRef.current) setCacheBusy(false)
      }
    },
    [actions, loadAll, loadFailed, state?.gameVersion, state?.episode?.closedAt]
  )

  const savingCopy = guardState.autoSaveCopy.status === 'running'

  const handlePlay = useCallback(async () => {
    if (!store || busyRef.current || savingCopy || playStep.state === 'blocked' || loadFailed) return
    busyRef.current = true
    setPlayBusy(true)
    try {
      // Never calls patchguard:seen: the checklist stays open through "How did it go?" and step 5.
      await store.play(true)
      if (mountedRef.current) await loadAll()
    } finally {
      busyRef.current = false
      if (mountedRef.current) setPlayBusy(false)
    }
  }, [store, savingCopy, playStep.state, loadFailed, loadAll])

  const handleClearAndPlay = useCallback(
    async (findingId: string) => {
      const cleared = await handleClearCaches(findingId)
      if (cleared && mountedRef.current) {
        await handlePlay()
      }
    },
    [handleClearCaches, handlePlay]
  )

  const handleTurnBackOn = useCallback(
    async (mod: WaitingOnMod) => {
      if (!actions || busyRef.current) return
      busyRef.current = true
      setWaitingBusyId(mod.entryId)
      setWaitingNotice(null)
      try {
        const notice = await runEnableWaitingMod(actions, mod, scanId !== null)
        if (!mountedRef.current) return
        setWaitingNotice(notice)
        await loadAll()
      } finally {
        busyRef.current = false
        if (mountedRef.current) setWaitingBusyId(null)
      }
    },
    [actions, scanId, loadAll]
  )

  const handlePutBackAll = useCallback(
    async (mods: WaitingOnMod[]) => {
      if (!actions || busyRef.current || mods.length === 0) return
      busyRef.current = true
      setWaitingNotice(null)
      try {
        const notice = await runPutBackAllWaiting(
          actions,
          mods,
          scanId !== null,
          (entryId) => setWaitingBusyId(entryId),
          () => mountedRef.current
        )
        if (!mountedRef.current) return
        if (notice) setWaitingNotice(notice)
        await loadAll()
      } finally {
        busyRef.current = false
        if (mountedRef.current) setWaitingBusyId(null)
      }
    },
    [actions, scanId, loadAll]
  )

  const handleConfirmClearHolding = useCallback(
    async (mod: WaitingOnMod) => {
      if (!actions || busyRef.current) return
      busyRef.current = true
      setWaitingBusyId(mod.entryId)
      setWaitingNotice(null)
      setConfirmClear(null)
      try {
        const notice = await runClearWaitingHolding(actions, mod)
        if (!mountedRef.current) return
        setWaitingNotice(notice)
        await loadAll()
      } finally {
        busyRef.current = false
        if (mountedRef.current) setWaitingBusyId(null)
      }
    },
    [actions, loadAll]
  )

  const cacheFindingId = useMemo(
    () => scan?.findings.find((f) => f.fixes.some((fix) => fix.fix === 'clear-caches'))?.id ?? null,
    [scan]
  )

  const otherCount = useMemo(() => {
    if (!scan) return 0
    const offeredIds = new Set((preview?.rows ?? []).map((r) => r.groupId))
    let total = 0
    for (const group of scan.inventory.groups) {
      if (!group.hasScript && !offeredIds.has(group.id)) {
        total += group.files.length
      }
    }
    return total
  }, [scan, preview])

  const phase = state ? patchDayPhaseOf(state) : null
  const steps = useMemo(
    () => (state ? state.steps : PATCH_DAY_STEPS.map((id) => stepOf(null, id))),
    [state]
  )

  // Undo reopens review. After play and put-back, repeating it is a choice,
  // provided both reads agree and no mod action still needs attention.
  const setAsideOptional =
    !!state?.episode && state.gameVersion === state.episode.toVersion &&
    !loadFailed && !waitingFailed && !previewRefusal &&
    setAsideStep.state === 'not-yet' && setAsideStep.runId === null &&
    playStep.state === 'done' && putBackStep.state === 'done' && waiting.length === 0 &&
    !steps.some((step) => step.state === 'blocked' || step.blockedBy !== null) &&
    (!setAsideResult || setAsideResult.kind === 'done') &&
    (!undoNotice || undoNotice.kind === 'done') &&
    (!waitingNotice || waitingNotice.kind === 'enabled' || waitingNotice.kind === 'cleared')

  const nextStepId = useMemo<PatchDayStepId | null>(() => {
    if (!episodeVersion) return null
    for (const s of steps) {
      if (s.state !== 'not-yet') continue
      if (s.id === 'set-aside' && (waitForEa || setAsideOptional)) continue
      return s.id
    }
    return null
  }, [steps, waitForEa, setAsideOptional, episodeVersion])

  return {
    scan,
    store,
    guardState,
    state,
    phase,
    steps,
    savesStep,
    setAsideStep,
    setAsideOptional,
    cacheStep,
    playStep,
    putBackStep,
    nextStepId,
    waitForEa,
    waiting,
    loading,
    loadFailed,
    waitingFailed,
    preview,
    previewLoading,
    previewRefusal,
    selectedStepIds,
    cacheFindingId,
    otherCount,
    isBusy,
    setAsideBusy,
    undoBusy,
    cacheBusy,
    playBusy,
    savingCopy,
    progress,
    setAsideResult,
    undoNotice,
    cacheResult,
    openPageNotice: failedPage && failedPage !== 'update-note' ? PATCH_DAY_COPY.openPageRefused : null,
    noteLinkFailed: failedPage === 'update-note',
    finishRefused: refusedAck === 'all-done',
    skipRefused: episodeVersion && refusedAck !== 'all-done' ? refusedAck : null,
    waitingNotice,
    waitingBusyId,
    confirmClear,
    retryLoad: () => {
      setLoading(true)
      void loadAll()
    },
    retrySaveCopy: () => {
      void store?.runSaveCopyForUpdate(state?.episode?.toVersion ?? guardState.watch?.current ?? null, true)
    },
    toggleRow,
    refreshPreview: () => {
      if (scanId) void loadPreview(scanId, waitForEa)
    },
    handleOpenRowPage,
    handleOpenNoteSource,
    handleConfirmSetAside,
    handleUndoAll,
    handleSkipSetAside: async () => {
      await sendAck('skip-set-aside')
    },
    handleClearCaches,
    handleSkipCaches: async () => {
      await sendAck('skip-caches')
    },
    handlePlay,
    handleClearAndPlay,
    handleAllDone: async () => {
      await sendAck('all-done')
    },
    handleTurnBackOn,
    handlePutBackAll,
    handleConfirmClearHolding,
    askClear: setConfirmClear,
    cancelClear: () => setConfirmClear(null)
  }
}
