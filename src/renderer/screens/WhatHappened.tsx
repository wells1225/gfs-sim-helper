import {
  ArrowDown,
  ArrowUpRight,
  ChevronRight,
  CircleX,
  FolderOpen,
  FolderSearch,
  HelpCircle,
  Home,
  LayoutGrid,
  MapPinOff,
  MonitorOff,
  PauseCircle,
  RefreshCw,
  type LucideIcon
} from 'lucide-react'
import { useRef } from 'react'
import { CC_INSPECTOR_READY, STUDIO3D_READY, THEMEPACK_READY, type Symptom } from '../../shared/model.ts'
import { BotanicalSprig, KeepsakeSprite, ReadingNookVignette } from '../components/CottageMotifs.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { FIXES_READY } from '../fixes/feature.ts'
import { MAKER_READY } from '../maker/feature.ts'
import { SAVE_COPIES_READY } from '../savecopies/feature.ts'
import { Button } from '../components/ui/button.tsx'
import { useNav } from '../nav.tsx'
import { PlaySetsHomeCard } from '../playsets/index.tsx'
import { useSession } from '../session.tsx'

interface SymptomOption {
  id: Symptom
  title: string
  description: string
  icon: LucideIcon
}

const SYMPTOM_OPTIONS: readonly SymptomOption[] = [
  {
    id: 'closes',
    title: 'The game closes by itself',
    description: 'It crashes straight back to the desktop while you are playing.',
    icon: CircleX
  },
  {
    id: 'freezes',
    title: 'It freezes or gets stuck',
    description: 'The screen stops moving or stays stuck on a loading screen.',
    icon: PauseCircle
  },
  {
    id: 'wont-load',
    title: "It won't open or load at all",
    description: 'The game never reaches the main menu, or breaks right after patch day.',
    icon: MonitorOff
  },
  {
    id: 'broken-ui',
    title: 'My menus or buttons look broken',
    description: 'Live Mode, CAS, Build/Buy, or the main menu looks blank, missing, or scrambled.',
    icon: LayoutGrid
  },
  {
    id: 'mods-not-showing',
    title: "My mods aren't showing up",
    description: 'Script mods or CC are missing in-game after an update or new download.',
    icon: FolderSearch
  },
  {
    id: 'world-select-loop',
    title: 'Clicking a household kicks me back to the map',
    description: 'Trying to load a family bounces back to Manage Worlds.',
    icon: MapPinOff
  },
  {
    id: 'one-save-or-lot',
    title: 'One save or lot is broken',
    description: 'A specific household, lot, CAS, or Build/Buy triggers the crash.',
    icon: Home
  },
  {
    id: 'not-sure',
    title: "I'm not sure, just check everything",
    description: 'Look through my mods folder, script mods, package files, and crash logs.',
    icon: HelpCircle
  }
]

