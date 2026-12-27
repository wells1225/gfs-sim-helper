import { describe, expect, it } from 'vitest'
import { progressLabel, refusalMessage } from './screen-logic.ts'

describe('refusalMessage', () => {
  it('maps each refusal reason to plain-language copy', () => {
    expect(refusalMessage({ status: 'refused', refusal: { why: 'fifty-fifty-running' } })).toMatch(/50\/50/)
    expect(
      refusalMessage({ status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } })
    ).toMatch(/Close The Sims 4/)
    expect(refusalMessage({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })).toMatch(
      /Refresh the list/
    )
    expect(refusalMessage({ status: 'refused', refusal: { why: 'not-started' } })).toMatch(/Nothing was changed/)
  })
})

describe('progressLabel', () => {
  it('formats each cc-inspector build stage', () => {
    expect(progressLabel(null)).toEqual({ label: 'Getting ready...', pct: null })
    expect(progressLabel({ task: 'scan', stage: 'mods', done: 1, total: 2 })).toEqual({
      label: 'Getting ready...',
      pct: null
    })
    expect(progressLabel({ task: 'cc-inspector', stage: 'counting', done: 0, total: null })).toEqual({
      label: 'Counting your custom content files...',
      pct: null
    })
    expect(progressLabel({ task: 'cc-inspector', stage: 'mods', done: 5, total: 10 })).toEqual({
      label: 'Reading custom content (5 of 10 files)...',
      pct: 50
    })
    expect(progressLabel({ task: 'cc-inspector', stage: 'mods', done: 5, total: null })).toEqual({
      label: 'Reading custom content...',
      pct: null
    })
    expect(progressLabel({ task: 'cc-inspector', stage: 'measuring', done: 3, total: 12 })).toEqual({
      label: 'Checking how heavy your custom content is (3 of 12 files)...',
      pct: 25
    })
    expect(progressLabel({ task: 'cc-inspector', stage: 'checking', done: 0, total: null })).toEqual({
      label: 'Checking your saved Library...',
      pct: 95
    })
  })
})
