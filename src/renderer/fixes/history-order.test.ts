// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { JournalEntry } from '../../shared/model.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import { canStillUndo, findHistoryUndoBlockers, historyPathKey, undoFirstEntry } from './history-order.ts'

const MODS = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4\\Mods'
const HOLDING = 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\holding'
const HASH_ORIG = '1'.repeat(64)
const HASH_PATCHED = '2'.repeat(64)
const HASH_OTHER = '3'.repeat(64)
const HASH_PATCHED_2 = '4'.repeat(64)

function moveUpEntry(
  id: string,
  at: string,
  relTo: string,
  sha256 = HASH_ORIG,
  overrides: Partial<JournalEntry> = {}
): JournalEntry {
  return sampleJournalEntry({
    id,
    at,
    action: 'move-package-up',
    summary: 'Moved 1 package up a folder',
    steps: [
      {
        kind: 'move',
        from: `${MODS}\\Deep\\Sub\\${relTo}`,
        to: `${MODS}\\${relTo}`,
        bytes: 4096,
        sha256,
        state: 'applied'
      }
    ],
    ...overrides
  })
}

function townieFixEntry(
  id: string,
  at: string,
  filePath: string,
  origSha = HASH_ORIG,
  patchedSha = HASH_PATCHED,
  overrides: Partial<JournalEntry> = {}
): JournalEntry {
  return sampleJournalEntry({
    id,
    at,
    action: 'townie-fix',
    summary: 'Kept 1 item in 1 file off townies',
    steps: [
      {
        kind: 'move',
        from: filePath,
        to: `${HOLDING}\\${id}\\original\\hair.package`,
        bytes: 4096,
        sha256: origSha,
        state: 'applied',
        swap: { role: 'out', otherSha256: patchedSha }
      },
      {
        kind: 'move',
        from: `${HOLDING}\\${id}\\patched\\hair.package`,
        to: filePath,
        bytes: 4096,
        sha256: patchedSha,
        state: 'applied',
        swap: { role: 'in', otherSha256: origSha }
      }
    ],
    ...overrides
  })
}

function setAsideEntry(
  id: string,
  at: string,
  filePath: string,
  sha256 = HASH_PATCHED,
  overrides: Partial<JournalEntry> = {}
): JournalEntry {
  return sampleJournalEntry({
    id,
    at,
    action: 'set-aside-files',
    summary: 'Set aside 1 file',
    steps: [
      {
        kind: 'move',
        from: filePath,
        to: `${HOLDING}\\${id}\\Mods\\hair.package`,
        bytes: 4096,
        sha256,
        state: 'applied'
      }
    ],
    ...overrides
  })
}

