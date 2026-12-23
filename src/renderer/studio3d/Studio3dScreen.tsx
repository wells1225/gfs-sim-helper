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

/** The 3D Creator: Picture mode and the builder work with no download; the add-on card sets up the other ways to make things. */
export function Studio3dScreen({ initialPrompt }: { initialPrompt?: string }) {
  const api = useApi()
  const [projects, setProjects] = useState<Studio3dProject[] | null | 'failed'>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null)
  const [showFirstConfetti, setShowFirstConfetti] = useState(false)
  const [lowMemory, setLowMemory] = useState(false)
  const [builderDraft, setBuilderDraft] = useState<ChairDraft | null>(null)
  const asked = useRef(0)

  const refresh = useCallback(async () => {
    const ticket = ++asked.current
    try {
      const list = await api.invoke('studio3d:projects')
      if (ticket === asked.current) setProjects(list)
    } catch {
      if (ticket === asked.current) setProjects('failed')
    }
  }, [api])

  const handleCreated = useCallback(
    (projectId: string) => {
      setOpenId(projectId)
      setJustCreatedId(projectId)
      if (claimFirstCreationCelebration()) {
        setShowFirstConfetti(true)
      }
      void refresh()
    },
    [refresh]
  )

  useEffect(() => {
    void refresh()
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
        <button
          type="button"
          className="text-sm font-medium text-primary underline underline-offset-4"
          onClick={() => document.getElementById('local-picture-prompt')?.focus()}
        >
          Make a picture from words on this PC
        </button>
      </header>
      <PictureMode onCreated={(project) => handleCreated(project.id)} />
      <ModularBuilder draft={builderDraft} onCreated={(project) => handleCreated(project.id)} />
      <DescribeMode initialPrompt={initialPrompt} onCreated={(projectId) => handleCreated(projectId)} />
      <Creations
        projects={projects}
        openId={openId}
        justCreatedId={justCreatedId}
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
