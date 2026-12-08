import { Progress as ProgressPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Progress({
  className,
  value,
  quiet = false,
  ...props
}: ComponentProps<typeof ProgressPrimitive.Root> & {
  /** Skip active shimmer sheen during heavy local GPU/AI jobs to avoid wasted animation work. */
  quiet?: boolean
}) {
  const clamped = typeof value === 'number' ? Math.max(0, Math.min(100, value)) : null
  const activeDeterminate = clamped !== null && clamped > 0 && clamped < 100 && !quiet
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={clamped}
      className={cn(
        'relative h-2.5 w-full overflow-hidden rounded-full bg-secondary forced-colors:border forced-colors:border-[CanvasText]',
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          'h-full w-full flex-1 rounded-full bg-primary transition-transform duration-300 ease-out forced-colors:bg-[Highlight]',
          clamped === null && !quiet && 'motion-progress-indeterminate opacity-80',
          clamped === null && quiet && 'opacity-70',
          activeDeterminate && 'motion-progress-sheen'
        )}
        style={
          clamped === null
            ? quiet
              ? { transform: 'translateX(-40%)' }
              : undefined
            : { transform: `translateX(-${100 - clamped}%)` }
        }
      />
    </ProgressPrimitive.Root>
  )
}
