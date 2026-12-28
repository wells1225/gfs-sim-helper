import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Route } from '../nav.tsx'
import { PARENT_OF, TITLE_OF } from './hubs.ts'
import { routesEqual } from './nav-history.ts'
import { renderHubShell } from './test-utils.tsx'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  cleanup()
})

describe('BackBar and shell back shortcuts', () => {
  it('stays hidden at stack depth 1 when the screen has no parent', () => {
    renderHubShell(render, { initialRoute: { screen: 'what-happened' } })
    expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
  })

  it('shows "Back to <parent title>" for every screen with a PARENT_OF when opened directly', async () => {
    const user = userEvent.setup()
    const screensWithParent = (Object.keys(PARENT_OF) as Route['screen'][]).filter((s) => PARENT_OF[s] !== null)
    expect(screensWithParent.length).toBeGreaterThan(0)

    for (const childScreen of screensWithParent) {
      const parentScreen = PARENT_OF[childScreen]!
      const { getNav } = renderHubShell(render, { initialRoute: { screen: childScreen } as Route })
      const backBtn = screen.getByRole('button', { name: `Back to ${TITLE_OF[parentScreen]}` })
      await user.click(backBtn)
      expect(getNav().route.screen, `${childScreen} -> ${parentScreen}`).toBe(parentScreen)
      cleanup()
    }
  })

  it('restores route params when navigating Back', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' } })

    act(() => {
      getNav().go({ screen: 'ask-tyler', initialText: 'Make homework faster' })
    })
    act(() => {
      getNav().go({ screen: 'history' })
    })

    const backBtn = screen.getByRole('button', { name: 'Back to Ask Tyler for a mod' })
    await user.click(backBtn)
    expect(getNav().route).toEqual({ screen: 'ask-tyler', initialText: 'Make homework faster' })
  })

  it('keeps AI helpers in Back history when choosing a different provider', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'ask-for-help', provider: 'claude' } })
    act(() => getNav().go({ screen: 'ai-helpers' }))
    act(() => getNav().go({ screen: 'ask-for-help', provider: 'chatgpt' }))

    await user.click(screen.getByRole('button', { name: 'Back to AI helpers' }))
    expect(getNav().route).toEqual({ screen: 'ai-helpers' })
    await user.click(screen.getByRole('button', { name: 'Back to Ask for help' }))
    expect(getNav().route).toEqual({ screen: 'ask-for-help', provider: 'claude' })
  })

  it('distinguishes mod searches and reviews while treating identical review contents as the same route', () => {
    const review = { scanId: 'scan-1', groupIds: ['a', 'b'] }
    const mods: Route = { screen: 'mods', review }
    expect(routesEqual({ screen: 'mods', query: 'hair' }, { screen: 'mods', query: 'shirt' })).toBe(false)
    expect(routesEqual(mods, { screen: 'mods' })).toBe(false)
    expect(routesEqual(mods, { screen: 'mods', review: { ...review, scanId: 'scan-2' } })).toBe(false)
    expect(routesEqual(mods, { screen: 'mods', review: { ...review, groupIds: ['a'] } })).toBe(false)
    expect(routesEqual(mods, { screen: 'mods', review: { ...review, groupIds: ['a', 'c'] } })).toBe(false)
    expect(routesEqual(mods, { screen: 'mods', review: { ...review, groupIds: ['a', 'b'] } })).toBe(true)
  })

  it('never turns start or welcome into a Back target after leaving them', () => {
    for (const bootScreen of ['start', 'welcome'] as const) {
      const { getNav } = renderHubShell(render, { initialRoute: { screen: bootScreen } })
      act(() => {
        getNav().go({ screen: 'what-happened' })
      })
      expect(screen.queryByRole('button', { name: /^Back to / }), bootScreen).toBeNull()
      expect(getNav().canGoBack, bootScreen).toBe(false)
      expect(getNav().canGoForward, bootScreen).toBe(false)
      expect(screen.queryByRole('button', { name: /^Forward to / })).toBeNull()
      cleanup()
    }
  })

  it('keeps both boot screens out of history when redirects are batched', () => {
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'start' } })
    act(() => {
      getNav().go({ screen: 'welcome' })
      getNav().go({ screen: 'what-happened' })
    })
    expect(getNav().canGoBack).toBe(false)
    expect(getNav().canGoForward).toBe(false)
    expect(screen.queryByRole('button', { name: /^(Back|Forward) to / })).toBeNull()
  })

  it('handles Alt+Left and ignores it inside editable controls, open modals, defaultPrevented, or while pending', () => {
    const { getNav, rerenderShell } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      renderScreen: (route) => (
        <main>
          <h1>{TITLE_OF[route.screen]}</h1>
          <textarea aria-label="Notes" />
        </main>
      )
    })

    act(() => {
      getNav().go({ screen: 'mods' })
    })

    // Ignored when focus is inside a textarea.
    const textarea = screen.getByLabelText('Notes')
    textarea.focus()
    fireEvent.keyDown(textarea, { key: 'ArrowLeft', altKey: true })
    expect(getNav().route.screen).toBe('mods')

    // Ignored when an aria-modal dialog is open.
    textarea.blur()
    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    expect(getNav().route.screen).toBe('mods')
    modal.remove()

    // Ignored while recoveryPending is true.
    rerenderShell({ recoveryPending: true })
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    expect(getNav().route.screen).toBe('mods')
    rerenderShell({ recoveryPending: false })

    // Ignored if defaultPrevented.
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true })
    ev.preventDefault()
    window.dispatchEvent(ev)
    expect(getNav().route.screen).toBe('mods')

    // Works normally.
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    expect(getNav().route.screen).toBe('what-happened')
  })

  it('handles mouse back button (button 3) and ignores it with an open modal', () => {
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' } })

    act(() => {
      getNav().go({ screen: 'mods' })
    })

    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)
    fireEvent.mouseUp(window, { button: 3 })
    expect(getNav().route.screen).toBe('mods')
    modal.remove()

    fireEvent.mouseUp(window, { button: 3 })
    expect(getNav().route.screen).toBe('what-happened')
  })

  it('caps the shell at 20 entries, walking both directions with the original query parameters', () => {
    const { getNav } = renderHubShell(render)
    for (let i = 0; i < 25; i++) act(() => getNav().go({ screen: 'mods', query: String(i) }))
    for (let i = 23; i >= 5; i--) {
      fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
      expect(getNav().route).toEqual({ screen: 'mods', query: String(i) })
    }
    expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
    for (let i = 6; i < 25; i++) {
      fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
      expect(getNav().route).toEqual({ screen: 'mods', query: String(i) })
    }
    expect(screen.queryByRole('button', { name: /^Forward to / })).toBeNull()
  })

  it('discards Forward when reselecting Home or replacing a sibling tab', () => {
    const { getNav } = renderHubShell(render)
    for (const name of ['Home', 'Check-up']) {
      act(() => getNav().go({ screen: 'history' }))
      fireEvent.mouseUp(window, { button: 3 })
      expect(getNav().canGoForward).toBe(true)
      fireEvent.click(screen.getByRole('button', { name }))
      expect(getNav().canGoForward).toBe(false)
      expect(screen.queryByRole('button', { name: /^Forward to / })).toBeNull()
      fireEvent.mouseUp(window, { button: 4 })
      expect(getNav().route.screen).toBe(name === 'Home' ? 'what-happened' : 'check-up')
    }
  })

  it('preserves fallback route details and gates Forward during recovery', () => {
    const initialRoute = { screen: 'send-to-tyler', folderPath: 'fake-folder' } as const
    const { getNav, rerenderShell } = renderHubShell(render, { initialRoute })
    fireEvent.mouseUp(window, { button: 3 })
    rerenderShell({ recoveryPending: true })
    expect(screen.getByRole('button', { name: 'Forward to Send to Tyler' })).toBeDisabled()
    fireEvent.mouseUp(window, { button: 4 })
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    expect(getNav().route.screen).toBe('check-up')
    rerenderShell({ recoveryPending: false })
    fireEvent.mouseUp(window, { button: 4 })
    expect(getNav().route).toBe(initialRoute)
  })

  it.each(['dialog', 'alertdialog', 'menu'])('leaves both directions to an open %s', role => {
    const { getNav } = renderHubShell(render)
    act(() => getNav().go({ screen: 'about' }))
    act(() => getNav().go({ screen: 'history' }))
    act(() => getNav().back())
    const overlay = document.createElement('div')
    overlay.setAttribute('role', role)
    screen.getByTestId('screen-stage').appendChild(overlay)
    for (const [key, button] of [['ArrowLeft', 3], ['ArrowRight', 4]] as const) {
      fireEvent.keyDown(window, { key, altKey: true })
      expect(getNav().route.screen).toBe('about')
      fireEvent.mouseUp(window, { button })
      expect(getNav().route.screen).toBe('about')
    }
    overlay.hidden = true
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    expect(getNav().route.screen).toBe('history')
  })

  it('ignores editable targets, editable focus and prevented events for both shortcuts', () => {
    const { getNav } = renderHubShell(render)
    act(() => getNav().go({ screen: 'about' }))
    act(() => getNav().go({ screen: 'history' }))
    act(() => getNav().back())
    const stage = screen.getByTestId('screen-stage')
    for (const tag of ['input', 'textarea', 'select', 'div']) {
      const field = document.createElement(tag)
      if (tag === 'div') field.setAttribute('contenteditable', 'true')
      stage.appendChild(field)
      for (const [key, button] of [['ArrowLeft', 3], ['ArrowRight', 4]] as const) {
        fireEvent.keyDown(field, { key, altKey: true })
        expect(getNav().route.screen).toBe('about')
        fireEvent.mouseUp(field, { button })
        expect(getNav().route.screen).toBe('about')
        field.focus()
        fireEvent.keyDown(window, { key, altKey: true })
        expect(getNav().route.screen).toBe('about')
        fireEvent.mouseUp(window, { button })
        field.blur()
        expect(getNav().route.screen).toBe('about')
      }
      field.remove()
    }
    const ev = new MouseEvent('mouseup', { button: 4, cancelable: true })
    ev.preventDefault()
    fireEvent(window, ev)
    expect(getNav().route.screen).toBe('about')
  })

  it('scrolls to top on push and restores saved scrollY after two rAFs on Back', async () => {
    const user = userEvent.setup()
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const rafCallbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    vi.stubGlobal('scrollY', 340)

    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' } })

    const mods: Route = { screen: 'mods', query: 'desk', review: { scanId: 'scan1', groupIds: ['a', 'b'] } }
    // Push saves 340 and scrolls to 0.
    act(() => getNav().go(mods))
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    vi.stubGlobal('scrollY', 125)
    scrollTo.mockClear()

    // Back restores 340 after two animation frames.
    await user.click(screen.getByRole('button', { name: 'Back to What happened?' }))
    expect(scrollTo).not.toHaveBeenCalled()

    act(() => {
      const first = rafCallbacks.shift()
      first?.(16)
    })
    expect(scrollTo).not.toHaveBeenCalled()

    act(() => {
      const second = rafCallbacks.shift()
      second?.(32)
    })
    expect(scrollTo).toHaveBeenCalledWith(0, 340)

    vi.stubGlobal('scrollY', 510)
    scrollTo.mockClear()
    await user.click(screen.getByRole('button', { name: 'Forward to Your mods' }))
    expect(getNav().route).toBe(mods)
    act(() => rafCallbacks.shift()?.(48))
    expect(scrollTo).not.toHaveBeenCalled()
    act(() => rafCallbacks.shift()?.(64))
    expect(scrollTo).toHaveBeenCalledWith(0, 125)

    fireEvent.mouseUp(window, { button: 3 })
    act(() => rafCallbacks.shift()?.(80))
    act(() => rafCallbacks.shift()?.(96))
    expect(scrollTo).toHaveBeenLastCalledWith(0, 510)
  })
})
