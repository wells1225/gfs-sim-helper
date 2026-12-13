import { Info, LoaderCircle, Send, Sparkles, X } from 'lucide-react'
import type { ThemePackPlanOutcome, ThemePackPreview } from '../../shared/model.ts'
import { StatusText, SuccessCheck } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { formatDollars } from '../maker/words.ts'
import { DRAFT_NOTE, LEFT_OUT_NOTE, MAX_PACK_IDEA_CHARS, PACK_EXAMPLE_IDEAS } from './words.ts'

export type IdeaStep =
  | { phase: 'compose' }
  | { phase: 'checking' }
  | { phase: 'confirm'; preview: ThemePackPreview }
  | { phase: 'planning'; preview: ThemePackPreview }
  | { phase: 'done'; outcome: ThemePackPlanOutcome }

export interface IdeaCardProps {
  idea: string
  step: IdeaStep
  canUse: boolean // the app is connected and nothing else is running
  checkError: boolean
  onIdeaChange(text: string): void
  onCheck(): void
  onPlan(): void
  onCancelPlan(): void
  onChangeIdea(): void
  onAskTyler(): void
}

const countChars = (text: string): number => [...text].length

function SendToTyler({ onAskTyler }: { onAskTyler(): void }) {
  return (
    <div>
      <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={onAskTyler}>
        <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
        Send idea to Tyler
      </Button>
    </div>
  )
}

function Outcome({ outcome, onAskTyler }: { outcome: ThemePackPlanOutcome; onAskTyler(): void }) {
  switch (outcome.status) {
    case 'ready':
      return (
        <Alert variant="ok" className="motion-ai-reveal">
          <AlertTitle className="flex items-center gap-2">
            <SuccessCheck className="size-4" />
            {outcome.pack.title} is ready
          </AlertTitle>
          <AlertDescription>
            It’s in Your theme packs below. Click Add to my game when you want to play with it.
            {outcome.leftOut > 0 && ` ${LEFT_OUT_NOTE}`}
          </AlertDescription>
        </Alert>
      )
    case 'draft':
      return (
        <Alert variant="info">
          <AlertTitle>{outcome.pack.title}: plan saved</AlertTitle>
          <AlertDescription>
            {DRAFT_NOTE}
            {outcome.leftOut > 0 && ` ${LEFT_OUT_NOTE}`}
          </AlertDescription>
        </Alert>
      )
    case 'refused':
    case 'ask-tyler':
    case 'failed':
      return (
        <Alert variant="warn">
          <AlertTitle>{outcome.status === 'failed' ? 'Your pack wasn’t made' : 'This one is for Tyler'}</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>{outcome.message}</span>
            <SendToTyler onAskTyler={onAskTyler} />
          </AlertDescription>
        </Alert>
      )
    case 'cancelled':
      return (
        <Alert variant="info">
          <AlertTitle>Planning stopped</AlertTitle>
          <AlertDescription>Nothing more will be spent, and nothing was added to your game.</AlertDescription>
        </Alert>
      )
    case 'busy':
      return (
        <Alert variant="info">
          <AlertTitle>This pack is already being planned</AlertTitle>
          <AlertDescription>Wait for it to finish, then try again.</AlertDescription>
        </Alert>
      )
    case 'not-ready':
      return (
        <Alert variant="info">
          <AlertTitle>Check your idea again</AlertTitle>
          <AlertDescription>That check is too old, or Theme Packs aren’t ready on this PC yet.</AlertDescription>
        </Alert>
      )
  }
}

