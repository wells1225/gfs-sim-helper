import { useEffect, useRef, useState } from 'react'
import { useApi } from '../../api.tsx'
import { StatusText, TiltPreview } from '../../components/motion/MotionPrimitives.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Input } from '../../components/ui/input.tsx'
import { cn } from '../../lib/utils.ts'
import { reencodeToPng, type ReencodedPicture } from '../picture/reencode.ts'

type Picture = ReencodedPicture & { name: string; prompt?: string }

export const MAX_VARIATIONS = 4
export const BATCH_VARIATIONS = 3
const PREVIEW_SIDE = 512

interface Variation {
  id: string
  number: number
  picture: Picture
}

interface Choices {
  list: Variation[]
  activeId: string | null
}

type RunState =
  | { kind: 'idle' }
  | { kind: 'installing' }
  | { kind: 'rendering'; jobId: string; current: number; total: number; stopping: boolean }

const NO_CHOICES: Choices = { list: [], activeId: null }
const COULD_NOT_FINISH = 'Couldn’t finish. Try again.'

export function appendVariation(list: readonly Variation[], next: Variation, max = MAX_VARIATIONS): Variation[] {
  return [...list, next].slice(-max)
}

function stoppedAfter(done: number): string {
  return done === 1
    ? 'Stopped after 1 option. You can still use what finished below.'
    : `Stopped after ${done} options. You can still use any finished option below.`
}

