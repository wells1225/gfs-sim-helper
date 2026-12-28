import { useEffect, useState, type CSSProperties } from 'react'
import { Toaster as Sonner, useSonner, type ToasterProps } from 'sonner'
import { cn } from '@/lib/utils'
import { useOptionalNav } from '../../nav.tsx'

export function Toaster({ className, ...props }: ToasterProps) {
  const screen = useOptionalNav()?.route.screen
  const listScreen = screen === 'history' || screen === 'mods'
  const { toasts } = useSonner()
  const [hadAction, setHadAction] = useState(false)

  // Keep the confirmation in place when the last Undo expires or is clicked.
  useEffect(() => {
    if (!toasts.length) setHadAction(false)
    else if (toasts.some((item) => item.action || item.cancel)) setHadAction(true)
  }, [toasts])

  return (
    <Sonner
      theme="system"
      position="bottom-right"
      className={cn(
        (listScreen || screen === 'check-up') && 'toast-fix-width',
        listScreen && hadAction && 'toast-clear-row-actions',
        className
      )}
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
