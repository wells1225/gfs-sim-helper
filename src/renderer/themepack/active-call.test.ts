import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThemePackCancel, ThemePackPlanOutcome, ThemePackPreview, ThemePackView } from '../../shared/model.ts'
import { fakeApi } from '../testing/fake-api.ts'
import {
  activeThemePackPlan,
  cancelThemePackPlan,
  clearThemePackPlanDone,
  onThemePackPlanDone,
  startThemePackPlan,
  takeThemePackPlanDone,
  type ActiveThemePackPlan,
  type ThemePackPlanDone
} from './active-call.ts'

const toasts = vi.hoisted(() => ({ shown: [] as { tone: 'plain' | 'warning'; title: string; description?: string }[] }))
vi.mock('sonner', () => {
  const toast = (title: string, options?: { description?: string }) => toasts.shown.push({ tone: 'plain', title, description: options?.description })
  toast.warning = (title: string, options?: { description?: string }) => toasts.shown.push({ tone: 'warning', title, description: options?.description })
  return { toast }
})

beforeEach(() => {
  toasts.shown.length = 0
})

// What she must never read, as the screen tests check: file formats, tuning words, internal names, dashes.
const FORBIDDEN_JARGON = /\b(?:DBPF|STBL|SimData|FNV|tuning|XML|schema|install-mod|relbit|buff|IPC|JSON|SHA-256)\b|[—–]/i
const PACK_ID = 'tp-20261130-120000-abcd'

const preview: ThemePackPreview = {
  id: 'tpp-1',
  packId: PACK_ID,
  text: 'A cozy cabin',
  eligibility: { kind: 'ok' },
  firstStepMaxCents: 35,
  packCapCents: 400,
  packSpentCents: 0,
  monthlyRemainingCents: 9_640
}
const plan: ActiveThemePackPlan = { previewId: 'tpp-1', packId: PACK_ID, idea: 'A cozy cabin', preview }

const view = (status: ThemePackView['status']): ThemePackView => ({
  packId: PACK_ID,
  title: 'Cozy Cabin',
  status,
  objectCount: 1,
  tuningCount: 1,
  hasScript: false,
  installedFolder: null,
  lastEntryId: null,
  updatedAt: '2026-11-30T12:00:00.000Z',
  items: []
})

