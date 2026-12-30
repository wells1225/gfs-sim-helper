import {
  Clock,
  Download,
  History as HistoryIcon,
  Info,
  RefreshCw,
  Send,
  Sparkles,
  Wrench
} from 'lucide-react'
import type { MakerBudgetSummary, MakerProject } from '../../shared/model.ts'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { formatEntryTimestamp } from '../fixes/words.ts'
import {
  PROJECT_STATUS_META,
  SCRIPT_MOD_NOTE,
  formatDollars,
  formatProjectFiles,
  installButtonLabel,
  repairRequestText
} from './words.ts'

export interface ProjectListProps {
  projects: readonly MakerProject[]
  budget: MakerBudgetSummary | null
  isSubscription?: boolean
  busy: boolean
  installingId: string | null
  onInstall(project: MakerProject): void
  onStartFix(project: MakerProject): void
  onRetryDraft(project: MakerProject): void
  onOpenHistory(): void
  onAskTyler(ideaText?: string): void
}

export function ProjectList({
  projects,
  budget,
  isSubscription = false,
  busy,
  installingId,
  onInstall,
  onStartFix,
  onRetryDraft,
  onOpenHistory,
  onAskTyler
}: ProjectListProps) {
  const perModCapCents = budget?.perModCapCents ?? 400
  const monthlyCapReached = !isSubscription && (budget?.monthlyCapReached ?? false)
  const budgetDamaged = !isSubscription && (budget?.damaged ?? false)

  return (
    <section aria-label="Your made mods" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-foreground">Your made mods</h2>

      {projects.length === 0 ? (
        <Card className="p-5">
          <div className="flex items-center gap-3 text-muted-foreground">
            <Sparkles className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <p className="text-sm">
              No mods built here yet. Describe an idea above and click Preview what gets sent to make your first one.
            </p>
          </div>
        </Card>
      ) : (
        projects.map((project) => {
          const statusMeta = PROJECT_STATUS_META[project.status]
          const fileSummary = formatProjectFiles(project.files)
          const capped = !isSubscription && (project.perModCapReached || monthlyCapReached)
          const canInstall = project.status === 'ready' && project.files.length > 0
          const canFix =
            !capped &&
            !budgetDamaged &&
            (project.status === 'installed' ||
              project.status === 'needs-fix' ||
              (project.status === 'ready' && project.installedFolder !== null))
          const canRetryDraft =
            !capped && !budgetDamaged && (project.status === 'failed' || project.status === 'draft')

          return (
            <Card key={project.id} className="gap-3 px-4 py-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[0.9375rem] font-semibold text-foreground">{project.title}</span>
                    {project.version > 0 && (
                      <Badge variant="outline" className="tabular-nums">
                        v{project.version}
                      </Badge>
                    )}
                    <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                  </div>

                  <p className="text-sm leading-relaxed text-foreground/90">
                    {project.summary || project.prompt}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3.5" aria-hidden="true" />
                      {formatEntryTimestamp(project.updatedAt)}
                    </span>
                    {fileSummary && <span>· {fileSummary}</span>}
                    {!isSubscription && (
                      <span>
                        · {formatDollars(project.spentCents)} / {formatDollars(perModCapCents)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {project.hasScript && (project.status === 'ready' || project.status === 'installed') && (
                <div className="flex items-start gap-2 rounded-lg bg-muted/45 px-3 py-2 text-xs text-foreground/90">
                  <Info className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span>{SCRIPT_MOD_NOTE}</span>
                </div>
              )}

              {project.status === 'failed' && (
                <p className="text-xs text-muted-foreground">
                  This build did not finish, so nothing was added to your Mods folder.
                </p>
              )}

              {capped && (
                <p className="text-xs text-muted-foreground">
                  {project.perModCapReached
                    ? `This mod has reached its ${formatDollars(perModCapCents)} limit. You can send any extra changes to Tyler instead.`
                    : "This month's mod budget is used up. You can ask Tyler for help with changes instead."}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {canInstall && (
                  <Button size="sm" disabled={busy} onClick={() => onInstall(project)}>
                    <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    {installingId === project.id ? 'Installing…' : installButtonLabel(project)}
                  </Button>
                )}

                {canFix && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => onStartFix(project)}>
                    <Wrench className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Fix this mod
                  </Button>
                )}

                {canRetryDraft && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => onRetryDraft(project)}>
                    <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Try again
                  </Button>
                )}

                {capped && (
                  <Button variant="outline" size="sm" onClick={() => onAskTyler(project.version > 0 ? repairRequestText(project) : project.prompt)}>
                    <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Ask Tyler instead
                  </Button>
                )}

                {project.status === 'installed' && (
                  <Button variant="ghost" size="sm" onClick={onOpenHistory}>
                    <HistoryIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    History
                  </Button>
                )}
              </div>
            </Card>
          )
        })
      )}
    </section>
  )
}
