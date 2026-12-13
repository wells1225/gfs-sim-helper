import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  CircleDashed,
  Cpu,
  ExternalLink,
  LoaderCircle,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AssistStatus, PlanAction, PlanState } from '../../shared/model.ts'
import { cn } from '@/lib/utils'
import { useApi } from '../api.tsx'
import { Alert, AlertDescription } from '../components/ui/alert.tsx'
import { Badge, type BadgeProps } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useNav } from '../nav.tsx'
import { ExpandablePanel } from './ExpandablePanel.tsx'
import signIn from './sign-in-with-chatgpt-black.svg'
import './assist.css'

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

type PlanBadgeMeta = {
  label: string
  variant: NonNullable<BadgeProps['variant']>
  icon: 'ok' | 'busy' | 'warn' | 'reauth' | 'error' | 'idle'
}

const planBadgeMeta: Record<PlanState, PlanBadgeMeta> = {
  ready: { label: 'Connected', variant: 'ok', icon: 'ok' },
  permission: { label: 'Permission needed', variant: 'warn', icon: 'warn' },
  disconnected: { label: 'Not connected', variant: 'secondary', icon: 'idle' },
  connecting: { label: 'Signing in…', variant: 'info', icon: 'busy' },
  reauth_required: { label: 'Reconnect needed', variant: 'warn', icon: 'reauth' },
  unavailable: { label: 'Unavailable', variant: 'secondary', icon: 'idle' },
  failed: { label: 'Needs attention', variant: 'destructive', icon: 'error' },
  'local-only': { label: 'Check ChatGPT', variant: 'warn', icon: 'warn' },
  ineligible: { label: 'Not eligible', variant: 'warn', icon: 'error' }
}

function PlanStatusIcon({ icon }: { icon: PlanBadgeMeta['icon'] }) {
  switch (icon) {
    case 'ok':
      return <CheckCircle2 aria-hidden="true" />
    case 'busy':
      return <LoaderCircle className="assist-spin" aria-hidden="true" />
    case 'warn':
      return <ShieldAlert aria-hidden="true" />
    case 'reauth':
      return <RefreshCw aria-hidden="true" />
    case 'error':
      return <AlertCircle aria-hidden="true" />
    case 'idle':
      return <CircleDashed aria-hidden="true" />
  }
}

interface TransitionFeedback {
  kind: 'ok' | 'info'
  text: string
}