export function WhatHappened() {
  const { go } = useNav()
  const problems = useRef<HTMLHeadingElement>(null)
  const { scan, setSymptom, setScan } = useSession()
  const priority = scan?.findings.find(f => f.severity === 'stop') ?? scan?.findings.find(f => f.severity === 'warn')

  function handleChoose(symptom: Symptom) {
    setSymptom(symptom)
    setScan(null)
    go({ screen: 'check-up' })
  }

  return (
    <main className="flex min-w-0 flex-col gap-5">
      <section
        aria-label="Your next step"
        className="grid items-center gap-3 rounded-2xl border bg-card p-4 shadow-paper md:grid-cols-[1.25fr_0.95fr] md:p-5 md:pl-7"
      >
        <div className="flex min-w-0 flex-col items-start gap-2.5">
          {scan && <Badge variant="blush">Latest check-up</Badge>}
          <h1 className="font-display text-3xl font-bold leading-tight tracking-tight sm:text-4xl">
            {scan ? 'Your last check-up' : 'Welcome, Lila'}
          </h1>
          <p className="text-[0.9375rem] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {scan ? priority?.title ?? 'No urgent findings in this check-up. Some issues can go undetected.'
              : 'Start with a check-up. After a good session, remember your working setup so you can compare it later.'}
          </p>
          <div className="grid w-full grid-cols-2 gap-2 pt-0.5">
            <Button onClick={() => scan ? go({ screen: 'check-up' }) : handleChoose('not-sure')}>
              {scan ? 'Review results' : 'Check my game'}
            </Button>
            <Button
              variant="ghost"
              className="text-primary"
              onClick={() => {
                problems.current?.focus({ preventScroll: true })
                problems.current?.scrollIntoView?.({ block: 'start' })
              }}
            >
              Pick a problem
              <ArrowDown aria-hidden="true" />
            </Button>
            {SAVE_COPIES_READY && (
              <Button variant="outline" onClick={() => go({ screen: 'save-copies' })}>Protect my saves</Button>
            )}
            {FIXES_READY && (
              <Button variant="outline" onClick={() => go({ screen: 'mods' })}>Manage my mods</Button>
            )}
          </div>
        </div>
        <ReadingNookVignette />
      </section>

      {(STUDIO3D_READY || THEMEPACK_READY || CC_INSPECTOR_READY || MAKER_READY) && (
        <section aria-label="Cozy ideas for today" className="grid gap-2.5">
          <h2 className="font-display text-2xl font-semibold">Cozy ideas for today</h2>
          <div className="grid gap-2.5 md:grid-cols-3">
            {STUDIO3D_READY && (
              <button
                type="button"
                className="story-bookmark border-blush-border bg-blush-soft text-blush-foreground"
                onClick={() => go({ screen: 'studio3d' })}
              >
                <KeepsakeSprite kind="portrait" />
                <span className="story-bookmark-body">
                  <strong>Frame a family screenshot</strong>
                  <span className="story-bookmark-desc">
                    Turn your own photo into framed wall art or a rug.
                  </span>
                  <span className="story-bookmark-cta">
                    Make furniture
                    <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                  </span>
                </span>
              </button>
            )}
            {THEMEPACK_READY && (
              <button
                type="button"
                className="story-bookmark border-primary/25 bg-accent text-accent-foreground"
                onClick={() => go({ screen: 'theme-packs' })}
              >
                <KeepsakeSprite kind="chair" />
                <span className="story-bookmark-body">
                  <strong>Plan a room theme pack</strong>
                  <span className="story-bookmark-desc">
                    Build a small set of matching decor and gameplay.
                  </span>
                  <span className="story-bookmark-cta">
                    Theme Packs
                    <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                  </span>
                </span>
              </button>
            )}
            {(CC_INSPECTOR_READY || MAKER_READY) && (
              <button
                type="button"
                className="story-bookmark border-honey-border bg-honey-soft text-foreground"
                onClick={() => go(CC_INSPECTOR_READY ? { screen: 'cc-inspector' } : { screen: 'mod-maker' })}
              >
                <KeepsakeSprite kind="dress" />
                <span className="story-bookmark-body">
                  <strong>{CC_INSPECTOR_READY ? 'Browse custom content' : 'Make a family mod'}</strong>
                  <span className="story-bookmark-desc">
                    {CC_INSPECTOR_READY
                      ? 'Sort outfits, decor, and library items in one view.'
                      : 'Describe a custom gameplay mod in plain words.'}
                  </span>
                  <span className="story-bookmark-cta">
                    {CC_INSPECTOR_READY ? 'Custom content' : 'Make a mod'}
                    <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                  </span>
                </span>
              </button>
            )}
          </div>
        </section>
      )}

      <div className="flex items-center gap-3" aria-hidden="true">
        <span className="h-px flex-1 bg-border" />
        <BotanicalSprig />
        <span className="h-px flex-1 bg-border" />
      </div>
      <div className="flex flex-col gap-1">
        <h2 ref={problems} tabIndex={-1} className="scroll-mt-4 font-display text-3xl font-bold tracking-tight text-foreground">
          What happened?
        </h2>
        <p className="text-muted-foreground">
          Pick the closest match and we&apos;ll run a calm, read-only check-up on your mods folder.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {SYMPTOM_OPTIONS.map((option) => {
          const Icon = option.icon
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => handleChoose(option.id)}
              className="group flex w-full cursor-pointer items-center gap-3.5 rounded-xl border border-border bg-card p-4 text-left text-card-foreground shadow-paper transition-colors hover:border-primary/50 hover:bg-accent/50 focus-visible:outline-ring"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground group-hover:bg-primary group-hover:text-primary-foreground">
                <Icon className="size-5" strokeWidth={1.75} />
              </span>

              <span className="flex flex-1 flex-col gap-0.5">
                <span className="text-base font-semibold text-foreground">{option.title}</span>
                <span className="text-sm text-muted-foreground">{option.description}</span>
              </span>

              <ChevronRight
                className="size-5 shrink-0 text-muted-foreground group-hover:text-foreground"
                strokeWidth={1.75}
              />
            </button>
          )
        })}
      </div>

      <button
        type="button"
        onClick={() => go({ screen: 'patch-day' })}
        className="group flex w-full cursor-pointer items-center gap-3.5 rounded-xl border border-honey-border bg-honey-soft p-4 text-left hover:border-honey focus-visible:outline-ring"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-foreground">
          <RefreshCw className="size-5" strokeWidth={1.75} />
        </span>
        <span className="flex flex-1 flex-col gap-0.5">
          <span className="text-[0.9375rem] font-medium text-foreground">The Sims 4 just updated</span>
          <span className="text-sm text-muted-foreground">
            Set aside script mods safely before opening your save. Your custom content and saves stay untouched.
          </span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      </button>

      <PlaySetsHomeCard />

      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => go({ screen: 'pick-folder' })}>
          <FolderOpen className="size-4" strokeWidth={1.75} />
          Switch Sims 4 folder
        </Button>
      </div>
    </main>
  )
}
