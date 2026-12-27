// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PlaySet } from '../../shared/corebundle.ts'
import type { ModGroup } from '../../shared/model.ts'
import { sampleJournalEntry } from '../../shared/testing/sample.ts'
import {
  countHeldByPlaySets,
  heldGroups,
  isEmptyWork,
  matchesSet,
  planPlaySet,
  planRestoreAll,
  snapshotMembers
} from './plan.ts'

const FOLDER = '/fake/Sims 4'

function makeGroup(id: string, label: string): ModGroup {
  return {
    id,
    label,
    source: id.startsWith('cf:') ? 'curseforge' : 'folder',
    files: [`${label}/${label}.package`],
    bytes: 1024,
    hasScript: false,
    curseForge: null
  }
}

function makeSet(overrides: Partial<PlaySet> = {}): PlaySet {
  return {
    id: 'set-cozy',
    name: 'Cozy Build',
    createdAt: new Date('2026-12-01T12:00:00.000Z'),
    updatedAt: new Date('2026-12-01T12:00:00.000Z'),
    on: [],
    off: [],
    ...overrides
  }
}

describe('heldGroups & countHeldByPlaySets', () => {
  it('collects done disable-group entries for the folder and separates play-set from user origins', () => {
    const journal = [
      // Newest first
      sampleJournalEntry({
        id: 'ps-2',
        action: 'disable-group',
        status: 'done',
        folderPath: FOLDER,
        groupId: 'cf:100',
        groupLabel: 'MCCC',
        origin: { by: 'play-set', setId: 'set-1', switchId: 'sw-2' }
      }),
      sampleJournalEntry({
        id: 'ps-1',
        action: 'disable-group',
        status: 'done',
        folderPath: FOLDER,
        groupId: 'cf:100',
        groupLabel: 'MCCC',
        origin: { by: 'play-set', setId: 'set-1', switchId: 'sw-1' }
      }),
      sampleJournalEntry({
        id: 'fix-1',
        action: 'disable-group',
        status: 'done',
        folderPath: FOLDER,
        groupId: 'dir:broken',
        groupLabel: 'Broken Hair',
        origin: { by: 'fix' }
      }),
      sampleJournalEntry({
        id: 'autofix-1',
        action: 'disable-group',
        status: 'done',
        folderPath: FOLDER,
        groupId: 'dir:auto',
        groupLabel: 'Auto Disabled',
        origin: { by: 'auto-fix', runId: 'run-1', issue: 'crashing' }
      }),
      // Ignored: undone, different action, different folder, null groupId
      sampleJournalEntry({
        id: 'undone-1',
        action: 'disable-group',
        status: 'undone',
        folderPath: FOLDER,
        groupId: 'dir:undone',
        groupLabel: 'Undone Mod',
        origin: { by: 'play-set', setId: 'set-1', switchId: 'sw-0' }
      }),
      sampleJournalEntry({
        id: 'other-action',
        action: 'turn-mods-off',
        status: 'done',
        folderPath: FOLDER,
        groupId: null,
        groupLabel: null,
        origin: { by: 'play-set', setId: null, switchId: 'sw-3' }
      }),
      sampleJournalEntry({
        id: 'other-folder',
        action: 'disable-group',
        status: 'done',
        folderPath: '/other/Sims 4',
        groupId: 'dir:other',
        groupLabel: 'Other Folder Mod',
        origin: { by: 'play-set', setId: 'set-1', switchId: 'sw-4' }
      })
    ]

    const held = heldGroups(journal, FOLDER)
    expect(held).toEqual([
      { groupId: 'cf:100', label: 'MCCC', playSetEntryIds: ['ps-2', 'ps-1'], playSetFiles: [], heldByHer: false },
      { groupId: 'dir:broken', label: 'Broken Hair', playSetEntryIds: [], playSetFiles: [], heldByHer: true },
      { groupId: 'dir:auto', label: 'Auto Disabled', playSetEntryIds: [], playSetFiles: [], heldByHer: true }
    ])
    expect(countHeldByPlaySets(held)).toBe(1)
  })
})