function held<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('Theme Pack active plan', () => {
  it('runs one plan per api, and keeps separate apis apart', async () => {
    const api = fakeApi()
    const other = fakeApi()
    const run = held<ThemePackPlanOutcome>()
    expect(startThemePackPlan(api, plan, () => run.promise)).toBe(true)
    expect(activeThemePackPlan(api)).toEqual(plan)
    expect(activeThemePackPlan(other)).toBeNull()
    expect(activeThemePackPlan(null)).toBeNull()
    // A double click, or a second screen: refused while the first runs.
    expect(startThemePackPlan(api, { ...plan, previewId: 'tpp-2' }, () => run.promise)).toBe(false)
    expect(startThemePackPlan(other, plan, () => new Promise(() => {}))).toBe(true)
    run.resolve({ status: 'cancelled', spentCents: 0 })
    await settle()
    expect(activeThemePackPlan(api)).toBeNull()
    expect(activeThemePackPlan(other)).toEqual(plan)
  })

  it('hands the result to every listening screen and shows no toast', async () => {
    const api = fakeApi()
    const seen: ThemePackPlanDone[] = []
    const stop = onThemePackPlanDone(api, (done) => seen.push(done))
    const run = held<ThemePackPlanOutcome>()
    startThemePackPlan(api, plan, () => run.promise)
    const result: ThemePackPlanOutcome = { status: 'draft', pack: view('draft'), spentCents: 20, leftOut: 0 }
    run.resolve(result)
    await settle()
    expect(seen).toEqual([{ plan, outcome: { ok: true, result } }])
    expect(toasts.shown).toEqual([])
    expect(takeThemePackPlanDone(api)).toBeNull()
    stop()
  })

  it('keeps a result that ended with no screen open, with a plain toast, until a screen takes it', async () => {
    const api = fakeApi()
    const run = held<ThemePackPlanOutcome>()
    startThemePackPlan(api, plan, () => run.promise)
    const result: ThemePackPlanOutcome = { status: 'ready', pack: view('ready'), spentCents: 20, leftOut: 0 }
    run.resolve(result)
    await settle()
    expect(toasts.shown).toEqual([{ tone: 'plain', title: 'Your theme pack is ready: Cozy Cabin', description: 'Open Theme Packs to add it to your game.' }])
    expect(takeThemePackPlanDone(api, 'tpp-other')).toBeNull()
    expect(takeThemePackPlanDone(api, 'tpp-1')).toEqual({ plan, outcome: { ok: true, result } })
    expect(takeThemePackPlanDone(api)).toBeNull()

    startThemePackPlan(api, plan, () => Promise.resolve(result))
    await settle()
    clearThemePackPlanDone(api)
    expect(takeThemePackPlanDone(api)).toBeNull()
  })

  it('words every ending in plain English, with no jargon', async () => {
    const endings: [() => Promise<ThemePackPlanOutcome>, string][] = [
      [() => Promise.resolve({ status: 'draft', pack: view('draft'), spentCents: 20, leftOut: 0 }), 'Your pack plan is saved: Cozy Cabin'],
      [() => Promise.resolve({ status: 'cancelled', spentCents: 3 }), 'Planning stopped'],
      [() => Promise.resolve({ status: 'failed', message: 'x', spentCents: 3 }), 'Your theme pack did not finish'],
      [() => Promise.resolve({ status: 'ask-tyler', message: 'x', spentCents: 0 }), 'Your theme pack did not finish'],
      [() => Promise.resolve({ status: 'refused', message: 'x' }), 'Your theme pack did not finish'],
      [() => Promise.resolve({ status: 'busy' }), 'Your theme pack did not finish'],
      [() => Promise.resolve({ status: 'not-ready' }), 'Your theme pack did not finish'],
      [() => Promise.reject(new Error('ipc down')), 'Your theme pack did not finish'],
      [
        () => {
          throw new Error('thrown before a promise')
        },
        'Your theme pack did not finish'
      ]
    ]
    for (const [run, title] of endings) {
      const api = fakeApi()
      toasts.shown.length = 0
      expect(startThemePackPlan(api, plan, run)).toBe(true)
      await settle()
      expect(activeThemePackPlan(api)).toBeNull()
      expect(toasts.shown.map((t) => t.title)).toEqual([title])
      for (const shown of toasts.shown) expect(`${shown.title} ${shown.description ?? ''}`).not.toMatch(FORBIDDEN_JARGON)
    }
  })

  it('sends one Cancel for the running plan, and lets her try again when it did not reach a plan', async () => {
    const answers: ThemePackCancel[] = [{ status: 'nothing-running' }, { status: 'cancelled' }]
    const api = fakeApi({ 'themepack:cancel': () => answers.shift()! })
    expect(cancelThemePackPlan(api)).toBe(false)
    const run = held<ThemePackPlanOutcome>()
    startThemePackPlan(api, plan, () => run.promise)
    expect(cancelThemePackPlan(api)).toBe(true)
    expect(cancelThemePackPlan(api)).toBe(false)
    await settle()
    expect(cancelThemePackPlan(api)).toBe(true)
    await settle()
    expect(cancelThemePackPlan(api)).toBe(false)
    expect(api.calls.filter((c) => c.channel === 'themepack:cancel')).toEqual([
      { channel: 'themepack:cancel', req: { packId: PACK_ID } },
      { channel: 'themepack:cancel', req: { packId: PACK_ID } }
    ])
    run.resolve({ status: 'cancelled', spentCents: 0 })
    await settle()
    expect(cancelThemePackPlan(api)).toBe(false)
  })
})
