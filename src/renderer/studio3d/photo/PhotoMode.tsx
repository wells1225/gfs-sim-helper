import { Box, ImagePlus, LoaderCircle, Square } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Progress as ProgressEvent, Studio3dProject } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { StatusText, TiltPreview, useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { Progress } from '../../components/ui/progress.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import {
  buildChairDraftFromPhoto,
  sampleChairColorsFromThumbnail,
  type ChairArchetype,
  type ChairDraft
} from '../builder/chair-draft.ts'
import { setSessionSourcePreview } from '../creations/source-preview-store.ts'
import { reencodeToPng, type ReencodedPicture } from '../picture/reencode.ts'
import { pickedProblem, TITLE_CHARS_AT_MOST, UNREADABLE_PICTURE } from '../words.ts'
import { PromptPicture } from './PromptPicture.tsx'
import { adjustPng } from './adjust.ts'
import {
  BUILD_USABLE_CHAIR_LABEL,
  BUILD_USABLE_CHAIR_NOTE,
  eligibilityProblem,
  failureText,
  KEEP_CLOSED,
  KEEP_CLOSED_LOW_MEMORY,
  LOW_MEMORY_NOTE,
  PHOTO_KINDS,
  PHOTO_STEPS,
  PHOTO_TIP,
  PHOTO_TONES,
  STOPPED,
  stepOf,
  toneFilter,
  TRY_AGAIN,
  type PhotoKind,
  type PhotoTone
} from './words.ts'

type Picked = ReencodedPicture & { name: string; prompt?: string }
type Problem = { text: string; tone: 'warn' | 'info'; setup: boolean; usableChair?: ChairArchetype }
type Running = { jobId: string; progress: ProgressEvent | null; stopping: boolean }

const SETUP_CARD = '[data-testid="studio3d-addon-setup"]'

/**
 * Photo to 3D: pick a photo, touch up its colors, say what it is, name it, make it. The local model, Blender and
 * the package step all run on her PC; she sees three plain steps and can cancel at any time.
 */
