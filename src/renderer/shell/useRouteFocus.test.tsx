import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHubShell } from './test-utils.tsx'
import { findScreenHeading, LATE_HEADING_MS } from './useRouteFocus.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  cleanup()
})

function LoadingScreen({ duration }: { duration: number }) {
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setLoaded(true), duration)
    return () => clearTimeout(id)
  }, [duration])
  return loaded ? <h1>Results</h1> : <div data-slot="card-title">Checking your Sims 4 folder</div>
}

function openLoadingScreen(duration = 20) {
  vi.useFakeTimers()
  const { getNav, unmount } = renderHubShell(render, {
    renderScreen: route => route.screen === 'check-up' ? <LoadingScreen duration={duration} /> : <h1>Home</h1>
  })
  const observe = vi.spyOn(MutationObserver.prototype, 'observe')
  act(() => getNav().go({ screen: 'check-up' }))
  expect(screen.getByText('Checking your Sims 4 folder')).toHaveFocus()
  const root = screen.getByTestId('screen-stage')
  const index = observe.mock.calls.findIndex(([target]) => target === root)
  const observer = observe.mock.contexts[index]
  if (!(observer instanceof MutationObserver)) throw new Error('Expected an observer on #screen')
  const disconnect = vi.spyOn(observer, 'disconnect')
  return { getNav, unmount, disconnect }
}

