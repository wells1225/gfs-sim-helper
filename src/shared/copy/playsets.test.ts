// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PlaySetPlan, PlaySetRefusal } from '../corebundle.ts'
import {
  PLAY_SETS_COPY,
  PREVIEW_SECTIONS,
  playSetRefusalWords,
  playSetSummaryWords,
  previewCountWords
} from './playsets.ts'

const FORBIDDEN_JARGON = /\b(DBPF|bytecode|tuning|hash|journal|delete|quarantine)\b/i

const ALL_REFUSALS: Record<string, PlaySetRefusal> = {
  'not-ready': { why: 'not-ready' },
  recovering: { why: 'recovering' },
  'fifty-fifty-running': { why: 'fifty-fifty-running' },
  stale: { why: 'stale' },
  'bad-request': { why: 'bad-request' },
  'unknown-set': { why: 'unknown-set' },
  'too-many-sets': { why: 'too-many-sets' },
  'name-taken': { why: 'name-taken' },
  'nothing-to-do': { why: 'nothing-to-do' },
  'fix:game-running': { why: 'fix', refusal: { why: 'gate', refusal: { reason: 'game-running' } } },
  'fix:backup': { why: 'fix', refusal: { why: 'backup', reason: 'backup-failed' } },
  'fix:out-of-date': { why: 'fix', refusal: { why: 'out-of-date', detail: 'file-changed' } },
  'fix:not-started': { why: 'fix', refusal: { why: 'not-started' } }
}

const SAMPLE_PLAN: PlaySetPlan = {
  setId: 'set-1',
  toSetAside: [{ groupId: 'dir:a', label: 'Alpha' }],
  toPutBack: [
    { groupId: 'dir:b', label: 'Beta' },
    { groupId: 'dir:c', label: 'Gamma' }
  ],
  leftAlone: [{ groupId: 'dir:d', label: 'Delta' }],
  missing: [{ groupId: 'dir:e', label: 'Echo' }],
  newSince: [{ groupId: 'dir:f', label: 'Foxtrot' }],
  reinstalled: [{ groupId: 'dir:g', label: 'Golf' }]
}

const SNAPSHOT_PAYLOAD = {
  copy: PLAY_SETS_COPY,
  previewSections: PREVIEW_SECTIONS,
  refusals: Object.fromEntries(Object.entries(ALL_REFUSALS).map(([k, v]) => [k, playSetRefusalWords(v)])),
  summaries: {
    empty: playSetSummaryWords(),
    modsOff: playSetSummaryWords({
      sets: [],
      activeSetId: null,
      matchesActive: false,
      modsOff: { at: new Date('2026-12-05T00:00:00.000Z'), entryId: 'e1' },
      heldByPlaySets: 0
    }),
    activeMatches: playSetSummaryWords({
      sets: [
        {
          id: 's1',
          name: 'Cozy Build',
          createdAt: new Date(0),
          updatedAt: new Date(0),
          on: [],
          off: []
        }
      ],
      activeSetId: 's1',
      matchesActive: true,
      modsOff: null,
      heldByPlaySets: 2
    }),
    activeDrifted: playSetSummaryWords({
      sets: [
        {
          id: 's1',
          name: 'Cozy Build',
          createdAt: new Date(0),
          updatedAt: new Date(0),
          on: [],
          off: []
        }
      ],
      activeSetId: 's1',
      matchesActive: false,
      modsOff: null,
      heldByPlaySets: 1
    }),
    heldNoActive: playSetSummaryWords({
      sets: [],
      activeSetId: null,
      matchesActive: false,
      modsOff: null,
      heldByPlaySets: 3
    }),
    savedOnly: playSetSummaryWords({
      sets: [
        {
          id: 's1',
          name: 'Cozy Build',
          createdAt: new Date(0),
          updatedAt: new Date(0),
          on: [],
          off: []
        }
      ],
      activeSetId: null,
      matchesActive: false,
      modsOff: null,
      heldByPlaySets: 0
    })
  },
  previewCounts: {
    nonEmpty: previewCountWords(SAMPLE_PLAN),
    empty: previewCountWords({
      setId: 'set-1',
      toSetAside: [],
      toPutBack: [],
      leftAlone: [],
      missing: [],
      newSince: [],
      reinstalled: []
    })
  }
}

describe('playsets copy (§6)', () => {
  it('matches the reviewed snapshot', () => {
    expect(SNAPSHOT_PAYLOAD).toMatchSnapshot()
  })

  it('contains no forbidden technical jargon or scary words', () => {
    const serialized = JSON.stringify(SNAPSHOT_PAYLOAD)
    expect(serialized).not.toMatch(FORBIDDEN_JARGON)
  })

  it('includes the required mods-off confirmation warning verbatim', () => {
    expect(PLAY_SETS_COPY.playWithoutModsConfirmBody).toContain(
      'If you load a save that uses mods and then save it, things from those mods can be lost. We keep a copy of your saves first.'
    )
  })

  it('covers all six preview sections, interrupted actions, and History Undo unclear note', () => {
    expect(PREVIEW_SECTIONS.map((s) => s.key)).toEqual([
      'toSetAside',
      'toPutBack',
      'leftAlone',
      'missing',
      'newSince',
      'reinstalled'
    ])
    expect(PLAY_SETS_COPY.finishSwitchingButton).toBe('Finish switching')
    expect(PLAY_SETS_COPY.restoreAllButton).toBe('Restore all')
    expect(PLAY_SETS_COPY.historyUndoUnclearNote).toContain('Use Turn mods back on')
    expect(PLAY_SETS_COPY.setAsideUndoNote).toContain('History')
  })
})
