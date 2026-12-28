// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  PAGE_LINK_LABEL,
  PATCH_DAY_COPY,
  ROW_REASON_CHIP,
  STEP_STATUS_CHIP,
  listFreshnessLine,
  otherCcLine,
  patchDayPhaseOf,
  patchDayRefusalWords,
  phaseLine,
  putBackAllButtonLabel,
  removalNoteLine,
  rowReasonDetail,
  setAsideButtonLabel,
  setAsideConfirmTitle,
  setAsideDoneTitle,
  stepSummaryLine,
  stepTitle,
  updateNoteMeta
} from '../../shared/copy/patchday.ts'
import {
  PATCH_DAY_STEPS,
  type PatchDayRefusal,
  type PatchDayRowReason,
  type PatchDayState,
  type PatchDayStepState
} from '../../shared/patchday.ts'

const FORBIDDEN_JARGON =
  /\b(dbpf|bytecode|tuning|hash\w*|journal|sha-?256|traceback|exception|dll|null|undefined|NaN|delet\w*|quarantin\w*|virus|malware|resource|instance|ipc|json|mtime|fileDate|addonId|groupId|scanId|catalog|exe|ts4script|localthumbcache)\b/i

const ALL_STEP_STATES: PatchDayStepState[] = ['not-yet', 'done', 'skipped', 'not-needed', 'blocked']
const ALL_ROW_REASONS: PatchDayRowReason[] = ['broken-for-this-version', 'usually-needs-update', 'no-note']
const ALL_REFUSALS: PatchDayRefusal[] = [
  { why: 'not-ready' },
  { why: 'no-scan' },
  { why: 'out-of-date' },
  { why: 'bad-request' },
  { why: 'no-episode' }
]

function baseState(overrides: Partial<PatchDayState> = {}): PatchDayState {
  return {
    ready: true,
    gameVersion: '1.131.15.1020',
    catalogCheckedFor: '1.131.15.1020',
    episode: null,
    steps: PATCH_DAY_STEPS.map((id) => ({ id, state: 'not-yet', at: null, runId: null, blockedBy: null })),
    note: null,
    ...overrides
  }
}

function collectAllStrings(): string[] {
  const texts: string[] = [
    ...Object.values(PATCH_DAY_COPY),
    ...Object.values(STEP_STATUS_CHIP),
    ...Object.values(ROW_REASON_CHIP),
    ...Object.values(PAGE_LINK_LABEL),
    phaseLine(baseState({ gameVersion: null })),
    phaseLine(baseState()),
    phaseLine(
      baseState({
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-08T10:00:00.000Z',
          closedAt: null
        }
      })
    ),
    phaseLine(
      baseState({
        episode: {
          fromVersion: null,
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-08T10:00:00.000Z',
          closedAt: null
        }
      })
    ),
    phaseLine(
      baseState({
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-08T10:00:00.000Z',
          closedAt: '2026-12-08T12:00:00.000Z'
        }
      })
    ),
    listFreshnessLine('1.131.15.1020', '1.130.60.1030') ?? '',
    setAsideButtonLabel(1),
    setAsideButtonLabel(3),
    setAsideConfirmTitle(1),
    setAsideConfirmTitle(3),
    setAsideDoneTitle(1),
    setAsideDoneTitle(3),
    putBackAllButtonLabel(2),
    otherCcLine(1),
    otherCcLine(14),
    removalNoteLine('UI Cheats', 'Needs the game closed first.')
  ]

  for (const stepId of PATCH_DAY_STEPS) {
    for (const st of ALL_STEP_STATES) {
      texts.push(stepTitle(stepId, st), stepSummaryLine(stepId, st), stepSummaryLine(stepId, st, 3))
    }
  }

  for (const reason of ALL_ROW_REASONS) {
    const detailA = rowReasonDetail(reason, '1.131.15.1020')
    const detailB = rowReasonDetail(reason, null)
    if (detailA) texts.push(detailA)
    if (detailB) texts.push(detailB)
  }

  for (const refusal of ALL_REFUSALS) {
    const words = patchDayRefusalWords(refusal)
    texts.push(words.title, words.detail)
  }

  for (const kind of ['wait-for-ea', 'heads-up'] as const) {
    const meta = updateNoteMeta({
      versionPrefix: '1.131',
      kind,
      title: 'Update note',
      body: 'Details.',
      hasSource: true
    })
    texts.push(meta.badge)
    if (meta.tail) texts.push(meta.tail)
  }

  return texts.filter((t) => t.length > 0)
}