describe('planPlaySet', () => {
  it('populates all six PlaySetPlan lists accurately', () => {
    const groupsInMods = [
      makeGroup('dir:stay-on', 'Stay On'),
      makeGroup('dir:turn-off', 'Turn Off'),
      makeGroup('dir:brand-new', 'Brand New'),
      makeGroup('dir:reinstalled', 'Reinstalled')
    ]

    const held = heldGroups(
      [
        // Held by play-set, and wants to be ON -> toPutBack
        sampleJournalEntry({
          id: 'ps-back-2',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:put-back',
          groupLabel: 'Put Back',
          origin: { by: 'play-set', setId: 'old', switchId: 'sw-2' }
        }),
        sampleJournalEntry({
          id: 'ps-back-1',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:put-back',
          groupLabel: 'Put Back',
          origin: { by: 'play-set', setId: 'old', switchId: 'sw-1' }
        }),
        // Held by play-set, and still OFF in target set -> stays held (not in toPutBack)
        sampleJournalEntry({
          id: 'ps-stay-off',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:stay-off',
          groupLabel: 'Stay Off',
          origin: { by: 'play-set', setId: 'old', switchId: 'sw-1' }
        }),
        // Held by play-set, AND present in Mods -> reinstalled (Mods copy wins)
        sampleJournalEntry({
          id: 'ps-reinstalled',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:reinstalled',
          groupLabel: 'Reinstalled Old Label',
          origin: { by: 'play-set', setId: 'old', switchId: 'sw-1' }
        }),
        // Held by user (fix) -> leftAlone
        sampleJournalEntry({
          id: 'user-fix',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:user-fix',
          groupLabel: 'User Fix',
          origin: { by: 'fix' }
        }),
        // Held by user (auto-fix) -> leftAlone
        sampleJournalEntry({
          id: 'user-autofix',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:user-autofix',
          groupLabel: 'User AutoFix',
          origin: { by: 'auto-fix', runId: 'r1', issue: 'crashing' }
        })
      ],
      FOLDER
    )

    const set = makeSet({
      on: [
        { groupId: 'dir:stay-on', label: 'Stay On' },
        { groupId: 'dir:put-back', label: 'Put Back' },
        { groupId: 'dir:user-fix', label: 'User Fix' },
        { groupId: 'dir:missing-on', label: 'Missing On' }
      ],
      off: [
        { groupId: 'dir:turn-off', label: 'Turn Off' },
        { groupId: 'dir:stay-off', label: 'Stay Off' },
        { groupId: 'dir:user-autofix', label: 'User AutoFix' },
        { groupId: 'dir:missing-off', label: 'Missing Off' }
      ]
    })

    const work = planPlaySet(groupsInMods, held, set)

    expect(work.plan).toEqual({
      setId: 'set-cozy',
      toSetAside: [{ groupId: 'dir:turn-off', label: 'Turn Off' }],
      toPutBack: [{ groupId: 'dir:put-back', label: 'Put Back' }],
      leftAlone: [
        { groupId: 'dir:user-fix', label: 'User Fix' },
        { groupId: 'dir:user-autofix', label: 'User AutoFix' }
      ],
      missing: [
        { groupId: 'dir:missing-on', label: 'Missing On' },
        { groupId: 'dir:missing-off', label: 'Missing Off' }
      ],
      newSince: [{ groupId: 'dir:brand-new', label: 'Brand New' }],
      reinstalled: [{ groupId: 'dir:reinstalled', label: 'Reinstalled' }]
    })

    expect(work.setAside.map((g) => g.id)).toEqual(['dir:turn-off'])
    expect(work.putBack).toEqual([
      {
        member: { groupId: 'dir:put-back', label: 'Put Back' },
        entryIds: ['ps-back-2', 'ps-back-1']
      }
    ])
    expect(isEmptyWork(work)).toBe(false)
  })

  it('never moves a user set-aside in either direction, even if also held by a play set or back in Mods', () => {
    const groupsInMods = [makeGroup('dir:both', 'Both')]
    const held = heldGroups(
      [
        sampleJournalEntry({
          id: 'ps-entry',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:both',
          groupLabel: 'Both',
          origin: { by: 'play-set', setId: 'set-1', switchId: 'sw-1' }
        }),
        sampleJournalEntry({
          id: 'fix-entry',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:both',
          groupLabel: 'Both',
          origin: { by: 'fix' }
        })
      ],
      FOLDER
    )

    // Even when target set wants it ON
    const workOn = planPlaySet(groupsInMods, held, makeSet({ on: [{ groupId: 'dir:both', label: 'Both' }] }))
    expect(workOn.plan.leftAlone).toEqual([{ groupId: 'dir:both', label: 'Both' }])
    expect(workOn.putBack).toEqual([])
    expect(workOn.setAside).toEqual([])
    expect(isEmptyWork(workOn)).toBe(true)

    // Even when target set wants it OFF
    const workOff = planPlaySet(groupsInMods, held, makeSet({ off: [{ groupId: 'dir:both', label: 'Both' }] }))
    expect(workOff.plan.leftAlone).toEqual([{ groupId: 'dir:both', label: 'Both' }])
    expect(workOff.putBack).toEqual([])
    expect(workOff.setAside).toEqual([])
    expect(isEmptyWork(workOff)).toBe(true)
  })

  function playSetHold(groupId: string, files = ['Foo/Mod_v1.package']) {
    return sampleJournalEntry({
      id: 'ps-foo',
      at: '2026-11-24T12:10:00.000Z',
      action: 'disable-group',
      status: 'done',
      folderPath: FOLDER,
      groupId,
      groupLabel: 'foo',
      origin: { by: 'play-set', setId: 'set-off', switchId: 'sw-1' },
      steps: files.map((file) => ({
        kind: 'move',
        from: `${FOLDER}/Mods/${file}`,
        to: `/holding/ps-foo/Mods/${file}`,
        bytes: 100,
        sha256: 'a'.repeat(64),
        state: 'applied'
      }))
    })
  }

  function undoneCleanup(file = 'Foo/B.package') {
    return sampleJournalEntry({
      id: 'cleanup-1',
      at: '2026-11-24T12:05:00.000Z',
      action: 'set-aside-files',
      status: 'undone',
      undoneAt: '2026-11-24T12:15:00.000Z',
      folderPath: FOLDER,
      groupId: null,
      origin: { by: 'fix' },
      steps: [
        {
          kind: 'move',
          from: `${FOLDER}/Mods/${file}`,
          to: `/holding/cleanup-1/Mods/${file}`,
          bytes: 512,
          sha256: 'b'.repeat(64),
          state: 'reverted'
        }
      ]
    })
  }

  it.each(['dir:foo', 'cf:123'])('keeps a renamed update in %s on switch-on, switch-off and Restore all', (groupId) => {
    const held = heldGroups([playSetHold(groupId)], FOLDER)
    const current = { ...makeGroup(groupId, 'Foo'), files: ['Foo/Mod_v2.package'] }
    const member = { groupId, label: current.label }

    for (const work of [
      planPlaySet([current], held, makeSet({ on: [member] })),
      planPlaySet([current], held, makeSet({ off: [member] })),
      planRestoreAll([current], held)
    ]) {
      expect(work.plan.reinstalled).toEqual([member])
      expect(work.plan.toPutBack).toEqual([])
      expect(work.plan.toSetAside).toEqual([])
      expect(isEmptyWork(work)).toBe(true)
    }
  })

  it('keeps a renamed update even when Clean-up Undo also returned a file to the folder', () => {
    const held = heldGroups([playSetHold('dir:foo'), undoneCleanup()], FOLDER)
    const current = { ...makeGroup('dir:foo', 'Foo'), files: ['Foo/B.package', 'Foo/Mod_v2.package'] }
    const member = { groupId: current.id, label: current.label }

    const work = planPlaySet([current], held, makeSet({ on: [member] }))
    expect(work.plan.reinstalled).toEqual([member])
    expect(isEmptyWork(work)).toBe(true)
    expect(planRestoreAll([current], held).putBack).toEqual([])
  })

  it('ignores clean-up history that did not hold the file across the switch', () => {
    const current = { ...makeGroup('dir:foo', 'Foo'), files: ['Foo/Mod_v2.package'], bytes: 512 }
    const cleanup = undoneCleanup('Foo/Mod_v2.package')
    const hold = playSetHold(current.id)
    for (const journal of [
      [hold, { ...cleanup, undoneAt: '2026-11-24T12:08:00.000Z' }],
      [{ ...cleanup, at: '2026-11-24T12:12:00.000Z' }, hold],
      [hold, { ...cleanup, folderPath: '/other/Sims 4' }],
      [hold, { ...cleanup, steps: cleanup.steps.map((step) => ({ ...step, state: 'pending' as const })) }]
    ]) {
      const work = planRestoreAll([current], heldGroups(journal, FOLDER))
      expect(work.plan.reinstalled).toEqual([{ groupId: current.id, label: current.label }])
      expect(isEmptyWork(work)).toBe(true)
    }
  })

  it('keeps the Mods copy if a returned file changed size or overlaps a held path', () => {
    const current = { ...makeGroup('dir:foo', 'Foo'), files: ['Foo/B.package'] }
    const cleanup = undoneCleanup()
    const changed = heldGroups([playSetHold(current.id), cleanup], FOLDER)
    expect(planRestoreAll([current], changed).plan.reinstalled).toHaveLength(1)

    const overlap = heldGroups([playSetHold(current.id, ['foo/b.package']), cleanup], FOLDER)
    expect(planRestoreAll([{ ...current, bytes: 512 }], overlap).plan.reinstalled).toHaveLength(1)
  })

  it('discards an old Undo when a later clean-up took the same path out of Mods again', () => {
    const current = { ...makeGroup('dir:foo', 'Foo'), files: ['Foo/B.package'], bytes: 512 }
    const cleanup = undoneCleanup()
    const later = sampleJournalEntry({
      id: 'cleanup-2',
      at: '2026-11-24T12:20:00.000Z',
      folderPath: FOLDER,
      action: 'set-aside-files',
      status: 'done',
      steps: cleanup.steps.map((step) => ({ ...step, state: 'applied' }))
    })
    const held = heldGroups([later, playSetHold(current.id), cleanup], FOLDER)
    expect(planRestoreAll([current], held).plan.reinstalled).toEqual([{ groupId: current.id, label: current.label }])
  })

  it('puts back held files when Clean-up Undo accounts for the whole folder (Fable #4 §6.2 P10)', () => {
    // Clean-up held B when the Play Set switched foo off. Undo then returned just B.
    const fooWithOnlyB = { ...makeGroup('dir:foo', 'foo'), files: ['foo/B.package'], bytes: 512 }
    const held = heldGroups(
      [playSetHold('dir:foo', ['foo/F1.package', 'foo/F2.package', 'foo/F3.package']), undoneCleanup('Foo\\B.package')],
      FOLDER
    )

    // Switching back to a set with `foo` ON puts F1..F3 back rather than calling `foo` reinstalled
    const workOn = planPlaySet([fooWithOnlyB], held, makeSet({ on: [{ groupId: 'dir:foo', label: 'foo' }] }))
    expect(workOn.plan.reinstalled).toEqual([])
    expect(workOn.plan.toPutBack).toEqual([{ groupId: 'dir:foo', label: 'foo' }])
    expect(workOn.putBack).toEqual([{ member: { groupId: 'dir:foo', label: 'foo' }, entryIds: ['ps-foo'] }])
    expect(workOn.plan.toSetAside).toEqual([])
    expect(workOn.plan.newSince).toEqual([])

    // Restore all also puts F1..F3 back
    const restored = planRestoreAll([fooWithOnlyB], held)
    expect(restored.plan.reinstalled).toEqual([])
    expect(restored.plan.toPutBack).toEqual([{ groupId: 'dir:foo', label: 'foo' }])
    expect(restored.putBack).toEqual([{ member: { groupId: 'dir:foo', label: 'foo' }, entryIds: ['ps-foo'] }])

    // Switching to a set where `foo` is OFF keeps F1..F3 held and sets aside B under a second play-set entry
    const workOff = planPlaySet([fooWithOnlyB], held, makeSet({ off: [{ groupId: 'dir:foo', label: 'foo' }] }))
    expect(workOff.plan.reinstalled).toEqual([])
    expect(workOff.plan.toPutBack).toEqual([])
    expect(workOff.plan.toSetAside).toEqual([{ groupId: 'dir:foo', label: 'foo' }])
    expect(workOff.setAside).toEqual([fooWithOnlyB])
  })

  it('still marks a held mod reinstalled when any held file path is back in Mods (case- and slash-insensitive)', () => {
    const fooReinstalled: ModGroup = {
      id: 'dir:foo',
      label: 'Foo Reinstalled',
      source: 'folder',
      files: ['Foo/f2.PACKAGE', 'Foo/extra.package'],
      bytes: 1024,
      hasScript: false,
      curseForge: null
    }
    const winFolder = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'
    const held = heldGroups(
      [
        sampleJournalEntry({
          id: 'ps-foo',
          action: 'disable-group',
          status: 'done',
          folderPath: winFolder,
          groupId: 'dir:foo',
          groupLabel: 'foo',
          origin: { by: 'play-set', setId: 'set-off', switchId: 'sw-1' },
          steps: [
            {
              kind: 'move',
              from: `${winFolder}\\Mods\\foo\\F1.package`,
              to: 'C:\\holding\\ps-foo\\Mods\\foo\\F1.package',
              bytes: 100,
              sha256: 'a'.repeat(64),
              state: 'applied'
            },
            {
              kind: 'move',
              from: `${winFolder}\\Mods\\foo\\F2.package`,
              to: 'C:\\holding\\ps-foo\\Mods\\foo\\F2.package',
              bytes: 100,
              sha256: 'b'.repeat(64),
              state: 'applied'
            }
          ]
        })
      ],
      winFolder
    )

    const workOn = planPlaySet([fooReinstalled], held, makeSet({ on: [{ groupId: 'dir:foo', label: 'foo' }] }))
    expect(workOn.plan.reinstalled).toEqual([{ groupId: 'dir:foo', label: 'Foo Reinstalled' }])
    expect(workOn.plan.toPutBack).toEqual([])
    expect(workOn.putBack).toEqual([])
    expect(workOn.setAside).toEqual([])

    // Even when target set wants it OFF, a reinstalled mod is left in reinstalled (never overwritten or moved)
    const workOff = planPlaySet([fooReinstalled], held, makeSet({ off: [{ groupId: 'dir:foo', label: 'foo' }] }))
    expect(workOff.plan.reinstalled).toEqual([{ groupId: 'dir:foo', label: 'Foo Reinstalled' }])
    expect(workOff.plan.toSetAside).toEqual([])
    expect(workOff.setAside).toEqual([])
  })
})

