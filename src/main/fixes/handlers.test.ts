// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CC_CAPS } from '../../shared/ccinspector.ts'
import type { FixOutcome, Progress } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import { folderWriteEpoch, hasActiveFolderWrite } from '../autofix/index.ts'
import { attachCcInspector } from '../ccinspector/service.ts'
import { buildInventory } from '../inventory/index.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext, Fixes, Safety } from '../ports.ts'
import { createContext, onceRecovery } from '../services.ts'
import { fixHandlers, isFixCall } from './handlers.ts'
import { applyFix } from './index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeHost(): Host {
  return {
    documentsDir: '/fake/Documents',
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

async function makeContext(overrides: {
  safety?: Partial<Safety>
  fixes?: Partial<Fixes>
} = {}): Promise<{ ctx: AppContext; emitted: Progress[]; root: string }> {
  const root = await makeTempDir('sims-fix-handlers-')
  const paths = appPaths({
    localAppData: join(root, 'LocalAppData'),
    appData: join(root, 'Roaming'),
    desktopDir: join(root, 'Desktop')
  })
  await mkdir(paths.stateDir, { recursive: true })

  const emitted: Progress[] = []
  const base = createContext({
    host: makeHost(),
    paths,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: (p) => emitted.push(p),
    reveal: () => {}
  })

  const defaultEntry = sampleJournalEntry()

  const safety: Safety = {
    async backupStatus() {
      return { state: 'verified', backupId: 'b1', at: '2026-11-24T12:00:00.000Z' }
    },
    async backupSummary() {
      return {
        status: { state: 'verified', backupId: 'b1', at: '2026-11-24T12:00:00.000Z' },
        verifiedCount: 2,
        totalBytes: 2048,
        reclaimableBytes: 0,
        reclaimableBackups: 0,
        canPrune: false
      }
    },
    async pruneBackups() {
      return { status: 'refused', why: 'nothing-to-prune' }
    },
    async createBackup() {
      return {
        status: 'verified',
        record: {
          id: 'b1',
          at: '2026-11-24T12:00:00.000Z',
          folderPath: '/sims',
          files: 1,
          bytes: 100,
          state: 'verified'
        }
      }
    },
    async runAction() {
      return { status: 'done', entry: defaultEntry }
    },
    async undo(entryId) {
      return {
        status: 'done',
        entry: sampleJournalEntry({ id: entryId, status: 'undone', undoneAt: '2026-11-24T12:15:00.000Z' })
      }
    },
    async listJournal() {
      return [defaultEntry]
    },
    async recover() {
      return []
    },
    async closeUndo() {},
    ...overrides.safety
  }

  const fixes: Fixes = {
    async apply(_scan, _request, onProgress) {
      onProgress?.({ task: 'backup', stage: 'copying', done: 1, total: 2 })
      return { status: 'done', entry: defaultEntry }
    },
    async setAside() {
      return { status: 'done', entries: [] }
    },
    async putBack() {
      return { status: 'done', entries: [] }
    },
    async clearCaches() {
      return { status: 'done', entry: defaultEntry }
    },
    async disabledGroups() {
      return []
    },
    ...overrides.fixes
  }

  return {
    root,
    emitted,
    ctx: {
      ...base,
      safety,
      fixes,
      // As services.ts builds it, but over this fake safety: once, lazy, never rejects.
      startupRecovery: onceRecovery(() => safety.recover())
    }
  }
}

describe('fixHandlers', () => {
  it('refuses fix:apply when there is no scan, unknown finding, unoffered fix, or unknown group', async () => {
    const { ctx } = await makeContext()
    const handlers = fixHandlers(ctx)

    // No scan yet
    expect(await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'no-scan' }
    })

    ctx.session.scan = sampleScan()

    // Unknown finding id
    expect(await handlers['fix:apply']({ via: 'finding', findingId: 'does-not-exist', fix: 'turn-mods-on' })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'unknown-finding' }
    })

    // Fix not offered by that finding
    expect(await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'clear-caches' })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'unknown-finding' }
    })

    // Unknown group
    expect(await handlers['fix:apply']({ via: 'group', fix: 'disable-group', groupId: 'dir:ghost' })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'unknown-group' }
    })
  })

  it('resolves valid finding and group fix calls from ctx.session.scan and forwards progress', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async (_scan, _request, onProgress) => {
      onProgress?.({ task: 'backup', stage: 'copying', done: 3, total: 5 })
      return { status: 'done', entry: sampleJournalEntry() }
    })
    const { ctx, emitted } = await makeContext({ fixes: { apply: applySpy } })
    const scan = sampleScan()
    ctx.session.scan = scan
    const handlers = fixHandlers(ctx)

    const res = await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    expect(res.status).toBe('done')
    expect(applySpy).toHaveBeenCalledWith(scan, { fix: 'turn-mods-on' }, expect.any(Function))
    expect(emitted).toEqual([{ task: 'backup', stage: 'copying', done: 3, total: 5 }])

    const res2 = await handlers['fix:apply']({ via: 'group', fix: 'disable-group', groupId: 'dir:hair' })
    expect(res2.status).toBe('done')
    expect(applySpy).toHaveBeenLastCalledWith(
      scan,
      { fix: 'disable-group', groupId: 'dir:hair' },
      expect.any(Function)
    )
  })

  it('accepts move-package-up from a package-too-deep finding and passes its files to fixes.apply', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx } = await makeContext({ fixes: { apply: applySpy } })
    const base = sampleScan()
    const files = ['CAS/a/b/c/d/e/six.package']
    const scan = {
      ...base,
      findings: [
        ...base.findings,
        {
          ...base.findings[0]!,
          id: 'package-too-deep',
          rule: 'package-too-deep' as const,
          files,
          fixes: [{ fix: 'move-package-up' as const, files }]
        }
      ]
    }
    ctx.session.scan = scan
    const handlers = fixHandlers(ctx)

    const res = await handlers['fix:apply']({ via: 'finding', findingId: 'package-too-deep', fix: 'move-package-up' })

    expect(res.status).toBe('done')
    expect(applySpy).toHaveBeenCalledWith(scan, { fix: 'move-package-up', files }, expect.any(Function))
  })

  it('accepts repair-resource-cfg from a broken-resource-cfg finding and passes it to fixes.apply', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx } = await makeContext({ fixes: { apply: applySpy } })
    const base = sampleScan()
    const scan = {
      ...base,
      findings: [
        ...base.findings,
        {
          ...base.findings[0]!,
          id: 'broken-resource-cfg',
          rule: 'broken-resource-cfg' as const,
          files: [],
          fixes: [{ fix: 'repair-resource-cfg' as const }]
        }
      ]
    }
    ctx.session.scan = scan
    const handlers = fixHandlers(ctx)

    const res = await handlers['fix:apply']({ via: 'finding', findingId: 'broken-resource-cfg', fix: 'repair-resource-cfg' })

    expect(res.status).toBe('done')
    expect(applySpy).toHaveBeenCalledWith(scan, { fix: 'repair-resource-cfg' }, expect.any(Function))
  })

  it('refuses fix:apply when fiftyfifty.json holds an active phase, and allows found or stopped', async () => {
    const { ctx } = await makeContext()
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)
    const stateFile = join(ctx.paths.stateDir, 'fiftyfifty.json')

    for (const activePhase of ['close-curseforge', 'ready-to-test', 'awaiting-answer']) {
      await writeFile(stateFile, JSON.stringify({ phase: activePhase }), 'utf8')
      const res = await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
      expect(res, `phase ${activePhase}`).toEqual({
        status: 'refused',
        refusal: { why: 'fifty-fifty-running' }
      })
    }

    for (const donePhase of ['found', 'stopped']) {
      await writeFile(stateFile, JSON.stringify({ phase: donePhase }), 'utf8')
      const res = await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
      expect(res.status, `phase ${donePhase}`).toBe('done')
    }
  })

  it('runs recovery once when index.ts and the handlers both ask for it', async () => {
    const recoverSpy = vi.fn<Safety['recover']>(async () => [])
    const listSpy = vi.fn<Safety['listJournal']>(async () => [sampleJournalEntry()])
    const { ctx } = await makeContext({ safety: { recover: recoverSpy, listJournal: listSpy } })

    // index.ts: after registerIpc, before the window opens.
    const handlers = fixHandlers(ctx)
    void ctx.startupRecovery()
    fixHandlers(ctx) // built again for the same context: still no second run

    const first = await handlers['journal:list'](undefined)
    const second = await handlers['journal:list'](undefined)
    ctx.session.scan = sampleScan()
    await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    await handlers['journal:undo']({ entryId: 'e-1' })
    ctx.session.scan = sampleScan() // the undo dropped the old check-up; a fresh one is back
    await handlers['groups:disabled'](undefined)

    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    expect(recoverSpy).toHaveBeenCalledTimes(1)
    // Two journal:list calls, and journal:undo looks up which folder the entry belongs to.
    expect(listSpy).toHaveBeenCalledTimes(3)
  })

  it('building the handlers does not start recovery; the first call that needs it does, once', async () => {
    const recoverSpy = vi.fn<Safety['recover']>(async () => [])
    const { ctx } = await makeContext({ safety: { recover: recoverSpy } })
    const handlers = fixHandlers(ctx)
    expect(recoverSpy).not.toHaveBeenCalled()

    await handlers['journal:list'](undefined)
    await handlers['journal:list'](undefined)
    expect(recoverSpy).toHaveBeenCalledTimes(1)
  })

  it('journal:recovery answers what the one start-up run did, and never starts a second', async () => {
    const put = sampleJournalEntry({ id: 'e-cut', status: 'undone', undoneAt: '2026-11-24T12:20:00.000Z' })
    const recoverSpy = vi.fn<Safety['recover']>(async () => [put])
    const { ctx } = await makeContext({ safety: { recover: recoverSpy } })
    void ctx.startupRecovery()
    const handlers = fixHandlers(ctx)

    expect(await handlers['journal:recovery'](undefined)).toEqual({ status: 'finished', touched: [put] })
    expect(await handlers['journal:recovery'](undefined)).toEqual({ status: 'finished', touched: [put] })
    expect(recoverSpy).toHaveBeenCalledTimes(1)
  })

  it('journal:recovery answers failed, with no error text, when recover throws or rejects', async () => {
    for (const recover of [
      async () => {
        throw new Error('C:\\Users\\Lila\\journal locked')
      },
      () => {
        throw new Error('C:\\Users\\Lila\\sync')
      }
    ] as Safety['recover'][]) {
      const { ctx } = await makeContext({ safety: { recover } })
      expect(() => fixHandlers(ctx)).not.toThrow()
      const answer = await fixHandlers(ctx)['journal:recovery'](undefined)
      expect(answer).toEqual({ status: 'failed' })
      expect(JSON.stringify(answer)).not.toContain('Lila')
    }
  })

  it('journal:list waits for startup recovery, and still answers when recovery failed', async () => {
    let finish!: () => void
    const order: string[] = []
    const recoverSpy = vi.fn<Safety['recover']>(
      () =>
        new Promise((resolve) => {
          finish = () => {
            order.push('recovered')
            resolve([])
          }
        })
    )
    const listSpy = vi.fn<Safety['listJournal']>(async () => {
      order.push('listed')
      return [sampleJournalEntry()]
    })
    const { ctx } = await makeContext({ safety: { recover: recoverSpy, listJournal: listSpy } })
    const listed = fixHandlers(ctx)['journal:list'](undefined)
    await new Promise((r) => setTimeout(r, 10))
    expect(listSpy).not.toHaveBeenCalled()
    finish()
    expect(await listed).toHaveLength(1)
    expect(order).toEqual(['recovered', 'listed'])

    const failing = await makeContext({
      safety: {
        recover: async () => {
          throw new Error('C:\\Users\\Lila\\journal locked')
        }
      }
    })
    expect(await fixHandlers(failing.ctx)['journal:list'](undefined)).toHaveLength(1)
  })

  it('fix:apply and journal:undo wait for startup recovery before changing anything', async () => {
    let finish!: () => void
    const recoverSpy = vi.fn<Safety['recover']>(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([])
        })
    )
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const undoSpy = vi.fn<Safety['undo']>(async (entryId) => ({
      status: 'done',
      entry: sampleJournalEntry({ id: entryId, status: 'undone', undoneAt: '2026-11-24T12:15:00.000Z' })
    }))
    const { ctx } = await makeContext({ safety: { recover: recoverSpy, undo: undoSpy }, fixes: { apply: applySpy } })
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)

    const applied = handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    const undone = handlers['journal:undo']({ entryId: 'e-1' })
    await new Promise((r) => setTimeout(r, 10))
    expect(applySpy).not.toHaveBeenCalled()
    expect(undoSpy).not.toHaveBeenCalled()

    finish()
    expect((await applied).status).toBe('done')
    expect((await undone).status).toBe('done')
  })

  it('backup:status waits for unresolved startup recovery before checking backups', async () => {
    let finish!: () => void
    const order: string[] = []
    const recoverSpy = vi.fn<Safety['recover']>(
      () =>
        new Promise((resolve) => {
          finish = () => {
            order.push('recovered')
            resolve([])
          }
        })
    )
    const backupStatusSpy = vi.fn<Safety['backupStatus']>(async () => {
      order.push('backupStatus')
      return { state: 'verified', backupId: 'b1', at: '2026-11-24T12:00:00.000Z' }
    })
    const { ctx } = await makeContext({
      safety: { recover: recoverSpy, backupStatus: backupStatusSpy }
    })
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)

    const pending = handlers['backup:status'](undefined)
    await new Promise((r) => setTimeout(r, 15))
    expect(backupStatusSpy).not.toHaveBeenCalled()

    finish()
    expect(await pending).toEqual({
      state: 'verified',
      backupId: 'b1',
      at: '2026-11-24T12:00:00.000Z'
    })
    expect(order).toEqual(['recovered', 'backupStatus'])
  })

  it('handles backup:status, journal:undo and groups:disabled with or without an active scan', async () => {
    const { ctx } = await makeContext({
      fixes: {
        async disabledGroups(folderPath) {
          return [
            {
              groupId: 'cf:901234',
              label: 'Wicked Wardrobe',
              entryId: 'e-1',
              at: '2026-11-24T12:00:00.000Z',
              origin: 'fix' as const
            }
          ].filter(() => folderPath.length > 0)
        }
      }
    })
    const handlers = fixHandlers(ctx)

    expect(await handlers['backup:status'](undefined)).toEqual({ state: 'none' })

    await writeFile(
      join(ctx.paths.stateDir, 'settings.json'),
      JSON.stringify({ welcome: 'seen', folderPath: '/saved/The Sims 4' }),
      'utf8'
    )
    expect(await handlers['backup:status'](undefined)).toEqual({
      state: 'verified',
      backupId: 'b1',
      at: '2026-11-24T12:00:00.000Z'
    })
    expect(await handlers['groups:disabled'](undefined)).toEqual([
      {
        groupId: 'cf:901234',
        label: 'Wicked Wardrobe',
        entryId: 'e-1',
        at: '2026-11-24T12:00:00.000Z',
        origin: 'fix'
      }
    ])

    const undone = await handlers['journal:undo']({ entryId: 'e-1' })
    expect(undone.status).toBe('done')
  })
})

