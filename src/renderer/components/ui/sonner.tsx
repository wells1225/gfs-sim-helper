import type { CSSProperties } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { cn } from '@/lib/utils'
import { useOptionalNav } from '../../nav.tsx'

export function Toaster({ className, ...props }: ToasterProps) {
  const screen = useOptionalNav()?.route.screen
  return (
    <Sonner
      theme="system"
      position="bottom-right"
      className={cn((screen === 'history' || screen === 'mods') && 'toast-clear-row-actions', className)}
      duration={5000}
      toastOptions={{
        classNames: {
          toast: 'rounded-xl border border-border bg-card text-card-foreground shadow-md',
          description: 'text-sm text-muted-foreground',
          actionButton:
            'rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          cancelButton:
            'rounded-md bg-secondary px-3 py-1.5 text-sm font-medium text-secondary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
        }
      }}
      style={
        {
          '--normal-bg': 'var(--card)',
          '--normal-text': 'var(--card-foreground)',
          '--normal-border': 'var(--border)'
        } as CSSProperties
      }
      {...props}
    />
  )
}
