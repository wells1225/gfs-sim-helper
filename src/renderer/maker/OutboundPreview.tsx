import { ShieldCheck } from 'lucide-react'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion.tsx'

export interface OutboundRow {
  label: string
  value: string
}

export interface OutboundPreviewProps {
  rows: readonly OutboundRow[]
  note: string
  text: string
  testId: string
  exactLabel: string
}

/** What will be sent, in plain words first, with the exact message one click away. */
export function OutboundPreview({ rows, note, text, testId, exactLabel }: OutboundPreviewProps) {
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2 rounded-lg bg-muted/50 px-4 py-3 text-[0.9375rem] leading-relaxed">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
            <dt className="shrink-0 text-sm font-medium text-muted-foreground sm:w-36">{row.label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>

      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <ShieldCheck className="mt-px size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
        <span>{note}</span>
      </p>

      <Accordion type="single" collapsible>
        <AccordionItem value="exact" className="border-b-0">
          <AccordionTrigger className="py-1.5 text-xs">View exact message being sent</AccordionTrigger>
          <AccordionContent>
            <pre
              data-testid={testId}
              role="region"
              aria-label={exactLabel}
              tabIndex={0}
              className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/60 p-3 font-mono text-xs leading-relaxed text-foreground/90"
            >
              {text}
            </pre>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
