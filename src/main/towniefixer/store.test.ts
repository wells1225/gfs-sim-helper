// @vitest-environment node
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JournalEntry } from '../../shared/model.ts'
import type { AppContext, AppPaths, GateDeps } from '../ports.ts'
import { runGate } from '../safety/gate.ts'
import {
  clearOldStaging,
  clearStagedIfAllowed,
  newestUndoableTownieEntryId,
  patchedRoot,
  pendingNotePath,
  readPendingEntryId,
  stagePatchedFile,
  writePendingEntryId
} from './store.ts'

const roots: string[] = []

async function makeTempPaths(): Promise<AppPaths> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-townie-store-')))
  roots.push(root)
  const dataDir = join(root, 'LocalAppData', 'SimsHelper')
  const desktopDir = join(root, 'Desktop')
  await mkdir(join(root, 'LocalAppData'), { recursive: true })
  await mkdir(desktopDir, { recursive: true })
  return {
    dataDir,
    backupsDir: join(dataDir, 'backups'),
    holdingDir: join(dataDir, 'holding'),
    journalDir: join(dataDir, 'journal'),
    stateDir: join(dataDir, 'state'),
    keyFile: join(dataDir, 'assist', 'key.bin'),
    oldSavesDir: join(dataDir, 'old-saves'),
    shareDir: join(dataDir, 'share'),
    saveCopiesDir: join(dataDir, 'save-copies'),
    desktopDir,
    oneDriveRoots: [],
    curseForgeInstanceFile: null
  }
}

function makeGateDeps(paths: AppPaths): GateDeps {
  return {
    paths,
    gameState: async () => 'not-running',
    backupStatus: async () => ({ state: 'none' }),
    shareRoot: async () => null,
    modFolderRoot: () => null
  }
}

function makeStoreCtx(paths: AppPaths, entries: JournalEntry[] = []): Pick<AppContext, 'gate' | 'paths' | 'safety'> {
  const gateDeps = makeGateDeps(paths)
  return {
    paths,
    gate: { run: (req) => runGate(gateDeps, req) },
    safety: {
      listJournal: async () => entries
    } as AppContext['safety']
  }
}

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: '20261206-120000-tf01',
    at: '2026-12-06T12:00:00.000Z',
    action: 'townie-fix',
    summary: 'Kept 2 items in 1 file off townies',
    origin: { by: 'fix' },
    folderPath: '/sims',
    groupId: null,
    groupLabel: null,
    hasScript: false,
    backupId: 'b1',
    steps: [],
    status: 'done',
    undo: 'can-undo',
    undoneAt: null,
    ...overrides
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('§2.2 real runGate proof for townie fixer staging writes', () => {
  it('accepts mkdir, write-create (viaTemp), and remove under holding/<entryId>/patched/ with reason state', async () => {
    const paths = await makeTempPaths()
    const deps = makeGateDeps(paths)
    const entryId = '20261206-120000-tf01'
    const patchedDir = patchedRoot(paths.holdingDir, entryId)
    const nestedDir = join(patchedDir, 'CAS', 'Hair')
    const stagedFile = join(nestedDir, 'wavy.package')
    const payload = new Uint8Array([0x44, 0x42, 0x50, 0x46, 0x02, 0x00, 0x00, 0x00])

    const made = await runGate(deps, {
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'mkdir', path: nestedDir }]
    })
    expect(made).toEqual({ status: 'done' })

    const written = await runGate(deps, {
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'write', path: stagedFile, data: payload, mode: 'create' }]
    })
    expect(written).toEqual({ status: 'done' })
    expect(new Uint8Array(await readFile(stagedFile))).toEqual(payload)

    const removed = await runGate(deps, {
      reason: 'state',
      folderPath: null,
      ops: [{ op: 'remove', path: patchedDir }]
    })
    expect(removed).toEqual({ status: 'done' })
    expect(await exists(stagedFile)).toBe(false)
    // Parent holding/<entryId> stays for prune.
    expect(await exists(join(paths.holdingDir, entryId))).toBe(true)
  })
})