describe('re-check 7: an undo that put files back drops the stale check-up', () => {
  it.each<[string, FixOutcome, boolean]>([
    ['done', { status: 'done', entry: sampleJournalEntry({ id: 'e-1', status: 'undone' }) }, true],
    ['stopped-part-way', { status: 'stopped-part-way', entry: sampleJournalEntry({ id: 'e-1' }), detail: 'part' }, true],
    ['refused', { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }, false]
  ])('journal:undo answering %s', async (_label, outcome, clears) => {
    const { ctx } = await makeContext({ safety: { undo: async () => outcome } })
    const scan = sampleScan()
    ctx.session.scan = scan
    const handlers = fixHandlers(ctx)
    expect(await handlers['journal:undo']({ entryId: 'e-1' })).toEqual(outcome)
    expect(ctx.session.scan).toBe(clears ? null : scan)
  })

  it.each<[string, FixOutcome]>([
    ['done', { status: 'done', entry: sampleJournalEntry({ id: 'e-1', status: 'undone' }) }],
    ['stopped-part-way', { status: 'stopped-part-way', entry: sampleJournalEntry({ id: 'e-1' }), detail: 'part' }]
  ])('re-check 13: journal:undo of folder A answering %s keeps a check-up of folder B', async (_label, outcome) => {
    const { ctx } = await makeContext({ safety: { undo: async () => outcome } })
    const base = sampleScan()
    const scanB = { ...base, id: 'scan-B', folder: { ...base.folder, path: 'D:\\Other Sims\\The Sims 4' } }
    ctx.session.scan = scanB
    const handlers = fixHandlers(ctx)
    expect(await handlers['journal:undo']({ entryId: 'e-1' })).toEqual(outcome)
    expect(ctx.session.scan).toBe(scanB)
  })

  it('re-check 13: journal:undo still drops a check-up of folder A written with other slashes and casing', async () => {
    const outcome: FixOutcome = { status: 'done', entry: sampleJournalEntry({ id: 'e-1', status: 'undone' }) }
    const { ctx } = await makeContext({ safety: { undo: async () => outcome } })
    const base = sampleScan()
    ctx.session.scan = { ...base, folder: { ...base.folder, path: base.folder.path.replaceAll('\\', '/').toLowerCase() + '/' } }
    await fixHandlers(ctx)['journal:undo']({ entryId: 'e-1' })
    expect(ctx.session.scan).toBeNull()
  })
})