export function PhotoMode({
  onCreated,
  lowMemory = false,
  onBuildUsableChair
}: {
  onCreated: (project: Studio3dProject) => void
  lowMemory?: boolean
  onBuildUsableChair?: (draft: ChairDraft) => void
}) {
  const api = useApi()
  const titleId = useId()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [kind, setKind] = useState<PhotoKind>('tabletop-decor')
  const [tone, setTone] = useState<PhotoTone>('natural')
  const [title, setTitle] = useState('')
  const [working, setWorking] = useState<'pick' | 'make' | null>(null)
  const [pictureBusy, setPictureBusy] = useState(false)
  const [running, setRunning] = useState<Running | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const { triggerShake, shakeClassName } = useErrorShake()
  // Set before the first await, so a second click that lands before the button greys out is ignored.
  const busy = useRef(false)
  const pictureBusyRef = useRef(false)
  const stopping = useRef(false)
  const mounted = useRef(true)
  const draftSeq = useRef(0)

  const reportProblem = useCallback(
    (next: Problem) => {
      setProblem(next)
      if (next.tone === 'warn') triggerShake()
    },
    [triggerShake]
  )

  const handlePictureBusy = useCallback((next: boolean) => {
    pictureBusyRef.current = next
    setPictureBusy(next)
  }, [])

  const controlsLocked = working !== null || pictureBusy

  useEffect(() => {
    mounted.current = true
    const stop = api.onProgress((event) => {
      if (event.task !== 'studio3d-job') return
      setRunning((current) => (current === null ? current : { ...current, progress: event }))
    })
    return () => {
      mounted.current = false
      stop()
    }
  }, [api])

  async function pick() {
    if (busy.current || pictureBusyRef.current) return
    busy.current = true
    setWorking('pick')
    setProblem(null)
    try {
      const answer = await api.invoke('studio3d:pick-image')
      if (!mounted.current || answer.status === 'cancelled') return
      if (answer.status === 'refused') {
        reportProblem({ text: pickedProblem(answer), tone: 'warn', setup: false })
        return
      }
      let picture: ReencodedPicture
      try {
        picture = await reencodeToPng(answer.bytes)
      } catch {
        if (!mounted.current) return
        reportProblem({ text: UNREADABLE_PICTURE, tone: 'warn', setup: false })
        return
      }
      if (!mounted.current) return
      setPicked({ ...picture, name: answer.name })
      setTone('natural')
      setTitle((current) => (current.trim() === '' ? answer.name.slice(0, TITLE_CHARS_AT_MOST) : current))
    } catch {
      if (mounted.current) reportProblem({ text: 'Sims Helper couldn’t open the photo chooser. Try again.', tone: 'warn', setup: false })
    } finally {
      busy.current = false
      if (mounted.current) setWorking(null)
    }
  }

  async function make() {
    if (picked === null || busy.current || pictureBusyRef.current) return
    const sourceThumbnail = picked.thumbnail
    const sourceFilter = toneFilter(tone)
    busy.current = true
    setWorking('make')
    setProblem(null)
    try {
      let imagePng: Uint8Array
      try {
        imagePng = await adjustPng(picked.png, tone)
      } catch {
        if (mounted.current) reportProblem({ text: UNREADABLE_PICTURE, tone: 'warn', setup: false })
        return
      }
      // She left the screen while it was getting ready: start nothing she can no longer see or cancel.
      if (!mounted.current) return
      const preview = await api.invoke('studio3d:create-preview', { mode: 'photo', archetype: kind, title, imagePng })
      if (!mounted.current) return
      const blocked = eligibilityProblem(preview.eligibility)
      if (blocked !== null) {
        reportProblem(blocked)
        return
      }
      stopping.current = false
      setRunning({ jobId: preview.id, progress: null, stopping: false })
      const result = await api.invoke('studio3d:create', { previewId: preview.id })
      if (!mounted.current) return
      if (result.status === 'ready') {
        setSessionSourcePreview(result.project.id, { thumbnail: sourceThumbnail, filter: sourceFilter, kind: 'photo' })
        setPicked(null)
        setTitle('')
        setTone('natural')
        onCreated(result.project)
      } else if (result.status === 'needs-qa') {
        reportProblem({ text: TRY_AGAIN, tone: 'warn', setup: false })
      } else {
        const text = failureText(result)
        const usableChair: ChairArchetype | undefined =
          result.status === 'failed' && result.why === 'does-not-fit' && (kind === 'armchair' || kind === 'dining-chair')
            ? kind
            : undefined
        reportProblem({ text, tone: text === STOPPED ? 'info' : 'warn', setup: false, usableChair })
      }
    } catch {
      if (mounted.current) reportProblem({ text: TRY_AGAIN, tone: 'warn', setup: false })
    } finally {
      busy.current = false
      if (mounted.current) {
        setWorking(null)
        setRunning(null)
      }
    }
  }

  async function stop() {
    if (running === null || stopping.current) return
    const { jobId } = running
    stopping.current = true
    setRunning((current) => (current === null ? current : { ...current, stopping: true }))
    try {
      await api.invoke('studio3d:job-cancel', { jobId })
    } catch {
      // The cancel did not reach main: let her press Cancel again. The create call still answers with how it ended.
      stopping.current = false
      if (mounted.current) setRunning((current) => (current?.jobId === jobId ? { ...current, stopping: false } : current))
    }
  }

  async function openUsableChairBuilder(archetype: ChairArchetype) {
    if (onBuildUsableChair === undefined) return
    const sampledRgb = picked !== null ? await sampleChairColorsFromThumbnail(picked.thumbnail) : null
    if (!mounted.current) return
    const cleanTitle = title.trim() || picked?.name || ''
    const hintText = [title, picked?.prompt, picked?.name].filter((s): s is string => typeof s === 'string' && s.trim() !== '').join(' | ')
    draftSeq.current += 1
    onBuildUsableChair(
      buildChairDraftFromPhoto({
        requestId: draftSeq.current,
        archetype,
        title: cleanTitle,
        hintText,
        sampledRgb
      })
    )
  }

  const step = stepOf(running?.progress ?? null)

  return (
    <Card data-testid="studio3d-photo">
      <CardHeader>
        <CardTitle>Make something from a photo</CardTitle>
        <CardDescription>
          Take a photo of a real thing, like a vase or a chair, and turn it into a 3D object for your game. Your photo stays on this PC.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {lowMemory && (
          <Alert variant="info" data-testid="studio3d-low-memory-note">
            <AlertDescription>{LOW_MEMORY_NOTE}</AlertDescription>
          </Alert>
        )}
        <PromptPicture
          disabled={working !== null}
          lowMemory={lowMemory}
          onBusyChange={handlePictureBusy}
          onUse={(picture) => {
            setPicked(picture)
            setTone('natural')
            setTitle(picture.name.slice(0, TITLE_CHARS_AT_MOST))
            setProblem(null)
          }}
        />
        <section aria-label="Step 1: your photo" className="space-y-2">
          <h3 className="font-medium">1. Pick a photo</h3>
          <p className="text-sm text-muted-foreground">{PHOTO_TIP}</p>
          <div className="flex flex-wrap items-center gap-4">
            {picked !== null && (
              <TiltPreview>
                <img
                  src={picked.thumbnail}
                  alt={`Your photo: ${picked.name}`}
                  className="motion-image-reveal h-24 w-auto rounded-md border object-contain"
                  style={{ filter: toneFilter(tone) }}
                />
              </TiltPreview>
            )}
            <Button variant={picked === null ? 'default' : 'outline'} onClick={() => void pick()} disabled={controlsLocked}>
              {working === 'pick' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="size-4" aria-hidden="true" />}
              {picked === null ? 'Choose a photo' : 'Choose a different photo'}
            </Button>
          </div>
          {picked !== null && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Colors</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Colors">
                {PHOTO_TONES.map((option) => (
                  <Button
                    key={option.id}
                    size="sm"
                    variant={tone === option.id ? 'default' : 'outline'}
                    aria-pressed={tone === option.id}
                    disabled={controlsLocked}
                    onClick={() => setTone(option.id)}
                  >
                    {option.name}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </section>

        <section aria-label="Step 2: what it is" className="space-y-2">
          <h3 className="font-medium">2. What is it?</h3>
          <RadioGroup
            value={kind}
            onValueChange={(value) => setKind(value as PhotoKind)}
            className="grid gap-3 sm:grid-cols-2"
            disabled={controlsLocked}
          >
            {PHOTO_KINDS.map((option) => (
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

        <section aria-label="Step 3: its name" className="space-y-2">
          <label htmlFor={titleId} className="block font-medium">
            3. Name your creation
          </label>
          <Input
            id={titleId}
            value={title}
            maxLength={TITLE_CHARS_AT_MOST}
            placeholder="My creation"
            disabled={controlsLocked}
            onChange={(event) => setTitle(event.target.value)}
          />
          <p className="text-sm text-muted-foreground">This is the name you’ll see in Buy mode.</p>
        </section>

        {running !== null && (
          <section
            aria-label="Making it"
            className="motion-expand-enter space-y-2 rounded-lg border border-primary/25 bg-muted/30 p-4"
            data-testid="studio3d-photo-progress"
          >
            <p className="font-medium" aria-live="polite">
              <StatusText
                text={running.stopping ? 'Stopping…' : `Step ${step.step + 1} of ${PHOTO_STEPS.length}: ${PHOTO_STEPS[step.step]}`}
              />
            </p>
            <Progress quiet value={step.percent} aria-label="How far along it is" />
            <ol className="space-y-0.5 text-sm text-muted-foreground">
              {PHOTO_STEPS.map((label, index) => (
                <li key={label} className={index === step.step ? 'font-medium text-foreground' : undefined}>
                  {index < step.step ? (
                    <span className="motion-check-pop inline-block text-primary" aria-hidden="true">
                      ✓{' '}
                    </span>
                  ) : (
                    ''
                  )}
                  {label}
                </li>
              ))}
            </ol>
            <p className="text-sm text-muted-foreground">{lowMemory ? KEEP_CLOSED_LOW_MEMORY : KEEP_CLOSED}</p>
            <Button variant="outline" onClick={() => void stop()} disabled={running.stopping}>
              <Square className="size-4" aria-hidden="true" /> Cancel
            </Button>
          </section>
        )}

        {problem !== null && (
          <Alert variant={problem.tone} className={problem.tone === 'warn' ? shakeClassName : undefined}>
            <AlertDescription>{problem.text}</AlertDescription>
            {problem.setup && (
              <div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => document.querySelector(SETUP_CARD)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
                >
                  Go to setup
                </Button>
              </div>
            )}
            {problem.usableChair !== undefined && onBuildUsableChair !== undefined && (
              <div className="mt-2 space-y-2">
                <p className="text-sm">{BUILD_USABLE_CHAIR_NOTE}</p>
                <Button size="sm" variant="outline" onClick={() => void openUsableChairBuilder(problem.usableChair!)}>
                  {BUILD_USABLE_CHAIR_LABEL}
                </Button>
              </div>
            )}
          </Alert>
        )}

        {running === null && (
          <Button size="lg" onClick={() => void make()} disabled={picked === null || controlsLocked}>
            {working === 'make' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Box className="size-4" aria-hidden="true" />}
            Make it in 3D
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
