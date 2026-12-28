// v0.11.0 contract: the back stack in nav.tsx (docs/plan/v0.11.0-patch-day.md). The legacy shell never calls back(),
// so for it go() behaves exactly as before: the route shown is the last one asked for.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { NAV_STACK_MAX, NavProvider, navReducer, useNav, type NavContextValue, type Route } from './nav.tsx'

afterEach(() => {
  cleanup()
})

function mount(initial?: Route) {
  const seen: NavContextValue[] = []
  function Probe() {
    seen.push(useNav())
    return null
  }
  render(
    <NavProvider initial={initial}>
      <Probe />
    </NavProvider>
  )
  return { latest: () => seen[seen.length - 1]!, seen }
}

describe('nav back stack (v0.11.0 contract)', () => {
  it('starts on the initial route with nothing to go back to', () => {
    const nav = mount({ screen: 'check-up' })
    expect(nav.latest().route).toEqual({ screen: 'check-up' })
    expect(nav.latest().canGoBack).toBe(false)
  })

  it('go pushes and back pops, keeping route params', () => {
    const nav = mount({ screen: 'what-happened' })
    const ask: Route = { screen: 'ask-tyler', initialText: 'a lamp' }
    act(() => nav.latest().go(ask))
    act(() => nav.latest().go({ screen: 'history' }))
    expect(nav.latest().route).toEqual({ screen: 'history' })
    expect(nav.latest().canGoBack).toBe(true)
    act(() => nav.latest().back())
    expect(nav.latest().route).toBe(ask)
    act(() => nav.latest().back())
    expect(nav.latest().route).toEqual({ screen: 'what-happened' })
    expect(nav.latest().canGoBack).toBe(false)
  })

  it('replace swaps the top entry instead of pushing', () => {
    const nav = mount({ screen: 'what-happened' })
    act(() => nav.latest().go({ screen: 'mods' }))
    act(() => nav.latest().go({ screen: 'cc-inspector' }, { replace: true }))
    expect(nav.latest().route).toEqual({ screen: 'cc-inspector' })
    act(() => nav.latest().back())
    expect(nav.latest().route).toEqual({ screen: 'what-happened' })
  })

  it('back with one entry uses the fallback when given, and does nothing without one', () => {
    const nav = mount({ screen: 'send-to-tyler' })
    act(() => nav.latest().back())
    expect(nav.latest().route).toEqual({ screen: 'send-to-tyler' })
    act(() => nav.latest().back({ screen: 'check-up' }))
    expect(nav.latest().route).toEqual({ screen: 'check-up' })
    expect(nav.latest().canGoBack).toBe(false)
  })

  it(`keeps at most NAV_STACK_MAX (${NAV_STACK_MAX}) entries, dropping the oldest`, () => {
    expect(NAV_STACK_MAX).toBe(20)
    let stack: readonly Route[] = [{ screen: 'start' }]
    for (let i = 0; i < 30; i += 1) stack = navReducer(stack, { kind: 'go', route: { screen: 'ask-tyler', initialText: String(i) }, replace: false })
    expect(stack).toHaveLength(NAV_STACK_MAX)
    expect(stack[0]).toEqual({ screen: 'ask-tyler', initialText: '10' })
    expect(stack[stack.length - 1]).toEqual({ screen: 'ask-tyler', initialText: '29' })
  })

  it('caps Forward at 20 even after fallback backs and caps Back on the return trip', () => {
    const nav = mount({ screen: 'mods', query: '0' })
    for (let i = 1; i <= 25; i++) act(() => nav.latest().back({ screen: 'mods', query: String(i) }))
    for (let i = 24; i >= 5; i--) {
      expect(nav.latest().canGoForward).toBe(true)
      act(() => nav.latest().forward())
      expect(nav.latest().route).toEqual({ screen: 'mods', query: String(i) })
    }
    expect(nav.latest().canGoForward).toBe(false)
    act(() => nav.latest().forward())
    expect(nav.latest().route).toEqual({ screen: 'mods', query: '5' })
    for (let i = 0; i < 19; i++) act(() => nav.latest().back())
    expect(nav.latest().canGoBack).toBe(false)
    expect(nav.latest().route).toEqual({ screen: 'mods', query: '24' })
  })

  it.each([false, true])('drops Forward on a new go with replace=%s', replace => {
    const nav = mount({ screen: 'history' })
    const route: Route = { screen: 'studio3d', initialPrompt: 'oak desk' }
    act(() => nav.latest().go(route))
    act(() => nav.latest().back())
    act(() => nav.latest().forward())
    expect(nav.latest().route).toBe(route)
    act(() => nav.latest().back())
    act(() => nav.latest().go({ screen: 'about' }, { replace }))
    expect(nav.latest().canGoForward).toBe(false)
    act(() => nav.latest().forward())
    expect(nav.latest().route.screen).toBe('about')
  })

  it('go, back and forward keep the same identity across renders', () => {
    const nav = mount({ screen: 'what-happened' })
    const first = nav.seen[0]!
    act(() => nav.latest().go({ screen: 'mods' }))
    act(() => nav.latest().back())
    expect(nav.latest().go).toBe(first.go)
    expect(nav.latest().back).toBe(first.back)
    expect(nav.latest().forward).toBe(first.forward)
  })
})