describe('re-check 15: fix:apply and journal:undo mark the folder as being written while they run', () => {
  it('fix:apply bumps the epoch on entry, stays active until it returns, and drops a newer check-up of the folder', async () => {
    const seen: Array<{ active: boolean; epoch: number }> = []
    const base = sampleScan()
    const newer = { ...base, id: 'scan-newer' }
    const { ctx } = await makeContext({
      fixes: {
        async apply(scan) {
          seen.push({ active: hasActiveFolderWrite(ctx, scan.folder.path), epoch: folderWriteEpoch(ctx, scan.folder.path) })
          // A check-up of the same folder published while files were moving looked before the change.
          ctx.session.scan = newer
          return { status: 'done', entry: sampleJournalEntry() }
        }
      }
    })
    ctx.session.scan = base
    const finding = base.findings[0]!
    const out = await fixHandlers(ctx)['fix:apply']({ via: 'finding', findingId: finding.id, fix: finding.fixes[0]!.fix })
    expect(out.status).toBe('done')
    expect(seen).toEqual([{ active: true, epoch: 1 }])
    expect(hasActiveFolderWrite(ctx, base.folder.path)).toBe(false)
    expect(folderWriteEpoch(ctx, base.folder.path)).toBe(2)
    expect(ctx.session.scan).toBeNull()
  })

  it('fix:apply that changed nothing ends the write without a second bump', async () => {
    const base = sampleScan()
    const { ctx } = await makeContext({
      fixes: {
        async apply() {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
        }
      }
    })
    ctx.session.scan = base
    const finding = base.findings[0]!
    await fixHandlers(ctx)['fix:apply']({ via: 'finding', findingId: finding.id, fix: finding.fixes[0]!.fix })
    expect(hasActiveFolderWrite(ctx, base.folder.path)).toBe(false)
    expect(folderWriteEpoch(ctx, base.folder.path)).toBe(1)
    expect(ctx.session.scan).toBe(base)
  })

  it('journal:undo marks the entry folder active while the undo runs', async () => {
    const entry = sampleJournalEntry({ id: 'e-1' })
    const seen: boolean[] = []
    const { ctx } = await makeContext({
      safety: {
        async listJournal() {
          return [entry]
        },
        async undo() {
          seen.push(hasActiveFolderWrite(ctx, entry.folderPath))
          return { status: 'done', entry: { ...entry, status: 'undone' } }
        }
      }
    })
    await fixHandlers(ctx)['journal:undo']({ entryId: 'e-1' })
    expect(seen).toEqual([true])
    expect(hasActiveFolderWrite(ctx, entry.folderPath)).toBe(false)
    expect(folderWriteEpoch(ctx, entry.folderPath)).toBe(2)
  })

  it('re-check 16: journal:undo still marks a write when the history cannot be read first', async () => {
    const entry = sampleJournalEntry({ id: 'e-1' })
    const seen: Array<{ active: boolean; epoch: number }> = []
    const { ctx } = await makeContext({
      safety: {
        async listJournal() {
          throw new Error('EBUSY')
        },
        async undo() {
          seen.push({ active: hasActiveFolderWrite(ctx, entry.folderPath), epoch: folderWriteEpoch(ctx, entry.folderPath) })
          return { status: 'done', entry: { ...entry, status: 'undone' } }
        }
      }
    })
    const out = await fixHandlers(ctx)['journal:undo']({ entryId: 'e-1' })
    expect(out.status).toBe('done')
    expect(seen).toEqual([{ active: true, epoch: 1 }])
    expect(hasActiveFolderWrite(ctx, entry.folderPath)).toBe(false)
    expect(folderWriteEpoch(ctx, entry.folderPath)).toBeGreaterThanOrEqual(2)
  })
})