describe('findScreenHeading and useRouteFocus', () => {
  it('picks h1 > h2 > card-title > root and skips hidden, aria-hidden, and dialog elements', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <h1 hidden>Hidden H1</h1>
      <div aria-hidden="true"><h1>Aria hidden H1</h1></div>
      <div role="dialog"><h1>Dialog H1</h1></div>
      <div role="alertdialog"><h1>Alert title</h1></div>
      <div role="menu"><h1>Menu title</h1></div>
      <h2 id="real-h2">Real H2</h2>
      <h3 data-slot="card-title">Card Title</h3>
    `
    expect(findScreenHeading(root).id).toBe('real-h2')

    root.innerHTML = `<h3 id="ct" data-slot="card-title">About Sims Helper</h3>`
    expect(findScreenHeading(root).id).toBe('ct')

    root.innerHTML = `<p>Loading...</p>`
    expect(findScreenHeading(root)).toBe(root)
  })

  it('aligns the stage when navigation starts below a scrolled-away header', () => {
    const { getNav } = renderHubShell(render)
    const root = screen.getByTestId('screen-stage')
    root.getBoundingClientRect = () => new DOMRect(0, -250, 430, 860)
    root.scrollIntoView = vi.fn()
    act(() => getNav().go({ screen: 'history' }))
    expect(root.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  })

  it('aligns the stage after leaving a scrolled screen even if a taller header pushes it down', () => {
    const { getNav } = renderHubShell(render)
    const root = screen.getByTestId('screen-stage')
    root.getBoundingClientRect = () => new DOMRect(0, 90, 483, 800)
    root.scrollIntoView = vi.fn()
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.stubGlobal('scrollY', 120)
    act(() => getNav().go({ screen: 'studio3d' }))
    expect(root.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('moves focus from an unmounted loading title to the results heading', async () => {
    openLoadingScreen()
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(screen.getByRole('heading', { name: 'Results' })).toHaveFocus()
  })

  it('follows the focused loading title through a slow scan', async () => {
    const { disconnect } = openLoadingScreen(5000)
    await act(async () => { vi.advanceTimersByTime(4999) })
    expect(disconnect).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('heading', { name: 'Results' })).toHaveFocus()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it.each(['focusin', 'keydown', 'pointerdown'])('gives up focus immediately on %s during a slow scan', async event => {
    const { disconnect } = openLoadingScreen(5000)
    await act(async () => { vi.advanceTimersByTime(2000) })
    expect(disconnect).not.toHaveBeenCalled()
    const title = screen.getByText('Checking your Sims 4 folder')
    if (event === 'focusin') {
      const about = screen.getByRole('button', { name: 'About' })
      about.focus()
      about.blur()
    } else if (event === 'keydown') {
      fireEvent.keyDown(title, { key: 'ArrowDown' })
    } else {
      fireEvent.pointerDown(document.body)
      title.blur()
    }
    expect(disconnect).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(screen.getByRole('heading', { name: 'Results' })).toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
  })

  it.each(['navigation', 'unmount'])('disconnects the loading title observer on %s', action => {
    const { getNav, unmount, disconnect } = openLoadingScreen(5000)
    if (action === 'navigation') act(() => getNav().go({ screen: 'history' }))
    else unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('stops watching an untouched loading title after one minute', async () => {
    const { disconnect } = openLoadingScreen(60_001)
    await act(async () => { vi.advanceTimersByTime(59_999) })
    expect(disconnect).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(disconnect).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('heading', { name: 'Results' })).toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
  })

  it.each([
    { afterTitle: false, gap: LATE_HEADING_MS, upgrade: false },
    { afterTitle: true, gap: LATE_HEADING_MS - 1, upgrade: true },
    { afterTitle: true, gap: LATE_HEADING_MS, upgrade: false }
  ])('limits the empty screen watch to 1500 ms (gap $gap ms, after title $afterTitle)', async ({ afterTitle, gap, upgrade }) => {
    vi.useFakeTimers()
    let content = afterTitle ? <div data-slot="card-title">Checking</div> : <p>Loading</p>
    const { getNav, rerenderShell } = renderHubShell(render, {
      renderScreen: route => route.screen === 'check-up' ? content : <h1>Home</h1>
    })
    act(() => getNav().go({ screen: 'check-up' }))
    if (afterTitle) {
      expect(screen.getByText('Checking')).toHaveFocus()
      await act(async () => { vi.advanceTimersByTime(5000) })
      content = <p>Loading</p>
      await act(async () => { rerenderShell({}) })
    }
    const root = screen.getByTestId('screen-stage')
    expect(root).toHaveFocus()
    await act(async () => { vi.advanceTimersByTime(gap) })
    content = <h1>Results</h1>
    await act(async () => { rerenderShell({}) })
    const heading = screen.getByRole('heading', { name: 'Results' })
    expect(upgrade ? heading : root).toHaveFocus()
  })

  it('stops following the loading title when the user moves focus elsewhere', async () => {
    openLoadingScreen()
    const about = screen.getByRole('button', { name: 'About' })
    about.focus()
    expect(about).toHaveFocus()
    // Even if the user subsequently clears focus, the screen no longer owns it.
    about.blur()
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(screen.getByRole('heading', { name: 'Results' })).toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
  })

  it('does not move focus on cold launch or start redirect, then focuses h1 or card-title on navigation', async () => {
    const user = userEvent.setup()
    document.title = 'Sims Helper'

    const { getNav } = renderHubShell(render, {
      initialRoute: { screen: 'start' },
      renderScreen: (route) => {
        if (route.screen === 'about') {
          return (
            <main>
              <h3 data-slot="card-title">About Sims Helper</h3>
            </main>
          )
        }
        return (
          <main>
            <h1>Heading for {route.screen}</h1>
          </main>
        )
      }
    })

    // Cold launch moves no focus.
    expect(document.activeElement).toBe(document.body)

    // Boot redirect out of 'start' moves no focus.
    act(() => {
      getNav().go({ screen: 'what-happened' })
    })
    expect(document.activeElement).toBe(document.body)

    // Hub click moves focus to the new screen's h1 and announces the screen title without role="status".
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Patch Day' }))
    const patchHeading = screen.getByRole('heading', { name: 'Heading for patch-day' })
    expect(document.activeElement).toBe(patchHeading)
    expect(patchHeading).toHaveAttribute('tabindex', '-1')
    expect(document.title).toBe('Sims Helper')

    // RouteAnnouncer uses aria-live="polite" with no role="status".
    const live = document.querySelector('[aria-live="polite"]')
    expect(live).not.toBeNull()
    expect(live).not.toHaveAttribute('role')
    expect(live?.textContent).toBe('Showing: Patch Day')

    // About has a card-title instead of h1: focus lands on card-title.
    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: 'About' }))
    expect(document.activeElement).toBe(screen.getByText('About Sims Helper'))
    expect(live?.textContent).toBe('Showing: About')
  })

  it('focuses #screen first and upgrades to a late heading arriving within 1500 ms', async () => {
    vi.useFakeTimers()

    function AsyncScreen() {
      const [loaded, setLoaded] = useState(false)
      useEffect(() => {
        const id = setTimeout(() => setLoaded(true), 200)
        return () => clearTimeout(id)
      }, [])
      return <main>{loaded ? <h1>Loaded late heading</h1> : <p>Loading...</p>}</main>
    }

    const { getNav } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      renderScreen: (route) => (route.screen === 'mods' ? <AsyncScreen /> : <main><h1>Start</h1></main>)
    })

    act(() => {
      getNav().go({ screen: 'mods' })
    })

    const screenDiv = document.getElementById('screen')!
    expect(document.activeElement).toBe(screenDiv)

    await act(async () => {
      vi.advanceTimersByTime(250)
      await Promise.resolve()
    })

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Loaded late heading' }))
    expect(LATE_HEADING_MS).toBe(1500)
  })

  it('does not steal focus if a screen focused an element inside #screen on mount', () => {
    function AutoFocusScreen() {
      const inputRef = useRef<HTMLInputElement>(null)
      useEffect(() => {
        inputRef.current?.focus()
      }, [])
      return (
        <main>
          <h1>Search screen</h1>
          <input ref={inputRef} aria-label="Search box" />
        </main>
      )
    }

    const { getNav } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      renderScreen: (route) => (route.screen === 'mods' ? <AutoFocusScreen /> : <main><h1>Home</h1></main>)
    })

    act(() => {
      getNav().go({ screen: 'mods' })
    })

    expect(document.activeElement).toBe(screen.getByLabelText('Search box'))
  })

  it('SkipToScreen focuses the current screen heading', async () => {
    const user = userEvent.setup()
    renderHubShell(render, { initialRoute: { screen: 'what-happened' } })

    const skip = screen.getByRole('button', { name: 'Skip to screen' })
    await user.click(skip)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'What happened?' }))
  })

  it('reveals a focused heading clipped below a short 384px viewport on ordinary navigation with minimum scroll', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('innerHeight', 384)
    vi.stubGlobal('scrollY', 0)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})

    renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      renderScreen: (route) => {
        if (route.screen === 'about') {
          return (
            <main>
              <h3
                data-slot="card-title"
                ref={(el) => {
                  if (el) el.getBoundingClientRect = () => new DOMRect(40, 371.25, 420, 41.25)
                }}
              >
                Sims Helper
              </h3>
            </main>
          )
        }
        return (
          <main>
            <h1>Welcome, Lila</h1>
          </main>
        )
      }
    })

    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: 'About' }))
    const title = screen.getByRole('heading', { name: 'Sims Helper' })
    expect(document.activeElement).toBe(title)
    // Minimum necessary scroll: 412.5 - 384 = 28.5 -> ceil 29 + 8px focus-ring margin = 37px
    expect(scrollTo).toHaveBeenLastCalledWith(0, 37)
  })

  it('SkipToScreen reveals a heading below or above a short viewport and does not jump when already visible', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('innerHeight', 384)
    let currentY = 0
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentY })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => {
      if (typeof y === 'number') currentY = y
    })

    renderHubShell(render, {
      initialRoute: { screen: 'about' },
      renderScreen: () => (
        <main>
          <h3 data-slot="card-title">Sims Helper</h3>
        </main>
      )
    })

    const title = screen.getByRole('heading', { name: 'Sims Helper' })
    // 1. Heading clipped below 384px (780x384 About with game update banner: 356..397)
    title.getBoundingClientRect = () => new DOMRect(40, 356, 700, 41)
    const skip = screen.getByRole('button', { name: 'Skip to screen' })
    await user.click(skip)
    expect(document.activeElement).toBe(title)
    expect(scrollTo).toHaveBeenLastCalledWith(0, 21)

    // 2. Heading already fully visible -> no jump!
    scrollTo.mockClear()
    title.getBoundingClientRect = () => new DOMRect(40, 120, 700, 41)
    await user.click(skip)
    expect(document.activeElement).toBe(title)
    expect(scrollTo).not.toHaveBeenCalled()

    // 3. Heading scrolled above viewport -> scrolls back up just enough
    currentY = 300
    title.getBoundingClientRect = () => new DOMRect(40, -120, 700, 41)
    await user.click(skip)
    expect(document.activeElement).toBe(title)
    expect(scrollTo).toHaveBeenLastCalledWith(0, 172)
  })

  it('reveals a late slow-scan heading below a short viewport only if user has not interacted, and does not override Back scroll restore', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('innerHeight', 384)
    vi.stubGlobal('scrollY', 0)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})

    function SlowBelowFold() {
      const [loaded, setLoaded] = useState(false)
      useEffect(() => {
        const id = setTimeout(() => setLoaded(true), 2500)
        return () => clearTimeout(id)
      }, [])
      return loaded ? (
        <h1
          ref={(el) => {
            if (el) el.getBoundingClientRect = () => new DOMRect(20, 370, 440, 40)
          }}
        >
          Slow results
        </h1>
      ) : (
        <div data-slot="card-title">Checking your Sims 4 folder</div>
      )
    }

    const { getNav } = renderHubShell(render, {
      renderScreen: (route) => (route.screen === 'check-up' ? <SlowBelowFold /> : <h1>Home</h1>)
    })

    act(() => getNav().go({ screen: 'check-up' }))
    scrollTo.mockClear()

    await act(async () => {
      vi.advanceTimersByTime(2500)
    })
    expect(screen.getByRole('heading', { name: 'Slow results' })).toHaveFocus()
    // 410 - 384 = 26 + 8 = 34px minimum scroll
    expect(scrollTo).toHaveBeenLastCalledWith(0, 34)
  })

  it('does not override Back scroll restoration when the destination heading sits below a short viewport', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('innerHeight', 384)
    let currentY = 180
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => currentY })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((_x, y) => {
      if (typeof y === 'number') currentY = y
    })
    const rafs: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafs.push(cb)
      return rafs.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    const { getNav } = renderHubShell(render, {
      initialRoute: { screen: 'about' },
      renderScreen: (route) => (
        <main>
          <h3
            data-slot="card-title"
            ref={(el) => {
              if (el) el.getBoundingClientRect = () => new DOMRect(40, 371.25, 420, 41.25)
            }}
          >
            {route.screen === 'about' ? 'About card' : 'Other card'}
          </h3>
        </main>
      )
    })

    act(() => getNav().go({ screen: 'mods' }))
    currentY = 0
    scrollTo.mockClear()

    await user.click(screen.getByRole('button', { name: 'Back to About' }))
    // Must not jump immediately for reveal; waits for 2 rAFs to restore saved scrollY (180).
    expect(scrollTo).not.toHaveBeenCalled()
    act(() => { rafs.shift()?.(16) })
    expect(scrollTo).not.toHaveBeenCalled()
    act(() => { rafs.shift()?.(32) })
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(0, 180)
  })
})
