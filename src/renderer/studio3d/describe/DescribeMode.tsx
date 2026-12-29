import { Eye, KeyRound, LoaderCircle, MessageSquareText, Sparkles, X } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import type { AssistProvider, AssistStatus, Studio3dCreatePreview } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { ProviderSelect, type ProviderOption } from '../../assist/ProviderSelect.tsx'
import { StatusText, useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import { useOptionalNav } from '../../nav.tsx'
import { TITLE_CHARS_AT_MOST } from '../words.ts'
import { runningDescribeJob, startDescribeJob, stopDescribeJob, takeDescribeDone, watchDescribeJob, type DescribeJobRunning } from './active-job.ts'
import { DESCRIBE_KINDS, DESCRIBE_WORDS_AT_MOST, DID_NOT_GO_THROUGH, MAKING_ALREADY, dollars, eligibilityNote, type DescribeKind } from './words.ts'

/**
 * Describe it: she picks a kind, reviews the opening request (and estimated cost for metered API keys), then
 * Create. Main writes and builds it in the safety box; active-job.ts draws the four-view look-over picture when
 * asked, and keeps going if she leaves this screen.
 */
export function DescribeMode({ initialPrompt, assistStatus = null, onCreated }: {
  initialPrompt?: string
  assistStatus?: AssistStatus | null
  onCreated: (projectId: string, deferReveal: boolean) => void
}) {
  const api = useApi()
  const nav = useOptionalNav()
  const wordsId = useId()
  const titleId = useId()
  const consentId = useId()
  const wordsInput = useRef<HTMLTextAreaElement>(null)
  const review = useRef<HTMLElement>(null)
  const focusPreviewResult = useRef(false)
  const chatgptReady = assistStatus?.plan === 'ready'
  const claudeReady = assistStatus?.key === 'set'
  const [provider, setProvider] = useState<AssistProvider>(() => (chatgptReady ? 'chatgpt' : 'claude'))
  const userPickedProvider = useRef(false)
  const [kind, setKind] = useState<DescribeKind>('tabletop-decor')
  const [words, setWords] = useState(() => (initialPrompt ?? '').slice(0, DESCRIBE_WORDS_AT_MOST))
  const [title, setTitle] = useState('')
  const [preview, setPreview] = useState<Studio3dCreatePreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [job, setJob] = useState<DescribeJobRunning | null>(() => runningDescribeJob(api))
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const { triggerShake, shakeClassName } = useErrorShake()
  // Set before the first await, so a second click that lands before the button greys out is ignored.
  const busy = useRef(false)

  // The running job lives outside this screen: follow it, and show how it ended even if it ended while away.
  const sync = useEffectEvent(() => {
    setJob(runningDescribeJob(api))
    const done = takeDescribeDone(api)
    if (done === null) return
    // A new screen can hold an identical prompt. Only the submitted preview owns this result.
    const submittedHere = preview?.id === done.jobId
    if (submittedHere) setPreview(null)
    setNote(done.note)
    setProblem(done.problem)
    if (submittedHere && done.finished) {
      setWords('')
      setTitle('')
    }
    if (done.projectId !== null) {
      const newDraft = !submittedHere && (words !== '' || title !== '')
      onCreated(done.projectId, newDraft || done.note !== null)
    }
  })

  useEffect(() => {
    if (!userPickedProvider.current) {
      setProvider(chatgptReady ? 'chatgpt' : 'claude')
    }
  }, [chatgptReady])

  useEffect(() => {
    sync()
    return watchDescribeJob(api, sync)
  }, [api])

  const example = DESCRIBE_KINDS.find((one) => one.archetype === kind)!.example
  const changed = () => {
    setPreview(null)
    setProblem(null)
  }

  async function showPreview() {
    if (busy.current || words.trim() === '') return
    busy.current = true
    setPreviewing(true)
    setProblem(null)
    setNote(null)
    try {
      const includeProvider = chatgptReady || userPickedProvider.current
      setPreview(
        await api.invoke('studio3d:create-preview', {
          mode: 'describe',
          archetype: kind,
          title,
          prompt: words,
          ...(includeProvider ? { provider } : {})
        })
      )
    } catch {
      setPreview(null)
      setProblem(DID_NOT_GO_THROUGH)
      triggerShake()
    } finally {
      busy.current = false
      focusPreviewResult.current = true
      setPreviewing(false)
    }
  }

  function create() {
    if (preview === null || busy.current || runningDescribeJob(api)?.jobId === preview.id) return
    setProblem(null)
    setNote(null)
    if (!startDescribeJob(api, preview.id)) {
      setProblem(MAKING_ALREADY)
      triggerShake()
    }
  }

  const blocked = preview === null ? null : eligibilityNote(preview)
  const showSent = preview !== null && preview.sendsToClaude && preview.text !== ''
  const previewIsSubscription = preview?.isSubscription === true || preview?.provider === 'chatgpt'
  const making = job !== null
  const makingHere = making && preview?.id === job.jobId
  const fieldsBusy = makingHere || previewing
  const showProviderPicker = chatgptReady
  const providerOptions: ProviderOption[] = [
    {
      value: 'chatgpt',
      name: 'ChatGPT',
      subtitle: 'Subscription plan · No separate API estimate',
      statusText: chatgptReady ? 'Ready' : 'Sign in first',
      disabled: !chatgptReady
    },
    {
      value: 'claude',
      name: 'Claude',
      subtitle: 'Anthropic API key · Metered billing',
      statusText: claudeReady ? 'Ready' : 'Not set up',
      disabled: !claudeReady
    }
  ]

  useEffect(() => {
    // Only a preview requested here should move focus. A previous job can fail while she types.
    if (previewing || !focusPreviewResult.current) return
    focusPreviewResult.current = false
    const target = review.current ?? wordsInput.current
    target?.focus()
  }, [preview, previewing, problem])

  return (
    <Card>
      <CardHeader>
        <CardTitle>Describe it</CardTitle>
        <CardDescription>
          {chatgptReady
            ? 'Describe an object in your own words using your ChatGPT subscription or a Claude API key. Review the request for free.'
            : 'Making an object with ChatGPT or Claude is optional. Review the request before anything is sent.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {showProviderPicker && (
          <ProviderSelect
            label="AI helper for Describe it"
            value={provider}
            options={providerOptions}
            disabled={fieldsBusy}
            onChange={(next) => {
              userPickedProvider.current = true
              setProvider(next)
              changed()
            }}
          />
        )}
        <section aria-label="Step 1: what kind" className="space-y-2">
          <h3 className="font-medium">1. What kind of thing?</h3>
          <RadioGroup
            value={kind}
            onValueChange={(value) => {
              setKind(value as DescribeKind)
              changed()
            }}
            className="grid gap-3 sm:grid-cols-3"
            disabled={fieldsBusy}
          >
            {DESCRIBE_KINDS.map((option) => (
              <label key={option.archetype} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-primary">
                <RadioGroupItem value={option.archetype} aria-label={option.name} className="mt-0.5" />
                <span>
                  <span className="block font-medium">{option.name}</span>
                  <span className="block text-sm text-muted-foreground">{option.detail}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </section>

        <section aria-label="Step 2: your words" className="space-y-2">
          <label htmlFor={wordsId} className="block font-medium">
            2. Describe it
          </label>
          <textarea
            ref={wordsInput}
            id={wordsId}
            rows={3}
            value={words}
            maxLength={DESCRIBE_WORDS_AT_MOST}
            placeholder={`Example: ${example}`}
            disabled={fieldsBusy}
            onChange={(event) => {
              setWords(event.target.value)
              changed()
            }}
            className="w-full resize-y rounded-xl border border-input bg-background px-3.5 py-2.5 text-[0.9375rem] leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
          />
          <p className="text-sm text-muted-foreground">Colours, shape and size help most. Don’t include anything private.</p>
        </section>

        <section aria-label="Step 3: its name" className="space-y-2">
          <label htmlFor={titleId} className="block font-medium">
            3. Name your creation
          </label>
          <Input
            id={titleId}
            value={title}
            maxLength={TITLE_CHARS_AT_MOST}
            placeholder="My vase"
            disabled={fieldsBusy}
            onChange={(event) => {
              setTitle(event.target.value)
              changed()
            }}
          />
          <p className="text-sm text-muted-foreground">This is the name you’ll see in Buy mode.</p>
        </section>

        {showSent && (
          <section
            ref={review}
            tabIndex={-1}
            aria-label="What will be sent"
            data-testid="describe-preview"
            className="scroll-mb-20 space-y-2 rounded-lg border bg-muted/40 p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <h3 className="flex items-center gap-2 font-medium">
              <MessageSquareText className="size-4" aria-hidden="true" />{' '}
              {previewIsSubscription ? 'What ChatGPT can receive' : 'What Claude can receive'}
            </h3>
            <p className="whitespace-pre-wrap wrap-anywhere rounded-md border bg-background p-3 text-sm">{preview.text}</p>
            <div id={consentId} className="space-y-2 text-sm text-muted-foreground">
              {previewIsSubscription ? (
                <>
                  {blocked === null && !making && (
                    <p>
                      Choose <strong>Create it</strong> to send ChatGPT this description, the kind of object, its size
                      limits and Sims Helper’s building rules. Nothing from your game folder is sent.
                    </p>
                  )}
                  <p>
                    Without another preview, if the first build hits a problem, ChatGPT may also receive the code it
                    wrote and the error message for one automatic repair. ChatGPT creations skip the optional four-view
                    picture check.
                  </p>
                  <p>
                    Uses your ChatGPT subscription allowance. No separate API charges or dollar estimates apply.
                  </p>
                </>
              ) : (
                <>
                  {blocked === null && !making && (
                    <p>
                      Choose <strong>Create it</strong> to send Claude this description, the kind of object, its size limits
                      and Sims Helper’s building rules. Nothing from your game folder is sent.
                    </p>
                  )}
                  <p>
                    Without another preview, Claude may get your request again with pictures for up to two checks.
                    This PC draws four views of the new object. Claude may also get the code it wrote and feedback
                    for revisions.
                  </p>
                  <p>
                    Anthropic bills these API requests separately, even with ChatGPT connected.
                  </p>
                  <p>
                    <strong className="text-foreground">Estimated maximum {dollars(preview.estimatedMaxCents)}</strong>,
                    including checks and fixes. Sims Helper limits spending to $4 per creation.
                  </p>
                </>
              )}
            </div>
          </section>
        )}

        {blocked !== null && (
          <Alert variant="info">
            <AlertDescription className="space-y-2">
              <p>{blocked}</p>
              {preview?.eligibility.kind === 'ask-tyler' && preview.eligibility.why === 'no-key' && nav && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => nav.go({ screen: 'ai-helpers' })}>
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    Sign in with ChatGPT
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => nav.go({ screen: 'key-setup' })}>
                    <KeyRound className="size-3.5" aria-hidden="true" />
                    Set up API key
                  </Button>
                </div>
              )}
            </AlertDescription>
          </Alert>
        )}

        {problem !== null && (
          <Alert variant="warn" className={shakeClassName}>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}

        {note !== null && (
          <Alert variant="info">
            <AlertDescription>{note}</AlertDescription>
          </Alert>
        )}

        {making && (
          <div
            role="status"
            className="motion-ai-shimmer motion-expand-enter flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground"
          >
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            {!makingHere && <span>You can edit your next idea while the previous one finishes.</span>}
            <StatusText text={job.step} className="text-foreground" />
            <Button variant="outline" size="sm" onClick={() => void stopDescribeJob(api)}>
              <X className="size-4" aria-hidden="true" /> Stop
            </Button>
          </div>
        )}

        {!making &&
          (preview === null || blocked !== null ? (
            <Button size="lg" onClick={() => void showPreview()} disabled={words.trim() === '' || previewing}>
              {previewing ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
              {preview === null ? 'See what will be sent' : 'Check again'}
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="lg" aria-describedby={consentId} onClick={create}>
                <Sparkles className="size-4" aria-hidden="true" /> Create it
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={() => {
                  setPreview(null)
                  wordsInput.current?.focus()
                }}
              >
                Change something
              </Button>
            </div>
          ))}
      </CardContent>
    </Card>
  )
}