describe('Patch Day copy (src/shared/copy/patchday.ts)', () => {
  it('compares numeric parts only through the precision of the last check', () => {
    expect(listFreshnessLine('1.130.84.1020', '1.130')).toBeNull()
    expect(listFreshnessLine('1.130.84.1020', '1.130.084')).toBeNull()
    expect(listFreshnessLine('1.130', '1.130.0')).toBeNull()
    expect(listFreshnessLine('1.130.84.1020', '1.130.84.1020')).toBeNull()
    for (const prefix of ['1.13', '1.130.8', '1.130.83', '1.130.84.1019', '1.131']) {
      expect(listFreshnessLine('1.130.84.1020', prefix)).toContain(`last checked for game version ${prefix}.`)
    }
  })

  it('never asserts a version difference for missing or unreadable versions', () => {
    for (const value of [null, '', '1', '1.130x', '1.130.', '1.130.0.0.1', '1000.2', '1.1234567']) {
      expect(listFreshnessLine(value, '1.130')).toBeNull()
      expect(listFreshnessLine('1.130.84.1020', value)).toBeNull()
    }
  })

  it('uses plain words with no developer jargon', () => {
    for (const text of collectAllStrings()) {
      expect(text, text).not.toMatch(FORBIDDEN_JARGON)
    }
  })

  it('has no em or en dashes anywhere', () => {
    for (const text of collectAllStrings()) {
      expect(text, text).not.toMatch(/[\u2014\u2013]/)
    }
  })

  it('never speaks for EA, never says always or every, and never names hours', () => {
    for (const text of collectAllStrings()) {
      expect(text, text).not.toMatch(/\bEA says\b/i)
      expect(text, text).not.toMatch(/\b(always|every)\b/i)
      expect(text, text).not.toMatch(/\b\d+\s*(h|hours?)\b/i)
    }
  })

  it('never claims a mod works, is compatible, or is safe to use in row status copy', () => {
    const rowTexts = [
      ...Object.values(ROW_REASON_CHIP),
      ...ALL_ROW_REASONS.flatMap((r) => [rowReasonDetail(r, '1.131.15.1020') ?? '', rowReasonDetail(r, null) ?? ''])
    ]
    for (const text of rowTexts) {
      expect(text, text).not.toMatch(/\b(works?|working|compatible|safe to use|fixed|guarantee)/i)
    }
  })

  it('keeps the plan verbatim lines intact', () => {
    expect(PATCH_DAY_COPY.setAsideGeneral).toBe(
      'This is safe to undo. If you play and save while a mod is set aside, things it added can be missing from that save. A copy of your saves is made before you play.'
    )
    expect(PATCH_DAY_COPY.noNewVersionOftenFine).toBe('No new version since the update. That is often fine.')
    expect(PATCH_DAY_COPY.notCheckedYetChip).toBe('Not checked for this update yet')
    expect(PATCH_DAY_COPY.noNoteChip).toBe('We have no note on this one')
  })

  it('formats singular and plural counts cleanly and derives phases accurately', () => {
    expect(setAsideButtonLabel(1)).toBe('Set aside 1 mod')
    expect(setAsideButtonLabel(3)).toBe('Set aside 3 mods')
    expect(setAsideConfirmTitle(1)).toBe('Set aside 1 mod?')
    expect(setAsideConfirmTitle(3)).toBe('Set aside 3 mods?')
    expect(otherCcLine(1)).toContain('1 file')
    expect(otherCcLine(4)).toContain('4 files')
    expect(putBackAllButtonLabel(2)).toBe('Turn all 2 back on')

    expect(patchDayPhaseOf(baseState({ gameVersion: null }))).toBe('no-game')
    expect(patchDayPhaseOf(baseState())).toBe('idle')
    expect(
      patchDayPhaseOf(
        baseState({
          episode: {
            fromVersion: '1.130.60.1030',
            toVersion: '1.131.15.1020',
            noticedAt: '2026-12-08T10:00:00.000Z',
            closedAt: null
          }
        })
      )
    ).toBe('active')
    expect(
      patchDayPhaseOf(
        baseState({
          episode: {
            fromVersion: '1.130.60.1030',
            toVersion: '1.131.15.1020',
            noticedAt: '2026-12-08T10:00:00.000Z',
            closedAt: '2026-12-08T12:00:00.000Z'
          }
        })
      )
    ).toBe('finished')
  })
})
