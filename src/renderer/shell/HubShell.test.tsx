import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Route } from '../nav.tsx'
import { HUB_OF, TITLE_OF } from './hubs.ts'
import { renderHubShell, TEST_FOOTER } from './test-utils.tsx'

afterEach(() => {
  cleanup()
})

describe('HubShell', () => {
  it('mounts all 27 routes with banners and footer and adds no shell <main> element', () => {
    const allScreens = Object.keys(HUB_OF) as Route['screen'][]
    expect(allScreens).toHaveLength(27)

    for (const screenName of allScreens) {
      const { container } = renderHubShell(render, {
        initialRoute: { screen: screenName } as Route,
        banners: { recovery: <div role="alert">Recovery done</div> },
        renderScreen: (route) => <section data-testid="screen-body">{TITLE_OF[route.screen]}</section>
      })

      expect(screen.getByRole('alert')).toHaveTextContent('Recovery done')
      expect(screen.getByText(TEST_FOOTER)).toBeInTheDocument()
      expect(screen.getByTestId('screen-body')).toHaveTextContent(TITLE_OF[screenName])
      const frame = document.getElementById('screen')!
      expect(frame.tagName).toBe('DIV')
      expect(frame).toHaveAttribute('aria-label', TITLE_OF[screenName])
      // Shell itself owns no <main> element.
      expect(container.querySelectorAll('main')).toHaveLength(0)
      cleanup()
    }
  })

  it.each(['start', 'welcome'] as const)('locks the brand on %s while keeping the hubs accessible', initial => {
    renderHubShell(render, { initialRoute: { screen: initial } })
    expect(screen.getByRole('button', { name: 'Sims Helper home' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Home' })).toBeEnabled()
  })

  it('keeps one stage and alternates the phase only on screen changes', () => {
    const { getNav, rerenderShell } = renderHubShell(render)
    const brand = screen.getByRole('button', { name: 'Sims Helper home' })
    const stage = screen.getByTestId('screen-stage')
    expect(stage).toHaveClass('motion-page-enter-a')
    act(() => getNav().go({ screen: 'mods', query: 'lamp' }))
    expect(stage).toHaveClass('motion-page-enter-b')
    act(() => getNav().go({ screen: 'mods', query: 'rug' }))
    expect(stage).toHaveClass('motion-page-enter-b')
    fireEvent.click(brand)
    fireEvent.click(brand)
    expect(brand).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('screen-stage')).toBe(stage)
    expect(stage).toHaveClass('motion-page-enter-a')
    expect(getNav().canGoBack).toBe(false)
    rerenderShell({ recoveryPending: true })
    expect(brand).toBeDisabled()
  })

  it('gates screen, banners, playButton, and all buttons while recoveryPending is true, then hands off cleanly', () => {
    const { rerenderShell } = renderHubShell(render, {
      initialRoute: { screen: 'send-to-tyler' },
      recoveryPending: true,
      recoveryWait: (
        <div role="status" aria-live="polite">
          Checking your last session...
        </div>
      ),
      banners: {
        recovery: <div role="alert">Recovery done</div>
      }
    })

    expect(screen.getByRole('status')).toHaveTextContent('Checking your last session...')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Play The Sims 4' })).toBeNull()
    expect(document.getElementById('screen')).toBeNull()
    for (const btn of screen.getAllByRole('button')) {
      expect(btn).toBeDisabled()
    }

    rerenderShell({ recoveryPending: false })

    expect(screen.queryByText('Checking your last session...')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Recovery done')
    expect(screen.getByRole('button', { name: 'Play The Sims 4' })).toBeEnabled()
    expect(document.getElementById('screen')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Back to Check-up' })).toBeEnabled()
  })
})
