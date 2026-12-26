// @vitest-environment node
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { ModGroup, Scan } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import * as fileReads from '../fs-read.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext, Fixes, Safety } from '../ports.ts'
import { createContext } from '../services.ts'
import { playSetsHandlers } from './handlers.ts'
import { playSetsFilePath, serializePlaySetsFile, type PlaySetsFile } from './store.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix = 'sims-playsets-handlers-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHost(docsDir: string): Host {
  return {
    documentsDir: docsDir,
    env: { USERNAME: 'Lila' },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function makeGroup(id: string, label: string, relFile: string): ModGroup {
  return {
    id,
    label,
    source: 'folder',
    files: [relFile],
    bytes: 64,
    hasScript: false,
    curseForge: null
  }
}

async function makeRealEnv(options: {
  groups?: ModGroup[]
  optionsIni?: string
  safetyOverrides?: Partial<Safety>
  fixesOverrides?: Partial<Fixes>
} = {}) {
  const root = await makeTempDir()
  const docsDir = join(root, 'Documents')
  const simsDir = join(docsDir, 'Electronic Arts', 'The Sims 4')
  const modsDir = join(simsDir, 'Mods')
  await mkdir(modsDir, { recursive: true })
  await mkdir(join(simsDir, 'saves'), { recursive: true })
  await mkdir(join(simsDir, 'Tray'), { recursive: true })

  const optionsText =
    options.optionsIni ?? '[options]\r\nmodsdisabled = 0\r\nscriptmodsenabled = 1\r\nshowmodliststartup = 1\r\n'
  await writeFile(join(simsDir, 'Options.ini'), optionsText, 'utf8')

  const groups = options.groups ?? [
    makeGroup('dir:alpha', 'Alpha', 'Alpha/alpha.package'),
    makeGroup('dir:beta', 'Beta', 'Beta/beta.package'),
    makeGroup('dir:gamma', 'Gamma', 'Gamma/gamma.package')
  ]

  for (const g of groups) {
    for (const rel of g.files) {
      const full = join(modsDir, rel)
      await mkdir(join(full, '..'), { recursive: true })
      await writeFile(full, `content:${rel}`, 'utf8')
    }
  }

  const paths = appPaths({
    localAppData: join(root, 'LocalAppData'),
    appData: join(root, 'Roaming'),
    desktopDir: join(root, 'Desktop'),
    env: {}
  })
  await mkdir(paths.stateDir, { recursive: true })
  await writeFile(join(paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: simsDir }), 'utf8')

  const base = createContext({
    host: makeHost(docsDir),
    paths,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: () => {},
    reveal: () => {}
  })

  const ctx: AppContext = {
    ...base,
    safety: options.safetyOverrides ? { ...base.safety, ...options.safetyOverrides } : base.safety,
    fixes: options.fixesOverrides ? { ...base.fixes, ...options.fixesOverrides } : base.fixes
  }

  // Create a verified backup so guarded writes (mods, options) succeed through the real gate
  const backup = await ctx.safety.createBackup(simsDir)
  expect(backup.status).toBe('verified')

  function setScan(scanId: string, currentGroups: ModGroup[]): Scan {
    const baseScan = sampleScan({ id: scanId })
    const scan: Scan = {
      ...baseScan,
      folder: {
        ...baseScan.folder,
        path: simsDir
      },
      inventory: {
        ...baseScan.inventory,
        groups: currentGroups
      }
    }
    ctx.session.scan = scan
    return scan
  }

  setScan('scan-1', groups)
  const handlers = playSetsHandlers(ctx, { enabled: true })

  return { root, simsDir, modsDir, paths, ctx, handlers, groups, setScan }
}

async function seedLightSet(stateDir: string, simsDir: string): Promise<void> {
  // Seed a set that wants Alpha and Beta OFF
  const seeded: PlaySetsFile = {
    v: 1,
    folderPath: simsDir,
    sets: [
      {
        id: 'set-off',
        name: 'Light',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        on: [{ groupId: 'dir:gamma', label: 'Gamma' }],
        off: [
          { groupId: 'dir:alpha', label: 'Alpha' },
          { groupId: 'dir:beta', label: 'Beta' }
        ]
      }
    ],
    activeSetId: null,
    modsOff: null,
    pending: null
  }
  await writeFile(playSetsFilePath(stateDir), serializePlaySetsFile(seeded), 'utf8')
}

describe('playSetsHandlers', () => {
  it('saves, renames, deletes sets, enforces caps and duplicate names, and moves nothing on delete', async () => {
    const { handlers, groups, modsDir } = await makeRealEnv()

    // Save first set
    const saved1 = await handlers['playsets:save']({ scanId: 'scan-1', name: '  Cozy Build  ' })
    expect(saved1.ok).toBe(true)
    if (!saved1.ok) return
    expect(saved1.value.sets).toHaveLength(1)
    const set1 = saved1.value.sets[0]!
    expect(set1.name).toBe('Cozy Build')
    expect(set1.on.map((m) => m.groupId)).toEqual(['dir:alpha', 'dir:beta', 'dir:gamma'])

    // Duplicate name (case-insensitive) -> name-taken
    const dup = await handlers['playsets:save']({ scanId: 'scan-1', name: 'cozy build' })
    expect(dup).toEqual({ ok: false, refusal: { why: 'name-taken' } })

    // Replace existing set works with same name
    const replaced = await handlers['playsets:save']({ scanId: 'scan-1', name: 'Cozy Build', replaceId: set1.id })
    expect(replaced.ok).toBe(true)
    if (!replaced.ok) return
    expect(replaced.value.sets).toHaveLength(1)
    expect(replaced.value.sets[0]!.id).toBe(set1.id)

    // Unknown replaceId -> unknown-set
    expect(await handlers['playsets:save']({ scanId: 'scan-1', name: 'Other', replaceId: 'missing-id' })).toEqual({
      ok: false,
      refusal: { why: 'unknown-set' }
    })

    // Rename
    const renamed = await handlers['playsets:rename']({ setId: set1.id, name: 'Story Mode' })
    expect(renamed.ok).toBe(true)
    if (!renamed.ok) return
    expect(renamed.value.sets[0]!.name).toBe('Story Mode')

    // Fill up to maxPlaySets, then next save refuses too-many-sets
    for (let i = 2; i <= CORE_CAPS.maxPlaySets; i += 1) {
      const res = await handlers['playsets:save']({ scanId: 'scan-1', name: `Set ${i}` })
      expect(res.ok).toBe(true)
    }
    const overCap = await handlers['playsets:save']({ scanId: 'scan-1', name: 'One Too Many' })
    expect(overCap).toEqual({ ok: false, refusal: { why: 'too-many-sets' } })

    // Delete moves nothing on disk
    const deleted = await handlers['playsets:delete']({ setId: set1.id })
    expect(deleted.ok).toBe(true)
    if (!deleted.ok) return
    expect(deleted.value.sets).toHaveLength(CORE_CAPS.maxPlaySets - 1)
    for (const g of groups) {
      expect(await exists(join(modsDir, g.files[0]!))).toBe(true)
    }
  })

  it('keeps both saved sets when the new ID collides with the first one', async () => {
    const { handlers, ctx } = await makeRealEnv()
    const save = (name: string) => handlers['playsets:save']({ scanId: 'scan-1', name })
    vi.spyOn(ctx, 'newId').mockReturnValueOnce('set-1').mockReturnValueOnce('set-1').mockReturnValueOnce('set-2')

    expect((await save('First')).ok).toBe(true)
    expect((await save('Second')).ok).toBe(true)
    expect((await handlers['playsets:state'](undefined)).sets).toMatchObject([
      { id: 'set-1', name: 'First' },
      { id: 'set-2', name: 'Second' }
    ])
  })

  it('refuses repeated ID collisions before writing and still allows replacing the same set', async () => {
    const { handlers, paths, ctx } = await makeRealEnv()
    const nextId = vi.spyOn(ctx, 'newId').mockReturnValue('set-1')
    expect((await handlers['playsets:save']({ scanId: 'scan-1', name: 'First' })).ok).toBe(true)
    const target = playSetsFilePath(paths.stateDir)
    const before = await readFile(target)
    const gate = vi.spyOn(ctx.gate, 'run')
    nextId.mockClear()
    expect(await handlers['playsets:save']({ scanId: 'scan-1', name: 'Second' })).toEqual({
      ok: false,
      refusal: { why: 'fix', refusal: { why: 'not-started' } }
    })
    expect(nextId).toHaveBeenCalledTimes(3)
    expect(gate).not.toHaveBeenCalled()
    expect(await readFile(target)).toEqual(before)

    nextId.mockClear()
    const replaced = await handlers['playsets:save']({ scanId: 'scan-1', name: 'Revised', replaceId: 'set-1' })
    expect(replaced).toMatchObject({ ok: true, value: { sets: [{ id: 'set-1', name: 'Revised' }] } })
    expect(nextId).not.toHaveBeenCalled()
  })

  it('backs up unreadable playsets.json aside on next write without losing it', async () => {
    const { handlers, paths } = await makeRealEnv()
    const target = playSetsFilePath(paths.stateDir)
    await writeFile(target, '{corrupt json', 'utf8')

    // State reads as no sets when unreadable
    const stateBefore = await handlers['playsets:state'](undefined)
    expect(stateBefore.sets).toEqual([])

    // Next save moves the corrupt file aside and writes a fresh playsets.json
    const saved = await handlers['playsets:save']({ scanId: 'scan-1', name: 'Fresh Set' })
    expect(saved.ok).toBe(true)
    const files = await readdir(paths.stateDir)
    const backupFile = files.find((f) => f.startsWith('playsets.unreadable-') && f.endsWith('.json'))
    expect(backupFile).toBeDefined()
    expect(await readFile(join(paths.stateDir, backupFile!), 'utf8')).toBe('{corrupt json')
  })

  it('puts back by journal entry id (not group id) and leaves a user fix entry untouched', async () => {
    const undoCalls: string[] = []
    const putBackSpy = vi.fn()
    const { handlers, ctx, groups, setScan, simsDir } = await makeRealEnv({
      fixesOverrides: {
        putBack: putBackSpy
      }
    })

    // Wrap ctx.safety.undo to record exact entryIds passed
    const realUndo = ctx.safety.undo.bind(ctx.safety)
    ctx.safety.undo = async (entryId, onProgress) => {
      undoCalls.push(entryId)
      return realUndo(entryId, onProgress)
    }

    // 1. User sets aside Beta by hand (origin: { by: 'fix' })
    const userAside = await ctx.fixes.setAside(simsDir, [groups[1]!], { by: 'fix' })
    expect(userAside.status).toBe('done')
    const userEntryId = userAside.status === 'done' ? userAside.entries[0]!.id : ''
    expect(userEntryId).not.toBe('')

    // 2. Save Set A with Alpha & Gamma ON, Beta OFF (held by user)
    setScan('scan-2', [groups[0]!, groups[2]!])
    const savedA = await handlers['playsets:save']({ scanId: 'scan-2', name: 'Set A' })
    expect(savedA.ok).toBe(true)
    if (!savedA.ok) return
    const setAId = savedA.value.sets[0]!.id

    // 3. Also set aside Alpha with origin 'play-set', simulating a previous play set
    const psAside = await ctx.fixes.setAside(simsDir, [groups[0]!], {
      by: 'play-set',
      setId: 'other-set',
      switchId: 'sw-prev'
    })
    expect(psAside.status).toBe('done')
    const psEntryId = psAside.status === 'done' ? psAside.entries[0]!.id : ''

    // Now Mods only has Gamma; Alpha is held by play-set; Beta is held by user (fix).
    setScan('scan-3', [groups[2]!])

    // Preview Set A: Alpha should be toPutBack, Beta should be leftAlone
    const preview = await handlers['playsets:preview']({ scanId: 'scan-3', setId: setAId })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.value.toPutBack.map((m) => m.groupId)).toEqual(['dir:alpha'])
    expect(preview.value.leftAlone.map((m) => m.groupId)).toEqual(['dir:beta'])

    // Switch to Set A: puts back Alpha via safety.undo(psEntryId), never calls fixes.putBack, never touches userEntryId
    const switched = await handlers['playsets:switch']({ scanId: 'scan-3', setId: setAId })
    expect(switched.ok).toBe(true)
    if (!switched.ok) return
    expect(putBackSpy).not.toHaveBeenCalled()
    expect(undoCalls).toEqual([psEntryId])
    expect(undoCalls).not.toContain(userEntryId)

    // Verify journal: psEntryId is undone, userEntryId is STILL done
    const journal = await ctx.safety.listJournal()
    expect(journal.find((e) => e.id === psEntryId)?.status).toBe('undone')
    expect(journal.find((e) => e.id === userEntryId)?.status).toBe('done')
  })

  it('reads an unchanged stored file once per switch, then checks it afresh on Restore all', async () => {
    const { handlers, paths, simsDir, groups, setScan } = await makeRealEnv()
    await seedLightSet(paths.stateDir, simsDir)
    // Simulate a backup made before this click, outside the window for coarse file timestamps.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
    const hash = vi.spyOn(fileReads, 'sha256File')
    const storedReads = () =>
      hash.mock.calls.filter(([path]) => path.startsWith(paths.backupsDir) && path.endsWith('gamma.package')).length
    try {
      const switched = await handlers['playsets:switch']({ scanId: 'scan-1', setId: 'set-off' })
      expect(switched.ok && switched.moves.map((m) => m.ok)).toEqual([true, true])
      expect(storedReads()).toBe(1)

      setScan('scan-2', [groups[2]!])
      const restored = await handlers['playsets:restore-all']({ scanId: 'scan-2' })
      expect(restored.ok && restored.moves.map((m) => m.ok)).toEqual([true, true])
      expect(storedReads()).toBe(2)
    } finally {
      hash.mockRestore()
      now.mockRestore()
    }
  })

  it('continues remaining groups on partial failure during switch and reports per-group FixRefusal', async () => {
    let setAsideCalls = 0
    const { handlers, groups, setScan, paths, simsDir } = await makeRealEnv({
      fixesOverrides: {
        async setAside(_folder, [group]) {
          setAsideCalls += 1
          if (group!.id === 'dir:alpha') {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
          }
          return {
            status: 'done',
            entries: [
              sampleJournalEntry({
                id: `entry-${group!.id}`,
                action: 'disable-group',
                status: 'done',
                folderPath: simsDir,
                groupId: group!.id,
                groupLabel: group!.label,
                origin: { by: 'play-set', setId: 'set-off', switchId: 'sw-1' }
              })
            ]
          }
        }
      }
    })

    await seedLightSet(paths.stateDir, simsDir)
    setScan('scan-partial', groups)

    const outcome = await handlers['playsets:switch']({ scanId: 'scan-partial', setId: 'set-off' })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(setAsideCalls).toBe(2)
    expect(outcome.moves).toEqual([
      {
        groupId: 'dir:alpha',
        label: 'Alpha',
        did: 'set-aside',
        entryId: null,
        ok: false,
        refusal: { why: 'out-of-date', detail: 'file-changed' }
      },
      {
        groupId: 'dir:beta',
        label: 'Beta',
        did: 'set-aside',
        entryId: 'entry-dir:beta',
        ok: true,
        refusal: null
      }
    ])
  })

  it('surfaces leftover pending as interrupted and settles cleanly on repeat switch or restore-all', async () => {
    const { handlers, paths, simsDir, groups, setScan } = await makeRealEnv()

    const seeded: PlaySetsFile = {
      v: 1,
      folderPath: simsDir,
      sets: [
        {
          id: 'set-1',
          name: 'Build Only',
          createdAt: new Date('2026-12-01T00:00:00.000Z'),
          updatedAt: new Date('2026-12-01T00:00:00.000Z'),
          on: [
            { groupId: 'dir:alpha', label: 'Alpha' },
            { groupId: 'dir:beta', label: 'Beta' },
            { groupId: 'dir:gamma', label: 'Gamma' }
          ],
          off: []
        }
      ],
      activeSetId: null,
      modsOff: null,
      pending: { switchId: 'sw-crashed', setId: 'set-1', startedAt: '2026-12-05T10:00:00.000Z' }
    }
    await writeFile(playSetsFilePath(paths.stateDir), serializePlaySetsFile(seeded), 'utf8')

    // State reports interrupted
    const stateBefore = await handlers['playsets:state'](undefined)
    expect(stateBefore.interrupted).toEqual({ switchId: 'sw-crashed', setId: 'set-1' })

    // Repeating switch when all moves are already done settles pending and returns nothing-to-do
    setScan('scan-finish', groups)
    const repeat = await handlers['playsets:switch']({ scanId: 'scan-finish', setId: 'set-1' })
    expect(repeat).toEqual({ ok: false, refusal: { why: 'nothing-to-do' } })

    const stateAfter = await handlers['playsets:state'](undefined)
    expect(stateAfter.interrupted).toBeNull()
    expect(stateAfter.activeSetId).toBe('set-1')

    // Also test settling via restore-all
    await writeFile(
      playSetsFilePath(paths.stateDir),
      serializePlaySetsFile({ ...seeded, pending: { switchId: 'sw-crashed-2', setId: null, startedAt: '2026-12-05T11:00:00.000Z' } }),
      'utf8'
    )
    expect((await handlers['playsets:state'](undefined)).interrupted).toEqual({
      switchId: 'sw-crashed-2',
      setId: null
    })
    setScan('scan-restore', groups)
    const restored = await handlers['playsets:restore-all']({ scanId: 'scan-restore' })
    expect(restored).toEqual({ ok: false, refusal: { why: 'nothing-to-do' } })
    expect((await handlers['playsets:state'](undefined)).interrupted).toBeNull()
  })

  it('refuses all four moving channels while 50/50 is running', async () => {
    const { handlers, paths } = await makeRealEnv()
    await writeFile(join(paths.stateDir, 'fiftyfifty.json'), JSON.stringify({ phase: 'testing' }), 'utf8')

    expect(await handlers['playsets:switch']({ scanId: 'scan-1', setId: 'set-1' })).toEqual({
      ok: false,
      refusal: { why: 'fifty-fifty-running' }
    })
    expect(await handlers['playsets:restore-all']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'fifty-fifty-running' }
    })
    expect(await handlers['playsets:mods-off']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'fifty-fifty-running' }
    })
    expect(await handlers['playsets:mods-on']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'fifty-fifty-running' }
    })
  })

  it('runs mods-off -> game edits Options.ini -> History Undo goes unclear -> mods-on restores cleanly', async () => {
    const { handlers, ctx, simsDir, groups, setScan } = await makeRealEnv()
    const optionsPath = join(simsDir, 'Options.ini')

    // 1. Switch mods off
    const offRes = await handlers['playsets:mods-off']({ scanId: 'scan-1' })
    expect(offRes.ok).toBe(true)
    if (!offRes.ok) return
    expect(offRes.state.modsOff).not.toBeNull()
    const modsOffEntryId = offRes.state.modsOff!.entryId

    const afterOff = await readFile(optionsPath, 'utf8')
    expect(afterOff).toContain('modsdisabled = 1')
    expect(afterOff).toContain('scriptmodsenabled = 0')

    // 2. Simulate the game rewriting Options.ini on exit
    await writeFile(
      optionsPath,
      '[options]\r\nmodsdisabled = 1\r\nscriptmodsenabled = 0\r\nshowmodliststartup = 1\r\nlastplayed = 12345\r\n',
      'utf8'
    )

    // 3. History Undo of the turn-mods-off entry goes unclear (stopped-part-way) because Options.ini changed
    const undoAttempt = await ctx.safety.undo(modsOffEntryId)
    expect(undoAttempt.status).toBe('stopped-part-way')
    if (undoAttempt.status === 'stopped-part-way') {
      expect(undoAttempt.detail).toContain('Options.ini')
    }
    expect(await readFile(optionsPath, 'utf8')).toContain('modsdisabled = 1')

    // 4. playsets:mods-on (forward fix) restores cleanly and clears modsOff
    setScan('scan-after-game', groups)
    const onRes = await handlers['playsets:mods-on']({ scanId: 'scan-after-game' })
    expect(onRes.ok).toBe(true)
    if (!onRes.ok) return
    expect(onRes.state.modsOff).toBeNull()

    const afterOn = await readFile(optionsPath, 'utf8')
    expect(afterOn).toContain('modsdisabled = 0')
    expect(afterOn).toContain('scriptmodsenabled = 1')
    expect(afterOn).toContain('lastplayed = 12345')
  })
})
