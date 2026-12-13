import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  Gauge,
  KeyRound,
  Lightbulb,
  LoaderCircle,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  WifiOff
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssistPreview, AssistProvider } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useNav } from '../nav.tsx'
import { ExpandablePanel } from './ExpandablePanel.tsx'
import { ProviderSelect, type ProviderOption } from './ProviderSelect.tsx'
import { NO_ANSWER_WORDS, type NoAnswerWhy } from './words.ts'
import './assist.css'

type Step =
  | { step: 'loading' }
  | { step: 'no-scan' }
  | { step: 'preview'; preview: AssistPreview; sending: boolean }
  | { step: 'answered'; text: string }
  | { step: 'no-answer'; why: NoAnswerWhy }

const destinations: Record<AssistProvider, string> = {
  claude: 'Claude (Anthropic API)',
  muse: 'Muse Ember 1.1 (Meta API)',
  chatgpt: 'ChatGPT (OpenAI)'
}

function NoAnswerIcon({ why }: { why: NoAnswerWhy }) {
  switch (why) {
    case 'offline':
      return <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    case 'limit-reached':
      return <Gauge className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    case 'no-key':
    case 'key-rejected':
      return <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    case 'plan-access':
      return <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    case 'preview-expired':
      return <RefreshCw className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    default:
      return <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
  }
}

