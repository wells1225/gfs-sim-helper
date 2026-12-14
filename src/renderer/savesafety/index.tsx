import { AlertTriangle, Info, Search, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  beforePlayLastNotice,
  EA_LOOKUP_UNKNOWN,
  eaLaunchErrorWords,
  matchKnownEaError,
  verBackupsLine
} from '../../shared/copy/savesafety.ts'
import { SAVE_SAFETY_READY, type SaveSafetySettings, type VerBackups } from '../../shared/corebundle.ts'
import type { Scan } from '../../shared/model.ts'
import { useErrorShake } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Input } from '../components/ui/input.tsx'
import { Switch } from '../components/ui/switch.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { useSession } from '../session.tsx'

export interface EaErrorLookupProps {
  scan: Scan
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
}

/**
 * Pillar 3 Check-up EA error lookup box (§5.3.4).
 * Matches typed or pasted EA error codes locally against KNOWN_EA_ERRORS (no IPC call).
 * Renders nothing while SAVE_SAFETY_READY is false unless enabled is passed.
 */
export function EaErrorLookup({ enabled = SAVE_SAFETY_READY }: EaErrorLookupProps) {
  const [query, setQuery] = useState('')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const { triggerShake, shakeClassName } = useErrorShake()

  if (!enabled) return null

  const matched = submitted !== null ? matchKnownEaError(submitted) : null
  const matchedWords = matched ? eaLaunchErrorWords({ code: matched.code, id: matched.id }) : null

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = query.trim()
    if (trimmed.length === 0) {
      triggerShake()
      setSubmitted(null)
      return
    }
    setSubmitted(trimmed)
  }

  return (
    <Card data-testid="ea-error-lookup">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Search className="size-4 text-primary" aria-hidden="true" />
          The game showed an error code
        </CardTitle>
        <CardDescription>
          If The Sims 4 showed a message with a code (like 85262c58), type or paste it here to check whether it comes
          from the game itself.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <form className={`flex flex-wrap items-center gap-2 ${shakeClassName}`} onSubmit={handleSubmit}>
          <Input
            aria-label="Game error code"
            placeholder="Type or paste a code, like 85262c58"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              if (e.target.value.trim().length === 0) setSubmitted(null)
            }}
            className="max-w-xs"
          />
          <Button type="submit" size="sm" variant="secondary" disabled={query.trim().length === 0}>
            Check code
          </Button>
        </form>
        {submitted !== null && matchedWords !== null && (
          <Alert variant="info" data-testid="ea-error-match">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-1">
                <AlertTitle>{matchedWords.title}</AlertTitle>
                <AlertDescription>{matchedWords.detail}</AlertDescription>
              </div>
            </div>
          </Alert>
        )}
        {submitted !== null && matchedWords === null && (
          <Alert variant="info" data-testid="ea-error-unknown">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-1">
                <AlertTitle>{EA_LOOKUP_UNKNOWN.title}</AlertTitle>
                <AlertDescription>{EA_LOOKUP_UNKNOWN.detail}</AlertDescription>
              </div>
            </div>
          </Alert>
        )}
      </CardContent>
    </Card>
  )
}

export interface SaveSafetyControlsProps {
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
  /** Optional override for `.ver` backup stats (defaults to latest scan's saveSafety.ver). */
  verOverride?: VerBackups | null
}

function useOptionalVerBackups(): VerBackups | null {
  try {
    const { scan } = useSession()
    if (scan?.saveSafety?.status === 'done') return scan.saveSafety.ver
    return null
  } catch {
    return null
  }
}

/**
 * Pillar 3 Save copies controls (§5.3.1, §5.3.3):
 * - Before-play save copy toggle (`savesafety:settings` / `savesafety:set-before-play`)
 * - Calm last-outcome notice
 * - `.ver` backup awareness line
 * Renders nothing while SAVE_SAFETY_READY is false unless enabled is passed.
 */
export function SaveSafetyControls({ enabled = SAVE_SAFETY_READY, verOverride }: SaveSafetyControlsProps = {}) {
  const api = useOptionalApi()
  const sessionVer = useOptionalVerBackups()
  const ver = verOverride !== undefined ? verOverride : sessionVer

  const [settings, setSettings] = useState<SaveSafetySettings>({ beforePlayCopy: 'on', last: null })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const savingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!enabled || !api) {
      setLoading(false)
      return
    }
    let cancelled = false
    void api
      .invoke('savesafety:settings')
      .then((loaded) => {
        if (!cancelled) setSettings(loaded)
      })
      .catch(() => {
        // Keep calm default on read error
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, enabled])

  if (!enabled) return null

  const toggle = async (nextOn: boolean) => {
    if (!api || savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await api.invoke('savesafety:set-before-play', { on: nextOn })
      if (mountedRef.current) setSettings(updated)
    } catch {
      if (mountedRef.current) {
        setSaveError('Could not update that setting right now. Try again in a moment.')
      }
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const lastNotice = settings.last ? beforePlayLastNotice(settings.last.outcome) : null

  return (
    <Card data-testid="save-safety-controls">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
              Save a copy before Play
            </CardTitle>
            <CardDescription>
              Automatically copies your saves and households before Play starts The Sims 4, if anything changed.
            </CardDescription>
          </div>
          <Switch
            aria-label="Save a copy before Play"
            checked={settings.beforePlayCopy === 'on'}
            disabled={loading || saving || !api}
            onCheckedChange={(checked) => void toggle(checked)}
          />
        </div>
      </CardHeader>
      {(saveError !== null || lastNotice !== null || (ver !== null && ver.slots > 0)) && (
        <CardContent className="flex flex-col gap-3 pt-0">
          {saveError !== null && (
            <Alert variant="warn" role="status">
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          )}
          {lastNotice !== null && (
            <Alert variant={lastNotice.tone} data-testid="before-play-last-notice">
              <div className="flex items-start gap-2.5">
                {lastNotice.tone === 'warn' ? (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                )}
                <div className="flex flex-1 flex-col gap-1">
                  <AlertTitle>{lastNotice.title}</AlertTitle>
                  <AlertDescription>{lastNotice.detail}</AlertDescription>
                </div>
              </div>
            </Alert>
          )}
          {ver !== null && ver.slots > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="ver-backups-note">
              {verBackupsLine(ver)}
            </p>
          )}
        </CardContent>
      )}
    </Card>
  )
}
