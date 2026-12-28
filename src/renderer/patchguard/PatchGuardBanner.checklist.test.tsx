import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { PatchGuardBanner } from './PatchGuardBanner.tsx'
import { getPatchGuardStore } from './store.ts'

const flags = vi.hoisted(() => ({ checklist: true }))
vi.mock('../../shared/patchday.ts', async (original) => ({
  ...await original<typeof import('../../shared/patchday.ts')>(),
  get PATCH_DAY_READY() { return flags.checklist }
}))

afterEach(() => {
  cleanup()
  flags.checklist = true
})

function RouteControls() {
  const { route, go } = useNav()
  return (
    <>
      <output data-testid="route">{route.screen}</output>
      <button onClick={() => go({ screen: 'mods' })}>Mods</button>
    </>
  )
}

function renderBanner(hubsReady: boolean) {
  const api = fakeApi({
    'patchguard:watch': {
      current: '1.131.15.1020', lastSeen: '1.130.60.1030', changed: true, seenAt: '2026-12-01T10:00:00.000Z'
    },
    'patchguard:play': { kind: 'refused', why: 'error' }
  })
  render(
    <ApiProvider value={api}>
      <NavProvider initial={{ screen: 'what-happened' }}>
        <PatchGuardBanner hubsReady={hubsReady} />
        <RouteControls />
      </NavProvider>
    </ApiProvider>
  )
  return api
}

describe('Patch Day update banner', () => {
  it('hides only the duplicate update on the checklist, without dismissing the watch or a Play notice', async () => {
    const user = userEvent.setup()
    const api = renderBanner(true)
    const open = await screen.findByRole('button', { name: 'Open Patch Day' })
    const store = getPatchGuardStore(api)
    await act(async () => { await store.play(false) })
    await user.click(open)
    expect(screen.getByTestId('route')).toHaveTextContent('patch-day')
    expect(screen.queryByRole('status', { name: 'Game update' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Play status' })).toBeVisible()
    expect(store.getSnapshot()).toMatchObject({ dismissed: false, bannerMounted: true })
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    await user.click(screen.getByRole('button', { name: 'Mods' }))
    expect(screen.getByRole('button', { name: 'Open Patch Day' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(store.getSnapshot().dismissed).toBe(true)
    expect(api.calls.map((c) => c.channel)).toEqual(['patchguard:watch', 'patchguard:play'])
  })

  it.each([true, false])('keeps the legacy banner when the checklist is off and hubsReady is %s', async (hubsReady) => {
    flags.checklist = false
    const user = userEvent.setup()
    const api = renderBanner(hubsReady)
    const name = hubsReady ? 'Open Patch Day' : 'Get ready'
    await user.click(await screen.findByRole('button', { name }))
    expect(screen.getByTestId('route')).toHaveTextContent('patch-day')
    expect(screen.getByRole('button', { name })).toBeVisible()
    expect(api.calls.map((c) => c.channel)).toEqual(['patchguard:watch'])
  })
})
