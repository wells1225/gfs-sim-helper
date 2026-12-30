import { AlertTriangle, CheckCircle2, Cpu, Download, LoaderCircle, RefreshCw, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Progress as ProgressEvent,
  Studio3dAddonInstallBy,
  Studio3dAddonResult,
  Studio3dAddonStatus,
  Studio3dComponentStatus,
  Studio3dPcCheckResult
} from '../../../shared/model.ts'
import { StatusText, SuccessCheck } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Progress } from '../../components/ui/progress.tsx'
import { useOptionalApi } from '../../fixes/optional-api.ts'
import { INSTALLED_BYTES, PURPOSE, formatSize } from './words.ts'

const ACTIVE = new Set<Studio3dComponentStatus['state']>(['downloading', 'unpacking', 'checking'])
const WATCH_MS = 1500 // how often to look again at an install this screen did not start (she came back to it)

type Working = 'install' | 'remove' | null

function stateBadge(item: Studio3dComponentStatus) {
  switch (item.state) {
    case 'installed':
      return (
        <Badge variant="secondary" className="gap-1">
          <CheckCircle2 className="motion-check-pop size-3" aria-hidden="true" /> Installed
        </Badge>
      )
    case 'needs-update':
      return <Badge variant="outline">Update ready</Badge>
    case 'interrupted':
      return <Badge variant="outline">Not finished</Badge>
    case 'failed':
      return <Badge variant="outline">Did not finish</Badge>
    case 'downloading':
      return (
        <Badge variant="outline">
          <StatusText text="Downloading…" />
        </Badge>
      )
    case 'unpacking':
      return (
        <Badge variant="outline">
          <StatusText text="Unpacking…" />
        </Badge>
      )
    case 'checking':
      return (
        <Badge variant="outline">
          <StatusText text="Checking…" />
        </Badge>
      )
    default:
      return null
  }
}

function progressValue(progress: ProgressEvent | null): number | undefined {
  if (progress === null || progress.total === null || progress.total <= 0) return undefined
  return Math.round((progress.done / progress.total) * 100)
}

function progressLabel(progress: ProgressEvent | null): string {
  if (progress === null) return 'Starting…'
  if (progress.stage === 'unpacking') return progress.total === null ? 'Unpacking…' : `Unpacking ${progress.done} of ${progress.total} files`
  if (progress.total === null) return 'Downloading…'
  return `Downloading ${formatSize(progress.done)} of ${formatSize(progress.total)}`
}

export interface AddonSetupProps {
  onPcChecked?: (result: Studio3dPcCheckResult) => void
  onAddonStatusChange?: (status: Studio3dAddonStatus) => void
  autoInstallSignal?: number
}

