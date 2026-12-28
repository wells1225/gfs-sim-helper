import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi } from '../testing/fake-api.ts'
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

describe('HubNav and AboutButton', () => {
  it('renders all six hub labels in order on a single row without flex-wrap', () => {
    renderHubShell(render, { initialRoute: { screen: 'what-happened' }, flags: ALL_FLAGS })

    const primary = screen.getByRole('navigation', { name: 'Primary' })
    expect(primary.className).not.toContain('flex-wrap')

    const buttons = within(primary).getAllByRole('button')
    expect(screen.queryByRole('button', { name: 'AI helpers' })).toBeNull()
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Home',
      'Patch Day',
      'Mods & CC',
      'Saves',
      'Create',
      'History'
    ])
  })

  it('scrolls to the row edges for the first and last enabled hubs and uses nearest for middle hubs', () => {
    renderHubShell(render, { flags: ALL_FLAGS })
    const row = screen.getByRole('navigation', { name: 'Primary' })
    Object.defineProperties(row, { clientWidth: { value: 389 }, scrollWidth: { value: 455 } })
    const hubs = within(row).getAllByRole('button')
    hubs.at(-1)!.focus()
    expect(row.scrollLeft).toBe(66)
    hubs[0]!.focus()
    expect(row.scrollLeft).toBe(0)
    hubs[2]!.scrollIntoView = vi.fn()
    hubs[2]!.focus()
    expect(hubs[2]!.scrollIntoView).toHaveBeenCalledWith({ inline: 'nearest', block: 'nearest' })
    hubs[0]!.setAttribute('disabled', '')
    hubs.at(-1)!.setAttribute('disabled', '')
    hubs.at(-2)!.focus()
    expect(row.scrollLeft).toBe(66)
    hubs[1]!.focus()
    expect(row.scrollLeft).toBe(0)
  })

  it.each(['Primary', 'Section'])('moves focus in %s without activating entries or removing Tab stops', name => {
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'mods' }, flags: ALL_FLAGS })
    const row = screen.getByRole('navigation', { name })
    const buttons = within(row).getAllByRole('button')
    expect(buttons.every(button => button.tabIndex === 0)).toBe(true)
    expect(buttons.every(button => button.classList.contains('motion-nav-item'))).toBe(true)
    const first = buttons[0]!
    const last = buttons.at(-1)!
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight', shiftKey: true })
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(buttons[1]).toHaveFocus()
    fireEvent.keyDown(buttons[1]!, { key: 'End' })
    expect(last).toHaveFocus()
    fireEvent.keyDown(last, { key: 'Home' })
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(last).toHaveFocus()
    buttons[1]!.setAttribute('disabled', '')
    fireEvent.keyDown(last, { key: 'Home' })
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(buttons[2]).toHaveFocus()
    expect(getNav().route.screen).toBe('mods')
  })

  it('sets aria-current="true" on tabbed hubs, aria-current="page" on single-screen hubs and About, and none on key-setup', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' }, flags: ALL_FLAGS })

    const primary = screen.getByRole('navigation', { name: 'Primary' })
    expect(within(primary).getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'true')

    await user.click(within(primary).getByRole('button', { name: 'Patch Day' }))
    expect(within(primary).getByRole('button', { name: 'Patch Day' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('navigation', { name: 'Section' })).toBeNull()

    await user.click(within(primary).getByRole('button', { name: 'History' }))
    expect(within(primary).getByRole('button', { name: 'History' })).toHaveAttribute('aria-current', 'page')

    const aboutBtn = within(screen.getByRole('banner')).getByRole('button', { name: 'About' })
    await user.click(aboutBtn)
    expect(aboutBtn).toHaveAttribute('aria-current', 'page')
    expect(primary.querySelector('[aria-current]')).toBeNull()

    act(() => {
      getNav().go({ screen: 'key-setup' })
    })
    expect(aboutBtn).not.toHaveAttribute('aria-current')
    expect(primary.querySelector('[aria-current]')).toBeNull()
  })

  it('keeps AI helpers accessible outside the six hubs when the API is available', async () => {
    const user = userEvent.setup()
    const { getNav, rerenderShell } = renderHubShell(render, { api: fakeApi(), recoveryPending: true })
    const helpers = within(screen.getByRole('banner')).getByRole('button', { name: 'AI helpers' })
    expect(helpers).toBeDisabled()
    rerenderShell({ recoveryPending: false })
    await user.click(helpers)
    expect(getNav().route).toEqual({ screen: 'ai-helpers' })
    expect(helpers).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('navigation', { name: 'Primary' }).querySelector('[aria-current]')).toBeNull()
  })

  it('stays visible and enabled on welcome and pick-folder, and is disabled only while recoveryPending is true', () => {
    for (const firstRunScreen of ['welcome', 'pick-folder'] as const) {
      renderHubShell(render, { initialRoute: { screen: firstRunScreen }, flags: ALL_FLAGS })
      const primary = screen.getByRole('navigation', { name: 'Primary' })
      expect(primary.querySelector('[aria-current]')).toBeNull()
      for (const btn of within(primary).getAllByRole('button')) {
        expect(btn).toBeEnabled()
      }
      expect(within(screen.getByRole('banner')).getByRole('button', { name: 'About' })).toBeEnabled()
      cleanup()
    }

    const { rerenderShell } = renderHubShell(render, {
      initialRoute: { screen: 'what-happened' },
      flags: ALL_FLAGS,
      recoveryPending: true,
      recoveryWait: <div role="status">Checking your last session...</div>
    })
    for (const btn of screen.getAllByRole('button')) {
      expect(btn).toBeDisabled()
    }
    expect(screen.queryByRole('button', { name: 'Play The Sims 4' })).toBeNull()

    rerenderShell({ recoveryPending: false })
    for (const btn of within(screen.getByRole('navigation', { name: 'Primary' })).getAllByRole('button')) {
      expect(btn).toBeEnabled()
    }
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'About' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Play The Sims 4' })).toBeEnabled()
  })

  it('clears the Back stack when a hub button is clicked and always opens what-happened for Home', async () => {
    const user = userEvent.setup()
    const { getNav } = renderHubShell(render, { initialRoute: { screen: 'what-happened' }, flags: ALL_FLAGS })

    act(() => {
      getNav().go({ screen: 'check-up' })
    })
    act(() => {
      getNav().go({ screen: 'send-to-tyler' })
    })
    expect(screen.getByRole('button', { name: 'Back to Check-up' })).toBeInTheDocument()

    // Clicking Home clears Back and lands on what-happened (ignoring lastSub check-up).
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Home' }))
    expect(getNav().route).toEqual({ screen: 'what-happened' })
    expect(getNav().canGoBack).toBe(false)
    expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
  })
})
