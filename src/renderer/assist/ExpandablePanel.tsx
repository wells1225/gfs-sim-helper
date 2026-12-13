import { ChevronDown } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import './assist.css'

export interface ExpandablePanelProps {
  label: string
  openLabel?: string
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  summary?: ReactNode
  children: ReactNode
  className?: string
  triggerClassName?: string
  contentClassName?: string
}

/**
 * Accessible expandable drawer with smooth CSS grid open/close transitions.
 * Collapsed content is marked inert and hidden from assistive tech and keyboard tab order.
 */
export function ExpandablePanel({
  label,
  openLabel,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  summary,
  children,
  className,
  triggerClassName,
  contentClassName
}: ExpandablePanelProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const isOpen = controlledOpen ?? uncontrolledOpen
  const triggerId = useId()
  const panelId = useId()

  const toggle = () => {
    const next = !isOpen
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div className={cn('flex flex-col', className)}>
      <button
        id={triggerId}
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={toggle}
        className={cn(
          'assist-expand-trigger inline-flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer',
          triggerClassName
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span>{isOpen && openLabel ? openLabel : label}</span>
          {summary && <span className="text-xs font-normal text-muted-foreground">{summary}</span>}
        </span>
        <ChevronDown className="assist-chevron size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={triggerId}
        data-open={isOpen ? 'true' : 'false'}
        aria-hidden={!isOpen}
        inert={!isOpen || undefined}
        className="assist-collapse"
      >
        <div className="assist-collapse-inner">
          <div className={cn('pt-2.5 text-sm text-muted-foreground', contentClassName)}>{children}</div>
        </div>
      </div>
    </div>
  )
}