function Confirm({ preview, onPlan, onChangeIdea, onAskTyler }: { preview: ThemePackPreview; onPlan(): void; onChangeIdea(): void; onAskTyler(): void }) {
  const { eligibility } = preview
  if (eligibility.kind === 'not-ready') {
    return (
      <Alert variant="info">
        <AlertTitle>Theme Packs aren’t ready on this PC yet</AlertTitle>
        <AlertDescription>Tyler is still checking them. You can send your idea to him instead.</AlertDescription>
      </Alert>
    )
  }
  if (eligibility.kind !== 'ok') {
    return (
      <Alert variant="warn">
        <AlertTitle>{eligibility.kind === 'refused' ? 'This idea doesn’t fit a theme pack' : 'This one is for Tyler'}</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          <span>{eligibility.message}</span>
          <div className="flex flex-wrap gap-2">
            <SendToTyler onAskTyler={onAskTyler} />
            <Button variant="ghost" size="sm" onClick={onChangeIdea}>
              Change my idea
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/40 p-4">
      <p className="text-sm font-semibold text-foreground">This is what will be sent to Claude to plan your pack:</p>
      <blockquote className="whitespace-pre-wrap rounded-lg bg-card px-3 py-2 text-sm text-foreground/90">{preview.text}</blockquote>
      <p className="text-sm text-muted-foreground">
        Your name and folders are taken out first. The first step costs up to {formatDollars(preview.firstStepMaxCents)}, and the
        whole pack can cost up to {formatDollars(preview.packCapCents)}. {formatDollars(preview.monthlyRemainingCents)} is left
        this month.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onPlan}>
          <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
          Plan my pack
        </Button>
        <Button variant="ghost" size="sm" onClick={onChangeIdea}>
          Change my idea
        </Button>
      </div>
    </div>
  )
}

export function IdeaCard({ idea, step, canUse, checkError, onIdeaChange, onCheck, onPlan, onCancelPlan, onChangeIdea, onAskTyler }: IdeaCardProps) {
  const chars = countChars(idea)
  const overLimit = chars > MAX_PACK_IDEA_CHARS
  const composing = step.phase === 'compose' || step.phase === 'done'
  const canCheck = canUse && composing && idea.trim() !== '' && !overLimit

  return (
    <Card className="gap-4 px-5 py-5">
      <div className="flex flex-col gap-1">
        <label htmlFor="themepack-idea" className="text-base font-semibold text-foreground">
          Your pack idea
        </label>
        <p className="text-sm text-muted-foreground">
          Describe a theme in your own words: a few pieces of furniture or decor, and the gameplay that goes with them, like a
          trait or a moodlet.
        </p>
      </div>

      <textarea
        id="themepack-idea"
        rows={4}
        value={idea}
        aria-describedby="themepack-idea-count"
        aria-invalid={overLimit || undefined}
        onChange={(e) => onIdeaChange(e.target.value)}
        placeholder="Example: Cozy reading nook with a warm lamp, a reading chair, and a Relaxed Reading moodlet"
        disabled={!composing}
        className="w-full resize-y rounded-xl border border-input bg-background px-3.5 py-2.5 text-[0.9375rem] leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
      />
      <p id="themepack-idea-count" className={overLimit ? 'text-xs text-severity-stop' : 'text-xs text-muted-foreground'}>
        {overLimit ? `That’s a bit long. Try to keep it under ${MAX_PACK_IDEA_CHARS.toLocaleString()} letters.` : `${chars.toLocaleString()} of ${MAX_PACK_IDEA_CHARS.toLocaleString()} letters`}
      </p>

      {composing && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Need a starting point?</span>
          {PACK_EXAMPLE_IDEAS.map((example) => (
            <Button key={example.label} variant="outline" size="sm" onClick={() => onIdeaChange(example.idea)}>
              {example.label}
            </Button>
          ))}
        </div>
      )}

      {checkError && (
        <Alert variant="warn">
          <AlertTitle>Sims Helper couldn’t check your idea</AlertTitle>
          <AlertDescription>Nothing was sent. Try again in a moment.</AlertDescription>
        </Alert>
      )}

      {step.phase === 'done' && <Outcome outcome={step.outcome} onAskTyler={onAskTyler} />}

      {composing && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!canCheck} onClick={onCheck}>
            Check my idea
          </Button>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Info className="size-3.5" aria-hidden="true" />
            Checking is free. Nothing is sent until you click Plan my pack.
          </span>
        </div>
      )}

      {step.phase === 'checking' && (
        <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Checking your idea…
        </p>
      )}

      {step.phase === 'confirm' && <Confirm preview={step.preview} onPlan={onPlan} onChangeIdea={onChangeIdea} onAskTyler={onAskTyler} />}

      {step.phase === 'planning' && (
        <div
          role="status"
          className="motion-ai-shimmer motion-expand-enter flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 p-4"
        >
          <span className="inline-flex items-center gap-2 text-sm text-foreground">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            <StatusText text="Planning your pack… This can take a few minutes." />
          </span>
          <Button variant="outline" size="sm" onClick={onCancelPlan}>
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Cancel
          </Button>
        </div>
      )}
    </Card>
  )
}
