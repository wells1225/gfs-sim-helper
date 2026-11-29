import { Eye, LoaderCircle, MessageSquareText, Sparkles, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { Studio3dCreatePreview, Studio3dCreateResult } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import { renderContactSheet } from '../viewer/scene.ts'
import { TITLE_CHARS_AT_MOST } from '../words.ts'
import {
  CANT_DRAW_NOTE,
  DESCRIBE_KINDS,
  DESCRIBE_WORDS_AT_MOST,
  DID_NOT_GO_THROUGH,
  LOOK_OVER_CUT_NOTE,
  STOPPED_KEPT_NOTE,
  SHEET_HEIGHT,
  SHEET_WIDTH,
  STEP_WRITING,
  dollars,
  eligibilityNote,
  stepChecking,
  type DescribeKind
} from './words.ts'

type Working = { kind: 'previewing' } | { kind: 'making'; step: string; jobId: string }

/**
 * Describe it: she picks a kind, says what she wants, sees exactly what is sent and the most it can cost, then
 * Create. Main writes and builds it in the safety box; this side draws the four-view look-over picture when asked.
 */
export function DescribeMode({ initialPrompt, onCreated }: { initialPrompt?: string; onCreated: (projectId: string) => void }) {
  const api = useApi()
  const wordsId = useId()
  const titleId = useId()
  const [kind, setKind] = useState<DescribeKind>('tabletop-decor')
  const [words, setWords] = useState(() => (initialPrompt ?? '').slice(0, DESCRIBE_WORDS_AT_MOST))
  const [title, setTitle] = useState('')
  const [preview, setPreview] = useState<Studio3dCreatePreview | null>(null)
  const [working, setWorking] = useState<Working | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // Set before the first await, so a second click that lands before the button greys out is ignored.
  const busy = useRef(false)
  const stopAsked = useRef(false)

  const example = DESCRIBE_KINDS.find((one) => one.archetype === kind)!.example
  const changed = () => {
    setPreview(null)
    setProblem(null)
  }

  async function showPreview() {
    if (busy.current || words.trim() === '') return
    busy.current = true
    setWorking({ kind: 'previewing' })
    setProblem(null)
    setNote(null)
    try {
      setPreview(await api.invoke('studio3d:create-preview', { mode: 'describe', archetype: kind, title, prompt: words }))
    } catch {
      setProblem(DID_NOT_GO_THROUGH)
    } finally {
      busy.current = false
      setWorking(null)
    }
  }

  /** Her creation was built but the look-over ended early: main keeps it as it is, and so does this side. */
  async function keep(projectId: string, jobId: string, why: string) {
    try {
      await api.invoke('studio3d:job-cancel', { jobId }) // lets main end the session now, not after its wait
    } catch {
      // main still ends it on its own timer
    }
    setPreview(null)
    setNote(why)
    onCreated(projectId)
  }

  async function create() {
    if (preview === null || busy.current) return
    busy.current = true
    stopAsked.current = false
    const jobId = preview.id
    let projectId: string | null = null // set once something was built
    setWorking({ kind: 'making', step: STEP_WRITING, jobId })
    setProblem(null)
    setNote(null)
    try {
      let result: Studio3dCreateResult = await api.invoke('studio3d:create', { previewId: jobId })
      while (result.status === 'needs-qa') {
        const { round } = result
        projectId = result.projectId
        setWorking({ kind: 'making', step: stepChecking(round), jobId })
        const mesh = await api.invoke('studio3d:preview-mesh', { projectId, lod: 0 })
        const png = mesh === null ? null : await renderContactSheet(mesh, SHEET_WIDTH, SHEET_HEIGHT)
        if (png === null) {
          await keep(projectId, jobId, CANT_DRAW_NOTE)
          return
        }
        result = await api.invoke('studio3d:qa-sheet', { jobId, round, png })
      }
      if (result.status === 'ready') {
        setPreview(null)
        setWords('')
        setTitle('')
        if (stopAsked.current) setNote(STOPPED_KEPT_NOTE)
        onCreated(result.project.id)
      } else if (projectId !== null) {
        await keep(projectId, jobId, stopAsked.current ? STOPPED_KEPT_NOTE : LOOK_OVER_CUT_NOTE)
      } else if (result.status === 'failed' || result.status === 'ask-tyler') {
        setPreview(null)
        setProblem(result.message)
      } else {
        setPreview(null)
        setProblem(DID_NOT_GO_THROUGH)
      }
    } catch {
      if (projectId !== null) {
        await keep(projectId, jobId, LOOK_OVER_CUT_NOTE)
      } else {
        setPreview(null)
        setProblem(DID_NOT_GO_THROUGH)
      }
    } finally {
      busy.current = false
      setWorking(null)
    }
  }

  async function stop() {
    if (working?.kind !== 'making') return
    stopAsked.current = true
    try {
      await api.invoke('studio3d:job-cancel', { jobId: working.jobId })
    } catch {
      // the create call still answers; nothing more to do here
    }
  }

  const blocked = preview === null ? null : eligibilityNote(preview)
  const showSent = preview !== null && preview.sendsToClaude && preview.text !== ''
  const making = working?.kind === 'making'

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
          <Alert variant="warn">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}

        {note !== null && (
          <Alert variant="info">
            <AlertDescription>{note}</AlertDescription>
          </Alert>
        )}

        {making && (
          <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            <span>{working.step}</span>
            <Button variant="outline" size="sm" onClick={() => void stop()}>
              <X className="size-4" aria-hidden="true" /> Stop
            </Button>
          </div>
        )}

        {!making &&
          (preview === null || blocked !== null ? (
            <Button size="lg" onClick={() => void showPreview()} disabled={words.trim() === '' || working !== null}>
              {working?.kind === 'previewing' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
              {preview === null ? 'See what will be sent' : 'Check again'}
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="lg" onClick={() => void create()}>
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
