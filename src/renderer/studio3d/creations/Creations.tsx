import { Eye, EyeOff, LoaderCircle, PackagePlus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../../shared/model.ts'
import { useApi } from '../../api.tsx'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { SwatchPicker } from '../swatches/SwatchPicker.tsx'
import { Viewer } from '../viewer/Viewer.tsx'
import { deleteOutcomeCopy, installOutcomeCopy, kindName, statusLabel, type OutcomeCopy } from '../words.ts'

function CreationCard({
  project,
  open,
  onToggle,
  onChanged,
  screenBusy,
  claimAction,
  releaseAction
}: {
  project: Studio3dProject
  open: boolean
  onToggle: () => void
  onChanged: () => void
  screenBusy: boolean
  claimAction: () => boolean
  releaseAction: () => void
}) {
  const api = useApi()
  const [mesh, setMesh] = useState<Studio3dPreviewMesh | null | 'loading' | 'missing'>(null)
  const [working, setWorking] = useState<'install' | 'delete' | null>(null)
  const [outcome, setOutcome] = useState<OutcomeCopy | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [picked, setSwatchIndex] = useState(0)
  const mounted = useRef(true)
  // Back to her original when the color in view is gone (taken away, or a remake that keeps only the original).
  const swatchIndex = picked < project.swatches.length ? picked : 0
  const installed = project.status === 'installed'
  // A Describe creation shows as building while it is checked; main refuses it then, so the button waits too.
  const canInstall = !installed && project.status !== 'building' && project.lastError === null
  const disabled = working !== null || screenBusy

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!open) {
      setMesh(null) // her picture's pixels are not kept once the 3D view is hidden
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

  async function install() {
    if (!claimAction()) return
    setWorking('install')
    setOutcome(null)
    try {
      const answer = await api.invoke('studio3d:install', { projectId: project.id })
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

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{project.title}</CardTitle>
          <Badge variant={installed ? 'ok' : 'outline'}>{statusLabel(project)}</Badge>
        </div>
        <CardDescription>{kindName(project.archetype)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {project.lastError !== null && !installed && <p className="text-sm text-muted-foreground">{project.lastError}</p>}
        {installed && <p className="text-sm text-muted-foreground">Find it in Buy mode by its name. To take it out, use Undo in History.</p>}

        {open && mesh === 'loading' && <p className="text-sm text-muted-foreground">Getting the 3D view ready…</p>}
        {open && mesh === 'missing' && <p className="text-sm text-muted-foreground">Sims Helper couldn’t show this one in 3D right now.</p>}
        {open && mesh !== null && typeof mesh === 'object' && <Viewer mesh={mesh} label={project.title} />}
        {open && project.mode !== 'describe' && <SwatchPicker project={project} selected={swatchIndex} onSelect={setSwatchIndex} onSaved={onChanged} />}

        {outcome !== null && (
          <Alert variant={outcome.tone}>
            <AlertTitle>{outcome.title}</AlertTitle>
            <AlertDescription>{outcome.detail}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onToggle} aria-expanded={open}>
            {open ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
            {open ? 'Hide 3D view' : 'See it in 3D'}
          </Button>
          {canInstall && (
            <Button onClick={() => void install()} disabled={disabled}>
              {working === 'install' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <PackagePlus className="size-4" aria-hidden="true" />}
              Add to my game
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
  )
}

/** Her creations, newest first. The newest one opens in 3D right after she makes it. */
export function Creations({
  projects,
  openId,
  onOpen,
  onChanged
}: {
  projects: Studio3dProject[] | null | 'failed'
  openId: string | null
  onOpen: (id: string | null) => void
  onChanged: () => void
}) {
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

  return (
    <section aria-labelledby="studio3d-creations" className="space-y-3">
      <h2 id="studio3d-creations" className="text-xl font-semibold">
        Your creations
      </h2>
      {projects === null && <p className="text-sm text-muted-foreground">Loading…</p>}
      {projects === 'failed' && <p className="text-sm text-muted-foreground">Couldn’t load your creations right now. Nothing was changed.</p>}
      {Array.isArray(projects) && projects.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing here yet. Things you make show up here.</p>
      )}
      {Array.isArray(projects) &&
        projects.map((project) => (
          <CreationCard
            key={project.id}
            project={project}
            open={openId === project.id}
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
