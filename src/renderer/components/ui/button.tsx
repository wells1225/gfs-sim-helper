import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 max-w-full whitespace-normal rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring text-[0.9375rem] font-medium transition-[color,background-color,box-shadow,translate] duration-150 disabled:pointer-events-none disabled:opacity-50 forced-colors:aria-[current]:underline forced-colors:aria-[current]:underline-offset-4 forced-colors:disabled:border-[GrayText] forced-colors:disabled:text-[GrayText] [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 cursor-pointer',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-xs hover:bg-primary/95 hover:shadow-md forced-colors:border forced-colors:border-[ButtonText]',
        destructive:
          'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90 forced-colors:border forced-colors:border-[ButtonText]',
        outline:
          'border border-control-border bg-card text-foreground shadow-xs hover:shadow-sm hover:bg-accent hover:text-accent-foreground forced-colors:border-[ButtonText]',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-secondary/80 forced-colors:border forced-colors:border-[ButtonText]',
        ghost:
          'hover:bg-accent hover:text-accent-foreground forced-colors:border forced-colors:border-[ButtonText]',
        link: 'text-primary underline-offset-4 hover:underline forced-colors:border forced-colors:border-[ButtonText]'
      },
      size: {
        default: 'min-h-10 px-4 py-2',
        sm: 'min-h-8 rounded-lg px-3 text-sm',
        lg: 'min-h-11 px-6',
        icon: 'size-9'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }

export function Button({ className, variant, size, asChild = false, type = 'button', ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      data-slot="button"
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}
