import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav } from '../nav.tsx'
import { fakeApi, type FakeApiAnswers } from '../testing/fake-api.ts'
import { PatchGuardBanner } from './PatchGuardBanner.tsx'

afterEach(() => {
  cleanup()
})

function Route() {
  const { route } = useNav()
  return <output data-testid="route">{route.screen}</output>
}

function renderBanner(answers: FakeApiAnswers = {}, hubsReady?: boolean) {
  const api = fakeApi(answers)
  render(
    <ApiProvider value={api}>
      <NavProvider initial={{ screen: 'what-happened' }}>
        <PatchGuardBanner hubsReady={hubsReady} />
        <Route />
      </NavProvider>
    </ApiProvider>
  )
  return api
}

describe('PatchGuardBanner', () => {
  it('renders nothing when the game version did not change', async () => {
    const api = renderBanner({
      'patchguard:watch': {
        current: '1.129.39.1030',
        lastSeen: '1.129.39.1030',
        changed: false,
        seenAt: '2026-11-20T10:00:00.000Z'
      }
    })
    await Promise.resolve()
    expect(screen.queryByText(/The Sims 4 updated/)).not.toBeInTheDocument()
    expect(api.calls.map((c) => c.channel)).toEqual(['patchguard:watch'])
  })

  it('shows the update banner with Open Patch Day and Not now, and never calls patchguard:seen on Not now', async () => {
    const user = userEvent.setup()
    const api = renderBanner({
      'patchguard:watch': {
        current: '1.130.12.1020',
        lastSeen: '1.129.39.1030',
        changed: true,
        seenAt: '2026-11-20T10:00:00.000Z'
      }
    })

    expect(
      await screen.findByText(/The Sims 4 updated \(1\.129\.39\.1030 .* 1\.130\.12\.1020\)\. Script mods often break after an update\./)
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)

    expect(screen.getByRole('button', { name: 'Open Patch Day' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByText(/The Sims 4 updated/)).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'patchguard:seen')).toHaveLength(0)
  })

  it('keeps Get ready when hubs are explicitly disabled', async () => {
    const user = userEvent.setup()
    renderBanner({
      'patchguard:watch': {
        current: '1.130.12.1020',
        lastSeen: '1.129.39.1030',
        changed: true,
        seenAt: '2026-11-20T10:00:00.000Z'
      }
    }, false)

    await user.click(await screen.findByRole('button', { name: 'Get ready' }))
    expect(screen.getByTestId('route')).toHaveTextContent('patch-day')
  })

  it('labels the button "Open Patch Day" by default and navigates to patch-day', async () => {
    const user = userEvent.setup()
    renderBanner(
      {
        'patchguard:watch': {
          current: '1.130.12.1020',
          lastSeen: '1.129.39.1030',
          changed: true,
          seenAt: '2026-11-20T10:00:00.000Z'
        }
      }
    )

    await user.click(await screen.findByRole('button', { name: 'Open Patch Day' }))
    expect(screen.getByTestId('route')).toHaveTextContent('patch-day')
  })

  it('does not permanently cache a failed first patchguard:watch load and retries on later load', async () => {
    let calls = 0
    const api = fakeApi({
      'patchguard:watch': () => {
        calls += 1
        if (calls === 1) return Promise.reject(new Error('transient ipc failure'))
        return {
          current: '1.130.12.1020',
          lastSeen: '1.129.39.1030',
          changed: true,
          seenAt: '2026-11-20T10:00:00.000Z'
        }
      }
    })

    const first = render(
      <ApiProvider value={api}>
        <NavProvider initial={{ screen: 'what-happened' }}>
          <PatchGuardBanner />
        </NavProvider>
      </ApiProvider>
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(screen.queryByText(/The Sims 4 updated/)).not.toBeInTheDocument()
    first.unmount()

    render(
      <ApiProvider value={api}>
        <NavProvider initial={{ screen: 'what-happened' }}>
          <PatchGuardBanner />
        </NavProvider>
      </ApiProvider>
    )
    expect(
      await screen.findByText(/The Sims 4 updated \(1\.129\.39\.1030 .* 1\.130\.12\.1020\)/)
    ).toBeInTheDocument()
    expect(calls).toBe(2)
  })
})
