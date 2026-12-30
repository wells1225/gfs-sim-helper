import { SlotProfiles } from '../recovery/Slots.tsx'
import { AlertTriangle, Layers, Power, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  CORE_CAPS,
  PLAY_SETS_READY,
  type PlaySet,
  type PlaySetMove,
  type PlaySetPlan,
  type PlaySetRefusal,
  type PlaySetsState
} from '../../shared/corebundle.ts'
import { PLAY_SETS_COPY, playSetRefusalWords, playSetSummaryWords } from '../../shared/copy/playsets.ts'
import { useErrorShake } from '../components/motion/MotionPrimitives.tsx'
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
import { sameFolder } from '../fixes/HistoryScreen.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { useNav } from '../nav.tsx'
import { useSession } from '../session.tsx'
import { PlaySetPreviewDialog } from './PreviewDialog.tsx'

export { PlaySetPreviewDialog } from './PreviewDialog.tsx'

export interface PlaySetsProps {
  /** Defaults to PLAY_SETS_READY; unit tests switch Play Sets on without flipping the shipped flag. */
  enabled?: boolean
}

interface SharedPlaySetsStore {
  state: PlaySetsState | null
  /** Goes up on every publish, so an older playsets:state reply never overwrites newer state from an action. */
  version: number
  /** Synchronous in-flight flag shared across PlaySetsBanner and PlaySetsScreen so controls cannot double-fire. */
  actionBusy: boolean
  listeners: Set<() => void>
  inflight: Promise<void> | null
}

const storesByApi = new WeakMap<object, SharedPlaySetsStore>()

function storeFor(api: object): SharedPlaySetsStore {
  let store = storesByApi.get(api)
  if (!store) {
    store = { state: null, version: 0, actionBusy: false, listeners: new Set(), inflight: null }
    storesByApi.set(api, store)
  }
  return store
}

function notifyStore(store: SharedPlaySetsStore): void {
  for (const listener of store.listeners) listener()
}

function publishState(api: object, next: PlaySetsState | null): void {
  const store = storeFor(api)
  store.state = next
  store.version += 1
  notifyStore(store)
}

function tryClaimAction(api: object): boolean {
  const store = storeFor(api)
  if (store.actionBusy) return false
  store.actionBusy = true
  notifyStore(store)
  return true
}

function releaseAction(api: object): void {
  const store = storeFor(api)
  if (!store.actionBusy) return
  store.actionBusy = false
  notifyStore(store)
}

/** refreshOnMount re-reads even when cached state exists, so outside changes (like a History undo) show up. */
function usePlaySetsState(active: boolean, refreshOnMount = false) {
  const api = useOptionalApi()
  // On screen entry, don't expose the previous folder's sets while the new read is pending.
  const [state, setLocalState] = useState<PlaySetsState | null | undefined>(() =>
    refreshOnMount ? undefined : api ? storeFor(api).state : null
  )
  const [busy, setBusy] = useState<boolean>(() => (api ? storeFor(api).actionBusy : false))

  const setState = useCallback(
    (next: PlaySetsState) => {
      if (api) {
        publishState(api, next)
      } else {
        setLocalState(next)
      }
    },
    [api]
  )

  const refresh = useCallback(async () => {
    if (!active || !api) return
    const store = storeFor(api)
    const versionAtStart = store.version
    const accept = (next: PlaySetsState | null) => {
      if (store.inflight === run && store.version === versionAtStart) publishState(api, next)
    }
    const run = api
      .invoke('playsets:state')
      .then(accept, () => accept(null))
      .finally(() => {
        if (store.inflight === run) store.inflight = null
      })
    store.inflight = run
    await run
    return store.state
  }, [active, api])

  useEffect(() => {
    if (!active || !api) return
    const store = storeFor(api)
    const versionOnMount = store.version
    const onChange = () => {
      if (!refreshOnMount || store.version !== versionOnMount) setLocalState(store.state)
      setBusy(store.actionBusy)
    }
    store.listeners.add(onChange)
    onChange()
    if (refreshOnMount || (store.state === null && store.inflight === null)) {
      void refresh()
    }
    return () => {
      store.listeners.delete(onChange)
    }
  }, [active, api, refresh, refreshOnMount])

  return { api, state, setState, refresh, busy }
}