describe('review: fix:apply checks the shape of what the window sends', () => {
  it('refuses a missing or malformed call instead of throwing, and never treats an unknown group fix as enable', async () => {
    const applied: unknown[] = []
    const { ctx } = await makeContext({
      fixes: {
        async apply(_scan, request) {
          applied.push(request)
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
        }
      }
    })
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)
    const apply = handlers['fix:apply'] as (req: unknown) => Promise<unknown>

    for (const bad of [
      null,
      undefined,
      {},
      { via: 'finding', findingId: 42, fix: 'turn-mods-on' },
      { via: 'group', fix: 'clear-caches', groupId: 'dir:hair' },
      { via: 'group', fix: 'enable-group', groupId: 7 }
    ]) {
      const res = (await apply(bad)) as { status: string }
      expect(res.status).toBe('refused')
    }
    expect(applied).toEqual([])
  })
})

describe('review: a fix that throws comes back as a calm refusal', () => {
  it('returns a refusal when fixes.apply throws before anything changed (the journal entry could not be written)', async () => {
    const { ctx } = await makeContext({
      fixes: {
        async apply() {
          throw new Error('journal entry could not be written: C:\\Users\\lila\\AppData')
        }
      }
    })
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)

    const res = await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(JSON.stringify(res)).not.toContain('lila')
  })

  it('a disable that stops part way and whose undo throws stays stopped-part-way, never not-started', async () => {
    const { ctx } = await makeContext({
      safety: {
        async runAction(plan) {
          return {
            status: 'stopped-part-way',
            entry: sampleJournalEntry({ id: plan.entryId, action: plan.action, groupId: plan.groupId, status: 'needs-attention' }),
            detail: 'disk full'
          }
        },
        async undo() {
          throw new Error('journal locked: C:\\Users\\lila\\AppData')
        }
      }
    })
    ctx.fixes.apply = (scan, request, onProgress) =>
      applyFix({ safety: ctx.safety, paths: ctx.paths, newId: () => 'e-half' }, scan, request, onProgress)
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)

    const res = await handlers['fix:apply']({ via: 'group', fix: 'disable-group', groupId: 'dir:hair' })
    expect(res.status).toBe('stopped-part-way')
    expect(JSON.stringify(res)).not.toContain('lila')
  })
})

