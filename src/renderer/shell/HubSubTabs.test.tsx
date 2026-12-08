import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { renderHubShell } from './test-utils.tsx'

const ALL_FLAGS = {
  fixes: true,
  ccInspector: true,
  playSets: true,
  saveCopies: true,
  share: true,
  maker: true,
  studio3d: true,
  themePack: true,
  requests: true
} as const

afterEach(() => {
  cleanup()
})

describe('HubSubTabs', () => {
  it('hides Section nav on single-screen hubs and non-hub screens', () => {
    const screens = [
      'patch-day', 'history', 'about', 'ai-helpers', 'key-setup', 'start', 'welcome', 'setup-wizard', 'pick-folder'
    ] as const
    for (const routeScreen of screens) {
      renderHubShell(render, { initialRoute: { screen: routeScreen }, flags: ALL_FLAGS })
      expect(screen.queryByRole('navigation', { name: 'Section' }), routeScreen).toBeNull()
      cleanup()
    }
  })

  it('shows the single-tab Section nav on Saves while SHARE_READY is false', () => {
    renderHubShell(render, {
      initialRoute: { screen: 'save-copies' },
      flags: { ...ALL_FLAGS, share: false }
    })

    const section = screen.getByRole('navigation', { name: 'Section' })
    const tabs = within(section).getAllByRole('button')
    expect(tabs.map((b) => b.textContent)).toEqual(['Save copies'])
    expect(tabs[0]).toHaveAttribute('aria-current', 'page')
  })

  it('highlights the owning sub-tab with aria-current="page" on deeper screens', () => {
    const cases = [
      { screen: 'send-to-tyler', expectedTab: 'Check-up' },
      { screen: 'fifty-fifty', expectedTab: 'Check-up' },
      { screen: 'ask-for-help', expectedTab: 'Check-up' },
      { screen: 'share-settings', expectedTab: 'Share saves' },
      { screen: 'ask-tyler-setup', expectedTab: 'Ask Tyler for a mod' }
    ] as const

    for (const { screen: routeScreen, expectedTab } of cases) {
      renderHubShell(render, { initialRoute: { screen: routeScreen }, flags: ALL_FLAGS })
      const section = screen.getByRole('navigation', { name: 'Section' })
      expect(within(section).getByRole('button', { name: expectedTab })).toHaveAttribute('aria-current', 'page')
      cleanup()
    }
  })

  it('replaces top when switching sibling tabs so Back returns to the route before the hub', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' }, flags: ALL_FLAGS })

    act(() => {
      getNav().go({ screen: 'mods' })
    })
    expect(screen.getByRole('button', { name: 'Back to What happened?' })).toBeInTheDocument()

    const section = screen.getByRole('navigation', { name: 'Section' })
    await user.click(within(section).getByRole('button', { name: 'Custom content' }))

    expect(getNav().route).toEqual({ screen: 'cc-inspector' })
    expect(within(section).getByRole('button', { name: 'Custom content' })).toHaveAttribute('aria-current', 'page')
    // Back goes to what-happened, NOT to mods.
    const backBtn = screen.getByRole('button', { name: 'Back to What happened?' })
    await user.click(backBtn)
    expect(getNav().route).toEqual({ screen: 'what-happened' })
  })

  it('pops instead of pushing when clicking the parent sub-tab from a deeper screen', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' }, flags: ALL_FLAGS })

    act(() => {
      getNav().go({ screen: 'check-up' })
    })
    act(() => {
      getNav().go({ screen: 'send-to-tyler' })
    })

    const section = screen.getByRole('navigation', { name: 'Section' })
    await user.click(within(section).getByRole('button', { name: 'Check-up' }))

    expect(getNav().route).toEqual({ screen: 'check-up' })
    expect(screen.getByRole('button', { name: 'Back to What happened?' })).toBeInTheDocument()
  })

  it('remembers lastSub per hub across hub visits', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'mods' }, flags: ALL_FLAGS })

    await user.click(within(screen.getByRole('navigation', { name: 'Section' })).getByRole('button', { name: 'Custom content' }))
    expect(getNav().route).toEqual({ screen: 'cc-inspector' })

    const primary = screen.getByRole('navigation', { name: 'Primary' })
    await user.click(within(primary).getByRole('button', { name: 'History' }))
    expect(getNav().route).toEqual({ screen: 'history' })

    await user.click(within(primary).getByRole('button', { name: 'Mods & CC' }))
    expect(getNav().route).toEqual({ screen: 'cc-inspector' })
  })
})