describe('planRestoreAll', () => {
  it('puts back only play-set held groups and leaves user set-asides and Mods alone', () => {
    const groupsInMods = [makeGroup('dir:in-mods', 'In Mods'), makeGroup('dir:reinstalled', 'Reinstalled')]
    const held = heldGroups(
      [
        sampleJournalEntry({
          id: 'ps-1',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:held-ps',
          groupLabel: 'Held PS',
          origin: { by: 'play-set', setId: 's1', switchId: 'sw-1' }
        }),
        sampleJournalEntry({
          id: 'ps-re',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:reinstalled',
          groupLabel: 'Reinstalled',
          origin: { by: 'play-set', setId: 's1', switchId: 'sw-1' }
        }),
        sampleJournalEntry({
          id: 'fix-1',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:held-fix',
          groupLabel: 'Held Fix',
          origin: { by: 'fix' }
        })
      ],
      FOLDER
    )

    const work = planRestoreAll(groupsInMods, held)
    expect(work.plan.toSetAside).toEqual([])
    expect(work.plan.newSince).toEqual([])
    expect(work.plan.missing).toEqual([])
    expect(work.plan.toPutBack).toEqual([{ groupId: 'dir:held-ps', label: 'Held PS' }])
    expect(work.plan.leftAlone).toEqual([{ groupId: 'dir:held-fix', label: 'Held Fix' }])
    expect(work.plan.reinstalled).toEqual([{ groupId: 'dir:reinstalled', label: 'Reinstalled' }])
    expect(work.putBack).toEqual([{ member: { groupId: 'dir:held-ps', label: 'Held PS' }, entryIds: ['ps-1'] }])
  })
})