describe('last check: an unreadable fiftyfifty.json blocks fixes', () => {
  it('treats a file it cannot read or understand as a 50/50 test in progress, for fix:apply and journal:undo', async () => {
    const { ctx } = await makeContext()
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)
    const stateFile = join(ctx.paths.stateDir, 'fiftyfifty.json')
    const refused = { status: 'refused', refusal: { why: 'fifty-fifty-running' } }

    for (const text of ['{ "phase": "awaiting', '', '{}', 'null', '[]', '{"phase":5}', '{"phase":null}']) {
      await writeFile(stateFile, text, 'utf8')
      expect(
        await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' }),
        `fix:apply with ${JSON.stringify(text)}`
      ).toEqual(refused)
      expect(
        await handlers['fix:apply']({ via: 'group', fix: 'disable-group', groupId: 'dir:hair' }),
        `disable-group with ${JSON.stringify(text)}`
      ).toEqual(refused)
      expect(await handlers['journal:undo']({ entryId: 'e-1' }), `journal:undo with ${JSON.stringify(text)}`).toEqual(
        refused
      )
    }

    // Something that is there but is not a readable file (works the same on Windows and macOS).
    await rm(stateFile)
    await mkdir(stateFile)
    expect(await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).toEqual(refused)
  })

  it('still lets fixes through when there is no fiftyfifty.json at all', async () => {
    const { ctx } = await makeContext()
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)
    const res = await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    expect(res.status).toBe('done')
  })
})

