export interface SkipToScreenProps {
  disabled: boolean
  onSkip: () => void
}

/** First focusable control in the shell; visually hidden until focused by keyboard. */
export function SkipToScreen({ disabled, onSkip }: SkipToScreenProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSkip}
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:ring-2 focus:ring-ring"
    >
      Skip to screen
    </button>
  )
}
