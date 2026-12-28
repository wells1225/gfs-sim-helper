import { ArrowUpDown, ChevronDown, Columns2, Eye, EyeOff, Heart, LoaderCircle, PackagePlus, Trash2 } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import {
  CountPop,
  FirstCreationConfetti,
  Skeleton,
  SuccessCheck,
  TiltPreview
} from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Checkbox } from '../../components/ui/checkbox.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '../../components/ui/dropdown-menu.tsx'
import { useFavoriteCreations } from '../../lib/preferences.ts'
import { cn } from '../../lib/utils.ts'
import { InstallFolderPrompt, needsGameFolder } from '../../screens/InstallFolderPrompt.tsx'
import { SwatchPicker } from '../swatches/SwatchPicker.tsx'
import { Viewer } from '../viewer/Viewer.tsx'
import { deleteOutcomeCopy, installOutcomeCopy, kindName, statusLabel, type OutcomeCopy } from '../words.ts'
import { deleteSessionSourcePreview, useSessionSourcePreview } from './source-preview-store.ts'

type CreationsSort = 'newest' | 'name' | 'favorites'

const SORT_LABELS: Record<CreationsSort, string> = {
  newest: 'Newest first',
  name: 'Name (A to Z)',
  favorites: 'Favorites first'
}

function CreationCard({
  project,
  open,
  justCreated,
  titleRef,
  favorite,
  onToggleFavorite,
  onRemovedFavorite,
  onToggle,
  onChanged,
  screenBusy,
  claimAction,
  releaseAction
}: {
  project: Studio3dProject
  open: boolean
  justCreated: boolean
  titleRef?: Ref<HTMLHeadingElement>
  favorite: boolean
  onToggleFavorite: () => boolean
  onRemovedFavorite: () => void
  onToggle: () => void
  onChanged: () => void
  screenBusy: boolean
  claimAction: () => boolean
  releaseAction: () => void
}) {
  const api = useApi()
  const sourcePreview = useSessionSourcePreview(project.id)
  const [mesh, setMesh] = useState<Studio3dPreviewMesh | null | 'loading' | 'missing'>(null)
  const [working, setWorking] = useState<'install' | 'delete' | null>(null)
  const [outcome, setOutcome] = useState<OutcomeCopy | 'choose-folder' | null>(null)
  const keyboardAdd = useRef<HTMLButtonElement | null>(null)
  const result = useRef<HTMLDivElement>(null)
  const resultTitleId = useId()
  const resultDetailId = useId()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [picked, setSwatchIndex] = useState(0)
  const [comparing, setComparing] = useState(false)
  const [heartPop, setHeartPop] = useState(false)
  const mounted = useRef(true)
  // Back to her original when the color in view is gone (taken away, or a remake that keeps only the original).
  const swatchIndex = picked < project.swatches.length ? picked : 0
  const installed = project.status === 'installed'
  // A Describe creation shows as building while it is checked; main refuses it then, so the button waits too.
  const canInstall = !installed && project.status !== 'building' && project.lastError === null
  const disabled = working !== null || screenBusy
  const statusId = useId()
  const hintId = useId()
  const showHint = justCreated && project.status === 'ready' && canInstall

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!open) {
      setMesh(null) // her picture's pixels are not kept once the 3D view is hidden
      setComparing(false)
      return
    }
    let live = true
    setMesh('loading')
    api
      .invoke('studio3d:preview-mesh', { projectId: project.id, swatchIndex })
      .then((answer) => live && setMesh(answer ?? 'missing'))
      .catch(() => live && setMesh('missing'))
    return () => {
      live = false
    }
  }, [api, open, project.id, project.updatedAt, swatchIndex])

  useEffect(() => {
    if (!sourcePreview && comparing) {
      setComparing(false)
    }
  }, [sourcePreview, comparing])

  useEffect(() => {
    if (!heartPop) return
    const timer = window.setTimeout(() => setHeartPop(false), 320)
    return () => window.clearTimeout(timer)
  }, [heartPop])

  useLayoutEffect(() => {
    const source = keyboardAdd.current
    if (!source || !outcome) return
    keyboardAdd.current = null
    // Disabling or removing Add can leave focus on the page. Respect a move to another control.
    if (document.activeElement !== source && document.activeElement !== document.body) return
    result.current?.focus({ preventScroll: true })
    result.current?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' })
  }, [outcome])

  async function install(source: HTMLButtonElement | null) {
    if (!claimAction()) return
    keyboardAdd.current = source === document.activeElement ? source : null
    setWorking('install')
    setOutcome(null)
    try {
      const answer = await api.invoke('studio3d:install', { projectId: project.id })
      if (answer.status === 'refused' && needsGameFolder(answer.refusal)) {
        if (mounted.current) setOutcome('choose-folder')
        return
      }
      if (mounted.current) setOutcome(installOutcomeCopy(answer, project))
      onChanged()
    } catch {
      if (mounted.current) {
        setOutcome({ title: 'That didn’t go through', detail: 'Your game is just as it was. Try again in a moment.', tone: 'warn' })
      }
    } finally {
      releaseAction()
      if (mounted.current) setWorking(null)
    }
  }

  async function remove() {
    if (!claimAction()) return
    setWorking('delete')
    setOutcome(null)
    try {
      const copy = deleteOutcomeCopy(await api.invoke('studio3d:delete-project', { projectId: project.id }))
      if (mounted.current && copy !== null) setOutcome(copy)
      onRemovedFavorite()
      deleteSessionSourcePreview(project.id)
      onChanged()
    } catch {
      if (mounted.current) {
        setOutcome({ title: 'That didn’t go through', detail: 'Your creation is still here. Try again in a moment.', tone: 'warn' })
      }
    } finally {
      releaseAction()
      if (mounted.current) {
        setWorking(null)
        setConfirmDelete(false)
      }
    }
  }

  const handleFavoriteClick = () => {
    const next = onToggleFavorite()
    if (next) setHeartPop(true)
  }

  const showComparisonToggle = open && mesh !== null && typeof mesh === 'object' && sourcePreview !== null

  return (
    <div
      className={cn('motion-creation-card-wrap', justCreated && 'motion-ai-reveal')}
      data-open={open ? 'true' : 'false'}
      data-testid={`creation-card-${project.id}`}
    >
      <Card className="motion-creation-card">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              {!open && sourcePreview !== null && (
                <TiltPreview className="shrink-0">
                  <img
                    src={sourcePreview.thumbnail}
                    alt={`${sourcePreview.kind === 'photo' ? 'Original photo' : 'Original picture'} for ${project.title}`}
                    className="motion-image-reveal size-14 rounded-lg border border-border bg-muted/40 object-cover"
                    style={sourcePreview.filter ? { filter: sourcePreview.filter } : undefined}
                  />
                </TiltPreview>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <CardTitle
                  ref={titleRef}
                  tabIndex={justCreated ? -1 : undefined}
                  aria-describedby={showHint ? `${statusId} ${hintId}` : statusId}
                  className="w-fit max-w-full scroll-mt-10 truncate rounded-sm"
                >
                  {project.title}
                </CardTitle>
                <CardDescription>{kindName(project.archetype)}</CardDescription>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-pressed={favorite}
                aria-label={favorite ? `Remove ${project.title} from favorites` : `Save ${project.title} to favorites`}
                onClick={handleFavoriteClick}
                className={cn(
                  'inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-transparent transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  favorite ? 'text-rose-500 dark:text-rose-400' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Heart
                  className={cn('size-4 transition-transform', favorite && 'fill-current', heartPop && 'motion-heart-pop')}
                  strokeWidth={1.85}
                  aria-hidden="true"
                />
              </button>
              <Badge id={statusId} variant={installed ? 'ok' : 'outline'}>{statusLabel(project)}</Badge>
            </div>
          </div>
          {showHint && (
            <p id={hintId} className="text-sm text-muted-foreground">
              Look it over, then choose <strong>Add to my game</strong> when you’re ready.
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {project.lastError !== null && !installed && <p className="text-sm text-muted-foreground">{project.lastError}</p>}
          {installed && <p className="text-sm text-muted-foreground">Find it in Buy mode by its name. To take it out, use Undo in History.</p>}

          {open && (
            <div className="motion-expand-enter space-y-3">
              {mesh === 'loading' && (
                <div className="motion-ai-shimmer flex h-44 items-center justify-center rounded-lg border border-border bg-muted/40 p-4">
                  <p className="text-sm text-muted-foreground">Getting the 3D view ready…</p>
                </div>
              )}
              {mesh === 'missing' && (
                <p className="text-sm text-muted-foreground">Sims Helper couldn’t show this one in 3D right now.</p>
              )}

              {showComparisonToggle && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div role="group" aria-label="Preview view" className="inline-flex items-center gap-1 rounded-lg bg-muted/60 p-1">
                    <Button
                      size="sm"
                      variant={!comparing ? 'secondary' : 'ghost'}
                      aria-pressed={!comparing}
                      onClick={() => setComparing(false)}
                    >
                      3D view
                    </Button>
                    <Button
                      size="sm"
                      variant={comparing ? 'secondary' : 'ghost'}
                      aria-pressed={comparing}
                      onClick={() => setComparing(true)}
                    >
                      <Columns2 className="size-3.5" aria-hidden="true" />
                      Before &amp; after
                    </Button>
                  </div>
                </div>
              )}

              {mesh !== null && typeof mesh === 'object' && (
                <div
                  data-testid="creation-preview-stage"
                  className={cn('grid gap-3', comparing && sourcePreview ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}
                >
                  {comparing && sourcePreview && (
                    <div
                      data-testid="creation-before-panel"
                      className="motion-expand-enter flex flex-col gap-2"
                    >
                      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        {sourcePreview.kind === 'photo' ? 'Before: Original photo' : 'Before: Original picture'}
                      </span>
                      <div className="flex h-72 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40 p-2">
                        <TiltPreview className="flex size-full items-center justify-center">
                          <img
                            src={sourcePreview.thumbnail}
                            alt={`${sourcePreview.kind === 'photo' ? 'Original photo' : 'Original picture'} for ${project.title}`}
                            className="motion-image-reveal size-full rounded-md object-contain"
                            style={sourcePreview.filter ? { filter: sourcePreview.filter } : undefined}
                          />
                        </TiltPreview>
                      </div>
                    </div>
                  )}
                  <div className={cn('flex min-w-0 flex-col gap-2', justCreated && 'motion-ai-reveal')}>
                    {comparing && sourcePreview && (
                      <span
                        data-testid="creation-after-label"
                        className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                      >
                        After: 3D view
                      </span>
                    )}
                    <Viewer mesh={mesh} label={project.title} />
                  </div>
                </div>
              )}

              {project.mode !== 'describe' && (
                <SwatchPicker project={project} selected={swatchIndex} onSelect={setSwatchIndex} onSaved={onChanged} />
              )}
            </div>
          )}

          {outcome === 'choose-folder' ? (
            <InstallFolderPrompt ref={result} action="Add to my game" onSaved={onChanged} />
          ) : outcome !== null && (
            <Alert
              ref={result}
              tabIndex={-1}
              aria-labelledby={resultTitleId}
              aria-describedby={resultDetailId}
              variant={outcome.tone}
              className="motion-expand-enter scroll-my-3"
            >
              <div className="flex items-start gap-2.5">
                {outcome.tone === 'ok' && <SuccessCheck className="mt-0.5 size-4 shrink-0" />}
                <div className="flex flex-1 flex-col gap-0.5">
                  <AlertTitle id={resultTitleId}>{outcome.title}</AlertTitle>
                  <AlertDescription id={resultDetailId}>{outcome.detail}</AlertDescription>
                </div>
              </div>
            </Alert>
          )}

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onToggle} aria-expanded={open}>
              <span key={open ? 'open' : 'closed'} className="motion-icon-swap">
                {open ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
              </span>
              {open ? 'Hide 3D view' : 'See it in 3D'}
            </Button>
            {canInstall && (
              <Button onClick={(event) => void install(event.detail === 0 ? event.currentTarget : null)} disabled={disabled}>
                {working === 'install' ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <PackagePlus className="size-4" aria-hidden="true" />
                )}
                {working === 'install' ? 'Adding to my game…' : 'Add to my game'}
              </Button>
            )}
            {!installed && !confirmDelete && (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={disabled}>
                <Trash2 className="size-4" aria-hidden="true" /> Delete
              </Button>
            )}
            {!installed && confirmDelete && (
              <>
                <Button variant="destructive" onClick={() => void remove()} disabled={disabled}>
                  Yes, delete {project.title}
                </Button>
                <Button variant="ghost" onClick={() => setConfirmDelete(false)} disabled={disabled}>
                  Keep it
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

function RefreshCreations({ busy, failed, onRefresh }: { busy: boolean; failed: boolean; onRefresh: () => void }) {
  const noteId = useId()
  const [tried, setTried] = useState(false)
  let note = tried ? 'Your new creation still isn’t on the list.' : 'Your new creation isn’t on the list yet.'
  if (failed) note = tried ? 'Still couldn’t load your creations. Try again in a moment.' : 'Couldn’t load your creations right now.'
  if (busy) note = 'Refreshing your creations…'
  return (
    <div className="space-y-2">
      <p id={noteId} role="status" className="text-sm text-muted-foreground">{note}</p>
      <Button
        id="studio3d-retry"
        aria-describedby={noteId}
        aria-busy={busy}
        variant="outline"
        size="sm"
        onClick={() => {
          setTried(true)
          onRefresh()
        }}
      >
        Refresh creations
      </Button>
    </div>
  )
}

/** Her creations, newest first. The newest one opens in 3D right after she makes it. */
export function Creations({
  projects,
  openId,
  justCreatedId = null,
  missingCreation = false,
  refreshing = false,
  showFirstConfetti = false,
  onConfettiDone = () => {},
  onOpen,
  onChanged
}: {
  projects: Studio3dProject[] | null | 'failed'
  openId: string | null
  justCreatedId?: string | null
  missingCreation?: boolean
  refreshing?: boolean
  showFirstConfetti?: boolean
  onConfettiDone?: () => void
  onOpen: (id: string | null) => void
  onChanged: () => void
}) {
  const { favorites, isFavorite, toggleFavorite, removeFavorite } = useFavoriteCreations()
  const [sort, setSort] = useState<CreationsSort>('newest')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const favCheckboxId = useId()
  const newTitle = useRef<HTMLHeadingElement>(null)
  const revealedId = useRef<string | null>(null)

  // Only the first reveal may clear a filter. Re-sorting or showing all again must not steal focus.
  useLayoutEffect(() => {
    if (!justCreatedId || revealedId.current === justCreatedId) return
    if (!newTitle.current) {
      if (favoritesOnly) setFavoritesOnly(false)
      return
    }
    revealedId.current = justCreatedId
    newTitle.current.focus({ preventScroll: true })
    newTitle.current.scrollIntoView?.({ block: 'start', behavior: 'instant' })
  }, [justCreatedId, favoritesOnly])

  // One synchronous busy guard across every creation card so install/delete actions never overlap.
  const screenBusyRef = useRef(false)
  const [screenBusy, setScreenBusy] = useState(false)

  const claimAction = () => {
    if (screenBusyRef.current) return false
    screenBusyRef.current = true
    setScreenBusy(true)
    return true
  }

  const releaseAction = () => {
    screenBusyRef.current = false
    setScreenBusy(false)
  }

  const visibleProjects = useMemo(() => {
    if (!Array.isArray(projects)) return []
    const base = favoritesOnly ? projects.filter((p) => favorites.has(p.id)) : [...projects]
    if (sort === 'name') {
      base.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
    } else if (sort === 'favorites') {
      base.sort((a, b) => {
        const fa = favorites.has(a.id) ? 0 : 1
        const fb = favorites.has(b.id) ? 0 : 1
        if (fa !== fb) return fa - fb
        return b.createdAt.localeCompare(a.createdAt)
      })
    }
    return base
  }, [projects, favoritesOnly, sort, favorites])

  const favoriteCount = useMemo(() => {
    if (!Array.isArray(projects)) return 0
    return projects.filter((p) => favorites.has(p.id)).length
  }, [projects, favorites])

  return (
    <section aria-labelledby="studio3d-creations" className="space-y-3">
      <FirstCreationConfetti active={showFirstConfetti} onDone={onConfettiDone} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 id="studio3d-creations" tabIndex={-1} className="scroll-mt-4 text-xl font-semibold">
            Your creations
          </h2>
          {Array.isArray(projects) && projects.length > 0 && (
            <CountPop value={visibleProjects.length}>
              <Badge variant="secondary" className="tabular-nums">
                {visibleProjects.length}
              </Badge>
            </CountPop>
          )}
        </div>

        {Array.isArray(projects) && projects.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor={favCheckboxId} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
              <Checkbox
                id={favCheckboxId}
                checked={favoritesOnly}
                onCheckedChange={(checked) => setFavoritesOnly(checked === true)}
              />
              <span>
                Favorites only{favoriteCount > 0 ? ` (${favoriteCount})` : ''}
              </span>
            </label>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" aria-label={`Sort creations: ${SORT_LABELS[sort]}`}>
                  <ArrowUpDown className="size-3.5" aria-hidden="true" />
                  {SORT_LABELS[sort]}
                  <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup value={sort} onValueChange={(next) => setSort(next as CreationsSort)}>
                  {(Object.keys(SORT_LABELS) as CreationsSort[]).map((option) => (
                    <DropdownMenuRadioItem key={option} value={option}>
                      {SORT_LABELS[option]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {projects === null && (
        <div className="space-y-3" aria-busy="true">
          <p className="text-sm text-muted-foreground">Loading…</p>
          <Card className="gap-3">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-24" />
            <div className="flex gap-2 pt-1">
              <Skeleton className="h-9 w-28" />
              <Skeleton className="h-9 w-32" />
            </div>
          </Card>
        </div>
      )}
      {(missingCreation || projects === 'failed') && (
        <RefreshCreations busy={refreshing} failed={projects === 'failed'} onRefresh={onChanged} />
      )}
      {!missingCreation && Array.isArray(projects) && projects.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing here yet. Things you make show up here.</p>
      )}
      {Array.isArray(projects) && projects.length > 0 && visibleProjects.length === 0 && favoritesOnly && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              No favorites yet. Click the heart on any creation to save it here.
            </p>
            <Button variant="outline" size="sm" onClick={() => setFavoritesOnly(false)}>
              Show all creations
            </Button>
          </div>
        </Card>
      )}
      {Array.isArray(projects) &&
        visibleProjects.map((project) => (
          <CreationCard
            key={project.id}
            project={project}
            open={openId === project.id}
            justCreated={justCreatedId === project.id}
            titleRef={justCreatedId === project.id ? newTitle : undefined}
            favorite={isFavorite(project.id)}
            onToggleFavorite={() => toggleFavorite(project.id)}
            onRemovedFavorite={() => removeFavorite(project.id)}
            onToggle={() => onOpen(openId === project.id ? null : project.id)}
            onChanged={onChanged}
            screenBusy={screenBusy}
            claimAction={claimAction}
            releaseAction={releaseAction}
          />
        ))}
    </section>
  )
}
