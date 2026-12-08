import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PATCH_DAY_READY, PATCH_DAY_STEPS, type PatchDayState } from '../../shared/patchday.ts'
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

const READY_STATE: PatchDayState = {
  ready: true,
  gameVersion: '1.131.15.1020',
  catalogCheckedFor: '1.131.15.1020',
  episode: {
    fromVersion: '1.130.60.1030',
    toVersion: '1.131.15.1020',
    noticedAt: '2026-12-08T10:00:00.000Z',
    closedAt: null
  },
  steps: PATCH_DAY_STEPS.map((id) => ({
    id,
    state: id === 'saves-copied' ? 'done' : 'not-yet',
    at: id === 'saves-copied' ? '2026-12-08T10:05:00.000Z' : null,
    runId: null,
    blockedBy: null
  })),
  note: null
}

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
  it('keeps PATCH_DAY_READY false and renders the legacy screen without touching patchday:* channels', async () => {
    expect(PATCH_DAY_READY).toBe(false)
    const api = renderWrapped(<PatchDayScreen />)

    expect(await screen.findByRole('heading', { name: 'Patch-day script check' })).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel.startsWith('patchday:'))).toEqual([])
  })

  it('renders null from PatchDayChecklist when ready is false (default) and makes no IPC calls', () => {
    const api = renderWrapped(<PatchDayChecklist />)

    expect(screen.queryByTestId('patch-day-checklist')).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel.startsWith('patchday:'))).toEqual([])
  })

  it('switches PatchDayScreen to the 5-step PatchDayChecklist when ready={true}', async () => {
    const api = renderWrapped(<PatchDayScreen ready />, {
      'patchday:state': READY_STATE,
      'patchday:set-aside-preview': {
        ok: true,
        value: {
          planId: 'plan-1',
          scanId: sampleScan().id,
          plan: {
            planId: 'plan-1',
            issue: 'after-update',
            headline: 'Ready to set aside',
            summary: '',
            steps: [],
            advisories: [],
            canOfferAi: false,
            aiPreviewText: null,
            aiUsed: false,
            aiVerdict: null,
            aiExplanation: null,
            recommendSmartFiftyFifty: false,
            prioritizedFiftyGroupIds: []
          },
          rows: []
        }
      }
    })

    expect(await screen.findByRole('heading', { name: 'Patch Day' })).toBeInTheDocument()
    expect(screen.getByTestId('patch-day-rail')).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'patchday:state')).toBe(true)
  })
})
