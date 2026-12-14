import { Check, Hammer, LoaderCircle, Sparkles } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group.tsx'
import { Viewer } from '../viewer/Viewer.tsx'
import { TITLE_CHARS_AT_MOST } from '../words.ts'
import type { ChairDraft } from './chair-draft.ts'
import {
  buildModularMesh,
  defaultDesign,
  MODULAR_ARCHETYPES,
  MODULAR_KINDS,
  MODULAR_KIT_ID,
  MODULAR_MATERIALS,
  modularTexture,
  partsFromDesign,
  type ModularArchetype,
  type ModularDesign,
  type ModularSize
} from './kit.ts'
import { BUILDER_DESCRIPTION, BUILDER_DETAILS, BUILDER_NOT_READY, BUILDER_SIZES, BUILDER_TITLE, BUILDER_TRY_AGAIN } from './words.ts'

/** The viewer's mesh for a design, built right here: nothing is asked of main until she clicks Make it. */
export function previewOf(design: ModularDesign): Studio3dPreviewMesh {
  const mesh = buildModularMesh(design, 0)
  return { projectId: 'builder-preview', lod: 0, ...mesh, texture: modularTexture() }
}

/** Step by step: pick a kind, a style and color for each part, a size and a name, then make it. Works on every PC. */
export function ModularBuilder({
  onCreated,
  draft = null
}: {
  onCreated: (project: Studio3dProject) => void
  draft?: ChairDraft | null
}) {
  const api = useApi()
  const titleId = useId()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [design, setDesign] = useState<ModularDesign>(() => defaultDesign('lamp'))
  const [title, setTitle] = useState('')
  const [open, setOpen] = useState(false)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { triggerShake, shakeClassName } = useErrorShake()
  const busy = useRef(false)
  const lastDraftId = useRef<number | null>(null)
  const mounted = useRef(true)
  const kind = MODULAR_KINDS[design.archetype]
  const mesh = useMemo(() => (open ? previewOf(design) : null), [design, open])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (draft === null || draft.requestId === lastDraftId.current) return
    lastDraftId.current = draft.requestId
    setDesign(draft.design)
    setTitle(draft.title)
    setProblem(null)
    setOpen(true)
    cardRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [draft])

  const choose = (archetype: ModularArchetype) => {
    setDesign(defaultDesign(archetype))
    setProblem(null)
  }
  const setStyle = (slotId: string, styleId: string) => setDesign((d) => ({ ...d, styles: { ...d.styles, [slotId]: styleId } }))
  const setMaterial = (slotId: string, materialId: string) => setDesign((d) => ({ ...d, materials: { ...d.materials, [slotId]: materialId } }))

  async function make() {
    if (busy.current) return
    busy.current = true
    setWorking(true)
    setProblem(null)
    try {
      const preview = await api.invoke('studio3d:create-preview', {
        mode: 'modular',
        archetype: design.archetype,
        title: title.trim() === '' ? kind.name : title,
        modular: { kitId: MODULAR_KIT_ID, parts: partsFromDesign(design) }
      })
      // Start nothing she can no longer see or cancel if she navigated away during preview.
      if (!mounted.current) return
      if (preview.eligibility.kind !== 'ok') {
        setProblem(BUILDER_NOT_READY)
        triggerShake()
        return
      }
      const result = await api.invoke('studio3d:create', { previewId: preview.id })
      if (!mounted.current) return
      if (result.status === 'ready') {
        setTitle('')
        onCreated(result.project)
      } else if (result.status === 'failed' || result.status === 'ask-tyler') {
        setProblem(result.message)
        triggerShake()
      } else {
        setProblem(BUILDER_TRY_AGAIN)
        triggerShake()
      }
    } catch {
      if (mounted.current) {
        setProblem(BUILDER_TRY_AGAIN)
        triggerShake()
      }
    } finally {
      busy.current = false
      if (mounted.current) setWorking(false)
    }
  }

  return (
    <Card ref={cardRef} data-testid="studio3d-builder">
      <CardHeader>
        <CardTitle>{BUILDER_TITLE}</CardTitle>
        <CardDescription>{BUILDER_DESCRIPTION}</CardDescription>
      </CardHeader>
      {!open ? (
        <CardContent>
          <Button onClick={() => setOpen(true)}>
            <Hammer className="size-4" aria-hidden="true" />
            Start building
          </Button>
        </CardContent>
      ) : (
        <CardContent className="motion-expand-enter space-y-5">
          <section aria-label="Step 1: what to make" className="space-y-2">
            <h3 className="font-medium">1. What should it be?</h3>
            <RadioGroup
              value={design.archetype}
              onValueChange={(value) => choose(value as ModularArchetype)}
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
            >
              {MODULAR_ARCHETYPES.map((archetype) => (
                <label key={archetype} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-primary">
                  <RadioGroupItem value={archetype} aria-label={MODULAR_KINDS[archetype].name} className="mt-0.5" />
                  <span>
                    <span className="block font-medium">{MODULAR_KINDS[archetype].name}</span>
                    <span className="block text-sm text-muted-foreground">{BUILDER_DETAILS[archetype]}</span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-5">
              <section aria-label="Step 2: its parts" className="space-y-4">
                <h3 className="font-medium">2. Pick each part</h3>
                {kind.slots.map((slot) => (
                  <fieldset key={slot.id} className="space-y-2">
                    <legend className="text-sm font-medium">{slot.name}</legend>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={`${slot.name} style`}>
                      {slot.styles.map((style) => (
                        <Button
                          key={style.id}
                          size="sm"
                          variant={design.styles[slot.id] === style.id ? 'default' : 'outline'}
                          aria-pressed={design.styles[slot.id] === style.id}
                          onClick={() => setStyle(slot.id, style.id)}
                        >
                          {style.name}
                        </Button>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${slot.name} color`}>
                      {MODULAR_MATERIALS.map((material) => {
                        const on = design.materials[slot.id] === material.id
                        return (
                          <button
                            key={material.id}
                            type="button"
                            title={material.name}
                            aria-label={`${slot.name}: ${material.name}`}
                            aria-pressed={on}
                            onClick={() => setMaterial(slot.id, material.id)}
                            className="flex size-7 items-center justify-center rounded-full border-2 border-border focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-primary"
                            style={{ backgroundColor: material.hex }}
                          >
                            {on && <Check className="motion-check-pop size-3.5 text-white mix-blend-difference" aria-hidden="true" />}
                          </button>
                        )
                      })}
                    </div>
                  </fieldset>
                ))}
              </section>

              <section aria-label="Step 3: its size" className="space-y-2">
                <h3 className="font-medium">3. How big?</h3>
                <RadioGroup
                  value={String(design.size)}
                  onValueChange={(value) => setDesign((d) => ({ ...d, size: Number(value) as ModularSize }))}
                  className="flex flex-wrap gap-3"
                >
                  {BUILDER_SIZES.map((option) => (
                    <label
                      key={option.size}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-[[data-state=checked]]:border-primary"
                    >
                      <RadioGroupItem value={String(option.size)} aria-label={option.name} />
                      <span>{option.name}</span>
                    </label>
                  ))}
                </RadioGroup>
              </section>

              <section aria-label="Step 4: its name" className="space-y-2">
                <label htmlFor={titleId} className="block font-medium">
                  4. Give it a name
                </label>
                <Input
                  id={titleId}
                  value={title}
                  maxLength={TITLE_CHARS_AT_MOST}
                  placeholder={`My ${kind.name.toLowerCase()}`}
                  onChange={(event) => setTitle(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">This is the name you’ll see in Buy mode.</p>
              </section>
            </div>

            <section aria-label="How it looks" className="space-y-2">
              <h3 className="font-medium">How it looks</h3>
              <div className="overflow-hidden rounded-lg border bg-muted/30">
                {mesh !== null && <Viewer mesh={mesh} label={title.trim() === '' ? kind.name : title} />}
              </div>
            </section>
          </div>

          {problem !== null && (
            <Alert variant="warn" className={shakeClassName}>
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}

          <Button size="lg" onClick={() => void make()} disabled={working}>
            {working ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Sparkles className="size-4" aria-hidden="true" />}
            Make my design
          </Button>
        </CardContent>
      )}
    </Card>
  )
}
