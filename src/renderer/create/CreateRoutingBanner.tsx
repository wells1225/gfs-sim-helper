import { Cpu, Download, KeyRound, Sparkles } from 'lucide-react'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import type { CreateRoutingSummary } from './routing.ts'

export interface CreateRoutingBannerProps {
  summary: CreateRoutingSummary
  onInstallLocal?: () => void
  onSwitchToCloud?: () => void
  onOpenChatGpt?: () => void
  onOpenKeySetup?: () => void
}

export function CreateRoutingBanner({
  summary,
  onInstallLocal,
  onSwitchToCloud,
  onOpenChatGpt,
  onOpenKeySetup
}: CreateRoutingBannerProps) {
  const isLocal = summary.route === 'local-gpu'

  return (
    <Card
      className="gap-2.5 border-border/80 bg-muted/35 px-4 py-3.5"
      data-testid={`create-routing-${summary.surface}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            {isLocal ? (
              <Cpu className="size-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-foreground">{summary.headline}</p>
              <Badge variant={isLocal ? 'ok' : summary.activeCloudProvider ? 'info' : 'secondary'}>
                {summary.badgeLabel}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">{summary.detail}</p>
          </div>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground" data-testid="create-quality-disclaimer">
        {summary.disclaimer}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {summary.canInstallLocal && onInstallLocal && (
          <Button type="button" size="sm" variant="outline" onClick={onInstallLocal}>
            <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {summary.installLabel ?? 'Install 3D tools'}
          </Button>
        )}
        {isLocal && onSwitchToCloud && (
          <Button type="button" size="sm" variant="outline" onClick={onSwitchToCloud}>
            <Sparkles className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Use ChatGPT or Claude instead
          </Button>
        )}
        {summary.needsCloudSetup && onOpenChatGpt && (
          <Button type="button" size="sm" variant="outline" onClick={onOpenChatGpt}>
            <Sparkles className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Sign in with ChatGPT
          </Button>
        )}
        {summary.needsCloudSetup && onOpenKeySetup && (
          <Button type="button" size="sm" variant="outline" onClick={onOpenKeySetup}>
            <KeyRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Set up API key
          </Button>
        )}
      </div>
    </Card>
  )
}
