import { AlertTriangle, Box, CheckCircle2, LoaderCircle, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Studio3dPcCheckResult } from '../../shared/model.ts'
import { Alert, AlertDescription } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'

export interface PcCheckCardProps {
  disabled?: boolean
}

export function PcCheckCard({ disabled = false }: PcCheckCardProps) {
  const api = useOptionalApi()
  const [result, setResult] = useState<Studio3dPcCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState(false)
  const mountedRef = useRef(true)
  const checkingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    if (!api) return
    void api
      .invoke('studio3d:pc-status')
      .then((status) => {
        if (mountedRef.current && status?.lastCheck) {
          setResult(status.lastCheck)
        }
      })
      .catch(() => {
        // Leave initial state quietly if status cannot be loaded.
      })
    return () => {
      mountedRef.current = false
    }
  }, [api])

  const handleCheck = useCallback(async () => {
    if (!api || checkingRef.current) return
    checkingRef.current = true
    setChecking(true)
    setError(false)
    try {
      const next = await api.invoke('studio3d:pc-check')
      if (mountedRef.current) {
        setResult(next)
      }
    } catch {
      if (mountedRef.current) {
        setError(true)
      }
    } finally {
      checkingRef.current = false
      if (mountedRef.current) {
        setChecking(false)
      }
    }
  }, [api])

  return (
    <Card className="gap-4 p-5" data-testid="studio3d-pc-check-card">
      <CardHeader className="gap-2 p-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-primary">
              <Box className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-base">3D furniture &amp; decor</CardTitle>
                <Badge variant="secondary">Coming soon</Badge>
              </div>
              <CardDescription>
                Check your PC once so Sims Helper can pick the best 3D add-on for building custom furniture and decor.
                Nothing is downloaded or installed.
              </CardDescription>
            </div>
          </div>

          <Button
            type="button"
            variant={result ? 'outline' : 'secondary'}
            size="sm"
            className="shrink-0"
            disabled={disabled || checking || api === null}
            onClick={() => void handleCheck()}
          >
            {checking ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : result ? (
              <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Box className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
            {checking ? 'Checking your PC…' : result ? 'Check again' : 'Check my PC'}
          </Button>
        </div>
      </CardHeader>

      {error && (
        <CardContent className="p-0">
          <Alert variant="warn">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <AlertDescription>
                Could not check your PC right now. Nothing was changed. Try again in a moment.
              </AlertDescription>
            </div>
          </Alert>
        </CardContent>
      )}

      {result && (
        <CardContent className="p-0">
          <div
            role="status"
            data-testid="studio3d-pc-check-result"
            className="flex items-start gap-2.5 rounded-xl border border-severity-ok-border/70 bg-severity-ok-bg/40 px-4 py-3"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-severity-ok" strokeWidth={1.75} aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-1 text-sm">
              <p className="font-medium text-foreground">{result.headline}</p>
              <p className="leading-relaxed text-foreground/90">{result.summary}</p>
              {result.tip && <p className="text-xs leading-relaxed text-muted-foreground">{result.tip}</p>}
            </div>
          </div>
        </CardContent>
      )}
    </Card>
  )
}
