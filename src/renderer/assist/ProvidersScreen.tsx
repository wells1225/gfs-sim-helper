import { ArrowRight, ExternalLink, Monitor, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AssistStatus, PlanAction, PlanState } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useNav } from '../nav.tsx'
import signIn from './sign-in-with-chatgpt-black.svg'

const descriptions: Record<PlanState, string> = {
  ready: 'Connected · Plan usage enabled',
  permission: 'Signed in · Allow plan usage to ask a question',
  disconnected: 'Signed out',
  connecting: 'Finish signing in with your browser',
  reauth_required: 'Sign in again to reconnect',
  unavailable: 'ChatGPT is unavailable in this installation',
  failed: 'Couldn’t finish that step. Check your connection and try again.',
  'local-only': 'Signed out on this PC. Check ChatGPT settings to finish disconnecting.',
  ineligible: 'Check that your account and workspace allow plan usage.'
}

export function ProvidersScreen() {
  const api = useApi()
  const { go } = useNav()
  const [status, setStatus] = useState<AssistStatus>()
  const [busy, setBusy] = useState<PlanAction>()
  const [notice, setNotice] = useState('')
  const plan = status?.plan ?? 'unavailable'

  useEffect(() => {
    let live = true
    api.invoke('assist:status').then(
      (value) => {
        if (live) setStatus(value)
      },
      () => {
        if (live) setNotice('Couldn’t read your connections. Reopen AI helpers to try again.')
      }
    )
    return () => {
      live = false
    }
  }, [api])

  // Returning to this screen mid-sign-in loses the original action promise.
  // Only check the local session until the browser flow finishes.
  useEffect(() => {
    if (plan !== 'connecting' || busy) return
    let live = true
    const timer = setTimeout(() => {
      api.invoke('assist:status').then(
        (value) => {
          if (live) setStatus(value)
        },
        () => {
          if (live) setNotice(descriptions.failed)
        }
      )
    }, 1000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, busy, plan, status])

  async function act(action: PlanAction) {
    setNotice('')
    setBusy(action)
    try {
      const next = await api.invoke('assist:plan', action)
      if (next === 'failed' || next === 'ineligible') setNotice(descriptions[next])
      else if (action !== 'usage') setStatus((current) => current && { ...current, plan: next })
    } catch {
      setNotice(descriptions.failed)
    } finally {
      setBusy(undefined)
    }
  }

  const signingIn = busy === 'connect' || busy === 'enable' || plan === 'connecting'
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 py-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">AI helpers</h1>
        <p className="text-sm text-muted-foreground">
          Choose who answers questions about your check-up. You can keep using Sims Helper without connecting anything.
        </p>
      </header>
      {!status && !notice && <p role="status">Checking connections…</p>}
      {status && (
        <>
          <Card className="gap-4 p-6">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle>ChatGPT</CardTitle>
                <Badge variant="info">Personal plan</Badge>
              </div>
              <CardDescription>
                Eligible Plus and Pro accounts can use their plan allowance or available credits. No OpenAI API key is
                needed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <p role="status" className="text-sm font-medium">
                {descriptions[signingIn ? 'connecting' : plan]}
              </p>
              <p className="text-sm text-muted-foreground">
                {plan === 'ready'
                  ? 'Disconnect to sign out on this PC. The connection name stays saved for next time.'
                  : 'Sign in through your browser and choose whether to allow plan usage. Signing in sends no check-up details.'}
              </p>
              {notice && <p role="alert">{notice}</p>}
            </CardContent>
            <CardFooter className="flex-wrap gap-2">
              {signingIn ? (
                <Button variant="outline" disabled={busy === 'cancel'} onClick={() => act('cancel')}>
                  Cancel sign-in
                </Button>
              ) : plan === 'ready' ? (
                <Button disabled={!!busy} onClick={() => go({ screen: 'ask-for-help', provider: 'chatgpt' })}>
                  Ask ChatGPT <ArrowRight />
                </Button>
              ) : plan === 'permission' ? (
                <Button disabled={!!busy} onClick={() => act('enable')}>
                  Allow plan usage
                </Button>
              ) : (
                plan !== 'unavailable' && (
                  <button
                    className="rounded-full focus-visible:ring-2"
                    disabled={!!busy}
                    onClick={() => act('connect')}
                  >
                    <img width="215" alt="Sign in with ChatGPT" src={signIn} />
                  </button>
                )
              )}
              {plan !== 'unavailable' && (
                <Button variant="outline" disabled={!!busy} onClick={() => act('usage')}>
                  Manage usage <ExternalLink />
                </Button>
              )}
              {['ready', 'permission', 'reauth_required'].includes(plan) && (
                <Button variant="ghost" disabled={!!busy} onClick={() => act('disconnect')}>
                  Disconnect
                </Button>
              )}
            </CardFooter>
          </Card>
          <Card className="gap-3 p-6">
            <CardHeader>
              <CardTitle>API connections</CardTitle>
              <CardDescription>
                These services bill separately for requests. Sims Helper never switches to one automatically.
              </CardDescription>
            </CardHeader>
            <CardContent className="divide-y">
              {(
                [
                  ['claude', 'Claude', 'Anthropic', status.key === 'set'],
                  ['muse', 'Muse Ember 1.1', 'Meta', status.museAvailable]
                ] as const
              ).map(([provider, name, company, available]) => (
                <div key={provider} className="flex items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-medium">{name}</p>
                    <p className="text-sm text-muted-foreground">{company} API</p>
                  </div>
                  {available ? (
                    <Button variant="outline" onClick={() => go({ screen: 'ask-for-help', provider })}>
                      Ask {name} <ArrowRight />
                    </Button>
                  ) : (
                    <Badge variant="secondary">Not set up</Badge>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
          <div className="flex gap-3 rounded-xl bg-muted/60 p-4 text-sm">
            <Monitor className="size-5 shrink-0" />
            <p>
              <strong>On this PC</strong>
              <br />
              Local rendering stays separate from these online helpers and uses no ChatGPT allowance or API credits.
            </p>
          </div>
          <p className="flex gap-2 text-sm text-muted-foreground">
            <ShieldCheck className="size-5 shrink-0" />
            Review your question and summary before sending. Your saves and Tray files stay on this PC.
          </p>
        </>
      )}
      {!status && notice && <p role="alert">{notice}</p>}
    </main>
  )
}
