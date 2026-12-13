import { Check, LoaderCircle, Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Studio3dProject, Studio3dSwatchSpec } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { useErrorShake } from '../../components/motion/MotionPrimitives.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Input } from '../../components/ui/input.tsx'
import { cn } from '@/lib/utils'
import { COLORS_IN_GAME_YET, COZY_PALETTE, extraSpecs, hasColor, nextFreeColor, SWATCHES_AT_MOST, SWATCH_NAME_AT_MOST } from './palette.ts'

const NOT_SAVED = 'Sims Helper couldn’t save your colors. Nothing changed. Try again in a moment.'
const ALREADY = 'You already have that color.'
/** Her game keeps the copy she added before, so a color added since needs that copy taken out and put back. */
export const READD_FOR_NEW_COLOR =
  'Your new color is saved here. To see it in your game too, open History and click Undo for this creation, then come back and click “Add to my game” again.'

/**
 * Her creation's colors: pick one to see it in 3D, add a cozy color or her own, or take one away. Each change is
 * saved straight away (it only changes Sims Helper's copy, never her game).
 */
export function SwatchPicker({
  project: given,
  selected,
  onSelect,
  onSaved
}: {
  project: Studio3dProject
  selected: number
  onSelect: (index: number) => void
  onSaved: (project: Studio3dProject) => void
}) {
  const api = useApi()
  // What she last saved here, until the list she came from catches up, so a quick second change builds on the first.
  const [saved, setSaved] = useState<Studio3dProject | null>(null)
  const project = saved !== null && saved.id === given.id && saved.updatedAt >= given.updatedAt ? saved : given
  const [adding, setAdding] = useState(false)
  const [ownColor, setOwnColor] = useState(() => nextFreeColor(project))
  const [ownName, setOwnName] = useState('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [addedWhileInGame, setAddedWhileInGame] = useState(false)
  const { triggerShake, shakeClassName } = useErrorShake()
  // Whether it is in her game comes from the list, which checks History; a color save answers from Sims Helper's own
  // copy, which still says so after she has used Undo.
  const inGame = given.status === 'installed'
  // Set before the first await, so a second click that lands before the buttons grey out is ignored.
  const busy = useRef(false)
  const full = project.swatches.length >= SWATCHES_AT_MOST

  async function save(specs: Studio3dSwatchSpec[], select: (saved: Studio3dProject) => number): Promise<boolean> {
    if (busy.current) return false
    busy.current = true
    setSaving(true)
    setProblem(null)
    try {
      const preview = await api.invoke('studio3d:create-preview', {
        mode: project.mode,
        archetype: project.archetype,
        projectId: project.id,
        swatches: specs
      })
      if (preview.eligibility.kind !== 'ok' || preview.id === '') {
        setProblem(NOT_SAVED)
        return false
      }
      const answer = await api.invoke('studio3d:create', { previewId: preview.id })
      if (answer.status !== 'ready') {
        setProblem(NOT_SAVED)
        return false
      }
      setSaved(answer.project)
      onSaved(answer.project)
      onSelect(select(answer.project))
      return true
    } catch {
      setProblem(NOT_SAVED)
      return false
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  async function add(spec: Studio3dSwatchSpec) {
    if (hasColor(project, spec.colorHex)) {
      setProblem(ALREADY)
      triggerShake()
      return
    }
    const lower = spec.colorHex.toLowerCase()
    const done = await save([...extraSpecs(project.swatches), spec], (saved) => saved.swatches.find((s) => s.colorHex === lower)?.index ?? 0)
    if (done) {
      setAdding(false)
      setOwnName('')
      if (inGame) setAddedWhileInGame(true)
    }
  }

  async function remove(index: number) {
    const keep = project.swatches.filter((s) => s.index !== index)
    const shown = project.swatches.find((s) => s.index === selected)?.colorHex
    await save(extraSpecs(keep), (saved) => (index === selected ? 0 : (saved.swatches.find((s) => s.colorHex === shown)?.index ?? 0)))
  }

  function openAdding() {
    setOwnColor(nextFreeColor(project))
    setProblem(null)
    setAdding(true)
  }

  return (
    <section aria-label={`Colors of ${project.title}`} className="space-y-3" data-testid="studio3d-swatches">
      <div>
        <h3 className="text-base font-semibold">Colors</h3>
        <p className="text-sm text-muted-foreground">
          Pick a color to see it in 3D. In Buy mode, each color shows up as its own little swatch.
        </p>
      </div>

      <div role="radiogroup" aria-label="Choose a color to look at" className="flex flex-wrap gap-2">
        {project.swatches.map((swatch) => {
          const on = swatch.index === selected
          return (
            <div
              key={swatch.colorHex}
              className={cn(
                'flex items-center overflow-hidden rounded-full border bg-card',
                on ? 'border-primary ring-2 ring-primary/40' : 'border-border'
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={on}
                disabled={saving}
                onClick={() => onSelect(swatch.index)}
                className="flex items-center gap-2 py-1 pr-3 pl-1 text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60"
              >
                <span
                  aria-hidden="true"
                  className="flex size-6 items-center justify-center rounded-full border border-black/10 dark:border-white/20"
                  style={{ backgroundColor: swatch.colorHex }}
                >
                  {on && <Check className="motion-check-pop size-3.5 text-white mix-blend-difference" />}
                </span>
                {swatch.name}
              </button>
              {swatch.index !== 0 && (
                <button
                  type="button"
                  aria-label={`Take away ${swatch.name}`}
                  disabled={saving}
                  onClick={() => void remove(swatch.index)}
                  className="flex items-center self-stretch border-l border-border px-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )
        })}
      </div>

      {!adding && !full && (
        <Button variant="outline" onClick={openAdding} disabled={saving}>
          <Plus className="size-4" aria-hidden="true" /> Add a color
        </Button>
      )}
      {full && <p className="text-sm text-muted-foreground">That’s {SWATCHES_AT_MOST} colors, the most one creation can have.</p>}

      {adding && !full && (
        <div className="motion-expand-enter space-y-3 rounded-xl border border-border bg-muted/40 p-3">
          <p className="text-sm font-medium">Cozy colors</p>
          <div className="flex flex-wrap gap-2">
            {COZY_PALETTE.map((color) => {
              const taken = hasColor(project, color.colorHex)
              return (
                <button
                  key={color.colorHex}
                  type="button"
                  disabled={saving || taken}
                  onClick={() => void add(color)}
                  aria-label={taken ? `${color.name} (you have it)` : `Add ${color.name}`}
                  className="flex items-center gap-2 rounded-full border border-border bg-card py-1 pr-3 pl-1 text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                >
                  <span aria-hidden="true" className="size-6 rounded-full border border-black/10 dark:border-white/20" style={{ backgroundColor: color.colorHex }} />
                  {color.name}
                </button>
              )
            })}
          </div>

          <p className="text-sm font-medium">Or your own color</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="color"
              aria-label="Pick your own color"
              value={ownColor}
              disabled={saving}
              onChange={(e) => {
                setOwnColor(e.target.value.toLowerCase())
                setProblem(null)
              }}
              className="h-10 w-14 cursor-pointer rounded-lg border border-border bg-card p-1"
            />
            <Input
              aria-label="Name for your color"
              placeholder="Name it (optional)"
              value={ownName}
              maxLength={SWATCH_NAME_AT_MOST}
              disabled={saving}
              onChange={(e) => setOwnName(e.target.value)}
              className="w-52"
            />
            <Button onClick={() => void add({ name: ownName.trim(), colorHex: ownColor })} disabled={saving}>
              Add this color
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setAdding(false)
                setProblem(null)
              }}
              disabled={saving}
            >
              Done
            </Button>
          </div>
        </div>
      )}

      {saving && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> Saving your colors…
        </p>
      )}
      {problem !== null && (
        <p className={cn('text-sm text-destructive', shakeClassName)} role="alert">
          {problem}
        </p>
      )}
      {addedWhileInGame && inGame && (
        <p className="text-sm text-muted-foreground" role="note">
          {READD_FOR_NEW_COLOR}
        </p>
      )}
      {!COLORS_IN_GAME_YET && project.swatches.length > 1 && (
        <p className="text-sm text-muted-foreground">
          {project.status === 'installed'
            ? 'Your colors show here right away. Tyler is checking colors in the game first, so for now the copy in your game keeps the original.'
            : 'Your colors show here right away. Tyler is checking colors in the game first, so for now “Add to my game” puts in the original.'}
        </p>
      )}
    </section>
  )
}