export function AddonSetup({ onPcChecked, onAddonStatusChange, autoInstallSignal = 0 }: AddonSetupProps = {}) {
  const api = useOptionalApi()
  const [status, setStatus] = useState<Studio3dAddonStatus | null>(null)
  const [working, setWorking] = useState<Working>(null)
  const [checkingPc, setCheckingPc] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const mounted = useRef(true)
  const actionBusyRef = useRef(false)
  const cancelBusyRef = useRef(false)
  const pcCheckBusyRef = useRef(false)
  const handledAutoInstallRef = useRef(0)
  const lastStage = useRef<string | null>(null)
  const lastTotal = useRef<number | null>(null)
  // Each status shown has a number; an older answer that arrives late never replaces a newer one.
  const seq = useRef(0)

  const onStatusRef = useRef(onAddonStatusChange)
  onStatusRef.current = onAddonStatusChange

  const show = useCallback((next: Studio3dAddonStatus, asked: number) => {
    if (!mounted.current || asked < seq.current) return
    seq.current = asked
    setStatus(next)
    onStatusRef.current?.(next)
  }, [])

  const refresh = useCallback(async () => {
    if (!api) return
    const asked = ++seq.current
    try {
      show(await api.invoke('studio3d:addon-status'), asked)
    } catch {
      // Keep what is shown; the next action refreshes it.
    }
  }, [api, show])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const stop = api?.onProgress((event) => {
      if (event.task !== 'studio3d-addon') return
      setProgress(event)
      // A new tool or a new step: ask which tool is on now.
      if (event.done === 0 || lastStage.current !== event.stage || lastTotal.current !== event.total) {
        lastStage.current = event.stage
        lastTotal.current = event.total
        void refresh()
      }
    })
    return () => {
      mounted.current = false
      stop?.()
    }
  }, [api, refresh])

  const finish = useCallback(
    (result: Studio3dAddonResult) => {
      if (!mounted.current) return
      show(result.addon, ++seq.current)
      setMessage(result.status === 'refused' ? result.message : null)
    },
    [show]
  )

  const install = useCallback(
    async (by: Studio3dAddonInstallBy) => {
      if (!api || actionBusyRef.current || working !== null) return
      actionBusyRef.current = true
      setWorking('install')
      setMessage(null)
      setProgress(null)
      lastStage.current = null
      lastTotal.current = null
      const started = api.invoke('studio3d:addon-install', { by })
      void refresh()
      try {
        finish(await started)
      } catch {
        if (mounted.current) setMessage('Setup stopped unexpectedly. Click Continue to pick up where it left off.')
        void refresh()
      } finally {
        actionBusyRef.current = false
        if (mounted.current) {
          setWorking(null)
          setProgress(null)
        }
      }
    },
    [api, working, finish, refresh]
  )

  const cancel = useCallback(async () => {
    if (!api || cancelBusyRef.current) return
    cancelBusyRef.current = true
    // When this screen started the install, its install call answers with what happened. When she came back to
    // an install already running, nothing here is waiting on it, so the cancel's answer is shown.
    const startedHere = working === 'install'
    try {
      const result = await api.invoke('studio3d:addon-cancel')
      if (!startedHere) {
        finish(result)
        if (mounted.current) setProgress(null)
      }
    } catch {
      void refresh()
    } finally {
      cancelBusyRef.current = false
    }
  }, [api, working, finish, refresh])

  const remove = useCallback(async () => {
    if (!api || actionBusyRef.current || working !== null) return
    actionBusyRef.current = true
    setWorking('remove')
    setMessage(null)
    try {
      finish(await api.invoke('studio3d:addon-remove'))
    } catch {
      if (mounted.current) setMessage('The 3D tools could not be removed right now. Try again in a moment.')
      void refresh()
    } finally {
      actionBusyRef.current = false
      if (mounted.current) setWorking(null)
    }
  }, [api, working, finish, refresh])

  const checkPc = useCallback(async () => {
    if (!api || pcCheckBusyRef.current || actionBusyRef.current || working !== null) return
    pcCheckBusyRef.current = true
    setCheckingPc(true)
    setMessage(null)
    try {
      const checked = await api.invoke('studio3d:pc-check', { localOnly: true })
      if (!mounted.current) return
      onPcChecked?.(checked)
      await refresh()
    } catch {
      if (mounted.current) setMessage('Could not check your PC right now. Try again in a moment.')
    } finally {
      pcCheckBusyRef.current = false
      if (mounted.current) setCheckingPc(false)
    }
  }, [api, onPcChecked, refresh, working])

  useEffect(() => {
    if (autoInstallSignal <= 0 || autoInstallSignal === handledAutoInstallRef.current) return
    if (!status?.ready) return
    handledAutoInstallRef.current = autoInstallSignal
    void install('install-all')
  }, [autoInstallSignal, install, status?.ready])

  // An install this screen did not start (she left and came back): watch it until it ends.
  const watching = working === null && status !== null && (status.busy || status.components.some((item) => ACTIVE.has(item.state)))
  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => void refresh(), WATCH_MS)
    return () => clearInterval(timer)
  }, [watching, refresh])

  if (status === null) {
    return (
      <Card className="gap-3 p-5" data-testid="studio3d-addon-setup">
        <p className="text-sm text-muted-foreground">Looking for your 3D tools…</p>
      </Card>
    )
  }

  if (!status.ready) {
    return (
      <Card className="gap-3 p-5" data-testid="studio3d-addon-setup">
        <CardTitle className="text-base">3D tools</CardTitle>
        <CardDescription>
          Check your PC first, so Sims Helper knows which 3D tools suit it. Nothing is downloaded until you click
          Install.
        </CardDescription>
        {message !== null && (
          <Alert variant="warn">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <AlertDescription>{message}</AlertDescription>
            </div>
          </Alert>
        )}
        <div>
          <Button type="button" size="sm" disabled={!api || checkingPc} onClick={() => void checkPc()}>
            {checkingPc ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Cpu className="size-4" aria-hidden="true" />
            )}
            {checkingPc ? 'Checking PC…' : 'Check my PC'}
          </Button>
        </div>
      </Card>
    )
  }

  const items = status.components
  const busy = working !== null || status.busy || checkingPc
  const installing = working === 'install' || items.some((item) => ACTIVE.has(item.state))
  const anyInstalled = items.some((item) => item.installedVersion !== null)
  const needsUpdate = items.some((item) => item.state === 'needs-update')
  // totalDownloadBytes counts only the tools that can be downloaded now and are not installed yet.
  const offeredLeft = status.totalDownloadBytes > 0
  // A tool that installed but has a note under it (it did not start, or needs a newer driver) is not ready.
  const noted = items.some((item) => item.state === 'installed' && item.detail !== null)
  const allReady = anyInstalled && !offeredLeft && !needsUpdate && !noted
  const freeAfterRemove = items.reduce(
    (sum, item) => sum + (item.installedVersion !== null ? (INSTALLED_BYTES[item.id] ?? 0) : 0),
    0
  )
  const showInterrupted = status.interrupted && !installing

  return (
    <Card className="gap-4 p-5" data-testid="studio3d-addon-setup">
      <CardHeader className="gap-1 p-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">3D tools</CardTitle>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void checkPc()}
            data-testid="studio3d-recheck-pc"
          >
            {checkingPc ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden="true" />
            )}
            {checkingPc ? 'Checking PC…' : 'Re-check PC'}
          </Button>
        </div>
        <CardDescription>
          These free tools let Sims Helper build 3D furniture and decor on your PC. They go in Sims Helper&apos;s own
          folder and never touch your game, mods or saves.
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 p-0">
        {showInterrupted && (
          <Alert variant="warn" data-testid="studio3d-addon-interrupted">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>Setup didn&apos;t finish</AlertTitle>
                <AlertDescription>
                  Setting up the 3D tools stopped part-way. Continue picks up where it left off; Remove takes away
                  what was set up.
                </AlertDescription>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy || !status.enoughDisk}
                    onClick={() => void install('continue')}
                    aria-describedby={status.enoughDisk ? undefined : 'studio3d-addon-disk-note'}
                  >
                    <RefreshCw className="size-4" aria-hidden="true" />
                    Continue
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void remove()}>
                    <Trash2 className="size-4" aria-hidden="true" />
                    Remove
                  </Button>
                </div>
              </div>
            </div>
          </Alert>
        )}

        <ul
          data-testid="studio3d-addon-items"
          className="flex flex-col divide-y divide-border/70 rounded-lg border border-border/70 bg-card/80"
        >
          {items.map((item) => {
            const active = ACTIVE.has(item.state) && installing
            return (
              <li key={item.id} className="flex flex-col gap-2 px-3 py-2.5" data-testid={`studio3d-addon-item-${item.id}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">{item.name}</span>
                    <span className="text-xs leading-relaxed text-muted-foreground">{PURPOSE[item.id]}</span>
                    {item.detail !== null && (
                      <span className="text-xs leading-relaxed text-severity-warn">{item.detail}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <Badge variant="outline" className="tabular-nums">
                      {item.downloadBytes > 0 ? formatSize(item.downloadBytes) : 'Size soon'}
                    </Badge>
                    {stateBadge(item)}
                  </div>
                </div>
                {active && (
                  <div className="motion-expand-enter flex flex-col gap-1" data-testid="studio3d-addon-progress">
                    <Progress value={progressValue(progress)} aria-label={`${item.name} progress`} />
                    <StatusText text={progressLabel(progress)} className="text-xs tabular-nums text-muted-foreground" />
                  </div>
                )}
              </li>
            )
          })}
        </ul>

        {message !== null && (
          <Alert variant="warn">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <AlertDescription>{message}</AlertDescription>
            </div>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          {installing ? (
            <>
              <Button type="button" size="sm" disabled>
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                Installing…
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void cancel()}>
                <X className="size-4" aria-hidden="true" />
                Cancel
              </Button>
            </>
          ) : showInterrupted ? null : needsUpdate ? (
            <Button
              type="button"
              size="sm"
              disabled={busy || !status.enoughDisk}
              onClick={() => void install('update')}
              aria-describedby={status.enoughDisk ? undefined : 'studio3d-addon-disk-note'}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              Update 3D tools ({formatSize(status.totalDownloadBytes)})
            </Button>
          ) : offeredLeft ? (
            <Button
              type="button"
              size="sm"
              disabled={busy || !status.enoughDisk}
              onClick={() => void install('install-all')}
              aria-describedby={status.enoughDisk ? undefined : 'studio3d-addon-disk-note'}
            >
              <Download className="size-4" aria-hidden="true" />
              Install all ({formatSize(status.totalDownloadBytes)})
            </Button>
          ) : null}

          {!installing && !showInterrupted && anyInstalled && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void remove()}
              data-testid="studio3d-addon-remove"
            >
              {working === 'remove' ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="size-4" aria-hidden="true" />
              )}
              {freeAfterRemove > 0 ? `Remove 3D Add-on (free ${formatSize(freeAfterRemove)})` : 'Remove 3D Add-on'}
            </Button>
          )}
        </div>

        {!installing && (offeredLeft || showInterrupted) && !status.enoughDisk && (
          <p id="studio3d-addon-disk-note" className="text-xs text-severity-warn">
            There is not enough free space for the 3D tools
            {status.freeDiskBytes !== null ? ` (this PC has ${formatSize(status.freeDiskBytes)} free)` : ''}. Free up some
            space, then come back.
          </p>
        )}
        {allReady && !installing && !status.interrupted && (
          <p className="flex items-center gap-1.5 text-sm text-severity-ok" role="status">
            <SuccessCheck className="size-4" />
            Your 3D tools are ready.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Removing the 3D tools never deletes the furniture and decor you made.
        </p>
      </CardContent>
    </Card>
  )
}
