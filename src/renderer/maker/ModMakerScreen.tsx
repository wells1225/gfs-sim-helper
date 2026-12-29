import {
  AlertTriangle,
  CheckCircle2,
  History as HistoryIcon,
  Info,
  LoaderCircle,
  ShieldAlert,
  Undo2
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type {
  AssistProvider,
  FixOutcome,
  FixRefusal,
  MakerBuildPreview,
  MakerFixPreview,
  MakerProject,
  MakerStatus,
  Progress,
  Studio3dAddonStatus,
  Studio3dPcCheckResult
} from '../../shared/model.ts'
import { STUDIO3D_READY } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { CreateRoutingBanner } from '../create/CreateRoutingBanner.tsx'
import { Local3dPromptDialog } from '../create/Local3dPromptDialog.tsx'
import { isLocalGpuCapableTier, resolveCreateRouting, shouldOfferLocal3dPopup } from '../create/routing.ts'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { LOAD_FAILED_COPY, UNEXPECTED_COPY, progressCopy, refusalMessage } from '../fixes/words.ts'
import { dismissLocal3dPrompt, isLocal3dPromptDismissed } from '../lib/preferences.ts'
import { useNav } from '../nav.tsx'
import { InstallFolderPrompt, needsGameFolder } from '../screens/InstallFolderPrompt.tsx'
import { useSession } from '../session.tsx'
import {
  activePaidCall,
  claimInstall,
  claimUndo,
  fileOpState,
  isFileOpBusy,
  notifyProjectsChanged,
  onFileOpChange,
  onPaidCallDone,
  onProjectsChanged,
  releaseInstall,
  releaseUndo,
  startPaidCall,
  takePaidCallDone,
  type ActivePaidCall,
  type PaidCallDone
} from './active-call.ts'
import { BudgetHeader } from './BudgetHeader.tsx'
import { BuildModCard, type BuildStep } from './BuildModCard.tsx'
import { FixModPanel, type FixFlowState } from './FixModPanel.tsx'
import { PcCheckCard } from './PcCheckCard.tsx'
import { ProjectList } from './ProjectList.tsx'
import { MAX_MOD_PROMPT_CHARS, SCRIPT_MOD_NOTE, countChars, findProjectForFixRoute } from './words.ts'

interface InstalledBannerState {
  title: string
  version: number
  hasScript: boolean
  entryId: string
  canUndo: boolean
  undone: boolean
}

interface PartWayState {
  detail: string
  entryId: string | null
  title: string
  canUndo: boolean
}

function upsertProject(list: readonly MakerProject[], updated: MakerProject): MakerProject[] {
  const next = [updated, ...list.filter((item) => item.id !== updated.id)]
  return next.sort((a, b) =>
    a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1
  )
}

export interface ModMakerScreenProps {
  fixProjectId?: string
  fixGroupId?: string
}

export function ModMakerScreen({ fixProjectId, fixGroupId }: ModMakerScreenProps = {}) {
  const api = useOptionalApi()
  const { go } = useNav()
  const { setScan } = useSession()

  const [status, setStatus] = useState<MakerStatus | null>(null)
  const [projects, setProjects] = useState<MakerProject[]>([])
  const [loading, setLoading] = useState(api !== null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [selectedProvider, setSelectedProvider] = useState<AssistProvider>('claude')
  const userPickedProviderRef = useRef(false)
  const hadChatGptActiveRef = useRef(false)
  const [pcCheck, setPcCheck] = useState<Studio3dPcCheckResult | null>(null)
  const [addonStatus, setAddonStatus] = useState<Studio3dAddonStatus | null>(null)
  const [promptDismissed, setPromptDismissed] = useState<boolean>(() => isLocal3dPromptDismissed())
  const [popupOpen, setPopupOpen] = useState(false)

  const [paidCall, setPaidCall] = useState<ActivePaidCall | null>(() => activePaidCall(api))
  // The paid call seen running on the first render. If it finishes before this screen listens, its result is
  // taken from the slot instead of being lost.
  const observedPreviewIdRef = useRef<string | null>(paidCall?.previewId ?? null)
  const [prompt, setPrompt] = useState(() => {
    const running = activePaidCall(api)
    return running?.kind === 'build' ? running.prompt : ''
  })
  const [retryProjectId, setRetryProjectId] = useState<string | null>(() => {
    const running = activePaidCall(api)
    return running?.kind === 'build' ? running.projectId : null
  })
  const [staleDraft, setStaleDraft] = useState(false)
  const [buildStep, setBuildStep] = useState<BuildStep>({ phase: 'compose' })
  const [previewError, setPreviewError] = useState<string | null>(null)

  const [fixState, setFixState] = useState<FixFlowState | null>(null)
  const [missingFixNotice, setMissingFixNotice] = useState(false)

  const [installingId, setInstallingId] = useState<string | null>(() => fileOpState(api).installingId)
  const [undoBusy, setUndoBusy] = useState(() => fileOpState(api).undoBusy)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [installedBanner, setInstalledBanner] = useState<InstalledBannerState | null>(null)
  const [installError, setInstallError] = useState<{
    projectId: string
    refusal: FixRefusal | 'unexpected'
  } | null>(null)
  const [partWay, setPartWay] = useState<PartWayState | null>(null)

  const mountedRef = useRef(true)
  const handledFixRouteRef = useRef<string | null>(null)
  const fixReqIdRef = useRef(0)
  const listSeqRef = useRef(0)
  const fullRefreshSeqRef = useRef(0)
  const loadingRef = useRef(loading)
  loadingRef.current = loading
  const installToastIdRef = useRef<string | number | null>(null)
  const fixPanelRef = useRef<HTMLDivElement>(null)
  const fixHeadingRef = useRef<HTMLHeadingElement>(null)
  const fixTriggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      fixReqIdRef.current += 1
    }
  }, [])

  const openAskTyler = useCallback(
    (ideaText?: string) => {
      const text = (ideaText ?? prompt).trim()
      go(text ? { screen: 'ask-tyler', initialText: text } : { screen: 'ask-tyler' })
    },
    [go, prompt]
  )

  const refreshAll = useCallback(async (): Promise<MakerProject[] | null> => {
    if (!api) {
      setLoading(false)
      return null
    }
    // Two counters: a newer full refresh owns the loading state and the status, while any newer list read
    // (such as the one after an install) wins the list, so an older answer never overwrites a newer one.
    const fullSeq = ++fullRefreshSeqRef.current
    const seq = ++listSeqRef.current
    setLoading(true)
    setLoadFailed(false)
    try {
      const [nextStatus, nextList] = await Promise.all([
        api.invoke('maker:status'),
        api.invoke('maker:list')
      ])
      if (!mountedRef.current) return null
      if (fullRefreshSeqRef.current === fullSeq) {
        setStatus(nextStatus)
        if (!userPickedProviderRef.current) {
          const nextDefault =
            nextStatus.defaultProvider ?? (nextStatus.planStatus === 'ready' ? 'chatgpt' : 'claude')
          if (nextDefault === 'chatgpt') {
            hadChatGptActiveRef.current = true
            setSelectedProvider('chatgpt')
          } else if (!hadChatGptActiveRef.current) {
            setSelectedProvider(nextDefault)
          }
        }
      }
      if (listSeqRef.current !== seq) return null
      setProjects(nextList)
      return nextList
    } catch {
      if (mountedRef.current && fullRefreshSeqRef.current === fullSeq) {
        setLoadFailed(true)
      }
      return null
    } finally {
      if (mountedRef.current && fullRefreshSeqRef.current === fullSeq) {
        setLoading(false)
      }
    }
  }, [api])

  const refreshListOnly = useCallback(async () => {
    if (!api) return
    const seq = ++listSeqRef.current
    const nextList = await api.invoke('maker:list').catch(() => null)
    if (!mountedRef.current || listSeqRef.current !== seq) return
    if (nextList) setProjects(nextList)
  }, [api])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  // Load 3D hardware and tool status independently so a slow GPU probe never blocks Make a mod.
  useEffect(() => {
    if (!api || !STUDIO3D_READY) return
    let active = true
    void api
      .invoke('studio3d:pc-status')
      .then((nextPc) => {
        if (active) setPcCheck(nextPc?.lastCheck ?? null)
      })
      .catch(() => {})
    void api
      .invoke('studio3d:addon-status')
      .then((nextAddon) => {
        if (active) setAddonStatus(nextAddon)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [api])

  // An install or undo started from any screen (even one closed since, through its toast) refreshes this one.
  useEffect(() => {
    if (!api) return
    return onProjectsChanged(api, () => {
      if (mountedRef.current) void refreshListOnly()
    })
  }, [api, refreshListOnly])

  const isInstallingOrUndoing = installingId !== null || undoBusy
  useEffect(() => {
    if (!api || !isInstallingOrUndoing) {
      setProgress(null)
      return
    }
    return api.onProgress((p) => {
      if (mountedRef.current && (p.task === 'backup' || p.task === 'fix')) {
        setProgress(p)
      }
    })
  }, [api, isInstallingOrUndoing])

  const planReady = status?.planStatus === 'ready'
  // Keep ChatGPT selected once active or chosen even if the session drops on refresh, so it never silently flips to Claude.
  const activeProvider: AssistProvider =
    selectedProvider === 'chatgpt' && (planReady || userPickedProviderRef.current || hadChatGptActiveRef.current)
      ? 'chatgpt'
      : selectedProvider === 'claude'
        ? 'claude'
        : planReady
          ? 'chatgpt'
          : 'claude'
  const isSubscription = activeProvider === 'chatgpt'

  const offerLocalPopup =
    STUDIO3D_READY &&
    shouldOfferLocal3dPopup({
      pcCheck,
      addon: addonStatus,
      dismissed: promptDismissed
    })

  useEffect(() => {
    if (offerLocalPopup) setPopupOpen(true)
  }, [offerLocalPopup])

  const startFixPreview = useCallback(
    async (project: MakerProject) => {
      if (!api) return
      const activeEl = document.activeElement
      if (activeEl instanceof HTMLElement && activeEl !== document.body) {
        fixTriggerRef.current = activeEl
      }
      const reqId = ++fixReqIdRef.current
      setMissingFixNotice(false)
      setFixState({ phase: 'loading', project })
      try {
        const includeProvider = planReady || userPickedProviderRef.current || hadChatGptActiveRef.current
        const preview = await api.invoke('maker:fix-preview', {
          projectId: project.id,
          ...(includeProvider ? { provider: activeProvider } : {})
        })
        if (!mountedRef.current || fixReqIdRef.current !== reqId) return
        if (preview === null) {
          setFixState({ phase: 'no-log', project })
          return
        }
        setFixState({ phase: 'preview', project, preview, sending: false })
      } catch {
        if (!mountedRef.current || fixReqIdRef.current !== reqId) return
        setFixState({
          phase: 'failed',
          project,
          why: 'error',
          detail: 'Could not prepare a fix preview.'
        })
      }
    },
    [activeProvider, api, planReady]
  )

  const closeFixPanel = useCallback(() => {
    fixReqIdRef.current += 1
    setFixState(null)
    const trigger = fixTriggerRef.current
    fixTriggerRef.current = null
    if (trigger && trigger.isConnected) {
      trigger.focus()
    }
  }, [])

  const activeFixProjectId = fixState?.project.id ?? null
  useEffect(() => {
    if (!activeFixProjectId) return
    const el = fixPanelRef.current
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
    fixHeadingRef.current?.focus()
  }, [activeFixProjectId])

  const routeFixKey = fixProjectId || fixGroupId ? `${fixProjectId ?? ''}|${fixGroupId ?? ''}` : null
  useEffect(() => {
    if (!routeFixKey || loading || loadFailed) return
    if (handledFixRouteRef.current === routeFixKey) return
    handledFixRouteRef.current = routeFixKey

    // A paid fix for this same mod is still running: its result comes to this screen, so open nothing over it.
    const running = activePaidCall(api)
    if (running?.kind === 'fix' && findProjectForFixRoute([running.project], fixProjectId, fixGroupId)) return

    const matched = findProjectForFixRoute(projects, fixProjectId, fixGroupId)
    if (matched) {
      void startFixPreview(matched)
    } else {
      setMissingFixNotice(true)
    }
  }, [api, routeFixKey, loading, loadFailed, projects, fixProjectId, fixGroupId, startFixPreview])

  const runPreview = useCallback(
    async (promptText: string, draftProjectId: string | null) => {
      if (!api || activePaidCall(api)) return
      const trimmed = promptText.trim()
      if (!trimmed) return

      setPreviewError(null)
      setBuildStep({ phase: 'previewing' })

      try {
        const includeProvider = planReady || userPickedProviderRef.current || hadChatGptActiveRef.current
        const req = {
          prompt: promptText,
          ...(draftProjectId ? { projectId: draftProjectId } : {}),
          ...(includeProvider ? { provider: activeProvider } : {})
        }
        const preview = await api.invoke('maker:preview', req)
        if (!mountedRef.current) return
        // Keep the draft id main gave (a new one, or an earlier unfinished draft of the same idea), so editing
        // the wording and previewing again stays under the same per-mod limit.
        setRetryProjectId(preview.projectId)
        setStaleDraft(false)
        setBuildStep({ phase: 'preview', preview, building: false })
      } catch (err) {
        if (!mountedRef.current) return
        const msg = err instanceof Error ? err.message : ''
        if (draftProjectId && msg.toLowerCase().includes('unknown or completed')) {
          // Never start a fresh limit behind her back: she chooses Start a new idea herself.
          setBuildStep({ phase: 'compose' })
          setStaleDraft(true)
          return
        }
        setBuildStep({ phase: 'compose' })
        setPreviewError('Could not prepare the preview right now. Nothing was sent. Try again in a moment.')
      }
    },
    [activeProvider, api, planReady]
  )

  const handlePreviewSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault()
      if (countChars(prompt) > MAX_MOD_PROMPT_CHARS || !prompt.trim()) return
      void runPreview(prompt, retryProjectId)
    },
    [prompt, retryProjectId, runPreview]
  )

  const applyBudgetResultStatus = useCallback(
    (result: { status: string; why?: string; budget: MakerStatus['budget'] }, provider?: AssistProvider) => {
      setStatus((prev) => {
        if (!prev) return prev
        const isChatGptCall = provider === 'chatgpt'
        const keyStatus =
          !isChatGptCall && result.status === 'ask-tyler' && result.why === 'no-key'
            ? 'not-set'
            : !isChatGptCall && result.status === 'ask-tyler' && result.why === 'encryption-unavailable'
              ? 'encryption-unavailable'
              : prev.keyStatus
        const planStatus =
          isChatGptCall &&
          ((result.status === 'ask-tyler' && result.why === 'no-key') ||
            (result.status === 'failed' && result.why === 'key-rejected'))
            ? 'disconnected'
            : prev.planStatus
        return {
          ...prev,
          keyStatus,
          ...(planStatus !== undefined ? { planStatus } : {}),
          budget: result.budget,
          canBuild:
            planStatus === 'ready' ||
            (keyStatus === 'set' && !result.budget.monthlyCapReached && !result.budget.damaged)
        }
      })
    },
    []
  )

  const handlePaidDone = useCallback(
    ({ call, outcome }: PaidCallDone) => {
      setPaidCall(null)
      const callProvider = call.provider
      // A full refresh still loading asked for its status before this call was paid for, so start a newer
      // one instead of letting that older budget win. Otherwise only the list needs reading again.
      const refreshAfterPaid = () => void (loadingRef.current ? refreshAll() : refreshListOnly())
      if (call.kind === 'build') {
        if (!outcome.ok) {
          setRetryProjectId(call.projectId)
          setBuildStep({
            phase: 'failed',
            why: 'error',
            detail: 'Unexpected error while building.',
            projectId: call.projectId,
            provider: callProvider
          })
          return
        }
        const result = outcome.result
        applyBudgetResultStatus(result, callProvider)
        if (result.status === 'ready') {
          setRetryProjectId(null)
          setStaleDraft(false)
          setPrompt('')
          setProjects((prev) => upsertProject(prev, result.project))
          setBuildStep({ phase: 'ready', project: result.project })
        } else if (result.status === 'ask-tyler') {
          setRetryProjectId(result.projectId ?? call.projectId)
          setBuildStep({ phase: 'ask-tyler', why: result.why, message: result.message, provider: callProvider })
        } else {
          const nextRetryId = result.projectId ?? call.projectId
          setRetryProjectId(nextRetryId)
          setBuildStep({
            phase: 'failed',
            why: result.why,
            detail: result.detail,
            projectId: nextRetryId,
            provider: callProvider
          })
        }
        refreshAfterPaid()
        return
      }

      // A fix: drop any fix preview still loading, and show the result for the mod that was sent.
      fixReqIdRef.current += 1
      const project = call.project
      // Arriving from Check-up for this same mod: the result is shown here, so the route must not open a
      // fresh fix preview over it once the first load finishes.
      if (routeFixKey && findProjectForFixRoute([project], fixProjectId, fixGroupId)) {
        handledFixRouteRef.current = routeFixKey
      }
      if (!outcome.ok) {
        setFixState({
          phase: 'failed',
          project,
          why: 'error',
          detail: 'Unexpected error while fixing.',
          provider: callProvider
        })
        return
      }
      const result = outcome.result
      applyBudgetResultStatus(result, callProvider)
      if (result.status === 'ready') {
        setProjects((prev) => upsertProject(prev, result.project))
        setFixState({ phase: 'ready', project: result.project })
      } else if (result.status === 'ask-tyler') {
        setFixState({ phase: 'ask-tyler', project, why: result.why, message: result.message, provider: callProvider })
      } else {
        setFixState({
          phase: 'failed',
          project,
          why: result.why,
          detail: result.detail,
          provider: callProvider
        })
      }
      refreshAfterPaid()
    },
    [applyBudgetResultStatus, refreshAll, refreshListOnly, routeFixKey, fixProjectId, fixGroupId]
  )

  const handlePaidDoneRef = useRef(handlePaidDone)
  handlePaidDoneRef.current = handlePaidDone
  useEffect(() => {
    if (!api) return
    const stopPaid = onPaidCallDone(api, (done) => {
      if (mountedRef.current) handlePaidDoneRef.current(done)
    })
    const stopFileOp = onFileOpChange(api, (next) => {
      if (!mountedRef.current) return
      setInstallingId(next.installingId)
      setUndoBusy(next.undoBusy)
    })
    // Read again now that we listen: a call or file op that ended between the first render and here is not left showing.
    setPaidCall(activePaidCall(api))
    const observed = observedPreviewIdRef.current
    observedPreviewIdRef.current = null
    const missed = observed ? takePaidCallDone(api, observed) : null
    if (missed) handlePaidDoneRef.current(missed)
    const currentFileOp = fileOpState(api)
    setInstallingId(currentFileOp.installingId)
    setUndoBusy(currentFileOp.undoBusy)
    return () => {
      stopPaid()
      stopFileOp()
    }
  }, [api])

  const handleBuild = useCallback(
    (preview: MakerBuildPreview) => {
      if (!api || activePaidCall(api) || isFileOpBusy(api)) return
      const call: ActivePaidCall = {
        kind: 'build',
        projectId: preview.projectId,
        projectTitle: null,
        prompt,
        previewId: preview.id,
        provider: preview.provider ?? (preview.isSubscription ? 'chatgpt' : 'claude')
      }
      if (!startPaidCall(api, call, () => api.invoke('maker:build', { previewId: preview.id }))) return
      setPaidCall(call)
      setBuildStep({ phase: 'preview', preview, building: true })
    },
    [api, prompt]
  )

  const handleSendFix = useCallback(
    (preview: MakerFixPreview, project: MakerProject) => {
      if (!api || activePaidCall(api) || isFileOpBusy(api)) return
      const call: ActivePaidCall = {
        kind: 'fix',
        projectId: project.id,
        projectTitle: project.title,
        project,
        previewId: preview.id,
        provider: preview.provider ?? (preview.isSubscription ? 'chatgpt' : 'claude')
      }
      if (!startPaidCall(api, call, () => api.invoke('maker:fix', { previewId: preview.id }))) return
      fixReqIdRef.current += 1
      setPaidCall(call)
      setFixState({ phase: 'preview', project, preview, sending: true })
    },
    [api]
  )

  const handleUndo = useCallback(
    async (entryId: string, title: string, version = 1) => {
      if (!api || !claimUndo(api)) return
      if (installToastIdRef.current !== null) {
        toast.dismiss(installToastIdRef.current)
        installToastIdRef.current = null
      }
      if (mountedRef.current) {
        setInstallError(null)
        setPartWay(null)
      }
      try {
        let outcome: FixOutcome
        try {
          outcome = await api.invoke('journal:undo', { entryId })
        } catch {
          if (mountedRef.current) {
            setInstallError({ projectId: '', refusal: 'unexpected' })
          } else {
            toast.warning(UNEXPECTED_COPY.title, { description: UNEXPECTED_COPY.detail })
          }
          return
        }

        if (outcome.status === 'done') {
          setScan(null)
          toast('Undone', {
            description:
              version > 1
                ? `Put the earlier version of ${title} back.`
                : `Put everything back for ${title}.`
          })
          if (mountedRef.current) {
            setInstalledBanner((prev) => (prev && prev.entryId === entryId ? { ...prev, undone: true } : prev))
          }
          notifyProjectsChanged(api)
          return
        }

        if (outcome.status === 'refused') {
          const copy = refusalMessage(outcome.refusal)
          if (mountedRef.current) {
            setInstallError({ projectId: '', refusal: outcome.refusal })
          } else {
            toast.warning(copy.title, { description: copy.detail })
          }
          return
        }

        setScan(null)
        notifyProjectsChanged(api)
        if (mountedRef.current) {
          setPartWay({
            detail: outcome.detail || 'Undo stopped partway through. Open History to see what moved.',
            entryId: outcome.entry.id,
            title,
            canUndo: outcome.entry.undo === 'can-undo'
          })
        } else {
          toast.warning('Undo stopped partway through', { description: 'Open History to see what moved.' })
        }
      } finally {
        releaseUndo(api)
      }
    },
    [api, setScan]
  )

  const handleInstall = useCallback(
    async (project: MakerProject) => {
      if (!api || !claimInstall(api, project.id)) return
      setInstallError(null)
      setPartWay(null)
      setInstalledBanner(null)
      setProgress(null)

      try {
        let outcome: FixOutcome
        try {
          outcome = await api.invoke('maker:install', { projectId: project.id })
        } catch {
          if (mountedRef.current) {
            setInstallError({ projectId: project.id, refusal: 'unexpected' })
          } else {
            toast.warning(UNEXPECTED_COPY.title, { description: UNEXPECTED_COPY.detail })
          }
          return
        }

        if (outcome.status === 'done') {
          setScan(null)
          const entry = outcome.entry
          const canUndo = entry.undo === 'can-undo'

          if (canUndo) {
            installToastIdRef.current = toast(`Installed ${project.title}`, {
              description: 'A backup was made first. You can undo this anytime in History.',
              action: {
                label: 'Undo',
                onClick: () => {
                  void handleUndo(entry.id, project.title, project.version)
                }
              }
            })
          } else {
            installToastIdRef.current = toast(`Installed ${project.title}`, {
              description: 'Added to your Mods folder with a backup made first.'
            })
          }

          notifyProjectsChanged(api)
          if (!mountedRef.current) return

          setInstalledBanner({
            title: project.title,
            version: project.version,
            hasScript: project.hasScript,
            entryId: entry.id,
            canUndo,
            undone: false
          })

          if (buildStep.phase === 'ready' && buildStep.project.id === project.id) {
            setBuildStep({ phase: 'compose' })
          }
          if (fixState?.phase === 'ready' && fixState.project.id === project.id) {
            setFixState(null)
          }
          return
        }

        if (outcome.status === 'refused') {
          if (mountedRef.current) {
            setInstallError({ projectId: project.id, refusal: outcome.refusal })
          } else {
            const copy = refusalMessage(outcome.refusal)
            toast.warning(copy.title, { description: copy.detail })
          }
          return
        }

        setScan(null)
        if (mountedRef.current) {
          setPartWay({
            detail: outcome.detail || 'Installing stopped partway through. You can undo what moved in History.',
            entryId: outcome.entry.id,
            title: project.title,
            canUndo: outcome.entry.undo === 'can-undo'
          })
        }
        notifyProjectsChanged(api)
        if (!mountedRef.current) {
          toast.warning('Install stopped partway through', { description: 'Open History to see what moved.' })
        }
      } finally {
        releaseInstall(api)
      }
    },
    [api, buildStep, fixState, handleUndo, setScan]
  )

  const handleRetryDraft = useCallback((project: MakerProject) => {
    setPrompt(project.prompt)
    setRetryProjectId(project.id)
    setStaleDraft(false)
    setPreviewError(null)
    setBuildStep({ phase: 'compose' })
  }, [])

  const isBuilding = buildStep.phase === 'preview' && buildStep.building
  const isFixing = fixState?.phase === 'preview' && fixState.sending
  const isActionBusy =
    buildStep.phase === 'previewing' ||
    isBuilding ||
    isFixing ||
    paidCall !== null ||
    installingId !== null ||
    undoBusy
  // After leaving Make a mod and coming back, the preview or fix panel that started the call is gone.
  const showPaidCallCard =
    paidCall !== null && !(paidCall.kind === 'build' && isBuilding) && !(paidCall.kind === 'fix' && isFixing)
  const budgetDamaged = !isSubscription && (status?.budget.damaged ?? false)
  const popupTier = pcCheck && isLocalGpuCapableTier(pcCheck.tier) ? pcCheck.tier : null
  const routingSummary =
    pcCheck !== null
      ? resolveCreateRouting({
          surface: 'mod',
          pcCheck,
          addon: addonStatus,
          chatgptReady: planReady,
          claudeKeyReady: status?.keyStatus === 'set',
          preferredCloudProvider: activeProvider
        })
      : null

  if (loading && status === null) {
    return (
      <main className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight text-foreground">Make a mod</h1>
          <p className="flex items-center gap-2 text-[0.9375rem] text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            Loading Mod Maker…
          </p>
        </div>
      </main>
    )
  }

  const progressText = progressCopy(progress)
  const furnitureOption = STUDIO3D_READY && (
    <PcCheckCard
      prompt={prompt}
      disabled={!api || loading || isActionBusy}
      onOpen={() => go({ screen: 'studio3d', initialPrompt: prompt })}
      onSetup={() => go({ screen: 'setup-wizard' })}
    />
  )

  return (
    <main className="flex flex-col gap-5">
      {popupTier && (
        <Local3dPromptDialog
          open={popupOpen}
          tier={popupTier}
          addon={addonStatus}
          onAccept={() => {
            dismissLocal3dPrompt()
            setPromptDismissed(true)
            setPopupOpen(false)
            go({ screen: 'studio3d', autoInstall3d: true })
          }}
          onDecline={() => {
            dismissLocal3dPrompt()
            setPromptDismissed(true)
          }}
          onClose={() => setPopupOpen(false)}
          onOpenChatGpt={() => {
            setPopupOpen(false)
            go({ screen: 'ai-helpers' })
          }}
          onOpenKeySetup={() => {
            setPopupOpen(false)
            go({ screen: 'key-setup' })
          }}
        />
      )}

      <BudgetHeader
        status={status}
        activeProvider={activeProvider}
        isSubscription={isSubscription}
        busy={loading || isActionBusy}
        onProviderChange={(next) => {
          userPickedProviderRef.current = true
          setSelectedProvider(next)
          if (buildStep.phase === 'preview') setBuildStep({ phase: 'compose' })
          if (fixState && (fixState.phase === 'loading' || (fixState.phase === 'preview' && !fixState.sending))) {
            fixReqIdRef.current += 1
            setFixState(null)
          }
        }}
        onRefresh={() => void refreshAll()}
        onOpenChatGpt={() => go({ screen: 'ai-helpers' })}
        onOpenKeySetup={() => go({ screen: 'key-setup' })}
        onAskTyler={() => openAskTyler()}
      >
        {(buildStep.phase === 'compose' || buildStep.phase === 'previewing') && furnitureOption}
      </BudgetHeader>

      {routingSummary && (
        <CreateRoutingBanner
          summary={routingSummary}
          onInstallLocal={() => go({ screen: 'studio3d' })}
          onOpenChatGpt={() => go({ screen: 'ai-helpers' })}
          onOpenKeySetup={() => go({ screen: 'key-setup' })}
        />
      )}

      {loadFailed && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{LOAD_FAILED_COPY.title}</AlertTitle>
              <AlertDescription>{LOAD_FAILED_COPY.detail}</AlertDescription>
              <div>
                <Button variant="outline" size="sm" onClick={() => void refreshAll()}>
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {missingFixNotice && (
        <Alert variant="info">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1">
              <AlertTitle>Could not open that mod automatically</AlertTitle>
              <AlertDescription>
                Pick the mod you want to fix from Your made mods below, or run a fresh Check-up first.
              </AlertDescription>
            </div>
          </div>
        </Alert>
      )}

      {isInstallingOrUndoing && (
        <div
          aria-live="polite"
          className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
            <span>
              {undoBusy && !progress ? 'Putting files back…' : progress ? progressText.heading : 'Installing mod safely…'}
            </span>
            {progressText.detail && (
              <span className="tabular-nums text-muted-foreground">{progressText.detail}</span>
            )}
          </div>
          <ProgressBar value={progressText.percent} aria-label={undoBusy ? 'Undo progress' : 'Install progress'} />
        </div>
      )}

      {installedBanner && (
        <Alert variant="ok" className="gap-3 p-4">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1.5">
              <AlertTitle>
                {installedBanner.undone
                  ? installedBanner.version > 1
                    ? `Undone: put the earlier version of ${installedBanner.title} back`
                    : `Undone: removed ${installedBanner.title}`
                  : `Installed ${installedBanner.title}`}
              </AlertTitle>
              <AlertDescription className="space-y-1">
                {installedBanner.undone ? (
                  <p>
                    {installedBanner.version > 1
                      ? 'Your previous version is back in your Mods folder.'
                      : 'Everything in your Mods folder was put back the way it was before.'}
                  </p>
                ) : (
                  <>
                    <p>
                      Added to your Mods folder with a backup made first. You can undo this anytime here or in History.
                    </p>
                    {installedBanner.hasScript && (
                      <p className="font-medium text-foreground">{SCRIPT_MOD_NOTE}</p>
                    )}
                  </>
                )}
              </AlertDescription>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {!installedBanner.undone && installedBanner.canUndo && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="bg-card text-foreground"
                    disabled={undoBusy}
                    onClick={() => void handleUndo(installedBanner.entryId, installedBanner.title, installedBanner.version)}
                  >
                    <Undo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Undo
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-card text-foreground"
                  onClick={() => go({ screen: 'history' })}
                >
                  <HistoryIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  View in History
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {installError && (() => {
        if (needsGameFolder(installError.refusal)) {
          return <InstallFolderPrompt action="Install" onSaved={() => { if (api) notifyProjectsChanged(api) }} />
        }
        const copy =
          installError.refusal === 'unexpected' ? UNEXPECTED_COPY : refusalMessage(installError.refusal)
        const variant = copy.tone === 'destructive' ? 'destructive' : copy.tone === 'info' ? 'info' : 'warn'
        const Icon = copy.tone === 'destructive' ? ShieldAlert : copy.tone === 'info' ? Info : AlertTriangle
        const targetProject = installError.projectId
          ? projects.find((item) => item.id === installError.projectId)
          : undefined
        return (
          <Alert variant={variant}>
            <div className="flex items-start gap-2.5">
              <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>{copy.title}</AlertTitle>
                <AlertDescription>{copy.detail}</AlertDescription>
                {copy.canRetry && targetProject && (
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isActionBusy}
                      onClick={() => void handleInstall(targetProject)}
                    >
                      Try again
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </Alert>
        )
      })()}

      {partWay && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>Change stopped partway through</AlertTitle>
              <AlertDescription>{partWay.detail}</AlertDescription>
              <div className="flex flex-wrap items-center gap-2">
                {partWay.canUndo && partWay.entryId && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="bg-card text-foreground"
                    disabled={undoBusy}
                    onClick={() => void handleUndo(partWay.entryId!, partWay.title)}
                  >
                    <Undo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Undo
                  </Button>
                )}
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={() => go({ screen: 'history' })}>
                  <HistoryIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Go to History
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {showPaidCallCard && paidCall && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs"
        >
          <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">
              {paidCall.kind === 'fix' ? `Building an update for ${paidCall.projectTitle}…` : 'Building your mod…'}
            </span>
            <span className="text-sm text-muted-foreground">
              This is still going from before. It usually takes a moment, and you can start something new when it
              finishes.
            </span>
          </div>
        </div>
      )}

      {fixState && (
        <div ref={fixPanelRef}>
          <FixModPanel
            state={fixState}
            budgetDamaged={budgetDamaged}
            isActionBusy={isActionBusy}
            installingId={installingId}
            headingRef={fixHeadingRef}
            onSendFix={handleSendFix}
            onRetryPreview={(project) => void startFixPreview(project)}
            onInstall={(project) => void handleInstall(project)}
            onRunCheckUp={() => {
              setScan(null)
              go({ screen: 'check-up' })
            }}
            onOpenChatGpt={() => go({ screen: 'ai-helpers' })}
            onOpenKeySetup={() => go({ screen: 'key-setup' })}
            onAskTyler={(ideaText) => openAskTyler(ideaText)}
            onClose={closeFixPanel}
          />
        </div>
      )}

      <BuildModCard
        buildStep={buildStep}
        prompt={prompt}
        retryProjectId={retryProjectId}
        staleDraft={staleDraft}
        isSubscription={isSubscription}
        previewError={previewError}
        isActionBusy={isActionBusy}
        budgetDamaged={budgetDamaged}
        installingId={installingId}
        onPromptChange={(next) => {
          setPrompt(next)
          if (previewError) setPreviewError(null)
        }}
        onPickExample={(examplePrompt) => {
          // Only the words change: the draft id (or a finished-draft block) stays until Start a new idea.
          setPrompt(examplePrompt)
          setPreviewError(null)
        }}
        onResetIdea={() => {
          setRetryProjectId(null)
          setStaleDraft(false)
          setPrompt('')
        }}
        onStartFresh={() => {
          setRetryProjectId(null)
          setStaleDraft(false)
          setPreviewError(null)
        }}
        onPreviewSubmit={handlePreviewSubmit}
        onBuild={handleBuild}
        onRetryPreview={(projectId) => void runPreview(prompt, projectId)}
        onEditIdea={() => setBuildStep({ phase: 'compose' })}
        onMakeAnother={() => {
          setRetryProjectId(null)
          setStaleDraft(false)
          setBuildStep({ phase: 'compose' })
        }}
        onInstall={(project) => void handleInstall(project)}
        onOpenChatGpt={() => go({ screen: 'ai-helpers' })}
        onOpenKeySetup={() => go({ screen: 'key-setup' })}
        onAskTyler={() => openAskTyler()}
        furnitureOption={furnitureOption}
      />

      <ProjectList
        projects={projects}
        budget={status?.budget ?? null}
        isSubscription={isSubscription}
        busy={isActionBusy}
        installingId={installingId}
        onInstall={(project) => void handleInstall(project)}
        onStartFix={(project) => void startFixPreview(project)}
        onRetryDraft={handleRetryDraft}
        onOpenHistory={() => go({ screen: 'history' })}
        onAskTyler={(ideaText) => openAskTyler(ideaText)}
      />
    </main>
  )
}
