import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Wrench,
  X
} from 'lucide-react'
import type { RefObject } from 'react'
import type {
  AssistProvider,
  MakerAskTylerReason,
  MakerBuildFailure,
  MakerFixPreview,
  MakerProject
} from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { OutboundPreview, type OutboundRow } from './OutboundPreview.tsx'
import {
  SCRIPT_MOD_NOTE,
  buildFailureCopy,
  formatDollars,
  installButtonLabel,
  repairRequestText,
  summarizeOutboundPreview
} from './words.ts'

export type FixFlowState =
  | { phase: 'loading'; project: MakerProject }
  | { phase: 'no-log'; project: MakerProject }
  | { phase: 'preview'; project: MakerProject; preview: MakerFixPreview; sending: boolean }
  | { phase: 'ready'; project: MakerProject }
  | { phase: 'ask-tyler'; project: MakerProject; why: MakerAskTylerReason; message: string; provider?: AssistProvider }
  | { phase: 'failed'; project: MakerProject; why: MakerBuildFailure; detail: string; provider?: AssistProvider }

export interface FixModPanelProps {
  state: FixFlowState
  budgetDamaged: boolean
  isActionBusy: boolean
  installingId: string | null
  headingRef?: RefObject<HTMLHeadingElement | null>
  onSendFix(preview: MakerFixPreview, project: MakerProject): void
  onRetryPreview(project: MakerProject): void
  onInstall(project: MakerProject): void
  onRunCheckUp(): void
  onOpenChatGpt?(): void
  onOpenKeySetup(): void
  onAskTyler(ideaText?: string): void
  onClose(): void
}

