import { Switch as SwitchPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-control-border bg-control-border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary forced-colors:border-[ButtonText] forced-colors:data-[state=checked]:bg-[Highlight] forced-colors:disabled:border-[GrayText]',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'pointer-events-none block size-5 rounded-full bg-card shadow-xs transition-transform duration-180 ease-out data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0.5 forced-colors:bg-[ButtonText] forced-colors:data-[state=checked]:bg-[HighlightText]'
        )}
      />
    </SwitchPrimitive.Root>
  )
}
