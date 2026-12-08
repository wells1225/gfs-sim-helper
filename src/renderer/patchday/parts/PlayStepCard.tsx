import { Loader2, Play } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'

export interface PlayStepCardProps {
  step?: number | null
  testId?: string
  title?: string
  description?: string
  badge?: ReactNode
  disabled: boolean
  spinning: boolean
  savingCopy: boolean
  blockedMessage?: string | null
  onPlay: () => void
  extra?: ReactNode
}

export function PlayStepCard({
  step = 3,
  testId = 'patch-day-step-3',
  title = 'Start The Sims 4',
  description = "When you're ready, press below to start the game.",
  badge,
  disabled,
  spinning,
  savingCopy,
  blockedMessage = null,
  onPlay,
  extra
}: PlayStepCardProps) {
  return (
    <Card className="gap-3" data-testid={testId}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {step !== null && <Badge variant="secondary">{`Step ${step}`}</Badge>}
          <span>{title}</span>
          {badge}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col items-start gap-2">
          <Button disabled={disabled} onClick={onPlay}>
            {spinning ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="size-4" aria-hidden="true" />
            )}
            I&apos;m ready, let&apos;s play
          </Button>
          {savingCopy && <p className="text-sm text-muted-foreground">Saving a copy of your saves first...</p>}
          {!savingCopy && blockedMessage && <p className="text-sm text-muted-foreground">{blockedMessage}</p>}
        </div>
        {extra}
      </CardContent>
    </Card>
  )
}