export function FixModPanel({
  state,
  budgetDamaged,
  isActionBusy,
  installingId,
  headingRef,
  onSendFix,
  onRetryPreview,
  onInstall,
  onRunCheckUp,
  onOpenChatGpt,
  onOpenKeySetup,
  onAskTyler,
  onClose
}: FixModPanelProps) {
  const { project } = state
  const isSending = state.phase === 'preview' && state.sending
  const isBusy = state.phase === 'loading' || isSending || isActionBusy

  return (
    <Card className="gap-4 border-primary/40 bg-card p-5 shadow-xs" aria-label={`Fix ${project.title}`}>
      <CardHeader className="gap-2 p-0">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
              <Wrench className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <CardTitle ref={headingRef} tabIndex={-1} className="text-lg outline-none">
                Fix {project.title}
              </CardTitle>
              <CardDescription>
                Send the recent Sims 4 error report to prepare an updated version of this mod.
              </CardDescription>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {state.phase === 'preview' &&
              (state.preview.isSubscription === true || state.preview.provider === 'chatgpt' ? (
                <Badge variant="info">ChatGPT subscription</Badge>
              ) : (
                <Badge variant="secondary" className="tabular-nums">
                  Up to {formatDollars(state.preview.estimatedMaxCents)}
                </Badge>
              ))}
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close fix panel"
              disabled={isSending}
              onClick={onClose}
            >
              <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="gap-3 p-0">
        {state.phase === 'loading' && (
          <p role="status" className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            Looking for a recent Sims 4 error log for {project.title}…
          </p>
        )}

        {state.phase === 'no-log' && (
          <Alert variant="info">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>No recent error log was found for this mod</AlertTitle>
                <AlertDescription>
                  Sims Helper could not find a recent Sims 4 error log mentioning {project.title}, or the mod folder
                  changed outside Sims Helper. Run a fresh Check-up after the error happens, or ask Tyler to take a
                  look.
                </AlertDescription>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onRunCheckUp}>
                    <Search className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Run a Check-up
                  </Button>
                  <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={() => onAskTyler(repairRequestText(project))}>
                    <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Ask Tyler instead
                  </Button>
                </div>
              </div>
            </div>
          </Alert>
        )}

        {state.phase === 'preview' && (
          <>
            <p className="text-sm text-muted-foreground">
              Here is what will be sent. Personal names and folder paths have been removed, and your saves are never
              included. Open the exact message below to see every word.
            </p>

            {(() => {
              const summary = summarizeOutboundPreview(state.preview.text)
              const rows: OutboundRow[] = [
                { label: 'Your mod', value: `${project.title} (v${project.version})` },
                { label: 'Your original idea', value: summary.request ?? project.prompt }
              ]
              if (summary.gameVersion) rows.push({ label: 'Game version', value: summary.gameVersion })
              rows.push({ label: 'Error log file', value: state.preview.logFile })
              return (
                <OutboundPreview
                  rows={rows}
                  note="The mod's current files and the error details from that log are included so the problem can be found. Your saves, Tray files and personal folders stay on this PC."
                  text={state.preview.text}
                  testId="maker-fix-preview"
                  exactLabel="What will be sent to fix this mod"
                />
              )
            })()}

            {state.preview.eligibility.kind === 'ask-tyler' && (
              <Alert variant="info">
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="flex flex-1 flex-col gap-2">
                    <AlertDescription>{state.preview.eligibility.message}</AlertDescription>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" onClick={() => onAskTyler(repairRequestText(project))}>
                        <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Ask Tyler instead
                      </Button>
                      {state.preview.eligibility.why === 'no-key' && onOpenChatGpt && (
                        <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenChatGpt}>
                          <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                          Sign in with ChatGPT
                        </Button>
                      )}
                      {state.preview.eligibility.why === 'no-key' && (
                        <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenKeySetup}>
                          <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                          Open Key Setup
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </Alert>
            )}

            {budgetDamaged && state.preview.eligibility.kind === 'ok' && (
              <Alert variant="warn">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <AlertDescription>
                    Mod building is paused until Tyler checks the monthly budget file.
                  </AlertDescription>
                </div>
              </Alert>
            )}

            {state.sending && (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
                Building and safety-checking an updated version of {project.title}…
              </p>
            )}
          </>
        )}

        {state.phase === 'ready' && (
          <div className="flex flex-col gap-3">
            <Alert variant="ok">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-1">
                  <AlertTitle>
                    Updated version ready (v{project.version}): {project.title}
                  </AlertTitle>
                  <AlertDescription>{project.summary}</AlertDescription>
                </div>
              </div>
            </Alert>

            {project.hasScript && (
              <Alert variant="info">
                <div className="flex items-start gap-2">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <AlertDescription>{SCRIPT_MOD_NOTE}</AlertDescription>
                </div>
              </Alert>
            )}
          </div>
        )}

        {state.phase === 'ask-tyler' && (
          <Alert variant="info">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>Send this fix to Tyler instead</AlertTitle>
                <AlertDescription>{state.message}</AlertDescription>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={() => onAskTyler(repairRequestText(project))}>
                    <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Ask Tyler instead
                  </Button>
                  {state.why === 'no-key' && onOpenChatGpt && (
                    <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenChatGpt}>
                      <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Sign in with ChatGPT
                    </Button>
                  )}
                  {state.why === 'no-key' && (
                    <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenKeySetup}>
                      <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Open Key Setup
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Alert>
        )}

        {state.phase === 'failed' && (() => {
          const copy = buildFailureCopy(state.why, state.detail, 'fix', state.provider)
          return (
            <Alert variant="warn">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>{copy.title}</AlertTitle>
                  <AlertDescription>{copy.detail}</AlertDescription>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {copy.canRetry && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="bg-card text-foreground"
                        disabled={isBusy}
                        onClick={() => onRetryPreview(project)}
                      >
                        <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Preview fix again
                      </Button>
                    )}
                    {copy.showChatGpt && onOpenChatGpt && (
                      <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenChatGpt}>
                        <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        {copy.chatGptActionLabel ?? 'Sign in with ChatGPT'}
                      </Button>
                    )}
                    {copy.showKeySetup && (
                      <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenKeySetup}>
                        <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Open Key Setup
                      </Button>
                    )}
                    {copy.showAskTyler && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="bg-card text-foreground"
                        onClick={() => onAskTyler(repairRequestText(project))}
                      >
                        <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Ask Tyler instead
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </Alert>
          )
        })()}
      </CardContent>

      {state.phase === 'preview' && state.preview.eligibility.kind === 'ok' && !budgetDamaged && (
        <CardFooter className="flex-wrap justify-between gap-2 p-0">
          <span className="text-xs text-muted-foreground">
            Your current version stays in place until you click Install update.
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={isSending} onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" disabled={isBusy} onClick={() => onSendFix(state.preview, project)}>
              {isSending ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Wrench className="size-4" strokeWidth={1.75} aria-hidden="true" />
              )}
              {isSending ? 'Fixing…' : 'Send to fix'}
            </Button>
          </div>
        </CardFooter>
      )}

      {state.phase === 'ready' && (
        <CardFooter className="flex-wrap justify-between gap-2 p-0">
          <span className="text-xs text-muted-foreground">
            Installing replaces the older copy safely so one Undo puts the previous version back.
          </span>
          <Button size="lg" disabled={isBusy} onClick={() => onInstall(project)}>
            <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {installingId === project.id ? 'Installing…' : installButtonLabel(project)}
          </Button>
        </CardFooter>
      )}
    </Card>
  )
}
