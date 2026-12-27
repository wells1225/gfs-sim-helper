import { useEffect, useRef } from 'react'

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  const editableAncestor = target.closest('[contenteditable]')
  if (editableAncestor && editableAncestor.getAttribute('contenteditable') !== 'false') return true
  return false
}

function hasOpenModal(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null
}

export interface UseShellKeysOptions {
  disabled: boolean
  canGoBack: boolean
  onBack: () => void
}

/**
 * Shell navigation shortcuts:
 * - Alt+Left -> Back (ignored while disabled, in editable inputs, with an open modal, or if defaultPrevented)
 * - Mouse back button (mouseup button === 3) -> Back (ignored while disabled or with an open modal)
 *
 * Note: Ctrl/Cmd+Shift+K stays owned by App.tsx outside the HUBS_READY branch so it never double-fires.
 */
export function useShellKeys({ disabled, canGoBack, onBack }: UseShellKeysOptions): void {
  const disabledRef = useRef(disabled)
  const canGoBackRef = useRef(canGoBack)
  const onBackRef = useRef(onBack)
  disabledRef.current = disabled
  canGoBackRef.current = canGoBack
  onBackRef.current = onBack

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (disabledRef.current || !canGoBackRef.current) return
      if (event.defaultPrevented) return
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowLeft') return
      if (isEditableElement(document.activeElement) || isEditableElement(event.target)) return
      if (hasOpenModal()) return

      event.preventDefault()
      onBackRef.current()
    }

    const onMouseUp = (event: MouseEvent) => {
      if (disabledRef.current || !canGoBackRef.current) return
      if (event.button !== 3) return
      if (hasOpenModal()) return

      event.preventDefault()
      onBackRef.current()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])
}