describe('stage review: journal read failures never leak paths over IPC', () => {
  it('journal:list and groups:disabled reject without filesystem paths or usernames when reading fails', async () => {
    const rawErr = Object.assign(
      new Error("EACCES: permission denied, scandir 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\journal'"),
      { code: 'EACCES', path: 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\journal' }
    )
    const { ctx } = await makeContext({
      safety: {
        async listJournal() {
          throw rawErr
        }
      },
      fixes: {
        async disabledGroups() {
          throw rawErr
        }
      }
    })
    const handlers = fixHandlers(ctx)

    for (const call of [() => handlers['journal:list'](undefined), () => handlers['groups:disabled'](undefined)]) {
      const msg = await call().then(
        () => null,
        (err: unknown) => (err instanceof Error ? err.message : String(err))
      )
      expect(msg).not.toBeNull()
      expect(msg!).not.toMatch(/Lila|AppData|EACCES|[A-Z]:\\|\//i)
    }
  })
})

describe('backup:summary and backup:prune handlers (PR 23)', () => {
  it('backup:summary waits for startupRecovery() and passes resolved folderPath or null to safety.backupSummary', async () => {
    let finish!: () => void
    const order: string[] = []
    const recoverSpy = vi.fn<Safety['recover']>(
      () =>
        new Promise((resolve) => {
          finish = () => {
            order.push('recovered')
            resolve([])
          }
        })
    )
    const summarySpy = vi.fn<Safety['backupSummary']>(async (folderPath) => {
      order.push(`summary:${folderPath ?? 'null'}`)
      return {
        status: folderPath ? { state: 'verified', backupId: 'b1', at: '2026-11-24T12:00:00.000Z' } : { state: 'none' },
        verifiedCount: folderPath ? 2 : 0,
        totalBytes: 4096,
        reclaimableBytes: 1024,
        reclaimableBackups: 1,
        canPrune: true
      }
    })
    const { ctx } = await makeContext({ safety: { recover: recoverSpy, backupSummary: summarySpy } })
    const handlers = fixHandlers(ctx)

    const pending = handlers['backup:summary'](undefined)
    await new Promise((r) => setTimeout(r, 15))
    expect(summarySpy).not.toHaveBeenCalled()

    finish()
    expect((await pending).status).toEqual({ state: 'none' })
    expect(order).toEqual(['recovered', 'summary:null'])

    await writeFile(
      join(ctx.paths.stateDir, 'settings.json'),
      JSON.stringify({ welcome: 'seen', folderPath: '/saved/The Sims 4' }),
      'utf8'
    )
    await handlers['backup:summary'](undefined)
    expect(summarySpy).toHaveBeenLastCalledWith('/saved/The Sims 4')

    const scan = sampleScan()
    ctx.session.scan = scan
    await handlers['backup:summary'](undefined)
    expect(summarySpy).toHaveBeenLastCalledWith(scan.folder.path)
  })

  it('backup:prune waits for startupRecovery(), refuses fifty-fifty-running, and serializes on oneAtATime(ctx)', async () => {
    let finishRecovery!: () => void
    let finishApply!: () => void
    const order: string[] = []

    const recoverSpy = vi.fn<Safety['recover']>(
      () =>
        new Promise((resolve) => {
          finishRecovery = () => {
            order.push('recovered')
            resolve([])
          }
        })
    )
    const applySpy = vi.fn<Fixes['apply']>(
      () =>
        new Promise((resolve) => {
          order.push('apply:start')
          finishApply = () => {
            order.push('apply:end')
            resolve({ status: 'done', entry: sampleJournalEntry() })
          }
        })
    )
    const pruneSpy = vi.fn<Safety['pruneBackups']>(async (folderPath) => {
      order.push(`prune:${folderPath ?? 'null'}`)
      return {
        status: 'done',
        freedBytes: 1024,
        removedBackups: 1,
        summary: {
          status: { state: 'verified', backupId: 'b2', at: '2026-11-24T12:10:00.000Z' },
          verifiedCount: 2,
          totalBytes: 2048,
          reclaimableBytes: 0,
          reclaimableBackups: 0,
          canPrune: false
        }
      }
    })

    const { ctx } = await makeContext({
      safety: { recover: recoverSpy, pruneBackups: pruneSpy },
      fixes: { apply: applySpy }
    })
    const scan = sampleScan()
    ctx.session.scan = scan
    const handlers = fixHandlers(ctx)

    // Queue fix:apply first, then backup:prune -> both wait on recovery, and prune waits on fix:apply!
    const applyCall = handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })
    const pruneCall = handlers['backup:prune'](undefined)

    await new Promise((r) => setTimeout(r, 15))
    expect(applySpy).not.toHaveBeenCalled()
    expect(pruneSpy).not.toHaveBeenCalled()

    finishRecovery()
    await new Promise((r) => setTimeout(r, 15))
    expect(order).toEqual(['recovered', 'apply:start'])
    expect(pruneSpy).not.toHaveBeenCalled()

    finishApply()
    await applyCall
    const pruneRes = await pruneCall
    expect(pruneRes.status).toBe('done')
    expect(order).toEqual(['recovered', 'apply:start', 'apply:end', `prune:${scan.folder.path}`])

    // Refuses when fiftyfifty.json is active or unreadable, allows when stopped
    const stateFile = join(ctx.paths.stateDir, 'fiftyfifty.json')
    for (const raw of [JSON.stringify({ phase: 'awaiting-answer' }), '{broken']) {
      await writeFile(stateFile, raw, 'utf8')
      expect(await handlers['backup:prune'](undefined)).toEqual({
        status: 'refused',
        why: 'fifty-fifty-running'
      })
    }

    await writeFile(stateFile, JSON.stringify({ phase: 'stopped' }), 'utf8')
    expect((await handlers['backup:prune'](undefined)).status).toBe('done')
  })

  it('sanitizes unexpected errors and status fields in backup:prune and backup:summary so raw errors or OS paths never leak', async () => {
    const throwingPrune = await makeContext({
      safety: {
        async pruneBackups() {
          throw new Error("EACCES: permission denied, unlink 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\backups'")
        }
      }
    })
    const pruneRes = await fixHandlers(throwingPrune.ctx)['backup:prune'](undefined)
    expect(pruneRes).toEqual({
      status: 'failed',
      detail: 'Could not finish clearing old safety copies.'
    })
    expect(JSON.stringify(pruneRes)).not.toMatch(/Lila|AppData|EACCES|[A-Z]:\\|\//i)

    // Throwing backupSummary returns safe unknown status without leaking paths
    const throwingSummary = await makeContext({
      safety: {
        async backupSummary() {
          throw new Error("EACCES: scandir 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\backups'")
        }
      }
    })
    const sumThrown = await fixHandlers(throwingSummary.ctx)['backup:summary'](undefined)
    expect(sumThrown.status).toEqual({
      state: 'unknown',
      detail: 'We could not check your safety copy right now.'
    })
    expect(JSON.stringify(sumThrown)).not.toMatch(/Lila|AppData|EACCES|[A-Z]:\\|\//i)

    // Path-bearing status.at or status.detail from safety.backupSummary is sanitized fail-closed
    for (const badStatus of [
      { state: 'verified' as const, backupId: 'b1', at: 'C:\\Users\\Lila\\Documents\\The Sims 4' },
      { state: 'stale' as const, backupId: '../escape', at: '2026-11-24T12:00:00.000Z' },
      { state: 'unknown' as const, detail: 'Failed reading C:\\Users\\Lila\\AppData\\manifest.json' }
    ]) {
      const { ctx } = await makeContext({
        safety: {
          async backupSummary() {
            return {
              status: badStatus,
              verifiedCount: 1,
              totalBytes: 512,
              reclaimableBytes: 0,
              reclaimableBackups: 0,
              canPrune: false
            }
          }
        }
      })
      const res = await fixHandlers(ctx)['backup:summary'](undefined)
      expect(res.status).toEqual({
        state: 'unknown',
        detail: 'We could not check your safety copy right now.'
      })
      expect(JSON.stringify(res)).not.toMatch(/Lila|AppData|escape|[A-Z]:\\|\//i)
    }
  })
})

describe('PR 15: fix:apply makes a before-change save copy first, at most once a day, and never waits on it', () => {
  async function withSimsFolder(ctx: AppContext, root: string): Promise<string> {
    const { generateFixture, loadSpec } = await import('../../../scripts/fixtures/make-fixture.ts')
    const specs = join(import.meta.dirname, '../../../scripts/fixtures/specs')
    await generateFixture(await loadSpec(join(specs, 'p15-save-copies.json')), join(root, 'pc'))
    const folder = join(root, 'pc', 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const scan = sampleScan()
    ctx.session.scan = { ...scan, folder: { ...scan.folder, path: folder } }
    return folder
  }

  async function copyReasons(ctx: AppContext): Promise<string[]> {
    const { readdir, readFile } = await import('node:fs/promises')
    let ids: string[]
    try {
      ids = await readdir(ctx.paths.saveCopiesDir)
    } catch {
      return []
    }
    const reasons: string[] = []
    for (const id of ids) {
      const raw = await readFile(join(ctx.paths.saveCopiesDir, id, 'copy.json'), 'utf8')
      reasons.push((JSON.parse(raw) as { reason: string }).reason)
    }
    return reasons
  }

  it('copies her saves before the first fix of the day, not before the second', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx, root } = await makeContext({ fixes: { apply: applySpy } })
    await withSimsFolder(ctx, root)
    const handlers = fixHandlers(ctx)
    expect((await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).status).toBe(
      'done'
    )
    expect(await copyReasons(ctx)).toEqual(['before-change'])
    expect((await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).status).toBe(
      'done'
    )
    expect(await copyReasons(ctx)).toEqual(['before-change'])
    expect(applySpy).toHaveBeenCalledTimes(2)
  })

  it('a refused or failing save copy never blocks the fix', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx, root } = await makeContext({ fixes: { apply: applySpy } })
    await withSimsFolder(ctx, root)
    const handlers = fixHandlers(ctx)

    ctx.gameState = async () => 'unknown'
    expect((await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).status).toBe(
      'done'
    )
    ctx.gameState = async () => {
      throw new Error('no process list')
    }
    const realGate = ctx.gate
    ctx.gate = {
      run: async () => {
        throw new Error('the gate broke')
      }
    }
    expect((await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).status).toBe(
      'done'
    )
    ctx.gameState = async () => 'not-running'
    expect((await handlers['fix:apply']({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).status).toBe(
      'done'
    )
    ctx.gate = realGate
    expect(applySpy).toHaveBeenCalledTimes(3)
    expect(await copyReasons(ctx)).toEqual([])
  })
})

describe('v0.8.0 PR 1: cc-inspector FixCall shape guard (§7 step 1) and no-scan refusal (§7 step 2)', () => {
  const validCall = {
    via: 'cc-inspector' as const,
    fix: 'set-aside-files' as const,
    snapshotId: '20261203-080000-ab12',
    packageIds: ['p0', 'p12']
  }

  it('allows a valid via: cc-inspector set-aside-files call', () => {
    expect(isFixCall(validCall)).toBe(true)
    expect(
      isFixCall({
        ...validCall,
        packageIds: Array.from({ length: CC_CAPS.maxSetAsidePackages }, (_, i) => `p${i}`)
      })
    ).toBe(true)
  })

  it('denies every malformed clause of §7 step 1', () => {
    // Wrong fix name
    expect(isFixCall({ ...validCall, fix: 'disable-group' })).toBe(false)
    // Bad snapshotId (empty, uppercase, too long, non-string)
    expect(isFixCall({ ...validCall, snapshotId: '' })).toBe(false)
    expect(isFixCall({ ...validCall, snapshotId: 'BAD_ID' })).toBe(false)
    expect(isFixCall({ ...validCall, snapshotId: 'a'.repeat(41) })).toBe(false)
    expect(isFixCall({ ...validCall, snapshotId: 123 })).toBe(false)
    // packageIds not an array, empty, or past maxSetAsidePackages
    expect(isFixCall({ ...validCall, packageIds: 'p1' })).toBe(false)
    expect(isFixCall({ ...validCall, packageIds: [] })).toBe(false)
    expect(
      isFixCall({
        ...validCall,
        packageIds: Array.from({ length: CC_CAPS.maxSetAsidePackages + 1 }, (_, i) => `p${i}`)
      })
    ).toBe(false)
    // Bad packageId element (not matching /^p[0-9]{1,7}$/, non-string, path-like, wrong prefix)
    expect(isFixCall({ ...validCall, packageIds: ['i1'] })).toBe(false)
    expect(isFixCall({ ...validCall, packageIds: ['p'] })).toBe(false)
    expect(isFixCall({ ...validCall, packageIds: ['p12345678'] })).toBe(false)
    expect(isFixCall({ ...validCall, packageIds: ['Mods/foo.package'] })).toBe(false)
    expect(isFixCall({ ...validCall, packageIds: [1] })).toBe(false)
    // Duplicate packageIds
    expect(isFixCall({ ...validCall, packageIds: ['p1', 'p1'] })).toBe(false)
    // Missing required keys
    expect(isFixCall({ via: 'cc-inspector', fix: 'set-aside-files', snapshotId: validCall.snapshotId })).toBe(false)
    expect(isFixCall({ via: 'cc-inspector', fix: 'set-aside-files', packageIds: ['p1'] })).toBe(false)
    expect(isFixCall({ via: 'cc-inspector', snapshotId: validCall.snapshotId, packageIds: ['p1'] })).toBe(false)
    // Extra unexpected keys
    expect(isFixCall({ ...validCall, files: ['bad.package'] })).toBe(false)
    // Sparse array, null-prototype object, getter property, extra symbol key
    const sparse: string[] = []
    sparse[1] = 'p1'
    expect(isFixCall({ ...validCall, packageIds: sparse })).toBe(false)
    const nullProto = Object.assign(Object.create(null), validCall)
    expect(isFixCall(nullProto)).toBe(false)
    const withGetter = { ...validCall }
    Object.defineProperty(withGetter, 'packageIds', { get: () => ['p1'], enumerable: true })
    expect(isFixCall(withGetter)).toBe(false)
    const withSymbol = { ...validCall, [Symbol('extra')]: true }
    expect(isFixCall(withSymbol)).toBe(false)
  })

  it('refuses a valid cc-inspector FixCall with out-of-date/no-scan in PR 1 and calls neither fixes.apply nor copyBeforeChange', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx } = await makeContext({ fixes: { apply: applySpy } })
    ctx.session.scan = sampleScan()
    const handlers = fixHandlers(ctx)
    const outcome = await handlers['fix:apply'](validCall)
    expect(outcome).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'no-scan' } })
    expect(applySpy).not.toHaveBeenCalled()
  })

  it('PR 4 (§7 steps 3-5): when enabled, resolves opaque packageIds, calls fixes.apply with set-aside-files, marks set aside, and refuses unknown ids', async () => {
    const applySpy = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx } = await makeContext({ fixes: { apply: applySpy } })
    ctx.session.scan = sampleScan()
    const marked: Array<{ snapshotId: string; packageIds: string[] }> = []
    ctx.ccInspector = {
      resolveSetAside: (snapshotId, packageIds) =>
        snapshotId === validCall.snapshotId && packageIds.every((id) => id === 'p0' || id === 'p12')
          ? ['Hair/A.package', 'Hair/B.package']
          : null,
      markSetAside: (snapshotId, packageIds) => {
        marked.push({ snapshotId, packageIds })
      },
      casPackages: () => null,
      eaIndex: () => ({ state: 'unavailable' })
    }
    const handlers = fixHandlers(ctx, { ccInspectorReady: true })

    // Unknown package id -> file-changed refusal without calling fixes.apply
    const badRes = await handlers['fix:apply']({ ...validCall, packageIds: ['p99'] })
    expect(badRes).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(applySpy).not.toHaveBeenCalled()

    // Valid opaque ids -> resolves paths, delegates to fixes.apply, and marks set aside
    const okRes = await handlers['fix:apply'](validCall)
    expect(okRes.status).toBe('done')
    expect(applySpy).toHaveBeenCalledTimes(1)
    expect(applySpy.mock.calls[0]![1]).toEqual({
      fix: 'set-aside-files',
      files: ['Hair/A.package', 'Hair/B.package']
    })
    expect(marked).toEqual([{ snapshotId: validCall.snapshotId, packageIds: ['p0', 'p12'] }])
  })

  it('PR 4 (§7 step 5): on stopped-part-way marks only packages whose move step applied, and refuses stale snapshotId via service', async () => {
    const scan = sampleScan()
    const movedPath = join(scan.folder.path, 'Mods', 'Hair/A.package')
    const unmovedPath = join(scan.folder.path, 'Mods', 'Hair/B.package')
    const applySpy = vi.fn<Fixes['apply']>(async () => ({
      status: 'stopped-part-way',
      detail: 'Stopped after first file',
      entry: {
        ...sampleJournalEntry(),
        steps: [
          { kind: 'move', from: movedPath, to: 'holding/a', bytes: 100, sha256: 'a'.repeat(64), state: 'applied' },
          { kind: 'move', from: unmovedPath, to: 'holding/b', bytes: 100, sha256: 'b'.repeat(64), state: 'pending' }
        ]
      }
    }))
    const { ctx } = await makeContext({ fixes: { apply: applySpy } })
    ctx.session.scan = scan

    const marked: string[][] = []
    ctx.ccInspector = {
      resolveSetAside: () => ['Hair/A.package', 'Hair/B.package'],
      markSetAside: (_snapId, ids) => {
        marked.push(ids)
      },
      casPackages: () => null,
      eaIndex: () => ({ state: 'unavailable' })
    }
    const handlers = fixHandlers(ctx, { ccInspectorReady: true })

    // Stopped part way with 2 IDs -> ONLY 'p0' (whose move step is 'applied') is marked set aside
    const partial = await handlers['fix:apply'](validCall)
    expect(partial.status).toBe('stopped-part-way')
    expect(marked).toEqual([['p0']])

    // Real attached CcInspectorService with a live built snapshot:
    // 1) wrong snapshotId -> out-of-date/no-scan (via isCurrentSnapshot)
    // 2) current snapshotId + unknown packageId -> out-of-date/file-changed (via resolveSetAside)
    // 3) current snapshotId + valid packageId -> done, then repeat same packageId -> out-of-date/file-changed
    const simsDir = await makeTempDir('sims-cc-stale-')
    await mkdir(join(simsDir, 'Mods', 'Hair'), { recursive: true })
    await writeFile(join(simsDir, 'Mods', 'Hair', 'A.package'), Buffer.alloc(16))
    const inv = await buildInventory({ modsDir: join(simsDir, 'Mods'), curseForgeInstanceFile: null })

    const okApply = vi.fn<Fixes['apply']>(async () => ({ status: 'done', entry: sampleJournalEntry() }))
    const { ctx: ctx2 } = await makeContext({ fixes: { apply: okApply } })
    ctx2.ccInspector = undefined
    const svc = attachCcInspector(ctx2)
    ctx2.session.scan = {
      ...scan,
      id: 'scan-live-cc',
      folder: { ...scan.folder, path: simsDir },
      inventory: inv
    }
    const built = await svc.build(true)
    expect(built.status).toBe('done')
    if (built.status !== 'done') return
    const liveSnapId = built.snapshot.snapshotId
    expect(svc.isCurrentSnapshot(liveSnapId)).toBe(true)

    const handlers2 = fixHandlers(ctx2, { ccInspectorReady: true })

    // 1) Wrong snapshotId hits isCurrentSnapshot -> out-of-date/no-scan
    const staleRes = await handlers2['fix:apply']({
      via: 'cc-inspector',
      fix: 'set-aside-files',
      snapshotId: '20200101-000000-0000',
      packageIds: ['p0']
    })
    expect(staleRes).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'no-scan' } })
    expect(okApply).not.toHaveBeenCalled()

    // 2) Current snapshotId + unknown packageId hits resolveSetAside -> out-of-date/file-changed
    const unknownPkgRes = await handlers2['fix:apply']({
      via: 'cc-inspector',
      fix: 'set-aside-files',
      snapshotId: liveSnapId,
      packageIds: ['p999']
    })
    expect(unknownPkgRes).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(okApply).not.toHaveBeenCalled()

    // 3) Current snapshotId + live packageId succeeds and marks p0 set aside; repeat call -> file-changed
    const firstDone = await handlers2['fix:apply']({
      via: 'cc-inspector',
      fix: 'set-aside-files',
      snapshotId: liveSnapId,
      packageIds: ['p0']
    })
    expect(firstDone.status).toBe('done')
    expect(okApply).toHaveBeenCalledTimes(1)

    const repeatRes = await handlers2['fix:apply']({
      via: 'cc-inspector',
      fix: 'set-aside-files',
      snapshotId: liveSnapId,
      packageIds: ['p0']
    })
    expect(repeatRes).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(okApply).toHaveBeenCalledTimes(1)
  })
})
