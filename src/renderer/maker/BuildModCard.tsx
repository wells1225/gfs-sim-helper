import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Info,
  KeyRound,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Wand2
} from 'lucide-react'
import type { FormEvent, ReactNode } from 'react'
import type {
  AssistProvider,
  MakerAskTylerReason,
  MakerBuildFailure,
  MakerBuildPreview,
  MakerProject
} from '../../shared/model.ts'
import { StatusText, SuccessCheck } from '../components/motion/MotionPrimitives.tsx'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import {
  CANNOT_MAKE_EXAMPLES,
  CAN_MAKE_EXAMPLES,
  EXAMPLE_IDEAS,
  MAX_MOD_PROMPT_CHARS,
  SCRIPT_MOD_NOTE,
  buildFailureCopy,
  countChars,
  formatDollars,
  installButtonLabel,
  summarizeOutboundPreview
} from './words.ts'
import { OutboundPreview, type OutboundRow } from './OutboundPreview.tsx'

export type BuildStep =
  | { phase: 'compose' }
  | { phase: 'previewing' }
  | { phase: 'preview'; preview: MakerBuildPreview; building: boolean }
  | { phase: 'ready'; project: MakerProject }
  | { phase: 'ask-tyler'; why: MakerAskTylerReason; message: string; provider?: AssistProvider }
  | { phase: 'failed'; why: MakerBuildFailure; detail: string; projectId: string | null; provider?: AssistProvider }

export interface BuildModCardProps {
  buildStep: BuildStep
  prompt: string
  retryProjectId: string | null
  /** The draft she was continuing is already finished or no longer active. */
  staleDraft?: boolean
  isSubscription?: boolean
  previewError: string | null
  isActionBusy: boolean
  budgetDamaged: boolean
  installingId: string | null
  onPromptChange(next: string): void
  onPickExample(examplePrompt: string): void
  onResetIdea(): void
  onStartFresh?(): void
  onPreviewSubmit(event: FormEvent): void
  onBuild(preview: MakerBuildPreview): void
  onRetryPreview(projectId: string | null): void
  onEditIdea(): void
  onMakeAnother(): void
  onInstall(project: MakerProject): void
  onOpenChatGpt?(): void
  onOpenKeySetup(): void
  onAskTyler(): void
  furnitureOption?: ReactNode
}

