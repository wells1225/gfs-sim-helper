import { AlertCircle, CheckCircle2, KeyRound, LoaderCircle, ShieldAlert, ShieldCheck, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { KeySetResult, KeyStatus } from '../../shared/model.ts'
import { cn } from '@/lib/utils'
import { useApi } from '../api.tsx'
import { Alert, AlertDescription } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Input } from '../components/ui/input.tsx'
import { useOptionalNav } from '../nav.tsx'
import { ExpandablePanel } from './ExpandablePanel.tsx'
import { KEY_STATUS_WORDS } from './words.ts'
import './assist.css'

const NOT_SAVED = 'That key was not saved. Check it and paste it again.'
const OLD_KEY_KEPT = 'That key was not saved. The key stored before is still there.'

/**
 * Tyler's hidden setup screen (Ctrl+Shift+K). The key is read from the field through a ref and the field is
 * emptied at once: it never sits in React state, and only its status comes back.
 */
export function KeySetupScreen() {
  const api = useApi()
  const nav = useOptionalNav()
  const field = useRef<HTMLInputElement>(null)
  const live = useRef(true)
  const reqId = useRef(0)
  const [status, setStatus] = useState<KeyStatus | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<'save' | 'remove' | null>(null)

  useEffect(() => {
    live.current = true
    const id = ++reqId.current
    api.invoke('assist:status').then(
      (answer) => {
        if (live.current && reqId.current === id) setStatus(answer.key)
      },
      () => {
        if (live.current && reqId.current === id) setStatus('not-set')
      }
    )
    return () => {
      live.current = false
      reqId.current += 1
      if (field.current) field.current.value = ''
    }
  }, [api])

  const finish = (id: number, next: KeyStatus, nextNote: string | null = null, nextSaved: string | null = null) => {
    if (!live.current || reqId.current !== id) return
    setStatus(next)
    setNote(nextNote)
    setSavedNotice(nextSaved)
    setBusyAction(null)
  }

  const saved = (id: number, result: KeySetResult) => {
    // not-saved: the new key was refused and the one stored before stays, so the status is still 'set'
    if (result === 'not-saved') finish(id, 'set', OLD_KEY_KEPT)
    else if (result === 'set') finish(id, result, null, 'Encrypted key saved. The input has been cleared.')
    else finish(id, result, result === 'not-set' ? NOT_SAVED : null)
  }

  const save = (event: FormEvent) => {
    event.preventDefault()
    const input = field.current
    if (input === null) return
    const key = input.value
    input.value = ''
    if (busyAction !== null || status === null || status === 'encryption-unavailable' || key.trim() === '') return
    const prior = status
    const id = ++reqId.current
    setNote(null)
    setSavedNotice(null)
    setBusyAction('save')
    api.invoke('assist:set-key', { key }).then(
      (result) => saved(id, result),
      () => finish(id, prior, prior === 'set' ? OLD_KEY_KEPT : NOT_SAVED)
    )
  }

  const remove = () => {
    const prior = status
    const id = ++reqId.current
    setNote(null)
    setSavedNotice(null)
    setBusyAction('remove')
    api.invoke('assist:clear-key').then(
      (next) => finish(id, next, null, next === 'not-set' ? 'Stored key removed from this PC.' : null),
      () => finish(id, prior ?? 'not-set')
    )
  }

  const busy = busyAction !== null
  const entryDisabled = busy || status === null || status === 'encryption-unavailable'

  return (
    <main className="assist-scope mx-auto flex max-w-xl flex-col gap-4 py-6">
      <Card
        className={cn(
          'assist-card assist-reveal gap-5 p-6',
          status === 'set' && 'assist-card-active',
          status === 'encryption-unavailable' && 'assist-card-attention'
        )}
      >
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
              <KeyRound className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>Ask for help setup</CardTitle>
                <Badge variant="outline">Metered API key</Badge>
                {status !== null && (
                  <Badge
                    key={status}
                    variant={status === 'set' ? 'ok' : status === 'encryption-unavailable' ? 'warn' : 'secondary'}
                    className="assist-status-swap"
                  >
                    {status === 'set' ? (
                      <>
                        <CheckCircle2 aria-hidden="true" />
                        Stored
                      </>
                    ) : status === 'encryption-unavailable' ? (
                      <>
                        <ShieldAlert aria-hidden="true" />
                        Unavailable
                      </>
                    ) : (
                      'Not set'
                    )}
                  </Badge>
                )}
              </div>
              <CardDescription>
                For Tyler or anyone using an Anthropic API key. Paste the key once; it is stored encrypted on this PC
                and never shown again. Set a monthly spending cap in the Anthropic console first. Want to use a ChatGPT
                subscription instead? Sign in through AI helpers without an API key.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="gap-4">
          {status === null ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="assist-spin size-4 shrink-0" aria-hidden="true" />
              Checking key status…
            </p>
          ) : (
            <Alert
              key={status}
              variant={status === 'set' ? 'ok' : status === 'encryption-unavailable' ? 'warn' : 'default'}
              className="assist-status-swap flex-row items-start gap-2.5"
            >
              {status === 'set' ? (
                <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <AlertDescription>{KEY_STATUS_WORDS[status]}</AlertDescription>
            </Alert>
          )}

          {savedNotice !== null && (
            <p
              role="status"
              className="assist-reveal flex items-center gap-2 rounded-lg border border-severity-ok-border bg-severity-ok-bg px-3 py-2 text-sm text-severity-ok"
            >
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
              <span>{savedNotice}</span>
            </p>
          )}

          {note !== null && (
            <Alert variant="warn" className="assist-reveal flex-row items-start gap-2.5">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <AlertDescription>{note}</AlertDescription>
            </Alert>
          )}

          <form id="key-setup-form" className="flex flex-col gap-2" onSubmit={save}>
            <label htmlFor="assist-key" className="text-sm font-medium">
              Anthropic API key
            </label>
            <Input
              id="assist-key"
              ref={field}
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              disabled={entryDisabled}
            />
          </form>

          <div className="border-t border-border/70 pt-2">
            <ExpandablePanel
              label="How this key is protected"
              openLabel="Hide protection details"
              triggerClassName="px-2 py-1 text-xs"
              contentClassName="space-y-1.5 px-2 pt-1.5 text-xs leading-relaxed"
            >
              <p>The input clears immediately when you click Save, and the stored key is never shown back on screen.</p>
              <p>
                Replacing an existing key only swaps it after the new value is accepted; if saving fails, the previous
                stored key stays intact.
              </p>
            </ExpandablePanel>
          </div>
        </CardContent>

        <CardFooter className="flex-wrap gap-2">
          <Button type="submit" form="key-setup-form" disabled={entryDisabled}>
            {busyAction === 'save' ? (
              <>
                <LoaderCircle className="assist-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              'Save'
            )}
          </Button>
          <Button variant="outline" onClick={remove} disabled={busy || status !== 'set'}>
            {busyAction === 'remove' ? (
              <>
                <LoaderCircle className="assist-spin" aria-hidden="true" />
                Removing…
              </>
            ) : (
              <>
                <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                Remove key
              </>
            )}
          </Button>
          {nav && (
            <Button variant="ghost" className="ml-auto" onClick={() => nav.go({ screen: 'ai-helpers' })}>
              <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
              ChatGPT sign-in
            </Button>
          )}
        </CardFooter>
      </Card>
    </main>
  )
}
