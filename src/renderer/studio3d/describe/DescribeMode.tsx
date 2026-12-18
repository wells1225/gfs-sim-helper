import { Eye, LoaderCircle, MessageSquareText, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Studio3dCreatePreview } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { StatusText, useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import { TITLE_CHARS_AT_MOST } from '../words.ts'
import { runningDescribeJob, startDescribeJob, stopDescribeJob, takeDescribeDone, watchDescribeJob, type DescribeJobRunning } from './active-job.ts'
import { DESCRIBE_KINDS, DESCRIBE_WORDS_AT_MOST, DID_NOT_GO_THROUGH, MAKING_ALREADY, dollars, eligibilityNote, type DescribeKind } from './words.ts'

/**
 * Describe it: she picks a kind, says what she wants, sees exactly what is sent and the most it can cost, then
 * Create. Main writes and builds it in the safety box; active-job.ts draws the four-view look-over picture when
 * asked, and keeps going if she leaves this screen.
 */
export function DescribeMode({ initialPrompt, onCreated }: { initialPrompt?: string; onCreated: (projectId: string) => void }) {
  const api = useApi()
  const wordsId = useId()
  const titleId = useId()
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
  const onCreatedRef = useRef(onCreated)
  onCreatedRef.current = onCreated

  // The running job lives outside this screen: follow it, and show how it ended even if it ended while away.
  const sync = useCallback(() => {
    setJob(runningDescribeJob(api))
    const done = takeDescribeDone(api)
    if (done === null) return
    setPreview(null)
    setNote(done.note)
    setProblem(done.problem)
    if (done.finished) {
      setWords('')
      setTitle('')
    }
    if (done.projectId !== null) onCreatedRef.current(done.projectId)
  }, [api])

  useEffect(() => {
    sync()
    return watchDescribeJob(api, sync)
  }, [api, sync])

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
      setPreview(await api.invoke('studio3d:create-preview', { mode: 'describe', archetype: kind, title, prompt: words }))
    } catch {
      setProblem(DID_NOT_GO_THROUGH)
      triggerShake()
    } finally {
      busy.current = false
      setPreviewing(false)
    }
  }

  function create() {
    if (preview === null || busy.current) return
    setProblem(null)
    setNote(null)
    if (!startDescribeJob(api, preview.id)) {
      setProblem(MAKING_ALREADY)
      triggerShake()
    }
  }

  const blocked = preview === null ? null : eligibilityNote(preview)
  const showSent = preview !== null && preview.sendsToClaude && preview.text !== ''
  const making = job !== null

  return (
    <Card>
      <CardHeader>
        <CardTitle>Describe it</CardTitle>
        <CardDescription>Tell Sims Helper what you’d like, and Claude makes it for you. You see what is sent and the most it can cost before anything starts.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <section aria-label="Step 1: what kind" className="space-y-2">
          <h3 className="font-medium">1. What kind of thing?</h3>
          <RadioGroup
            value={kind}
            onValueChange={(value) => {
              setKind(value as DescribeKind)
              changed()
            }}
            className="grid gap-3 sm:grid-cols-3"
            disabled={making}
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
            id={wordsId}
            rows={3}
            value={words}
            maxLength={DESCRIBE_WORDS_AT_MOST}
            placeholder={`Example: ${example}`}
            disabled={making}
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
            disabled={making}
            onChange={(event) => {
              setTitle(event.target.value)
              changed()
            }}
          />
          <p className="text-sm text-muted-foreground">This is the name you’ll see in Buy mode.</p>
        </section>

        {showSent && (
          <section aria-label="What will be sent" data-testid="describe-preview" className="space-y-2 rounded-lg border bg-muted/40 p-4">
            <h3 className="flex items-center gap-2 font-medium">
              <MessageSquareText className="size-4" aria-hidden="true" /> What will be sent to Claude
            </h3>
            <p className="whitespace-pre-wrap rounded-md border bg-background p-3 text-sm">{preview.text}</p>
            <p className="text-sm text-muted-foreground">
              Only your words and the kind of thing go out, with Sims Helper’s building rules. It costs at most{' '}
              <strong className="text-foreground">{dollars(preview.estimatedMaxCents)}</strong>, including up to two look-overs. Nothing from your game folder is sent.
            </p>
          </section>
        )}

        {blocked !== null && (
          <Alert variant="info">
            <AlertDescription>{blocked}</AlertDescription>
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
              <Button size="lg" onClick={create}>
                <Sparkles className="size-4" aria-hidden="true" /> Create it
              </Button>
              <Button size="lg" variant="outline" onClick={() => setPreview(null)}>
                Change something
              </Button>
            </div>
          ))}
      </CardContent>
    </Card>
  )
}
