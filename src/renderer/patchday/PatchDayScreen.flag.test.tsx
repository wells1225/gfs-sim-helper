import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PATCH_DAY_READY } from '../../shared/patchday.ts'
import { samplePatchDayPreview, samplePatchDayState } from '../../shared/testing/patchday.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import { fakeApi, type FakeApiAnswers } from '../testing/fake-api.ts'
import { PatchDayScreen } from './PatchDayScreen.tsx'
import { PatchDayChecklist } from './checklist/index.tsx'

afterEach(() => {
  cleanup()
})

function renderWrapped(ui: React.ReactNode, answers: FakeApiAnswers = {}) {
  const api = fakeApi({ 'groups:disabled': [], 'journal:list': [], ...answers })
  render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={sampleScan()}>
        <NavProvider initial={{ screen: 'patch-day' }}>{ui}</NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return api
}

describe('PatchDay readiness flag', () => {
  it('renders the legacy screen when disabled without touching patchday:* channels', async () => {
    const api = renderWrapped(<PatchDayScreen ready={false} />)

    expect(await screen.findByRole('heading', { name: 'Patch-day script check' })).toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'Before you play' })).toBeInTheDocument()
    expect(screen.queryByTestId('patch-day-checklist')).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel.startsWith('patchday:'))).toEqual([])
  })

  it('renders null from PatchDayChecklist when disabled and makes no IPC calls', () => {
    const api = renderWrapped(<PatchDayChecklist ready={false} />)

    expect(screen.queryByTestId('patch-day-checklist')).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel.startsWith('patchday:'))).toEqual([])
  })

  it('opens the five-step checklist by default', async () => {
    expect(PATCH_DAY_READY).toBe(true)
    const api = renderWrapped(<PatchDayScreen />, {
      'patchday:state': samplePatchDayState(),
      'patchday:set-aside-preview': { ok: true, value: samplePatchDayPreview(sampleScan().id) }
    })

    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(await screen.findByTestId('patch-day-rail')).toBeInTheDocument()
    expect(screen.getAllByTestId(/^patch-day-rail-/)).toHaveLength(5)
    expect(await screen.findByRole('button', { name: 'Set aside 1 mod' })).toBeEnabled()
    expect(api.calls.some((c) => c.channel === 'patchday:state')).toBe(true)
  })
})