export function AskScreen({ initialProvider = 'claude' }: { initialProvider?: AssistProvider }) {
  const api = useApi()
  const { go } = useNav()
  const [state, setState] = useState<Step>({ step: 'loading' })
  const [provider, setProvider] = useState<AssistProvider>(initialProvider)
  const [question, setQuestion] = useState('')
  const [reviewedQuestion, setReviewedQuestion] = useState('')
  const [usageBusy, setUsageBusy] = useState(false)
  const [usageFailed, setUsageFailed] = useState(false)

  const live = useRef(true)
  const reqId = useRef(0)

  const manageUsage = () => {
    setUsageFailed(false)
    setUsageBusy(true)
    api.invoke('assist:plan', 'usage').then(
      (result) => {
        if (!live.current) return
        setUsageBusy(false)
        setUsageFailed(result === 'failed')
      },
      () => {
        if (!live.current) return
        setUsageBusy(false)
        setUsageFailed(true)
      }
    )
  }

  const loadPreview = useCallback(
    (destination: AssistProvider = 'claude', draft = '') => {
      const id = ++reqId.current
      setUsageFailed(false)
      setState({ step: 'loading' })
      api.invoke('assist:preview', { provider: destination, question: draft }).then(
        (preview) => {
          if (!live.current || reqId.current !== id) return
          if (preview?.planProblem) {
            setState({ step: 'no-answer', why: preview.planProblem })
            return
          }
          setReviewedQuestion(draft)
          setState(preview === null ? { step: 'no-scan' } : { step: 'preview', preview, sending: false })
        },
        () => {
          if (live.current && reqId.current === id) setState({ step: 'no-answer', why: 'error' })
        }
      )
    },
    [api]
  )

  useEffect(() => {
    live.current = true
    setProvider(initialProvider)
    loadPreview(initialProvider)
    return () => {
      live.current = false
      reqId.current += 1
    }
  }, [loadPreview, initialProvider])

  const providerChanged = state.step === 'preview' && provider !== (state.preview.provider ?? 'claude')
  const questionChanged = state.step === 'preview' && question !== reviewedQuestion
  const needsReview = providerChanged || questionChanged

  const send = (preview: AssistPreview) => {
    if (needsReview) return
    const id = ++reqId.current
    setState({ step: 'preview', preview, sending: true })
    api.invoke('assist:send', { previewId: preview.id }).then(
      (answer) => {
        if (!live.current || reqId.current !== id) return
        setState(
          answer.status === 'answered'
            ? { step: 'answered', text: answer.text }
            : { step: 'no-answer', why: answer.why }
        )
      },
      () => {
        if (live.current && reqId.current === id) setState({ step: 'no-answer', why: 'error' })
      }
    )
  }

  const backToCheckUp = () => go({ screen: 'check-up' })

  return (
    <main className="assist-scope mx-auto flex max-w-2xl flex-col gap-4 py-6">
      {state.step === 'loading' && (
        <Card className="assist-card gap-3 p-5">
          <p role="status" className="flex items-center gap-2.5 text-sm text-muted-foreground">
            <LoaderCircle className="assist-spin size-4 shrink-0" aria-hidden="true" />
            Getting the summary ready…
          </p>
        </Card>
      )}

      {state.step === 'no-scan' && (
        <Card className="assist-card assist-reveal gap-4 p-6">
          <CardHeader>
            <CardTitle>Run a check-up first</CardTitle>
            <CardDescription>
              Ask for help sends a summary of your last check-up, and there isn't one yet.
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button onClick={backToCheckUp}>Go to the check-up</Button>
          </CardFooter>
        </Card>
      )}

      {state.step === 'preview' && (() => {
        const providerOptions: ProviderOption[] = [
          {
            value: 'chatgpt',
            name: 'ChatGPT',
            subtitle: 'Personal plan · OpenAI',
            statusText: state.preview.plan === 'ready' ? 'Ready' : 'Connect first',
            disabled: state.preview.plan !== 'ready'
          },
          {
            value: 'claude',
            name: 'Claude',
            subtitle: 'Anthropic API · Separate billing',
            statusText: state.preview.claudeAvailable === false ? 'Not set up' : 'Ready',
            disabled: state.preview.claudeAvailable === false
          },
          {
            value: 'muse',
            name: 'Muse Ember 1.1',
            subtitle: 'Meta API · Separate billing',
            statusText: state.preview.museAvailable ? 'Ready' : 'Not set up',
            disabled: !state.preview.museAvailable
          }
        ]

        const reviewMessage =
          providerChanged && questionChanged
            ? `Helper switched to ${destinations[provider]} and your question changed. Review the updated summary before sending.`
            : providerChanged
              ? `Helper switched to ${destinations[provider]}. Nothing was sent yet — review the updated summary first.`
              : 'Your question changed. Review the updated summary before sending.'

        return (
          <Card className="assist-card assist-reveal gap-4 p-6">
            <CardHeader>
              <CardTitle>Here is exactly what will be sent</CardTitle>
              <CardDescription>
                Your game version, recent error details, mod names and optional question go to {destinations[provider]}{' '}
                only when you click Send. Your saves and Tray files stay on this PC.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3.5">
              <ProviderSelect
                label="AI helper"
                value={provider}
                options={providerOptions}
                disabled={state.sending}
                onChange={setProvider}
              />

              <div
                key={provider}
                className="assist-status-swap flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/55 px-3 py-2 text-sm"
              >
                {provider === 'chatgpt' ? (
                  <>
                    <span className="font-medium text-foreground">
                      Using ChatGPT plan{!needsReview && state.preview.model && ` · ${state.preview.model}`}
                    </span>
                    <Button size="sm" variant="outline" disabled={usageBusy} onClick={manageUsage}>
                      {usageBusy ? (
                        <>
                          <LoaderCircle className="assist-spin" aria-hidden="true" />
                          Opening…
                        </>
                      ) : (
                        <>
                          Manage usage <ExternalLink aria-hidden="true" />
                        </>
                      )}
                    </Button>
                  </>
                ) : (
                  <span className="text-muted-foreground">Separate API charges may apply.</span>
                )}
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="ghost"
                  disabled={state.sending}
                  onClick={() => go({ screen: 'ai-helpers' })}
                >
                  AI helpers
                </Button>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
                  <span>Your question (optional)</span>
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {question.length} / 500
                  </span>
                </span>
                <textarea
                  className="assist-textarea min-h-20 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-50"
                  value={question}
                  maxLength={500}
                  disabled={state.sending}
                  onChange={(event) => setQuestion(event.target.value)}
                  placeholder="Why does my household keep sending me back to the map?"
                />
              </label>

              <p className="text-sm text-muted-foreground">
                Leave out personal details and review the summary before sending.
              </p>

              {needsReview ? (
                <div
                  role="status"
                  className="assist-reveal flex flex-col items-start gap-2.5 rounded-xl border border-severity-warn-border bg-severity-warn-bg p-3.5 text-sm text-severity-warn"
                >
                  <p className="font-medium leading-snug">{reviewMessage}</p>
                  <Button variant="outline" size="sm" onClick={() => loadPreview(provider, question)}>
                    <RefreshCw aria-hidden="true" />
                    Review updated summary
                  </Button>
                </div>
              ) : (
                <div className="assist-reveal flex flex-col gap-2">
                  <pre
                    data-testid="assist-preview"
                    aria-label="What will be sent"
                    tabIndex={0}
                    className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/60 p-3 font-mono text-sm text-foreground/90"
                  >
                    {state.preview.text}
                  </pre>
                  <ExpandablePanel
                    label="What stays on your PC"
                    openLabel="Hide privacy details"
                    triggerClassName="px-2 py-1 text-xs"
                    contentClassName="px-2 pt-1 text-xs leading-relaxed"
                  >
                    <p className="flex items-start gap-2">
                      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-severity-ok" aria-hidden="true" />
                      <span>
                        Only the summary text above is sent when you click Send. Your Saves, Tray files, and mods stay
                        untouched on this PC.
                      </span>
                    </p>
                  </ExpandablePanel>
                </div>
              )}
            </CardContent>
            <CardFooter className="flex-wrap gap-2">
              <Button
                onClick={() => send(state.preview)}
                disabled={
                  state.sending ||
                  needsReview ||
                  (provider === 'claude' && state.preview.claudeAvailable === false) ||
                  (provider === 'chatgpt' && !state.preview.model)
                }
              >
                {state.sending ? (
                  <LoaderCircle className="assist-spin size-4" aria-hidden="true" />
                ) : (
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                )}
                {state.sending ? 'Sending…' : 'Send'}
              </Button>
              <Button variant="outline" onClick={backToCheckUp} disabled={state.sending}>
                Cancel
              </Button>
            </CardFooter>
          </Card>
        )
      })()}

      {state.step === 'answered' && (
        <Card className="assist-card assist-reveal gap-4 p-6">
          <CardHeader className="gap-2">
            <Badge variant="info" className="self-start">
              <Lightbulb aria-hidden="true" />
              This is a guess
            </Badge>
            <CardTitle>What the AI helper thinks</CardTitle>
            <CardDescription>
              {destinations[provider]}
              {provider === 'chatgpt' && ' · Using ChatGPT plan'}
            </CardDescription>
          </CardHeader>
          <CardContent className="gap-3">
            <div data-testid="assist-answer" className="whitespace-pre-wrap leading-relaxed">
              {state.text}
            </div>
            <p className="text-sm text-muted-foreground">
              Ask for help only reads. It never changes your files. If it points to a fix, use that button on your
              check-up.
            </p>
          </CardContent>
          <CardFooter>
            <Button onClick={backToCheckUp}>
              <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
              Back to the check-up
            </Button>
          </CardFooter>
        </Card>
      )}

      {state.step === 'no-answer' &&
        (() => {
          const copy = NO_ANSWER_WORDS[state.why] ?? NO_ANSWER_WORDS.error
          return (
            <div className="assist-reveal flex flex-col gap-3">
              <Alert variant="info" className="flex-row items-start gap-3">
                <NoAnswerIcon why={state.why} />
                <div className="flex min-w-0 flex-col gap-1">
                  <AlertTitle>{copy.title}</AlertTitle>
                  <AlertDescription>
                    {provider === 'chatgpt' && state.why === 'limit-reached'
                      ? 'Check your ChatGPT plan usage or wait for your limit to reset. No other helper was used.'
                      : copy.detail}
                  </AlertDescription>
                </div>
              </Alert>
              <div className="flex flex-wrap gap-2">
                {provider === 'chatgpt' && state.why === 'limit-reached' && (
                  <Button disabled={usageBusy} onClick={manageUsage}>
                    {usageBusy ? (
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
                {provider === 'chatgpt' && (
                  <Button variant="outline" onClick={() => go({ screen: 'ai-helpers' })}>
                    AI helpers
                  </Button>
                )}
                {copy.canRetry && (
                  <Button
                    variant={provider === 'chatgpt' ? 'outline' : 'default'}
                    onClick={() => loadPreview(provider, question)}
                  >
                    <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Try again
                  </Button>
                )}
                <Button variant="outline" onClick={backToCheckUp}>
                  Back to the check-up
                </Button>
              </div>
            </div>
          )
        })()}

      {usageFailed && (
        <Alert variant="warn" className="assist-reveal flex-row items-start gap-2.5">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <AlertDescription>Couldn’t open ChatGPT settings. Visit ChatGPT and choose Settings → Usage.</AlertDescription>
        </Alert>
      )}
    </main>
  )
}
