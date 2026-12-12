import { ArrowLeft, Lightbulb, LoaderCircle, RefreshCw, Send } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssistPreview, AssistProvider } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { useNav } from '../nav.tsx'
import { NO_ANSWER_WORDS, type NoAnswerWhy } from './words.ts'

type Step =
  | { step: 'loading' }
  | { step: 'no-scan' }
  | { step: 'preview'; preview: AssistPreview; sending: boolean }
  | { step: 'answered'; text: string }
  | { step: 'no-answer'; why: NoAnswerWhy }

const destinations = {
  claude: 'Claude (Anthropic API)',
  muse: 'Muse Ember 1.1 (Meta API)',
  chatgpt: 'ChatGPT (OpenAI)'
}

export function AskScreen({ initialProvider = 'claude' }: { initialProvider?: AssistProvider }) {
  const api = useApi()
  const { go } = useNav()
  const [state, setState] = useState<Step>({ step: 'loading' })
  const [provider, setProvider] = useState<AssistProvider>(initialProvider)
  const [question, setQuestion] = useState('')
  const [reviewedQuestion, setReviewedQuestion] = useState('')
  const [usageFailed, setUsageFailed] = useState(false)
  const manageUsage = () => {
    setUsageFailed(false)
    api.invoke('assist:plan', 'usage').then(
      (result) => setUsageFailed(result === 'failed'),
      () => setUsageFailed(true)
    )
  }
  const live = useRef(true)
  const reqId = useRef(0)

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
    loadPreview(initialProvider)
    return () => {
      live.current = false
      reqId.current += 1
    }
  }, [loadPreview, initialProvider])

  const needsReview =
    state.step === 'preview' && (question !== reviewedQuestion || provider !== (state.preview.provider ?? 'claude'))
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
    <main className="mx-auto flex max-w-2xl flex-col gap-4 py-6">
      {state.step === 'loading' && (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Getting the summary ready…
        </p>
      )}

      {state.step === 'no-scan' && (
        <Card className="gap-4 p-6">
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

      {state.step === 'preview' && (
        <Card className="gap-4 p-6">
          <CardHeader>
            <CardTitle>Here is exactly what will be sent</CardTitle>
            <CardDescription>
              Your game version, recent error details, mod names and optional question go to {destinations[provider]}{' '}
              only when you click Send. Your saves and Tray files stay on this PC.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              AI helper
              <select
                className="rounded border bg-background p-2"
                value={provider}
                disabled={state.sending}
                onChange={(event) => setProvider(event.target.value as AssistProvider)}
              >
                <option value="chatgpt" disabled={state.preview.plan !== 'ready'}>
                  ChatGPT · Personal plan{state.preview.plan === 'ready' ? '' : ' (connect first)'}
                </option>
                <option value="claude" disabled={state.preview.claudeAvailable === false}>
                  Claude · Anthropic API{state.preview.claudeAvailable === false ? ' (not set up)' : ''}
                </option>
                <option value="muse" disabled={!state.preview.museAvailable}>
                  Muse Ember 1.1 · Meta API{state.preview.museAvailable ? '' : ' (not set up)'}
                </option>
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">
              {provider === 'chatgpt' ? (
                <>
                  <span>Using ChatGPT plan{!needsReview && state.preview.model && ` · ${state.preview.model}`}</span>
                  <Button size="sm" variant="outline" onClick={manageUsage}>
                    Manage usage
                  </Button>
                </>
              ) : (
                <span>Separate API charges may apply.</span>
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
            <label className="flex flex-col gap-1">
              Your question (optional)
              <textarea
                className="rounded border bg-background p-2"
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
              <Button variant="outline" onClick={() => loadPreview(provider, question)}>
                Review updated summary
              </Button>
            ) : (
              <pre
                data-testid="assist-preview"
                aria-label="What will be sent"
                tabIndex={0}
                className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/60 p-3 font-mono text-sm text-foreground/90"
              >
                {state.preview.text}
              </pre>
            )}
          </CardContent>
          <CardFooter className="gap-2">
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
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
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
      )}

      {state.step === 'answered' && (
        <Card className="gap-4 p-6">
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
            <>
              <Alert variant="info">
                <AlertTitle>{copy.title}</AlertTitle>
                <AlertDescription>
                  {provider === 'chatgpt' && state.why === 'limit-reached'
                    ? 'Check your ChatGPT plan usage or wait for your limit to reset. No other helper was used.'
                    : copy.detail}
                </AlertDescription>
              </Alert>
              <div className="flex flex-wrap gap-2">
                {provider === 'chatgpt' && state.why === 'limit-reached' && (
                  <Button onClick={manageUsage}>Manage usage</Button>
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
            </>
          )
        })()}
      {usageFailed && <p role="alert">Couldn’t open ChatGPT settings. Visit ChatGPT and choose Settings → Usage.</p>}
    </main>
  )
}