function CheckUpButton({ disabled }: { disabled: boolean }) {
  const { setScan } = useSession()
  const { go } = useNav()
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled}
      onClick={() => {
        // Check-up otherwise displays the same rejected scan.
        setScan(null)
        go({ screen: 'check-up' })
      }}
    >
      Go to Check-up
    </Button>
  )
}

/** Pillar 4 shell banner: mods-off notice and interrupted switch notice. Renders nothing while PLAY_SETS_READY is false. */
export function PlaySetsBanner({ enabled }: PlaySetsProps = {}) {
  const active = enabled ?? PLAY_SETS_READY
  const { api, state, setState, busy } = usePlaySetsState(active)
  const { scan, setScan } = useSession()
  const { go } = useNav()
  const [error, setError] = useState<{ message: string; staleScanId?: string } | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (!active || !api || !state || !state.ready) return null
  if (!state.modsOff && !state.interrupted) return null

  const stale = error?.staleScanId && error.staleScanId === scan?.id

  const handleTurnModsOn = async () => {
    if (!scan || !state.folderPath || !sameFolder(state.folderPath, scan.folder.path)) {
      go({ screen: 'play-sets' })
      return
    }
    if (!tryClaimAction(api)) return
    setError(null)
    try {
      const res = await api.invoke('playsets:mods-on', { scanId: scan.id })
      if (res.ok) {
        setState(res.state)
        setScan(null)
      } else if (mountedRef.current) {
        setError({
          message: playSetRefusalWords(res.refusal),
          staleScanId: res.refusal.why === 'stale' ? scan.id : undefined
        })
      }
    } catch {
      if (mountedRef.current) setError({ message: PLAY_SETS_COPY.modsOnFailed })
    } finally {
      releaseAction(api)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {state.modsOff && (
        <Alert variant="warn" role="status" aria-label="Mods switched off">
          <div className="flex items-start gap-2.5">
            <Power className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1.5">
              <AlertTitle>{PLAY_SETS_COPY.modsOffBannerTitle}</AlertTitle>
              <AlertDescription>{PLAY_SETS_COPY.modsOffBannerDetail}</AlertDescription>
              {error && (!error.staleScanId || stale) && (
                <p className="text-xs text-destructive">{error.message}</p>
              )}
              <div className="flex flex-wrap gap-2 pt-0.5">
                {stale ? (
                  <CheckUpButton disabled={busy} />
                ) : (
                  <Button size="sm" disabled={busy} onClick={() => void handleTurnModsOn()}>
                    {PLAY_SETS_COPY.turnModsBackOnButton}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Alert>
      )}

      {state.interrupted && (
        <Alert variant="warn" role="status" aria-label="Interrupted play set switch">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1.5">
              <AlertTitle>{PLAY_SETS_COPY.interruptedTitle}</AlertTitle>
              <AlertDescription>{PLAY_SETS_COPY.interruptedDetail}</AlertDescription>
              <div className="flex flex-wrap gap-2 pt-0.5">
                <Button size="sm" variant="outline" onClick={() => go({ screen: 'play-sets' })}>
                  {PLAY_SETS_COPY.homeCardOpenButton}
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}
    </div>
  )
}

/** Pillar 4 Home card. Renders nothing while PLAY_SETS_READY is false. */
export function PlaySetsHomeCard({ enabled }: PlaySetsProps = {}) {
  const active = enabled ?? PLAY_SETS_READY
  const { api, state } = usePlaySetsState(active)
  const { go } = useNav()

  if (!active || !api || !state || !state.ready) return null

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-muted-foreground" aria-hidden="true" />
            <CardTitle className="text-base">{PLAY_SETS_COPY.homeCardTitle}</CardTitle>
          </div>
          <Button size="sm" variant="outline" onClick={() => go({ screen: 'play-sets' })}>
            {PLAY_SETS_COPY.homeCardOpenButton}
          </Button>
        </div>
        <CardDescription>{playSetSummaryWords(state)}</CardDescription>
      </CardHeader>
    </Card>
  )
}

/** Pillar 4 route screen. Renders nothing while PLAY_SETS_READY is false. */
export function PlaySetsScreen({ enabled }: PlaySetsProps = {}) {
  const active = enabled ?? PLAY_SETS_READY
  const { api, state, setState, refresh, busy } = usePlaySetsState(active, true)
  const { scan, setScan } = useSession()
  const { go } = useNav()

  const [newName, setNewName] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [failedMoves, setFailedMoves] = useState<PlaySetMove[]>([])
  const [preview, setPreview] = useState<{ set: PlaySet; plan: PlaySetPlan } | null>(null)
  const [modsOffConfirmOpen, setModsOffConfirmOpen] = useState(false)
  const [folderConflict, setFolderConflict] = useState(false)
  const [focusAction, setFocusAction] = useState(false)
  const folderDescription = useId()
  const recovery = useRef<HTMLDivElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const modsButton = useRef<HTMLButtonElement>(null)
  const currentScan = useRef(scan)
  const { triggerShake, shakeClassName } = useErrorShake()
  const mountedRef = useRef(true)

  useLayoutEffect(() => {
    currentScan.current = scan
  }, [scan])

  useEffect(() => {
    if (busy || !focusAction) return
    const next = newName.trim() ? saveButton.current : modsButton.current
    const card = recovery.current
    const action = card?.querySelector('button') ?? next
    action?.focus()
    // Native focus can leave the folder path above the viewport. Keep the button in view if the card is too tall.
    if (card) {
      const { top, bottom, height } = card.getBoundingClientRect()
      if (height <= window.innerHeight && (top < 0 || bottom > window.innerHeight)) {
        card.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      }
    }
    setFocusAction(false)
  }, [busy, focusAction, newName])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (!active) return null

  const savedPath = state?.folderPath
  const missingFolder = state?.ready && savedPath === null && !folderConflict
  const differentFolder = folderConflict || (!!scan && typeof savedPath === 'string' && !sameFolder(savedPath, scan.folder.path))
  const canConfirm = missingFolder && !!scan
  const needsRecovery = !scan || missingFolder || differentFolder || !state?.ready

  const requireScan = (): string | null => {
    if (needsRecovery || !scan) {
      setPreview(null)
      setModsOffConfirmOpen(false)
      setFocusAction(true)
      return null
    }
    return scan.id
  }

  const retryState = async () => {
    if (!api || !tryClaimAction(api)) return
    try {
      await refresh()
      if (mountedRef.current) setFocusAction(true)
    } finally {
      releaseAction(api)
    }
  }

  const confirmFolder = async () => {
    if (!api || !canConfirm || !tryClaimAction(api)) return
    setNotice(null)
    try {
      const settings = await api.invoke('settings:get')
      if (!mountedRef.current || currentScan.current !== scan || storeFor(api).state !== state) return
      // Only an explicit click with a still-empty choice can save this folder.
      const saved =
        settings.folderPath === null
          ? await api.invoke('settings:update', { folderPath: scan.folder.path })
          : settings
      const latest = await refresh()
      if (!mountedRef.current || currentScan.current !== scan) return
      // A conflicting read must never offer to replace a saved choice.
      setFolderConflict(
        !saved.folderPath || !sameFolder(saved.folderPath, scan.folder.path) || latest?.folderPath === null
      )
      setFocusAction(true)
    } catch {
      if (mountedRef.current) {
        setNotice("We couldn't confirm your Sims 4 folder. Please try again or choose another folder.")
        setFocusAction(true)
      }
    } finally {
      releaseAction(api)
    }
  }

  const showRefusal = async (refusal: PlaySetRefusal) => {
    if (refusal.why !== 'stale') {
      setNotice(playSetRefusalWords(refusal))
      return
    }
    setPreview(null)
    const latest = await refresh()
    if (!mountedRef.current || currentScan.current !== scan) return
    // Keep the scanned path available for confirmation if setup was skipped.
    if (scan && latest?.folderPath && sameFolder(latest.folderPath, scan.folder.path)) {
      setScan((prev) => (prev === scan ? null : prev))
    }
    setFocusAction(true)
  }

  const handleSave = async (replaceId?: string, overrideName?: string) => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    const name = (overrideName ?? newName).trim()
    if (!name) {
      triggerShake()
      return
    }
    if (!tryClaimAction(api)) return
    setNotice(null)
    setFailedMoves([])
    try {
      const res = await api.invoke('playsets:save', replaceId ? { scanId, name, replaceId } : { scanId, name })
      if (res.ok) {
        setState(res.value)
        if (mountedRef.current) {
          if (!replaceId) setNewName('')
          setPreview(null)
        }
      } else if (mountedRef.current) {
        await showRefusal(res.refusal)
        triggerShake()
      }
    } catch {
      if (mountedRef.current) {
        setNotice(PLAY_SETS_COPY.saveFailed)
        triggerShake()
      }
    } finally {
      releaseAction(api)
    }
  }

  const handleRename = async (setId: string) => {
    if (!api) return
    const name = renameText.trim()
    if (!name) {
      triggerShake()
      return
    }
    if (!tryClaimAction(api)) return
    setNotice(null)
    try {
      const res = await api.invoke('playsets:rename', { setId, name })
      if (res.ok) {
        setState(res.value)
        if (mountedRef.current) {
          setRenamingId(null)
          setRenameText('')
        }
      } else if (mountedRef.current) {
        await showRefusal(res.refusal)
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.renameFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handleDelete = async (setId: string) => {
    if (!api) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    try {
      const res = await api.invoke('playsets:delete', { setId })
      if (res.ok) setState(res.value)
      else if (mountedRef.current) await showRefusal(res.refusal)
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.removeFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handlePreview = async (set: PlaySet) => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    setFailedMoves([])
    try {
      const res = await api.invoke('playsets:preview', { scanId, setId: set.id })
      if (!mountedRef.current) return
      if (res.ok) {
        setPreview({ set, plan: res.value })
      } else {
        await showRefusal(res.refusal)
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.previewFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handleSwitch = async (setId: string) => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    setFailedMoves([])
    try {
      const res = await api.invoke('playsets:switch', { scanId, setId })
      if (mountedRef.current) setPreview(null)
      if (res.ok) {
        setState(res.state)
        setScan(null)
        if (mountedRef.current) {
          const failures = res.moves.filter((m) => !m.ok)
          if (failures.length > 0) setFailedMoves(failures)
        }
      } else {
        if (mountedRef.current) await showRefusal(res.refusal)
        if (res.refusal.why !== 'stale') await refresh()
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.switchFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handleRestoreAll = async () => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    setFailedMoves([])
    try {
      const res = await api.invoke('playsets:restore-all', { scanId })
      if (res.ok) {
        setState(res.state)
        setScan(null)
        if (mountedRef.current) {
          const failures = res.moves.filter((m) => !m.ok)
          if (failures.length > 0) setFailedMoves(failures)
        }
      } else {
        if (mountedRef.current) await showRefusal(res.refusal)
        if (res.refusal.why !== 'stale') await refresh()
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.restoreAllFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handleModsOff = async () => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    setModsOffConfirmOpen(false)
    try {
      const res = await api.invoke('playsets:mods-off', { scanId })
      if (res.ok) {
        setState(res.state)
        setScan(null)
      } else if (mountedRef.current) {
        await showRefusal(res.refusal)
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.modsOffFailed)
    } finally {
      releaseAction(api)
    }
  }

  const handleModsOn = async () => {
    if (!api) return
    const scanId = requireScan()
    if (!scanId) return
    if (!tryClaimAction(api)) return
    setNotice(null)
    try {
      const res = await api.invoke('playsets:mods-on', { scanId })
      if (res.ok) {
        setState(res.state)
        setScan(null)
      } else if (mountedRef.current) {
        await showRefusal(res.refusal)
      }
    } catch {
      if (mountedRef.current) setNotice(PLAY_SETS_COPY.modsOnFailed)
    } finally {
      releaseAction(api)
    }
  }

  return (
    <main className="flex min-w-0 flex-col gap-5">
      <div>
        <h1 className="studio-heading font-display text-2xl font-semibold leading-tight tracking-tight text-foreground sm:text-3xl">
          {PLAY_SETS_COPY.screenTitle}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{PLAY_SETS_COPY.screenSubtitle}</p>
      </div>

      {needsRecovery && (
        <Alert ref={recovery} variant="info" role="status" className="min-w-0 gap-2">
          {state === undefined ? (
            <AlertDescription>Checking your Sims 4 folder…</AlertDescription>
          ) : !state?.ready ? (
            <>
              <AlertDescription>We couldn't check your Play sets folder.</AlertDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy} onClick={() => void retryState()}>
                  Try again
                </Button>
                <CheckUpButton disabled={busy} />
              </div>
            </>
          ) : canConfirm ? (
            <>
              <AlertDescription id={folderDescription}>
                Save the folder from your Check-up as your Sims 4 folder. This won't change your game files.
                <span className="block font-medium [overflow-wrap:anywhere]">{scan.folder.path}</span>
              </AlertDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" aria-describedby={folderDescription} disabled={busy} onClick={() => void confirmFolder()}>
                  Use this folder for Play sets
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ screen: 'pick-folder' })}>
                  Choose another folder
                </Button>
              </div>
            </>
          ) : (
            <>
              <AlertDescription>
                {differentFolder
                  ? 'Your saved Sims 4 folder and Check-up don’t match. Check your saved folder or switch to a different folder.'
                  : playSetRefusalWords({ why: 'stale' })}
              </AlertDescription>
              <div className="flex flex-wrap gap-2">
                <CheckUpButton disabled={busy} />
                {(missingFolder || differentFolder) && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ screen: 'pick-folder' })}>
                    {missingFolder ? 'Choose your game folder' : 'Switch Sims 4 folder'}
                  </Button>
                )}
              </div>
            </>
          )}
        </Alert>
      )}

      {notice && (
        <Alert variant="warn" role="status" className={shakeClassName}>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}

      {failedMoves.length > 0 && (
        <Alert variant="warn" role="status">
          <AlertTitle>{PLAY_SETS_COPY.movesFailedTitle}</AlertTitle>
          <AlertDescription>
            <ul className="mt-1 list-disc pl-4 text-sm">
              {failedMoves.map((m, idx) => (
                <li key={`${m.did}-${m.groupId}-${idx}`}>
                  {m.label}: {m.refusal ? playSetRefusalWords({ why: 'fix', refusal: m.refusal }) : PLAY_SETS_COPY.moveFailedFallback}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {state?.interrupted && (
        <Alert variant="warn" role="status" aria-label="Interrupted switch">
          <div className="flex flex-col gap-2">
            <AlertTitle>{PLAY_SETS_COPY.interruptedTitle}</AlertTitle>
            <AlertDescription>{PLAY_SETS_COPY.interruptedDetail}</AlertDescription>
            <div className="flex flex-wrap gap-2">
              {state.interrupted.setId && (
                <Button size="sm" disabled={busy} onClick={() => void handleSwitch(state.interrupted!.setId!)}>
                  {PLAY_SETS_COPY.finishSwitchingButton}
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleRestoreAll()}>
                {PLAY_SETS_COPY.restoreAllButton}
              </Button>
            </div>
          </div>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{PLAY_SETS_COPY.playWithoutModsTitle}</CardTitle>
          <CardDescription>{PLAY_SETS_COPY.playWithoutModsDetail}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          {state?.modsOff ? (
            <>
              <Badge variant="secondary">{PLAY_SETS_COPY.modsOffBannerTitle}</Badge>
              <Button size="sm" ref={modsButton} disabled={busy || !state?.ready} onClick={() => void handleModsOn()}>
                {PLAY_SETS_COPY.turnModsBackOnButton}
              </Button>
            </>
          ) : (
            <Button
              ref={modsButton}
              size="sm"
              variant="outline"
              disabled={busy || !state?.ready}
              onClick={() => {
                if (requireScan()) setModsOffConfirmOpen(true)
              }}
            >
              {PLAY_SETS_COPY.playWithoutModsButton}
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{PLAY_SETS_COPY.saveSetTitle}</CardTitle>
          <CardDescription>{PLAY_SETS_COPY.setAsideUndoNote}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className={`flex flex-wrap items-center gap-2 ${shakeClassName}`}
            onSubmit={(e) => {
              e.preventDefault()
              void handleSave()
            }}
          >
            <Input
              aria-label="Play set name"
              placeholder="e.g. Cozy Build"
              maxLength={CORE_CAPS.maxSetNameChars}
              value={newName}
              disabled={busy}
              onChange={(e) => setNewName(e.target.value)}
              className="max-w-xs"
            />
            <Button ref={saveButton} type="submit" size="sm" disabled={busy || !state?.ready || newName.trim().length === 0}>
              {PLAY_SETS_COPY.saveSetButton}
            </Button>
          </form>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-medium">Saved play sets</h2>
          {state && state.heldByPlaySets > 0 && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleRestoreAll()}>
              <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
              {PLAY_SETS_COPY.restoreAllButton}
            </Button>
          )}
        </div>

        {!needsRecovery && scan && state && state.sets.length > 0 && (
          <SlotProfiles key={scan.id} folder={scan.folder.path} sets={state.sets} busy={busy} preview={set => void handlePreview(set)} />
        )}
        {!state || state.sets.length === 0 ? (
          <p className="text-sm text-muted-foreground">{PLAY_SETS_COPY.noSetsYet}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {state.sets.map((set) => {
              const isActive = state.activeSetId === set.id
              const isRenaming = renamingId === set.id
              return (
                <Card key={set.id}>
                  <CardContent className="flex flex-col gap-3 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {isRenaming ? (
                          <form
                            className="flex items-center gap-2"
                            onSubmit={(e) => {
                              e.preventDefault()
                              void handleRename(set.id)
                            }}
                          >
                            <Input
                              aria-label="New play set name"
                              maxLength={CORE_CAPS.maxSetNameChars}
                              value={renameText}
                              disabled={busy}
                              onChange={(e) => setRenameText(e.target.value)}
                              className="h-8 max-w-[200px]"
                            />
                            <Button type="submit" size="sm" disabled={busy || renameText.trim().length === 0}>
                              Save
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => {
                                setRenamingId(null)
                                setRenameText('')
                              }}
                            >
                              Cancel
                            </Button>
                          </form>
                        ) : (
                          <>
                            <span className="font-medium text-foreground">{set.name}</span>
                            {isActive && (
                              <Badge variant={state.matchesActive ? 'default' : 'secondary'}>
                                {state.matchesActive ? 'Active' : 'Changed by hand'}
                              </Badge>
                            )}
                          </>
                        )}
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {set.on.length} on · {set.off.length} set aside
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" disabled={busy} onClick={() => void handlePreview(set)}>
                        {PLAY_SETS_COPY.switchButton}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleSave(set.id, set.name)}
                      >
                        {PLAY_SETS_COPY.saveSetAgainButton}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setRenamingId(set.id)
                          setRenameText(set.name)
                        }}
                      >
                        {PLAY_SETS_COPY.renameButton}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleDelete(set.id)}>
                        {PLAY_SETS_COPY.removeButton}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        )}
        {state && state.heldByPlaySets > 0 && (
          <p className="text-xs text-muted-foreground">{PLAY_SETS_COPY.restoreAllHint}</p>
        )}
      </div>

      <PlaySetPreviewDialog
        open={preview !== null}
        setName={preview?.set.name ?? ''}
        plan={preview?.plan ?? null}
        busy={busy}
        onOpenChange={(open) => {
          if (!open) setPreview(null)
        }}
        onConfirm={() => {
          if (preview) void handleSwitch(preview.set.id)
        }}
        onSaveAgain={
          preview
            ? () => {
                void handleSave(preview.set.id, preview.set.name)
              }
            : undefined
        }
      />

      <Dialog open={modsOffConfirmOpen} onOpenChange={setModsOffConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{PLAY_SETS_COPY.playWithoutModsConfirmTitle}</DialogTitle>
            <DialogDescription>{PLAY_SETS_COPY.playWithoutModsConfirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setModsOffConfirmOpen(false)}>
              {PLAY_SETS_COPY.previewCancelButton}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void handleModsOff()}>
              {PLAY_SETS_COPY.playWithoutModsConfirmAction}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  )
}