export function ProvidersScreen() {
  const api = useApi()
  const { go } = useNav()
  const [status, setStatus] = useState<AssistStatus>()
  const [busy, setBusy] = useState<PlanAction>()
  const [notice, setNotice] = useState('')
  const [feedback, setFeedback] = useState<TransitionFeedback | null>(null)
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
    setFeedback(null)
    setBusy(action)
    try {
      const next = await api.invoke('assist:plan', action)
      if (next === 'failed' || next === 'ineligible') {
        setNotice(descriptions[next])
      } else if (action !== 'usage') {
        setStatus((current) => current && { ...current, plan: next })
        if (action === 'enable' && next === 'ready') {
          setFeedback({ kind: 'ok', text: 'Plan usage is enabled. You are ready to ask ChatGPT.' })
        } else if (action === 'connect' && next === 'ready') {
          setFeedback({ kind: 'ok', text: 'ChatGPT is connected and ready.' })
        } else if (action === 'connect' && next === 'permission') {
          setFeedback({ kind: 'info', text: 'Signed in. Allow plan usage below to finish setup.' })
        } else if (action === 'disconnect' && next === 'disconnected') {
          setFeedback({ kind: 'info', text: 'Disconnected from ChatGPT on this PC.' })
        } else if (action === 'cancel' && next === 'disconnected') {
          setFeedback({ kind: 'info', text: 'Sign-in cancelled.' })
        }
      }
    } catch {
      setNotice(descriptions.failed)
    } finally {
      setBusy(undefined)
    }
  }

  const signingIn = busy === 'connect' || busy === 'enable' || plan === 'connecting'
  const effectivePlan: PlanState = signingIn ? 'connecting' : plan
  const badgeMeta = planBadgeMeta[effectivePlan]
  const readyCount = status
    ? Number(status.plan === 'ready') + Number(status.key === 'set') + Number(Boolean(status.museAvailable))
    : 0

  const step1Done = effectivePlan === 'permission' || effectivePlan === 'ready'
  const step1Active = effectivePlan === 'connecting' && busy !== 'enable'
  const step2Done = effectivePlan === 'ready'
  const step2Active = effectivePlan === 'permission' || busy === 'enable'

  return (
    <main className="assist-scope mx-auto flex max-w-2xl flex-col gap-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">AI helpers</h1>
          <p className="text-sm text-muted-foreground">
            Choose who answers questions about your check-up. You can keep using Sims Helper without connecting
            anything.
          </p>
        </div>
        {status && (
          <Badge
            key={`ready-${readyCount}`}
            variant={readyCount > 0 ? 'ok' : 'secondary'}
            className="assist-status-swap mt-1"
          >
            {readyCount > 0 ? (
              <>
                <CheckCircle2 aria-hidden="true" />
                {readyCount === 1 ? '1 helper ready' : `${readyCount} helpers ready`}
              </>
            ) : (
              'Optional · None ready'
            )}
          </Badge>
        )}
      </header>

      {!status && !notice && (
        <Card className="assist-card gap-3 p-5">
          <p role="status" className="flex items-center gap-2.5 text-sm text-muted-foreground">
            <LoaderCircle className="assist-spin size-4 shrink-0" aria-hidden="true" />
            Checking connections…
          </p>
        </Card>
      )}

      {status && (
        <>
          <Card
            className={cn(
              'assist-card gap-4 p-6',
              effectivePlan === 'ready' && 'assist-card-active',
              (effectivePlan === 'permission' ||
                effectivePlan === 'reauth_required' ||
                effectivePlan === 'local-only') &&
                'assist-card-attention'
            )}
          >
            <CardHeader className="gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                    <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>ChatGPT</CardTitle>
                    <Badge variant="info">Personal plan</Badge>
                  </div>
                </div>
                <Badge key={effectivePlan} variant={badgeMeta.variant} className="assist-status-swap">
                  <PlanStatusIcon icon={badgeMeta.icon} />
                  {badgeMeta.label}
                </Badge>
              </div>
              <CardDescription>
                Eligible Plus and Pro accounts can use their plan allowance or available credits. No OpenAI API key is
                needed.
              </CardDescription>
            </CardHeader>

            <CardContent className="gap-3">
              <div
                key={effectivePlan}
                className="assist-status-swap flex flex-col gap-1 rounded-lg border border-border/80 bg-muted/45 px-3.5 py-2.5"
              >
                <p role="status" aria-live="polite" className="text-sm font-medium text-foreground">
                  {descriptions[effectivePlan]}
                </p>
                <p className="text-sm text-muted-foreground">
                  {plan === 'ready'
                    ? 'Disconnect to sign out on this PC. The connection name stays saved for next time.'
                    : 'Sign in through your browser and choose whether to allow plan usage. Signing in sends no check-up details.'}
                </p>
              </div>

              {plan !== 'unavailable' && (
                <ol
                  aria-label="ChatGPT setup steps"
                  className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                >
                  <li
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors',
                      step1Done
                        ? 'border-severity-ok-border bg-severity-ok-bg text-severity-ok font-medium'
                        : step1Active
                          ? 'border-severity-info-border bg-severity-info-bg text-severity-info font-medium'
                          : 'border-border bg-muted/40'
                    )}
                  >
                    {step1Done ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : step1Active ? (
                      <LoaderCircle className="assist-spin size-3.5" aria-hidden="true" />
                    ) : (
                      <span aria-hidden="true">1.</span>
                    )}
                    <span>Sign in in browser</span>
                  </li>
                  <li
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors',
                      step2Done
                        ? 'border-severity-ok-border bg-severity-ok-bg text-severity-ok font-medium'
                        : step2Active
                          ? 'border-severity-warn-border bg-severity-warn-bg text-severity-warn font-medium'
                          : 'border-border bg-muted/40'
                    )}
                  >
                    {step2Done ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : step2Active && busy === 'enable' ? (
                      <LoaderCircle className="assist-spin size-3.5" aria-hidden="true" />
                    ) : (
                      <span aria-hidden="true">2.</span>
                    )}
                    <span>Allow plan usage</span>
                  </li>
                </ol>
              )}

              {feedback && (
                <div
                  role="status"
                  className={cn(
                    'assist-reveal flex items-center gap-2 rounded-lg border px-3 py-2 text-sm',
                    feedback.kind === 'ok'
                      ? 'border-severity-ok-border bg-severity-ok-bg text-severity-ok'
                      : 'border-severity-info-border bg-severity-info-bg text-severity-info'
                  )}
                >
                  {feedback.kind === 'ok' ? (
                    <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              {notice && (
                <Alert variant="destructive" className="assist-reveal flex-row items-start gap-2.5">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <AlertDescription>{notice}</AlertDescription>
                </Alert>
              )}
            </CardContent>

            <CardFooter className="flex-wrap gap-2">
              {signingIn ? (
                <Button variant="outline" disabled={busy === 'cancel'} onClick={() => act('cancel')}>
                  {busy === 'cancel' && <LoaderCircle className="assist-spin" aria-hidden="true" />}
                  {busy === 'cancel' ? 'Cancelling…' : 'Cancel sign-in'}
                </Button>
              ) : plan === 'ready' ? (
                <Button disabled={!!busy} onClick={() => go({ screen: 'ask-for-help', provider: 'chatgpt' })}>
                  Ask ChatGPT <ArrowRight aria-hidden="true" />
                </Button>
              ) : plan === 'permission' ? (
                <Button disabled={!!busy} onClick={() => act('enable')}>
                  Allow plan usage
                </Button>
              ) : (
                plan !== 'unavailable' && (
                  <button
                    type="button"
                    className="assist-chatgpt-btn"
                    disabled={!!busy}
                    onClick={() => act('connect')}
                  >
                    <img width="215" className="h-auto max-w-full" alt="Sign in with ChatGPT" src={signIn} />
                  </button>
                )
              )}
              {plan !== 'unavailable' && (
                <Button variant="outline" disabled={!!busy} onClick={() => act('usage')}>
                  {busy === 'usage' ? (
                    <>
                      <LoaderCircle className="assist-spin" aria-hidden="true" />
                      Opening usage…
                    </>
                  ) : (
                    <>
                      Manage usage <ExternalLink aria-hidden="true" />
                    </>
                  )}
                </Button>
              )}
              {['ready', 'permission', 'reauth_required'].includes(plan) && (
                <Button variant="ghost" disabled={!!busy} onClick={() => act('disconnect')}>
                  {busy === 'disconnect' ? (
                    <>
                      <LoaderCircle className="assist-spin" aria-hidden="true" />
                      Disconnecting…
                    </>
                  ) : (
                    'Disconnect'
                  )}
                </Button>
              )}
            </CardFooter>

            <div className="border-t border-border/70 pt-2">
              <ExpandablePanel label="Plan details & privacy" openLabel="Hide plan details">
                <ul className="space-y-1.5 leading-relaxed">
                  <li>
                    Signing in only connects your ChatGPT account in your browser. No game logs or mod names are sent
                    until you review a summary and click Send.
                  </li>
                  <li>
                    Allowing plan usage lets Sims Helper use your Plus or Pro allowance or available credits instead of
                    a separate API key.
                  </li>
                  <li>
                    If you hit a usage limit, Sims Helper stops and tells you — it never switches to Claude or Muse
                    automatically.
                  </li>
                </ul>
              </ExpandablePanel>
            </div>
          </Card>

          <Card className="assist-card gap-3 p-6">
            <CardHeader>
              <CardTitle>API connections</CardTitle>
              <CardDescription>
                These services bill separately for requests. Sims Helper never switches to one automatically.
              </CardDescription>
            </CardHeader>
            <CardContent className="gap-3">
              {(
                [
                  {
                    provider: 'claude' as const,
                    name: 'Claude',
                    companyLabel: 'Anthropic API',
                    available: status.key === 'set',
                    statusLabel:
                      status.key === 'set'
                        ? 'Ready'
                        : status.key === 'encryption-unavailable'
                          ? 'Unavailable'
                          : 'Not set up',
                    statusVariant: (status.key === 'set'
                      ? 'ok'
                      : status.key === 'encryption-unavailable'
                        ? 'warn'
                        : 'secondary') as NonNullable<BadgeProps['variant']>,
                    detail:
                      status.key === 'set'
                        ? 'An encrypted key is stored on this PC. Your key is never shown here.'
                        : status.key === 'encryption-unavailable'
                          ? "This PC can't store an encrypted key right now, so Claude isn't available."
                          : 'Not set up on this PC yet. Tyler can add an encrypted key in hidden key setup (Ctrl+Shift+K).',
                    billingNote:
                      'Requests are billed separately by Anthropic. You always review the exact summary before sending.'
                  },
                  {
                    provider: 'muse' as const,
                    name: 'Muse Ember 1.1',
                    companyLabel: 'Meta API',
                    available: Boolean(status.museAvailable),
                    statusLabel: status.museAvailable ? 'Ready' : 'Not set up',
                    statusVariant: (status.museAvailable ? 'ok' : 'secondary') as NonNullable<BadgeProps['variant']>,
                    detail: status.museAvailable
                      ? 'Configured on this PC and ready when you choose it.'
                      : 'Not set up on this PC yet.',
                    billingNote:
                      'Requests are billed separately by Meta. You always review the exact summary before sending.'
                  }
                ] as const
              ).map((item) => (
                <div
                  key={item.provider}
                  className={cn(
                    'assist-card rounded-xl border border-border bg-background/50 p-3.5',
                    item.available && 'assist-card-active'
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          'flex size-8 shrink-0 items-center justify-center rounded-lg',
                          item.available ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground'
                        )}
                      >
                        {item.provider === 'claude' ? (
                          <Cpu className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Wand2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-foreground">{item.name}</p>
                          <Badge variant={item.statusVariant}>
                            {item.available && <CheckCircle2 aria-hidden="true" />}
                            {item.statusLabel}
                          </Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">{item.companyLabel}</p>
                      </div>
                    </div>
                    {item.available && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => go({ screen: 'ask-for-help', provider: item.provider })}
                      >
                        Ask {item.name} <ArrowRight aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  <div className="mt-2 border-t border-border/60 pt-1.5">
                    <ExpandablePanel
                      label={`${item.name} details`}
                      openLabel={`Hide ${item.name} details`}
                      triggerClassName="w-full px-2 py-1 text-xs"
                      contentClassName="space-y-1 px-2 pt-1.5 text-xs leading-relaxed"
                    >
                      <p className="text-foreground/90">{item.detail}</p>
                      <p>{item.billingNote}</p>
                    </ExpandablePanel>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <div className="flex gap-3 rounded-xl border border-border/70 bg-muted/60 p-4 text-sm">
            <Monitor className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p>
              <strong>On this PC</strong>
              <br />
              Local rendering stays separate from these online helpers and uses no ChatGPT allowance or API credits.
            </p>
          </div>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-severity-ok" aria-hidden="true" />
            <span>Review your question and summary before sending. Your saves and Tray files stay on this PC.</span>
          </p>
        </>
      )}

      {!status && notice && (
        <Alert variant="destructive" className="assist-reveal flex-row items-start gap-2.5">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
    </main>
  )
}