export function PromptPicture({
  disabled,
  lowMemory = false,
  onBusyChange,
  onUse
}: {
  disabled: boolean
  lowMemory?: boolean
  onBusyChange?: (busy: boolean) => void
  onUse: (picture: Picture) => void
}) {
  const api = useApi()
  const [prompt, setPrompt] = useState('')
  const [choices, setChoices] = useState<Choices>(NO_CHOICES)
  const [setup, setSetup] = useState(false)
  const [message, setMessage] = useState('')
  const [run, setRun] = useState<RunState>({ kind: 'idle' })
  const runRef = useRef<{ jobId: string; cancelled: boolean } | null>(null)
  const generationRef = useRef(0)
  const numberRef = useRef(0)
  const working = run.kind !== 'idle'
  const active = choices.list.find((v) => v.id === choices.activeId) ?? null
  const onBusyChangeRef = useRef(onBusyChange)
  onBusyChangeRef.current = onBusyChange

  useEffect(() => {
    onBusyChangeRef.current?.(working)
  }, [working])

  useEffect(
    () => () => {
      onBusyChangeRef.current?.(false)
    },
    []
  )

  useEffect(
    () =>
      api.onProgress((event) => {
        if (runRef.current?.jobId !== 'install' || event.task !== 'studio3d-addon' || !event.total) return
        const stage = event.stage === 'downloading' ? 'Downloading' : 'Setting up'
        setMessage(stage + ' picture tools… ' + Math.round((event.done * 100) / event.total) + '%')
      }),
    [api]
  )

  useEffect(
    () => () => {
      generationRef.current += 1
      const current = runRef.current
      if (!current) return
      current.cancelled = true
      if (current.jobId !== 'install') void api.invoke('studio3d:job-cancel', { jobId: current.jobId }).catch(() => {})
    },
    [api]
  )

  async function install() {
    if (runRef.current || disabled) return
    const current = { jobId: 'install', cancelled: false }
    runRef.current = current
    setRun({ kind: 'installing' })
    setMessage('Downloading the picture tools…')
    try {
      const result = await api.invoke('studio3d:addon-install', { by: 'sd-turbo' })
      if (result.status === 'done') {
        setSetup(false)
        setMessage('Ready. Save and close The Sims 4 before making your picture.')
      } else if (result.status === 'refused') {
        setMessage(result.why === 'not-ready' ? 'Check your PC first, then try the download again.' : result.message)
      } else setMessage('Download stopped.')
    } catch {
      setMessage(COULD_NOT_FINISH)
    } finally {
      if (runRef.current === current) runRef.current = null
      setRun({ kind: 'idle' })
    }
  }

  async function render(count: number) {
    const text = prompt.trim()
    if (runRef.current || disabled || !text) return
    const current = { jobId: '', cancelled: false }
    runRef.current = current
    const generation = generationRef.current
    const stale = () => generationRef.current !== generation
    let done = 0
    const stop = (reason: string) => {
      if (current.cancelled) setMessage(done ? stoppedAfter(done) : reason)
      else setMessage(done ? `Made ${done} of ${count} options before stopping: ${reason}` : reason)
    }
    setMessage('')
    try {
      for (let step = 1; step <= count && !current.cancelled; step++) {
        current.jobId = 'pic-' + crypto.randomUUID()
        setRun({ kind: 'rendering', jobId: current.jobId, current: step, total: count, stopping: false })
        const result = await api.invoke('studio3d:local-picture', { jobId: current.jobId, prompt: text })
        if (stale()) return
        if (result.status === 'needs-setup') {
          setSetup(true)
          setMessage('One-time download for local pictures. Check your PC first if you haven’t already.')
          return
        }
        if (result.status === 'failed') return stop(result.message)
        const picture = { ...(await reencodeToPng(result.png, PREVIEW_SIDE)), name: text.slice(0, 60), prompt: text }
        if (stale()) return
        numberRef.current += 1
        const variation = { id: current.jobId, number: numberRef.current, picture }
        const selectNew = step === 1
        setChoices(({ list, activeId }) => {
          const next = appendVariation(list, variation)
          const kept = next.some((v) => v.id === activeId) ? activeId : next[0]!.id
          return { list: next, activeId: selectNew ? variation.id : kept }
        })
        done += 1
      }
      if (done < count) setMessage(stoppedAfter(done))
      else if (count === 1) setMessage('Like this picture? Use it below, choose what it is, then make the 3D preview.')
      else setMessage('Pick the option you like best, use it below, choose what it is, then make the 3D preview.')
    } catch {
      if (!stale()) stop(COULD_NOT_FINISH)
    } finally {
      if (runRef.current === current) runRef.current = null
      if (!stale()) setRun({ kind: 'idle' })
    }
  }

  async function cancel() {
    const current = runRef.current
    if (!current) return
    current.cancelled = true
    if (run.kind === 'installing') {
      await api.invoke('studio3d:addon-cancel').catch(() => setMessage('Couldn’t stop yet. Try again.'))
      return
    }
    if (run.kind !== 'rendering') return
    setRun({ ...run, stopping: true })
    try {
      await api.invoke('studio3d:job-cancel', { jobId: run.jobId })
    } catch {
      setMessage('Couldn’t stop yet. Try again.')
      setRun((now) => (now.kind === 'rendering' ? { ...now, stopping: false } : now))
    }
  }

  const progress =
    run.kind === 'rendering'
      ? run.total === 1
        ? 'Checking the tools and making your picture…'
        : `Making option ${run.current} of ${run.total}…`
      : ''
  const status = message || progress
  const several = choices.list.length > 1

  return (
    <section className="space-y-3 rounded-lg border bg-muted/30 p-4" aria-label="Local pictures">
      <h3 className="font-medium">Make a picture from words on this PC</h3>
      <p className="text-sm">
        {lowMemory
          ? 'Save and close The Sims 4 and other heavy apps first. Pictures are made one at a time, so keep the game closed until your picture and 3D preview are finished.'
          : 'Save and close The Sims 4 first. Keep it closed until your picture and 3D preview are finished.'}
      </p>
      <p className="text-sm text-muted-foreground">Your words stay here. No credits or online rendering. Powered by Stability AI.</p>
      <Input
        id="local-picture-prompt"
        aria-label="Describe one object"
        placeholder="A blue ceramic vase with white daisies"
        maxLength={300}
        value={prompt}
        disabled={disabled || working}
        onChange={(e) => {
          generationRef.current += 1
          numberRef.current = 0
          setPrompt(e.target.value)
          setChoices(NO_CHOICES)
          setMessage('')
        }}
      />
      {setup && (
        <p className="text-sm">
          SD-Turbo is covered by the Stability AI Community License. The license and notice come with Sims Helper. Photo to 3D needs
          its own tools.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {setup ? (
          <Button disabled={working || disabled || !prompt.trim()} onClick={() => void install()}>
            Download picture tools (5.25 GB)
          </Button>
        ) : (
          <>
            <Button disabled={working || disabled || !prompt.trim()} onClick={() => void render(1)}>
              {choices.list.length ? 'Make another option' : 'Make picture on this PC'}
            </Button>
            <Button variant="outline" disabled={working || disabled || !prompt.trim()} onClick={() => void render(BATCH_VARIATIONS)}>
              Make {BATCH_VARIATIONS} options
            </Button>
          </>
        )}
        {working && (
          <Button variant="outline" disabled={run.kind === 'rendering' && run.stopping} onClick={() => void cancel()}>
            {run.kind === 'rendering' && run.stopping ? 'Stopping…' : 'Cancel'}
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className="text-sm">
          <StatusText text={status} />
        </p>
      )}
      {run.kind === 'rendering' && !active && (
        <div
          aria-hidden="true"
          data-testid="prompt-picture-generating"
          className="motion-ai-shimmer flex aspect-square w-full max-w-64 items-center justify-center rounded-lg border border-border bg-card/70 p-4 text-center text-xs text-muted-foreground"
        >
          Drawing your picture on this PC…
        </div>
      )}
      {active && (
        <div className="space-y-3">
          <p className="text-sm font-medium">{several ? `Selected: Option ${active.number}` : 'Selected picture'}</p>
          <TiltPreview className="block w-full max-w-96">
            <img
              key={active.id}
              className="motion-ai-reveal aspect-square w-full rounded-md border object-contain"
              src={active.picture.thumbnail}
              alt={active.picture.name}
            />
          </TiltPreview>
          {several && (
            <div role="group" aria-label="Picture options" className="flex flex-wrap gap-2">
              {choices.list.map((variation) => (
                <button
                  key={variation.id}
                  type="button"
                  aria-pressed={variation.id === active.id}
                  onClick={() => setChoices((now) => ({ ...now, activeId: variation.id }))}
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-md border-2 p-1 text-xs transition-colors',
                    variation.id === active.id ? 'border-primary ring-2 ring-primary' : 'border-transparent hover:border-border'
                  )}
                >
                  <img className="motion-image-reveal size-20 rounded object-contain" src={variation.picture.thumbnail} alt="" />
                  Option {variation.number}
                </button>
              ))}
            </div>
          )}
          <Button
            disabled={disabled || working}
            onClick={() => {
              onUse(active.picture)
              setMessage(
                several
                  ? `Option ${active.number} selected below. Choose what it is and give it a name.`
                  : 'Picture selected below. Choose what it is and give it a name.'
              )
            }}
          >
            Use in Photo to 3D
          </Button>
        </div>
      )}
    </section>
  )
}
