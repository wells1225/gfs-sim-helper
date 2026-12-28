import { Box } from 'lucide-react'
import { useId } from 'react'
import { Button } from '../components/ui/button.tsx'
import { DESCRIBE_WORDS_AT_MOST } from '../studio3d/describe/words.ts'

export interface PcCheckCardProps {
  prompt: string
  disabled: boolean
  onOpen(): void
  onSetup(): void
}

/** The setup guide owns PC checks. Make furniture owns the builder and optional downloads. */
export function PcCheckCard({ prompt, disabled, onOpen, onSetup }: PcCheckCardProps) {
  const descriptionId = useId()
  // Describe it slices the initial text by UTF-16 length. Never leave her draft with only part of it.
  const tooLong = prompt.length > DESCRIBE_WORDS_AT_MOST

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || tooLong}
          aria-describedby={descriptionId}
          onClick={onOpen}
        >
          <Box className="size-4" strokeWidth={1.75} aria-hidden="true" />
          Open Make furniture
        </Button>
        {!prompt && (
          <Button variant="link" size="sm" className="px-0" disabled={disabled} onClick={onSetup}>
            Optional PC setup
          </Button>
        )}
      </div>
      <div id={descriptionId} className="space-y-1 text-sm">
        <p>Choose <strong>Build your own</strong> for free on this PC. No key, sign-in or download needed.</p>
        {tooLong ? (
          <p className="font-medium text-severity-warn">
            Shorten your idea to {DESCRIBE_WORDS_AT_MOST.toLocaleString()} characters or fewer so it fits in Describe it.
          </p>
        ) : prompt ? (
          <p className="text-muted-foreground">
            Your idea opens in <strong>Describe it</strong>. Nothing is sent or charged when you open it.
            Creating with Claude is optional and can cost money.
          </p>
        ) : (
          <p className="text-muted-foreground">PC setup is for extra 3D tools. Nothing downloads automatically.</p>
        )}
      </div>
    </div>
  )
}
