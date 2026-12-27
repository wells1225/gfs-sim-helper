import { ArrowRight, Compass, Heart, PauseCircle, ShieldCheck, Sparkles } from 'lucide-react'
import { APP_TITLE, DEDICATION } from '../shared/app'
import { BotanicalSprig } from './components/CottageMotifs.tsx'
import { Emblem } from './components/Emblem.tsx'
import { Badge } from './components/ui/badge.tsx'
import { Button } from './components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from './components/ui/card.tsx'
import { Separator } from './components/ui/separator.tsx'
import { Switch } from './components/ui/switch.tsx'
import { setUserReduceMotion, useMotionPreference } from './lib/motion.ts'
import { useOptionalApi } from './fixes/optional-api.ts'
import { useOptionalNav } from './nav.tsx'
import { stepIndexOf, useWizardState, WIZARD_STEPS } from './setup/wizard-state.ts'

export function About() {
  const { reduced, osReduced } = useMotionPreference()
  const api = useOptionalApi()
  const nav = useOptionalNav()
  const wizard = useWizardState()
  const canResume = wizard.status === 'in-progress'
  const resumeStepNumber = stepIndexOf(wizard.step) + 1

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 py-6">
      <Card className="gap-5 p-7 text-center">
        <CardHeader className="items-center gap-3">
          <div className="flex items-center gap-3">
            <BotanicalSprig />
            <Emblem className="size-16" />
            <BotanicalSprig className="-scale-x-100" />
          </div>
          <CardTitle className="font-display text-3xl font-bold tracking-tight">{APP_TITLE}</CardTitle>
          <p className="inline-flex items-center gap-1.5 text-base font-medium text-blush-foreground">
            <Heart className="size-4 fill-blush text-blush" strokeWidth={1.75} />
            {DEDICATION}
          </p>
        </CardHeader>

        <CardContent className="gap-4">
          <p className="text-[0.9375rem] leading-relaxed text-foreground/90">
            A calm helper for checking your mods folder, script mods, and crash logs in plain English so you can get
            back to playing.
          </p>

          <div className="inline-flex items-center justify-center gap-2 rounded-lg bg-muted/60 px-4 py-2.5 text-sm text-muted-foreground">
            <ShieldCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
            <span>Your saves and households are never touched.</span>
          </div>
        </CardContent>

        <Separator />

        <CardFooter className="justify-center pt-0">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Independent helper tool for The Sims 4. Not affiliated with or endorsed by Electronic Arts or Maxis.
          </p>
        </CardFooter>
      </Card>

      <Card className="gap-3 p-5" data-testid="comfort-settings-card">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
              aria-hidden="true"
            >
              <span key={reduced ? 'reduced' : 'normal'} className="motion-icon-swap">
                {reduced ? (
                  <PauseCircle className="size-4" strokeWidth={1.75} />
                ) : (
                  <Sparkles className="size-4" strokeWidth={1.75} />
                )}
              </span>
            </span>
            <div className="flex flex-col gap-1">
              <label htmlFor="reduce-animations-switch" className="text-base font-semibold leading-snug text-foreground">
                Reduce animations
              </label>
              <CardDescription id="reduce-animations-note">
                {osReduced
                  ? "Your computer's Reduce Motion setting is on, so animations stay gentle here automatically."
                  : 'Keep page changes and feedback gentle, and skip decorative motion.'}
              </CardDescription>
            </div>
          </div>

          <Switch
            id="reduce-animations-switch"
            aria-label="Reduce animations"
            aria-describedby="reduce-animations-note"
            checked={reduced}
            disabled={osReduced}
            onCheckedChange={(checked) => setUserReduceMotion(checked)}
          />
        </div>
      </Card>

      {nav && api && (
        <Card className="gap-3 p-5" data-testid="setup-guide-card">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span
                className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
                aria-hidden="true"
              >
                <Compass className="size-4" strokeWidth={1.75} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-base font-semibold leading-snug text-foreground">Setup guide</p>
                  {canResume && (
                    <Badge variant="info">
                      Step {resumeStepNumber} of {WIZARD_STEPS.length}
                    </Badge>
                  )}
                </div>
                <CardDescription>
                  {canResume
                    ? 'Pick up your Sims folder, PC recommendation, AI helper, and first-object walkthrough where you left off.'
                    : 'Reopen the guided setup anytime to check your PC, optional AI helpers, or how to make your first object.'}
                </CardDescription>
              </div>
            </div>

            <Button
              type="button"
              variant={canResume ? 'default' : 'outline'}
              size="sm"
              className="shrink-0"
              onClick={() => nav.go({ screen: 'setup-wizard' })}
            >
              {canResume ? 'Resume setup guide' : 'Open setup guide'}
              <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </Card>
      )}
    </main>
  )
}
