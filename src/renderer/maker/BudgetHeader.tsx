import { AlertTriangle, Info, KeyRound, RefreshCw, Send, Wallet } from 'lucide-react'
import type { ReactNode } from 'react'
import type { MakerStatus } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { formatDollars } from './words.ts'

export interface BudgetHeaderProps {
  status: MakerStatus | null
  busy: boolean
  children?: ReactNode
  onRefresh(): void
  onOpenKeySetup(): void
  onAskTyler(): void
}

export function BudgetHeader({ status, busy, children, onRefresh, onOpenKeySetup, onAskTyler }: BudgetHeaderProps) {
  const budget = status?.budget ?? null
  const usedPercent =
    budget && budget.monthlyCapCents > 0
      ? Math.min(100, Math.round((budget.monthlySpentCents / budget.monthlyCapCents) * 100))
      : 0

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight text-foreground">Make a mod</h1>
          <p className="text-[0.9375rem] text-muted-foreground">
            AI gameplay mods require a separate Claude API key and can cost money. Sims Helper checks each mod for
            safety and makes a backup before installing.
          </p>
        </div>

        <Button variant="outline" size="sm" disabled={busy} onClick={onRefresh} className="shrink-0">
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {children}

      {budget && !budget.damaged && (
        <Card className="gap-3 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground tabular-nums">
              <Wallet className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
              <span>
                {formatDollars(budget.monthlyRemainingCents)} of {formatDollars(budget.monthlyCapCents)} left this month
              </span>
            </div>
            <Badge variant="secondary" className="tabular-nums">
              Up to {formatDollars(budget.perModCapCents)} per mod
            </Badge>
          </div>
          <ProgressBar value={usedPercent} aria-label="Monthly budget used" />
        </Card>
      )}

      {budget?.damaged && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>Budget check paused for safety</AlertTitle>
              <AlertDescription>
                Sims Helper could not read its monthly budget file, so mod building is paused to prevent surprise
                spending. Ask Tyler to check the budget file, or send your mod idea to him instead.
              </AlertDescription>
              <div>
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {status && !status.budget.damaged && status.keyStatus === 'not-set' && (
        <Alert variant="info">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>No Claude API key on this PC</AlertTitle>
              <AlertDescription>
                Tyler can add a key, or you can send him your idea instead.
              </AlertDescription>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenKeySetup}>
                  <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Open Key Setup
                </Button>
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {status && !status.budget.damaged && status.keyStatus === 'encryption-unavailable' && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>This PC cannot keep the Mod Maker key safe right now</AlertTitle>
              <AlertDescription>
                Mod Maker is paused here to protect your key. You can still send your mod idea to Tyler instead.
              </AlertDescription>
              <div>
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {status && !status.budget.damaged && status.keyStatus === 'set' && status.budget.monthlyCapReached && (
        <Alert variant="info">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>This month&apos;s mod budget is used up</AlertTitle>
              <AlertDescription>
                You reached the {formatDollars(status.budget.monthlyCapCents)} monthly limit. It resets next month, or
                you can send your idea to Tyler instead.
              </AlertDescription>
              <div>
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}
    </div>
  )
}