export function BuildModCard({
  buildStep,
  prompt,
  retryProjectId,
  staleDraft = false,
  isSubscription = false,
  previewError,
  isActionBusy,
  budgetDamaged,
  installingId,
  onPromptChange,
  onPickExample,
  onResetIdea,
  onStartFresh,
  onPreviewSubmit,
  onBuild,
  onRetryPreview,
  onEditIdea,
  onMakeAnother,
  onInstall,
  onOpenChatGpt,
  onOpenKeySetup,
  onAskTyler,
  furnitureOption
}: BuildModCardProps) {
  const charLength = countChars(prompt)
  const overLimit = charLength > MAX_MOD_PROMPT_CHARS
  const canPreview = !isActionBusy && !budgetDamaged && !staleDraft && prompt.trim().length > 0 && !overLimit

  if (buildStep.phase === 'compose' || buildStep.phase === 'previewing') {
    return (
      <Card className="gap-4 p-5">
        <form className="flex flex-col gap-3" onSubmit={onPreviewSubmit}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="maker-prompt" className="text-base font-semibold text-foreground">
              Describe the mod you want
            </label>
            <span
              id="maker-prompt-count"
              aria-live="polite"
              className={
                overLimit
                  ? 'text-xs font-semibold tabular-nums text-severity-stop'
                  : 'text-xs tabular-nums text-muted-foreground'
              }
            >
              {charLength.toLocaleString()} / {MAX_MOD_PROMPT_CHARS.toLocaleString()}
            </span>
          </div>

          {staleDraft ? (
            <Alert variant="info">
              <div className="flex items-start gap-2.5">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>That earlier draft is already done</AlertTitle>
                  <AlertDescription>
                    {isSubscription
                      ? 'The draft you were continuing is already finished or no longer active, so nothing was sent. Click Start a new idea to begin a fresh mod. Your words stay as they are.'
                      : 'The draft you were continuing is already finished or no longer active, so nothing was sent. Click Start a new idea to make this a new mod with its own spending limit. Your words stay as they are.'}
                  </AlertDescription>
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-card text-foreground"
                      disabled={isActionBusy}
                      onClick={onStartFresh ?? onResetIdea}
                    >
                      Start a new idea
                    </Button>
                  </div>
                </div>
              </div>
            </Alert>
          ) : retryProjectId && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              <span>
                {isSubscription
                  ? 'Continuing your previous draft.'
                  : 'Continuing your previous draft so it stays under the same mod limit.'}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={isActionBusy}
                onClick={onResetIdea}
              >
                Start a new idea
              </Button>
            </div>
          )}

          <textarea
            id="maker-prompt"
            rows={4}
            value={prompt}
            aria-describedby={overLimit ? 'maker-prompt-count maker-prompt-over-limit' : 'maker-prompt-count'}
            aria-invalid={overLimit || undefined}
            onChange={(e) => onPromptChange(e.target.value)}
            placeholder="Example: Make teen Sims finish their homework twice as fast without losing fun..."
            disabled={isActionBusy}
            className="w-full resize-y rounded-xl border border-input bg-background px-3.5 py-2.5 text-[0.9375rem] leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
          />

          {overLimit && (
            <p id="maker-prompt-over-limit" className="text-sm font-medium text-severity-stop">
              Please keep your idea to {MAX_MOD_PROMPT_CHARS.toLocaleString()} characters or fewer.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Try an example:</span>
            {EXAMPLE_IDEAS.map((idea) => (
              <Button
                key={idea.label}
                variant="secondary"
                size="sm"
                className="h-7 rounded-full px-3 text-xs"
                disabled={isActionBusy}
                onClick={() => onPickExample(idea.prompt)}
              >
                {idea.label}
              </Button>
            ))}
          </div>

          <Accordion type="single" collapsible>
            <AccordionItem value="mod-examples-guide" className="border-t border-border border-b-0">
              <AccordionTrigger className="py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                What kinds of mods can I make here?
              </AccordionTrigger>
              <AccordionContent className="pt-1 pb-2">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-2 rounded-lg border border-severity-ok-border/70 bg-severity-ok-bg/40 p-3">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-severity-ok">
                      <CheckCircle2 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      Great to make here
                    </p>
                    <ul className="space-y-1.5 text-xs leading-relaxed text-foreground/90">
                      {CAN_MAKE_EXAMPLES.map((item) => (
                        <li key={item.title}>
                          <span className="font-medium text-foreground">{item.title}:</span> {item.detail}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/45 p-3">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Send className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                      Better to Ask Tyler instead
                    </p>
                    <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                      {CANNOT_MAKE_EXAMPLES.map((item) => (
                        <li key={item.title}>
                          <span className="font-medium text-foreground">{item.title}:</span> {item.detail}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                <p className="mt-2.5 text-xs text-muted-foreground">
                  {furnitureOption && 'For chairs, tables, lamps and decor, try Build your own in Make furniture. '}
                  Unsure about an idea? Preview it before sending anything.
                </p>
              </AccordionContent>
            </AccordionItem>
          </Accordion>

          {previewError && (
            <Alert variant="warn">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <AlertDescription>{previewError}</AlertDescription>
              </div>
            </Alert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
              You will see the exact text before anything is sent. Your saves are never touched.
            </span>
            <Button type="submit" size="lg" className="ml-auto shrink-0" disabled={!canPreview}>
              {buildStep.phase === 'previewing' ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
              )}
              {buildStep.phase === 'previewing' ? 'Preparing preview…' : 'Preview what gets sent'}
            </Button>
          </div>
        </form>
      </Card>
    )
  }

  const suggestsFurniture =
    (buildStep.phase === 'preview' &&
      buildStep.preview.eligibility.kind === 'ask-tyler' &&
      buildStep.preview.eligibility.why === 'use-3d-creator') ||
    (buildStep.phase === 'ask-tyler' && buildStep.why === 'use-3d-creator')

  // A local suggestion has no outgoing message or price to preview.
  if (suggestsFurniture && furnitureOption) {
    return (
      <Card className="gap-3 p-5">
        <CardHeader className="p-0">
          <CardTitle>Try the furniture builder</CardTitle>
          <CardDescription>This sounds like furniture or decor. Nothing has been sent or charged.</CardDescription>
        </CardHeader>
        {furnitureOption}
        <CardFooter className="flex-wrap gap-2 p-0">
          <Button variant="outline" size="sm" disabled={isActionBusy} onClick={onEditIdea}>
            <Pencil className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Edit idea
          </Button>
          <Button variant="outline" size="sm" disabled={isActionBusy} onClick={onAskTyler}>
            <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Ask Tyler instead
          </Button>
        </CardFooter>
      </Card>
    )
  }

  if (buildStep.phase === 'preview') {
    const { eligibility } = buildStep.preview
    const isSubPreview = buildStep.preview.isSubscription === true || buildStep.preview.provider === 'chatgpt'
    return (
      <Card className="gap-4 p-5">
        <CardHeader className="gap-2 p-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <CardTitle>Here is exactly what will be sent</CardTitle>
              <CardDescription>
                Personal names and folder paths are removed first. Open the exact message below to see every word.
              </CardDescription>
            </div>
            {isSubPreview ? (
              <Badge variant="info" className="shrink-0">
                ChatGPT subscription
              </Badge>
            ) : (
              <Badge variant="secondary" className="shrink-0 tabular-nums">
                Up to {formatDollars(buildStep.preview.estimatedMaxCents)}
              </Badge>
            )}
          </div>
        </CardHeader>

        <CardContent className="gap-3 p-0">
          {(() => {
            const summary = summarizeOutboundPreview(buildStep.preview.text)
            const rows: OutboundRow[] = [{ label: 'Your idea', value: summary.request ?? prompt.trim() }]
            if (summary.gameVersion) rows.push({ label: 'Game version', value: summary.gameVersion })
            if (summary.packs) rows.push({ label: 'Your packs', value: summary.packs })
            return (
              <OutboundPreview
                rows={rows}
                note="Only your idea, your game version and your pack names are sent, along with the rules for making a safe mod. Your saves, Tray files and personal folders stay on this PC."
                text={buildStep.preview.text}
                testId="maker-build-preview"
                exactLabel="What will be sent"
              />
            )
          })()}

          {eligibility.kind === 'ask-tyler' && (
            <Alert variant="info">
              <div className="flex items-start gap-2.5">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>Ask Tyler for this one</AlertTitle>
                  <AlertDescription>{eligibility.message}</AlertDescription>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button size="sm" onClick={onAskTyler}>
                      <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Ask Tyler instead
                    </Button>
                    {eligibility.why === 'no-key' && onOpenChatGpt && (
                      <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenChatGpt}>
                        <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Sign in with ChatGPT
                      </Button>
                    )}
                    {eligibility.why === 'no-key' && (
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

          {buildStep.building && (
            <p
              role="status"
              className="motion-ai-shimmer motion-expand-enter flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground"
            >
              <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
              <StatusText text="Building and safety-checking your mod. This usually takes a moment…" />
            </p>
          )}
        </CardContent>

        <CardFooter className="flex-wrap justify-between gap-2 p-0">
          <Button variant="outline" disabled={isActionBusy} onClick={onEditIdea}>
            <Pencil className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Edit idea
          </Button>

          {eligibility.kind === 'ok' && !budgetDamaged && (
            <Button size="lg" disabled={isActionBusy} onClick={() => onBuild(buildStep.preview)}>
              {buildStep.building ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
              )}
              {buildStep.building ? 'Building…' : 'Build my mod'}
            </Button>
          )}
        </CardFooter>
      </Card>
    )
  }

  if (buildStep.phase === 'ready') {
    return (
      <Card className="motion-ai-reveal gap-4 border-severity-ok-border bg-card p-5 shadow-xs">
        <CardHeader className="gap-2 p-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-severity-ok-bg text-severity-ok">
                <SuccessCheck className="size-5" />
              </div>
              <div className="min-w-0 flex-1">
                <CardTitle className="text-lg">Your mod is ready: {buildStep.project.title}</CardTitle>
                <CardDescription>
                  Checked for safety and ready to install. Nothing is added to The Sims 4 until you click Install.
                </CardDescription>
              </div>
            </div>
            <Badge variant="ok" className="shrink-0">
              Ready to install
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="gap-3 p-0">
          <div className="rounded-lg bg-muted/50 px-4 py-3 text-[0.9375rem] leading-relaxed text-foreground">
            {buildStep.project.summary}
          </div>

          {buildStep.project.hasScript && (
            <Alert variant="info">
              <div className="flex items-start gap-2">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <AlertDescription>{SCRIPT_MOD_NOTE}</AlertDescription>
              </div>
            </Alert>
          )}
        </CardContent>

        <CardFooter className="flex-wrap items-center justify-between gap-3 p-0">
          <Button variant="outline" disabled={isActionBusy} onClick={onMakeAnother}>
            Make another mod
          </Button>
          <Button size="lg" disabled={isActionBusy} onClick={() => onInstall(buildStep.project)}>
            <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {installingId === buildStep.project.id ? 'Installing…' : installButtonLabel(buildStep.project)}
          </Button>
        </CardFooter>
      </Card>
    )
  }

  if (buildStep.phase === 'ask-tyler') {
    return (
      <Card className="gap-4 p-5">
        <Alert variant="info">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>Send this idea to Tyler instead</AlertTitle>
              <AlertDescription>{buildStep.message}</AlertDescription>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button size="sm" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
                {buildStep.why === 'no-key' && onOpenChatGpt && (
                  <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenChatGpt}>
                    <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Sign in with ChatGPT
                  </Button>
                )}
                {buildStep.why === 'no-key' && (
                  <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onOpenKeySetup}>
                    <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    Open Key Setup
                  </Button>
                )}
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onEditIdea}>
                  Edit idea
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      </Card>
    )
  }

  const copy = buildFailureCopy(buildStep.why, buildStep.detail, 'build', buildStep.provider)
  return (
    <Card className="gap-4 p-5">
      <Alert variant="warn">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-2">
            <AlertTitle>{copy.title}</AlertTitle>
            <AlertDescription>{copy.detail}</AlertDescription>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {copy.canRetry && (
                <Button size="sm" disabled={budgetDamaged || isActionBusy} onClick={() => onRetryPreview(buildStep.projectId)}>
                  <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Try again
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
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
                  <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Ask Tyler instead
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={onEditIdea}>
                Edit idea
              </Button>
            </div>
          </div>
        </div>
      </Alert>
    </Card>
  )
}
