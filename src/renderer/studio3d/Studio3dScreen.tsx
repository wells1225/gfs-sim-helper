import { useCallback, useEffect, useRef, useState } from 'react'
import type { Studio3dProject } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { claimFirstCreationCelebration } from '../lib/preferences.ts'
import { ModularBuilder } from './builder/ModularBuilder.tsx'
import type { ChairDraft } from './builder/chair-draft.ts'
import { Creations } from './creations/Creations.tsx'
import { DescribeMode } from './describe/DescribeMode.tsx'
import { PhotoMode } from './photo/PhotoMode.tsx'
import { PictureMode } from './picture/PictureMode.tsx'
import { AddonSetup } from './setup/AddonSetup.tsx'

const jumpStyle = 'min-h-8 cursor-pointer text-sm font-medium text-primary underline underline-offset-4'

function jumpTo(id: string, block: ScrollLogicalPosition = 'start') {
  const target = document.getElementById(id)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView?.({ block, behavior: 'instant' })
}

/** The 3D Creator: Picture mode and the builder work with no download; the add-on card sets up the other ways to make things. */
export function Studio3dScreen({ initialPrompt }: { initialPrompt?: string }) {
  const api = useApi()
  const [projects, setProjects] = useState<Studio3dProject[] | null | 'failed'>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null)
  const pendingId = useRef<string | null>(null)
  const [missingCreation, setMissingCreation] = useState(false)
  const [showFirstConfetti, setShowFirstConfetti] = useState(false)
  const [lowMemory, setLowMemory] = useState(false)
  const [builderDraft, setBuilderDraft] = useState<ChairDraft | null>(null)
  const asked = useRef(0)

  const refresh = useCallback(async () => {
    const ticket = ++asked.current
    try {
      const list = await api.invoke('studio3d:projects')
      if (ticket !== asked.current) return
      setProjects(list)
      // A successful build can precede its entry in the list. Keep the request across retries.
      const id = pendingId.current
      if (id === null) return
      if (!list.some((project) => project.id === id)) {
        setMissingCreation(true)
        return
      }
      pendingId.current = null
      setMissingCreation(false)
      setOpenId(id)
      setJustCreatedId(id)
      if (claimFirstCreationCelebration()) setShowFirstConfetti(true)
    } catch {
      if (ticket !== asked.current) return
      setProjects('failed')
      setMissingCreation(pendingId.current !== null)
    }
  }, [api])

  const handleCreated = useCallback(
    (projectId: string) => {
      pendingId.current = projectId
      setMissingCreation(false)
      void refresh()
    },
    [refresh]
  )

  useEffect(() => {
    void refresh()
    return () => {
      asked.current++
    }
  }, [refresh])

  useEffect(() => {
    let active = true
    void api
      .invoke('studio3d:pc-status')
      .then((status) => {
        if (active) setLowMemory(status?.lastCheck?.tier === 'tight-local')
      })
      .catch(() => {
        // Leave standard UI note if PC status could not be read.
      })
    return () => {
      active = false
    }
  }, [api])

  return (
    <section aria-labelledby="studio3d-title" className="space-y-6">
      <header className="space-y-1">
        <h1 id="studio3d-title" className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight">
          Make furniture
        </h1>
        <p className="text-muted-foreground">Make your own decor for The Sims 4. You choose when anything goes into your game.</p>
        <div role="group" aria-label="Jump to" className="flex flex-wrap gap-x-5 gap-y-1">
          <button type="button" className={jumpStyle} onClick={() => jumpTo('studio3d-build')}>
            Build your own
          </button>
          <button type="button" className={jumpStyle} onClick={() => jumpTo('studio3d-creations')}>
            Your creations
          </button>
          <button
            type="button"
            className={jumpStyle}
            aria-label="Make a picture from words on this PC"
            onClick={() => jumpTo('local-picture-prompt', 'center')}
          >
            Picture from words on this PC
          </button>
        </div>
      </header>
      <PictureMode onCreated={(project) => handleCreated(project.id)} />
      <section id="studio3d-build" aria-label="Build your own" tabIndex={-1} className="scroll-mt-4 rounded-2xl">
        <ModularBuilder draft={builderDraft} onCreated={(project) => handleCreated(project.id)} />
      </section>
      <DescribeMode initialPrompt={initialPrompt} onCreated={(projectId) => handleCreated(projectId)} />
      <Creations
        projects={projects}
        openId={openId}
        justCreatedId={justCreatedId}
        missingCreation={missingCreation}
        showFirstConfetti={showFirstConfetti}
        onConfettiDone={() => setShowFirstConfetti(false)}
        onOpen={(id) => {
          setOpenId(id)
          if (id !== justCreatedId) setJustCreatedId(null)
        }}
        onChanged={() => void refresh()}
      />
      <section aria-labelledby="studio3d-more" className="space-y-3">
        <h2 id="studio3d-more" className="text-xl font-semibold">
          More ways to make things
        </h2>
        <p className="text-sm text-muted-foreground">Local pictures and Photo to 3D each need a one-time download. You choose which tools to install.</p>
        <PhotoMode
          lowMemory={lowMemory}
          onBuildUsableChair={setBuilderDraft}
          onCreated={(project) => handleCreated(project.id)}
        />
        <AddonSetup />
      </section>
    </section>
  )
}