describe('history-order (Fable #9 §3)', () => {
  it('normalizes path case, slashes, and trailing slashes', () => {
    expect(historyPathKey('C:\\Users\\Lila\\Mods\\Hair.PACKAGE')).toBe('c:/users/lila/mods/hair.package')
    expect(historyPathKey('c:/users/lila/mods/hair.package/')).toBe('c:/users/lila/mods/hair.package')
  })

  it('clause (a): holds an earlier move when a newer townie-fix took the exact file it placed', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const townie = townieFixEntry('e-townie', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG, HASH_PATCHED)

    // Works regardless of input order (newest-first as journal:list returns, or oldest-first)
    for (const list of [
      [townie, moved],
      [moved, townie]
    ]) {
      const blockers = findHistoryUndoBlockers(list)
      expect(blockers.size).toBe(1)
      const b = blockers.get('e-move')
      expect(b?.by.id).toBe('e-townie')
      expect(b?.direct.map((e) => e.id)).toEqual(['e-townie'])
      expect(b?.files).toEqual([
        { stepIndex: 0, path: `${MODS}\\hair.package`, by: townie, undoFirst: townie }
      ])
      expect(blockers.has('e-townie')).toBe(false)
      expect(undoFirstEntry(list, 'e-move')?.id).toBe('e-townie')
      expect(undoFirstEntry(list, 'e-townie')).toBeNull()
    }
  })

  it('does NOT hold when hashes differ (file was replaced by something else)', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const townie = townieFixEntry(
      'e-townie',
      '2026-12-06T11:00:00.000Z',
      `${MODS}\\hair.package`,
      HASH_OTHER,
      HASH_PATCHED
    )

    expect(findHistoryUndoBlockers([townie, moved]).size).toBe(0)
  })

  it('does NOT hold when the newer entry is already undone or cannot be undone', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const undoneTownie = townieFixEntry(
      'e-townie-undone',
      '2026-12-06T11:00:00.000Z',
      `${MODS}\\hair.package`,
      HASH_ORIG,
      HASH_PATCHED,
      { status: 'undone', undoneAt: '2026-12-06T12:00:00.000Z' }
    )
    const nonUndoableTownie = townieFixEntry(
      'e-townie-no-undo',
      '2026-12-06T11:30:00.000Z',
      `${MODS}\\hair.package`,
      HASH_ORIG,
      HASH_PATCHED,
      { undo: 'cannot-undo' }
    )

    expect(canStillUndo(undoneTownie)).toBe(false)
    expect(canStillUndo(nonUndoableTownie)).toBe(false)
    expect(findHistoryUndoBlockers([undoneTownie, moved]).size).toBe(0)
    expect(findHistoryUndoBlockers([nonUndoableTownie, moved]).size).toBe(0)
  })

  it('matches paths differing only in letter case or slash direction', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'CAS/Hair.Package', HASH_ORIG)
    const townie = townieFixEntry(
      'e-townie',
      '2026-12-06T11:00:00.000Z',
      'c:/users/lila/documents/electronic arts/the sims 4/mods/cas/hair.package',
      HASH_ORIG,
      HASH_PATCHED
    )

    expect(undoFirstEntry([townie, moved], 'e-move')?.id).toBe('e-townie')
  })

  it('clause (b) mirror case: holds a townie-fix when a newer entry took its checked copy away', () => {
    const townie = townieFixEntry('e-townie', '2026-12-06T10:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG, HASH_PATCHED)
    const setAside = setAsideEntry('e-aside', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_PATCHED)

    const blockers = findHistoryUndoBlockers([setAside, townie])
    expect(blockers.size).toBe(1)
    expect(blockers.get('e-townie')?.by.id).toBe('e-aside')
    expect(blockers.get('e-townie')?.files).toEqual([
      { stepIndex: 1, path: `${MODS}\\hair.package`, by: setAside, undoFirst: setAside }
    ])
    expect(blockers.has('e-aside')).toBe(false)
  })

  it('chain of three (move -> townie-fix -> set-aside): names the newest entry for every held link', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const townie = townieFixEntry('e-townie', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG, HASH_PATCHED)
    const setAside = setAsideEntry('e-aside', '2026-12-06T12:00:00.000Z', `${MODS}\\hair.package`, HASH_PATCHED)

    const blockers = findHistoryUndoBlockers([setAside, townie, moved])
    expect(blockers.get('e-townie')?.by.id).toBe('e-aside')
    expect(blockers.get('e-move')?.by.id).toBe('e-aside')
    expect(blockers.get('e-move')?.direct.map((e) => e.id)).toEqual(['e-townie'])
    expect(blockers.get('e-move')?.files[0]?.by.id).toBe('e-townie')
    expect(blockers.get('e-move')?.files[0]?.undoFirst.id).toBe('e-aside')
    expect(blockers.has('e-aside')).toBe(false)
  })

  it('chain of two townie-fixes on the same file: names the newest townie-fix', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const townie1 = townieFixEntry('e-t1', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG, HASH_PATCHED)
    const townie2 = townieFixEntry(
      'e-t2',
      '2026-12-06T12:00:00.000Z',
      `${MODS}\\hair.package`,
      HASH_PATCHED,
      HASH_PATCHED_2
    )

    const blockers = findHistoryUndoBlockers([townie2, townie1, moved])
    expect(blockers.get('e-t1')?.by.id).toBe('e-t2')
    expect(blockers.get('e-move')?.by.id).toBe('e-t2')
  })

  it('holds the whole entry when even 1 of its 50 files is overlapped, and still reports needs-attention entries (R3)', () => {
    const fiftySteps = Array.from({ length: 50 }, (_, i) => ({
      kind: 'move' as const,
      from: `${MODS}\\Deep\\f${i}.package`,
      to: `${MODS}\\f${i}.package`,
      bytes: 1024,
      sha256: i === 27 ? HASH_ORIG : `${String(i).padStart(2, '0')}`.repeat(32),
      state: i === 27 ? ('applied' as const) : ('reverted' as const)
    }))
    const bigEntry = sampleJournalEntry({
      id: 'e-big',
      at: '2026-12-06T10:00:00.000Z',
      action: 'move-package-up',
      status: 'needs-attention',
      steps: fiftySteps
    })
    const townie = townieFixEntry('e-townie', '2026-12-06T11:00:00.000Z', `${MODS}\\f27.package`, HASH_ORIG, HASH_PATCHED)

    const blockers = findHistoryUndoBlockers([townie, bigEntry])
    const b = blockers.get('e-big')
    expect(b?.by.id).toBe('e-townie')
    expect(b?.files).toHaveLength(1)
    expect(b?.files[0]?.stepIndex).toBe(27)
    expect(b?.files[0]?.path).toBe(`${MODS}\\f27.package`)
  })

  it('ignores non-townie pairs (two ordinary fixes are not linked) and ignores reverted steps', () => {
    const moved = moveUpEntry('e-move', '2026-12-06T10:00:00.000Z', 'hair.package', HASH_ORIG)
    const setAside = setAsideEntry('e-aside', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG)
    // Neither is a townie-fix -> rule (a) and (b) do not apply
    expect(findHistoryUndoBlockers([setAside, moved]).size).toBe(0)

    // Reverted step on the earlier entry is ignored
    const movedReverted = sampleJournalEntry({
      ...moved,
      steps: [{ ...moved.steps[0]!, state: 'reverted' }]
    })
    const townie = townieFixEntry('e-townie', '2026-12-06T11:00:00.000Z', `${MODS}\\hair.package`, HASH_ORIG, HASH_PATCHED)
    expect(findHistoryUndoBlockers([townie, movedReverted]).size).toBe(0)
  })
})
