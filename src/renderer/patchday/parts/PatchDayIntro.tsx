import { ShieldCheck } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'

export function PatchDayHeader() {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="studio-heading font-display text-2xl font-semibold leading-tight tracking-tight text-foreground sm:text-3xl">
        Patch-day script check
      </h1>
      <p className="text-[0.9375rem] text-muted-foreground">
        After a Sims 4 update, set your script mods aside in one click, then update them in CurseForge when they are
        ready.
      </p>
    </div>
  )
}

export function BeforeYouPlayCard() {
  return (
    <Card role="note" aria-label="Before you play" className="gap-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-primary" aria-hidden="true" />
          Before you play
        </CardTitle>
        <CardDescription>
          Script mods (files ending in .ts4script) hook into the game&apos;s own code, so they are usually the first
          things a game update breaks. Hair, clothes, furniture and other custom content usually keeps working just
          fine.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        <p className="font-semibold text-foreground">
          Do not save over your main household while mods are turned off or set aside. Test in a brand new save or exit
          without saving so your Sims keep their items.
        </p>
        <p className="text-muted-foreground">
          A safety copy is made before any mod moves, and every change can be undone from here or History.
        </p>
      </CardContent>
    </Card>
  )
}