describe('matchesSet & snapshotMembers', () => {
  it('checks whether Mods and holding still match the active set with or without a scan', () => {
    const set = makeSet({
      on: [{ groupId: 'dir:a', label: 'A' }],
      off: [{ groupId: 'dir:b', label: 'B' }]
    })
    const heldB = heldGroups(
      [
        sampleJournalEntry({
          id: 'ps-b',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:b',
          groupLabel: 'B',
          origin: { by: 'play-set', setId: set.id, switchId: 'sw-1' }
        })
      ],
      FOLDER
    )

    expect(matchesSet(set, heldB, [makeGroup('dir:a', 'A')])).toBe(true)
    expect(matchesSet(set, heldB, null)).toBe(true)

    // User puts B back by hand -> no longer held -> matchesActive becomes false
    expect(matchesSet(set, [], [makeGroup('dir:a', 'A'), makeGroup('dir:b', 'B')])).toBe(false)
    expect(matchesSet(set, [], null)).toBe(false)

    // Another play-set group is held that is NOT in set.off -> matchesActive becomes false
    const heldExtra = heldGroups(
      [
        sampleJournalEntry({
          id: 'ps-b',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:b',
          groupLabel: 'B',
          origin: { by: 'play-set', setId: set.id, switchId: 'sw-1' }
        }),
        sampleJournalEntry({
          id: 'ps-c',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:c',
          groupLabel: 'C',
          origin: { by: 'play-set', setId: 'other', switchId: 'sw-2' }
        })
      ],
      FOLDER
    )
    expect(matchesSet(set, heldExtra, [makeGroup('dir:a', 'A')])).toBe(false)
    expect(matchesSet(set, heldExtra, null)).toBe(false)
  })

  it('snapshots on from Mods and off from held groups not in Mods', () => {
    const groupsInMods = [makeGroup('dir:a', 'A'), makeGroup('dir:both', 'Both')]
    const held = heldGroups(
      [
        sampleJournalEntry({
          id: 'fix-b',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:b',
          groupLabel: 'B',
          origin: { by: 'fix' }
        }),
        sampleJournalEntry({
          id: 'ps-both',
          action: 'disable-group',
          status: 'done',
          folderPath: FOLDER,
          groupId: 'dir:both',
          groupLabel: 'Both',
          origin: { by: 'play-set', setId: 's1', switchId: 'sw-1' }
        })
      ],
      FOLDER
    )

    expect(snapshotMembers(groupsInMods, held)).toEqual({
      on: [
        { groupId: 'dir:a', label: 'A' },
        { groupId: 'dir:both', label: 'Both' }
      ],
      off: [{ groupId: 'dir:b', label: 'B' }]
    })
  })
})
