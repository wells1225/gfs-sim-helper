import { useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  const editableAncestor = target.closest('[contenteditable]')
  if (editableAncestor && editableAncestor.getAttribute('contenteditable') !== 'false') return true
  return false
}

export function hasOpenOverlay(): boolean {
  return document.querySelector(
    '[aria-modal="true"], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"]:not([hidden])'
  ) !== null
}

/** Move focus within a row without changing the active screen or the normal Tab order. */
export function moveNavFocus(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll('button')).filter(button => !button.disabled)
  const index = buttons.findIndex(button => button === event.target)
  if (index < 0) return
  event.preventDefault()
  const step = event.key === 'ArrowRight' ? 1 : -1
  const wrapped = (index + step + buttons.length) % buttons.length
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : wrapped
  buttons[next]?.focus()
}

export interface UseShellKeysOptions {
  disabled: boolean
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
}

export function useShellKeys({ disabled, canGoBack, canGoForward, onBack, onForward }: UseShellKeysOptions): void {
  useEffect(() => {
    const navigate = (event: KeyboardEvent | MouseEvent, back: boolean) => {
      if (disabled || event.defaultPrevented || !(back ? canGoBack : canGoForward)) return
      if (isEditableElement(document.activeElement) || isEditableElement(event.target) || hasOpenOverlay()) return
      event.preventDefault()
      if (back) onBack()
      else onForward()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') navigate(event, event.key === 'ArrowLeft')
    }
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) navigate(event, event.button === 3)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [disabled, canGoBack, canGoForward, onBack, onForward])
}