describe('towniefixer/store.ts', () => {
  it('reads and writes state/towniefix.json through the real gate', async () => {
    const paths = await makeTempPaths()
    const ctx = makeStoreCtx(paths)

    expect(await readPendingEntryId(paths.stateDir)).toBeNull()
    expect(await writePendingEntryId(ctx, '20261206-120000-tf01')).toEqual({ status: 'done' })
    expect(await readPendingEntryId(paths.stateDir)).toBe('20261206-120000-tf01')

    expect(await writePendingEntryId(ctx, null)).toEqual({ status: 'done' })
    expect(await readPendingEntryId(paths.stateDir)).toBeNull()

    // Corrupt JSON returns null
    await writeFile(pendingNotePath(paths.stateDir), '{bad json')
    expect(await readPendingEntryId(paths.stateDir)).toBeNull()

    // Unsafe id in JSON returns null
    await writeFile(pendingNotePath(paths.stateDir), JSON.stringify({ pendingEntryId: '../escape' }))
    expect(await readPendingEntryId(paths.stateDir)).toBeNull()
  })

  it('clearStagedIfAllowed removes patched/ ONLY when mayClearStaged permits and NEVER touches original/ or parent', async () => {
    const paths = await makeTempPaths()
    const ctx = makeStoreCtx(paths)
    await mkdir(paths.journalDir, { recursive: true })

    // Case 1: abandoned staging (no journal entry, no original/) -> clears patched/, keeps parent holding/<id>
    const idAbandoned = '20261206-120000-ab01'
    const staged1 = await stagePatchedFile(ctx, idAbandoned, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    expect(staged1.ok).toBe(true)
    expect(await clearStagedIfAllowed(ctx, idAbandoned)).toBe(true)
    expect(await exists(patchedRoot(paths.holdingDir, idAbandoned))).toBe(false)
    expect(await exists(join(paths.holdingDir, idAbandoned))).toBe(true)

    // Case 2: NO journal entry, BUT original/ exists -> MUST NOT touch patched/ or original/!
    const idHasOriginal = '20261206-120000-or01'
    await stagePatchedFile(ctx, idHasOriginal, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    await mkdir(join(paths.holdingDir, idHasOriginal, 'original', 'CAS'), { recursive: true })
    await writeFile(join(paths.holdingDir, idHasOriginal, 'original', 'CAS', 'hair.package'), 'her-original')
    expect(await clearStagedIfAllowed(ctx, idHasOriginal)).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idHasOriginal))).toBe(true)
    expect(await exists(join(paths.holdingDir, idHasOriginal, 'original', 'CAS', 'hair.package'))).toBe(true)

    // Case 3: unreadable journal entry -> MUST NOT remove anything!
    const idUnreadable = '20261206-120000-un01'
    await stagePatchedFile(ctx, idUnreadable, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    await writeFile(join(paths.journalDir, `${idUnreadable}.json`), '{not-valid-json')
    expect(await clearStagedIfAllowed(ctx, idUnreadable)).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idUnreadable))).toBe(true)

    // Case 4: done townie-fix entry -> MUST NOT remove!
    const idDone = '20261206-120000-dn01'
    await stagePatchedFile(ctx, idDone, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    await writeFile(join(paths.journalDir, `${idDone}.json`), JSON.stringify(makeEntry({ id: idDone, status: 'done' })))
    expect(await clearStagedIfAllowed(ctx, idDone)).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idDone))).toBe(true)

    // Case 5: undone townie-fix entry -> removes patched/ ONLY, leaves parent and any original untouched
    const idUndone = '20261206-120000-ud01'
    await stagePatchedFile(ctx, idUndone, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    await writeFile(
      join(paths.journalDir, `${idUndone}.json`),
      JSON.stringify(makeEntry({ id: idUndone, status: 'undone', undoneAt: '2026-12-06T12:05:00.000Z' }))
    )
    expect(await clearStagedIfAllowed(ctx, idUndone)).toBe(true)
    expect(await exists(patchedRoot(paths.holdingDir, idUndone))).toBe(false)
    expect(await exists(join(paths.holdingDir, idUndone))).toBe(true)

    // Case 6: undone non-townie entry (install-mod) -> MUST NOT remove!
    const idInstall = '20261206-120000-in01'
    await stagePatchedFile(ctx, idInstall, 'CAS/hair.package', new Uint8Array([1, 2, 3]))
    await writeFile(
      join(paths.journalDir, `${idInstall}.json`),
      JSON.stringify(makeEntry({ id: idInstall, action: 'install-mod', status: 'undone' }))
    )
    expect(await clearStagedIfAllowed(ctx, idInstall)).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idInstall))).toBe(true)
  })

  it('clearOldStaging clears abandoned pending staging and undone townie-fix patched/ folders', async () => {
    const paths = await makeTempPaths()
    await mkdir(paths.journalDir, { recursive: true })

    const idPending = '20261206-120000-pd01'
    const idUndone = '20261206-120000-ud02'
    const idDone = '20261206-120000-dn02'

    const undoneEntry = makeEntry({ id: idUndone, status: 'undone', undoneAt: '2026-12-06T12:05:00.000Z' })
    const doneEntry = makeEntry({ id: idDone, status: 'done' })
    await writeFile(join(paths.journalDir, `${idUndone}.json`), JSON.stringify(undoneEntry))
    await writeFile(join(paths.journalDir, `${idDone}.json`), JSON.stringify(doneEntry))

    const ctx = makeStoreCtx(paths, [doneEntry, undoneEntry])
    await writePendingEntryId(ctx, idPending)
    await stagePatchedFile(ctx, idPending, 'a.package', new Uint8Array([1]))
    await stagePatchedFile(ctx, idUndone, 'b.package', new Uint8Array([2]))
    await stagePatchedFile(ctx, idDone, 'c.package', new Uint8Array([3]))

    await clearOldStaging(ctx)
    expect(await exists(patchedRoot(paths.holdingDir, idPending))).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idUndone))).toBe(false)
    expect(await exists(patchedRoot(paths.holdingDir, idDone))).toBe(true)
  })

  it('newestUndoableTownieEntryId finds the newest undoable townie-fix entry', async () => {
    const paths = await makeTempPaths()
    const entries = [
      makeEntry({ id: 'e1', action: 'disable-group', status: 'done' }),
      makeEntry({ id: 'e2', action: 'townie-fix', status: 'undone' }),
      makeEntry({ id: 'e3', action: 'townie-fix', status: 'done', undo: 'cannot-undo' }),
      makeEntry({ id: 'e4', action: 'townie-fix', status: 'done', undo: 'can-undo' }),
      makeEntry({ id: 'e5', action: 'townie-fix', status: 'done', undo: 'can-undo' })
    ]
    const ctx = makeStoreCtx(paths, entries)
    expect(await newestUndoableTownieEntryId(ctx)).toBe('e4')
  })
})
