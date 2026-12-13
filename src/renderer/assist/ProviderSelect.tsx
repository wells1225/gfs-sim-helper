import { Check, ChevronDown, Cpu, Sparkles, Wand2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { AssistProvider } from '../../shared/model.ts'
import { cn } from '@/lib/utils'
import { Badge } from '../components/ui/badge.tsx'
import './assist.css'

export interface ProviderOption {
  value: AssistProvider
  name: string
  subtitle: string
  statusText: string
  disabled: boolean
}

export interface ProviderSelectProps {
  label?: string
  value: AssistProvider
  options: readonly ProviderOption[]
  disabled?: boolean
  onChange: (provider: AssistProvider) => void
}

function ProviderIcon({ provider }: { provider: AssistProvider }) {
  switch (provider) {
    case 'chatgpt':
      return <Sparkles className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    case 'claude':
      return <Cpu className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    case 'muse':
      return <Wand2 className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
  }
}

function findNextEnabled(options: readonly ProviderOption[], from: number, step: 1 | -1): number {
  const count = options.length
  if (count === 0) return -1
  for (let offset = 1; offset <= count; offset += 1) {
    const idx = (from + step * offset + count) % count
    if (!options[idx]?.disabled) return idx
  }
  return -1
}

function findBoundaryEnabled(options: readonly ProviderOption[], fromEnd: boolean): number {
  if (fromEnd) {
    for (let i = options.length - 1; i >= 0; i -= 1) {
      if (!options[i]?.disabled) return i
    }
    return -1
  }
  return options.findIndex((option) => !option.disabled)
}

/**
 * Accessible select-only combobox for choosing an AI helper.
 * Changing selection updates local choice only; it never triggers sends or fallbacks.
 */
export function ProviderSelect({
  label = 'AI helper',
  value,
  options,
  disabled = false,
  onChange
}: ProviderSelectProps) {
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const labelId = useId()
  const listboxId = useId()

  const selectedIndex = options.findIndex((option) => option.value === value)
  const selected = options[selectedIndex] ?? options[0]

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  const openMenu = (preferredIndex?: number) => {
    if (disabled) return
    const currentEnabled = selectedIndex >= 0 && !options[selectedIndex]?.disabled ? selectedIndex : -1
    const fallback = currentEnabled >= 0 ? currentEnabled : findBoundaryEnabled(options, false)
    const next = preferredIndex !== undefined && !options[preferredIndex]?.disabled ? preferredIndex : fallback
    setHighlightedIndex(next)
    setOpen(true)
  }

  const commit = (option: ProviderOption | undefined) => {
    if (!option || option.disabled) return
    setOpen(false)
    if (option.value !== value) onChange(option.value)
    triggerRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault()
        if (!open) {
          openMenu()
        } else {
          const next = findNextEnabled(options, highlightedIndex < 0 ? -1 : highlightedIndex, 1)
          if (next >= 0) setHighlightedIndex(next)
        }
        break
      }
      case 'ArrowUp': {
        event.preventDefault()
        if (!open) {
          openMenu()
        } else {
          const prev = findNextEnabled(options, highlightedIndex < 0 ? 0 : highlightedIndex, -1)
          if (prev >= 0) setHighlightedIndex(prev)
        }
        break
      }
      case 'Home': {
        if (!open) return
        event.preventDefault()
        const first = findBoundaryEnabled(options, false)
        if (first >= 0) setHighlightedIndex(first)
        break
      }
      case 'End': {
        if (!open) return
        event.preventDefault()
        const last = findBoundaryEnabled(options, true)
        if (last >= 0) setHighlightedIndex(last)
        break
      }
      case 'Enter':
      case ' ': {
        event.preventDefault()
        if (!open) {
          openMenu()
        } else if (highlightedIndex >= 0) {
          commit(options[highlightedIndex])
        } else {
          setOpen(false)
        }
        break
      }
      case 'Escape': {
        if (!open) return
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
        break
      }
      case 'Tab': {
        if (open) setOpen(false)
        break
      }
    }
  }

  const activeOption = open && highlightedIndex >= 0 ? options[highlightedIndex] : undefined
  const activeOptionId = activeOption ? `${listboxId}-opt-${activeOption.value}` : undefined

  if (!selected) return null

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1.5">
      <span id={labelId} className="text-sm font-medium text-foreground">
        {label}
      </span>

      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-labelledby={labelId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeOptionId}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
        className={cn(
          'assist-dropdown-trigger flex w-full items-center justify-between gap-3 rounded-lg border border-input bg-card px-3 py-2.5 text-left text-sm text-foreground shadow-xs disabled:pointer-events-none disabled:opacity-50 cursor-pointer'
        )}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <ProviderIcon provider={selected.value} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium leading-snug">{selected.name}</span>
            <span className="truncate text-xs text-muted-foreground">{selected.subtitle}</span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <Badge variant={selected.disabled ? 'secondary' : 'ok'}>{selected.statusText}</Badge>
          <ChevronDown
            className="assist-chevron size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      </button>

      <div
        id={listboxId}
        role="listbox"
        aria-labelledby={labelId}
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open}
        inert={!open || undefined}
        className="assist-dropdown-panel absolute top-full right-0 left-0 z-20 mt-1.5 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      >
        {options.map((option, index) => {
          const isSelected = option.value === value
          const isHighlighted = index === highlightedIndex
          return (
            <div
              key={option.value}
              id={`${listboxId}-opt-${option.value}`}
              role="option"
              aria-selected={isSelected}
              aria-disabled={option.disabled || undefined}
              data-highlighted={isHighlighted ? 'true' : 'false'}
              data-provider={option.value}
              onMouseEnter={() => {
                if (!option.disabled) setHighlightedIndex(index)
              }}
              onMouseDown={(event) => {
                // Keep focus on trigger so keyboard/screen-reader state stays stable.
                event.preventDefault()
              }}
              onClick={() => commit(option)}
              className={cn(
                'assist-option flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-sm select-none',
                option.disabled ? 'cursor-not-allowed bg-muted/40' : 'cursor-pointer',
                isSelected && !option.disabled && 'bg-accent/60'
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-md',
                    isSelected && !option.disabled
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground'
                  )}
                >
                  <ProviderIcon provider={option.value} />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      'truncate font-medium leading-snug',
                      option.disabled ? 'text-muted-foreground' : 'text-foreground'
                    )}
                  >
                    {option.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{option.subtitle}</span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Badge variant={option.disabled ? 'secondary' : isSelected ? 'ok' : 'outline'}>
                  {option.statusText}
                </Badge>
                <span className="flex size-4 items-center justify-center" aria-hidden="true">
                  {isSelected && <Check className="size-4 text-primary" strokeWidth={2} />}
                </span>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
