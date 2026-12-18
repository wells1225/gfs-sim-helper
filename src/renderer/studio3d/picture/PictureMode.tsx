import { ImagePlus, LoaderCircle, Sparkles } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { Studio3dProject } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { TiltPreview, useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import { setSessionSourcePreview } from '../creations/source-preview-store.ts'
import { PICTURE_KINDS, TITLE_CHARS_AT_MOST, pickedProblem, UNREADABLE_PICTURE, type PictureKind } from '../words.ts'
import { reencodeToPng, type ReencodedPicture } from './reencode.ts'

type Picked = ReencodedPicture & { name: string }

/** Step by step: pick a picture, pick a wall painting or a rug, name it, make it. Nothing leaves her PC. */
export function PictureMode({ onCreated }: { onCreated: (project: Studio3dProject) => void }) {
  const api = useApi()
  const titleId = useId()
  const [picked, setPicked] = useState<Picked | null>(null)
  const [kind, setKind] = useState<PictureKind>('wall-painting')
  const [title, setTitle] = useState('')
  const [working, setWorking] = useState<'pick' | 'make' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const { triggerShake, shakeClassName } = useErrorShake()
  // Set before the first await, so a second click that lands before the button greys out is ignored.
  const busy = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function showProblem(text: string) {
    setProblem(text)
    triggerShake()
  }

  async function pick() {
    if (busy.current) return
    busy.current = true
    setWorking('pick')
    setProblem(null)
    try {
      const answer = await api.invoke('studio3d:pick-image')
      if (!mounted.current) return
      if (answer.status === 'cancelled') return
      if (answer.status === 'refused') {
        showProblem(pickedProblem(answer))
        return
      }
      let picture: ReencodedPicture
      try {
        picture = await reencodeToPng(answer.bytes)
      } catch {
        if (mounted.current) showProblem(UNREADABLE_PICTURE)
        return
      }
      if (!mounted.current) return
      setPicked({ ...picture, name: answer.name })
      setTitle((current) => (current.trim() === '' ? answer.name.slice(0, TITLE_CHARS_AT_MOST) : current))
    } catch {
      if (mounted.current) showProblem('Sims Helper couldn’t open the picture chooser. Try again.')
    } finally {
      busy.current = false
      if (mounted.current) setWorking(null)
    }
  }

  async function make() {
    if (picked === null || busy.current) return
    const sourceThumbnail = picked.thumbnail
    busy.current = true
    setWorking('make')
    setProblem(null)
    try {
      const preview = await api.invoke('studio3d:create-preview', { mode: 'picture', archetype: kind, title, imagePng: picked.png })
      // Start nothing she can no longer see or cancel if she navigated away during preview.
      if (!mounted.current) return
      if (preview.eligibility.kind !== 'ok') {
        showProblem('This part of Sims Helper is not ready yet.')
        return
      }
      const result = await api.invoke('studio3d:create', { previewId: preview.id })
      if (!mounted.current) return
      if (result.status === 'ready') {
        setSessionSourcePreview(result.project.id, { thumbnail: sourceThumbnail, kind: 'picture' })
        setPicked(null)
        setTitle('')
        onCreated(result.project)
      } else if (result.status === 'failed' || result.status === 'ask-tyler') {
        showProblem(result.message)
      } else {
        showProblem('That didn’t go through. Try again in a moment.')
      }
    } catch {
      if (mounted.current) showProblem('That didn’t go through. Try again in a moment.')
    } finally {
      busy.current = false
      if (mounted.current) setWorking(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Make something from a picture</CardTitle>
        <CardDescription>Turn any picture into a wall painting or a rug for your game. Your picture stays on this PC.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <section aria-label="Step 1: your picture" className="space-y-2">
          <h3 className="font-medium">1. Pick a picture</h3>
          <div className="flex flex-wrap items-center gap-4">
            {picked !== null && (
              <TiltPreview>
                <img
                  src={picked.thumbnail}
                  alt={`Your picture: ${picked.name}`}
                  className="motion-image-reveal h-24 w-auto rounded-md border object-contain"
                />
              </TiltPreview>
            )}
            <Button variant={picked === null ? 'default' : 'outline'} onClick={() => void pick()} disabled={working !== null}>
              {working === 'pick' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="size-4" aria-hidden="true" />}
              {picked === null ? 'Choose a picture' : 'Choose a different picture'}
            </Button>
          </div>
        </section>

        <section aria-label="Step 2: what to make" className="space-y-2">
          <h3 className="font-medium">2. What should it be?</h3>
          <RadioGroup value={kind} onValueChange={(value) => setKind(value as PictureKind)} className="grid gap-3 sm:grid-cols-2">
            {PICTURE_KINDS.map((option) => (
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
            3. Give it a name
          </label>
          <Input
            id={titleId}
            value={title}
            maxLength={TITLE_CHARS_AT_MOST}
            placeholder={kind === 'rug' ? 'My rug' : 'My painting'}
            onChange={(event) => setTitle(event.target.value)}
          />
          <p className="text-sm text-muted-foreground">This is the name you’ll see in Buy mode.</p>
        </section>

        {problem !== null && (
          <Alert variant="warn" className={shakeClassName}>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}

        <Button size="lg" onClick={() => void make()} disabled={picked === null || working !== null}>
          {working === 'make' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Sparkles className="size-4" aria-hidden="true" />}
          {working === 'make' ? 'Making it…' : 'Make it'}
        </Button>
      </CardContent>
    </Card>
  )
}
