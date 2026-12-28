// @vitest-environment node
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AutoFixRunOutcome,
  JournalEntry,
  ModGroup,
  ModStatusReport,
  Scan
} from '../../shared/model.ts'
import { PATCH_DAY_CAPS } from '../../shared/patchday.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { autoFixHandlers } from '../autofix/handlers.ts'
import type { StoredAutoFixPlan } from '../autofix/index.ts'
import type { Host } from '../locate/host.ts'
import { markGameVersionSeen, readGameVersionState } from '../patchguard/watch.ts'
import type { AppContext, GateResult, WriteRequest } from '../ports.ts'
import { patchDayHandlers, type PatchDayHandlerOptions } from './handlers.ts'
import { readPatchDayState } from './store.ts'

// The shipped catalog has no advisories yet. Seed catalog data only, leaving both resolvers and checks intact.
vi.mock('../modstatus/catalog-data.ts', async (importOriginal) => {
  const data = await importOriginal<typeof import('../modstatus/catalog-data.ts')>()
  return {
    ...data,
    PER_UPDATE_NOTES: [{
      versionPrefix: '1.131', kind: 'heads-up', title: 'Patch news', body: 'Check your mods.',
      sourceUrl: 'https://scarletsrealm.com/the-mod-list/', checkedOn: '2026-12-02'
    }],
    KNOWN_MODS: data.KNOWN_MODS.map((sig) => sig.id !== 'ui-cheats' ? sig : {
      ...sig,
      removalRisk: {
        note: 'Read before removing.', sourceUrl: 'https://www.patreon.com/weerbesu/posts', checkedOn: '2026-12-02'
      }
    })
  }
})

const execMock = vi.hoisted(() => ({
  handler: null as null | ((ctx: AppContext, plan: StoredAutoFixPlan) => Promise<AutoFixRunOutcome>),
  calls: [] as { planId: string; stepIds: string[]; issue: string }[]
}))

vi.mock('../autofix/index.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../autofix/index.ts')>()
  return {
    ...real,
    executeAutoFixPlan: async (ctx: AppContext, plan: StoredAutoFixPlan, onProgress?: Parameters<typeof real.executeAutoFixPlan>[2]) => {
      if (execMock.handler === null) return await real.executeAutoFixPlan(ctx, plan, onProgress)
      execMock.calls.push({
        planId: plan.planId,
        stepIds: plan.steps.map((s) => s.preview.id),
        issue: plan.issue
      })
      return await execMock.handler(ctx, plan)
    }
  }
})

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-helper-pd-handlers-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  execMock.handler = null
  execMock.calls = []
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function makeScanWithMods(folderPath: string, version = '1.131.15.1020'): Scan {
  const groups: ModGroup[] = [
    {
      id: 'dir:ui-cheats',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI_Cheats/ui_cheats_extension.ts4script'],
      bytes: 2048,
      hasScript: true,
      curseForge: null
    },
    {
      id: 'cf:110101',
      label: 'MCCC',
      source: 'curseforge',
      files: ['MCCC/mc_cmd_center.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: { addonId: 110101, fileId: 6001, fileDate: '2026-12-03T08:00:00.000Z' }
    },
    {
      id: 'dir:mystery',
      label: 'Mystery Script',
      source: 'folder',
      files: ['Mystery/odd_mod.ts4script'],
      bytes: 1024,
      hasScript: true,
      curseForge: null
    }
  ]
  return sampleScan({
    id: 'scan-1',
    folder: {
      path: folderPath,
      inOneDrive: false,
      newestFileAt: new Date('2026-12-02T18:00:00.000Z')
    },
    game: { path: 'C:\\Install', version, packs: [] },
    inventory: {
      modsDir: join(folderPath, 'Mods'),
      modsDirState: 'present',
      files: [
        {
          relPath: 'UI_Cheats/ui_cheats_extension.ts4script',
          groupId: 'dir:ui-cheats',
          bytes: 2048,
          modifiedAt: '2026-11-10T12:00:00.000Z',
          hash: { status: 'not-needed' },
          depth: 1,
          kind: 'script',
          script: { status: 'ok', entries: ['ui_cheats/__init__.pyc'] }
        },
        {
          relPath: 'MCCC/mc_cmd_center.ts4script',
          groupId: 'cf:110101',
          bytes: 4096,
          modifiedAt: '2026-12-03T09:00:00.000Z',
          hash: { status: 'not-needed' },
          depth: 1,
          kind: 'script',
          script: { status: 'ok', entries: ['mc_cmd_center/__init__.pyc'] }
        },
        {
          relPath: 'Mystery/odd_mod.ts4script',
          groupId: 'dir:mystery',
          bytes: 1024,
          modifiedAt: '2026-11-10T12:20:00.000Z',
          hash: { status: 'not-needed' },
          depth: 1,
          kind: 'script',
          script: { status: 'ok', entries: ['odd_mod/__init__.pyc'] }
        }
      ],
      groups,
      resourceCfg: { status: 'ok', maxPackageDepth: 5 },
      curseForge: { status: 'not-found' },
      skipped: []
    }
  })
}

async function setupEnv(options?: {
  version?: string | null
  fiftyFifty?: unknown
  gateHook?: (req: WriteRequest) => Promise<GateResult | null>
  withScan?: boolean
}) {
  const root = await makeTempDir()
  const simsDir = join(root, 'Sims4')
  const installDir = join(root, 'Install')
  const stateDir = join(root, 'data', 'state')
  const saveCopiesDir = join(root, 'data', 'save-copies')
  const journalDir = join(root, 'data', 'journal')
  const holdingDir = join(root, 'data', 'holding')

  await mkdir(join(simsDir, 'Mods'), { recursive: true })
  await mkdir(join(installDir, 'Game', 'Bin'), { recursive: true })
  await mkdir(stateDir, { recursive: true })
  await mkdir(saveCopiesDir, { recursive: true })
  await mkdir(journalDir, { recursive: true })
  await mkdir(holdingDir, { recursive: true })

  const exePath = join(installDir, 'Game', 'Bin', 'TS4_x64.exe')
  await writeFile(exePath, 'exe')
  const patchDate = new Date('2026-12-02T18:00:00.000Z')
  await utimes(exePath, patchDate, patchDate)

  await writeFile(join(simsDir, 'Options.ini'), '[options]\nmodsdisabled = 0\n')
  await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ folderPath: simsDir }))
  await writeFile(
    join(stateDir, 'game-version.json'),
    JSON.stringify({ format: 1, version: '1.130.60.1030', seenAt: '2026-11-20T18:00:00.000Z' })
  )

  if (options?.fiftyFifty !== undefined) {
    await writeFile(join(stateDir, 'fiftyfifty.json'), JSON.stringify(options.fiftyFifty))
  }

  let currentVersion = options?.version === undefined ? '1.131.15.1020' : options.version
  let now = new Date('2026-12-02T19:00:00.000Z')
  let idSeq = 0
  const openedUrls: string[] = []
  const journal: JournalEntry[] = []

  const host: Host = {
    env: {},
    documentsDir: join(root, 'Docs'),
    readRegistry: async () => (currentVersion !== null ? installDir : undefined),
    fileVersion: async () => currentVersion ?? undefined,
    listProcesses: async () => []
  }

  const ctx = {
    host,
    clock: { now: () => now },
    newId: () => `id-${++idSeq}`,
    paths: {
      dataDir: join(root, 'data'),
      stateDir,
      saveCopiesDir,
      journalDir,
      holdingDir,
      curseForgeInstanceFile: null
    },
    gate: {
      async run(req: WriteRequest): Promise<GateResult> {
        if (options?.gateHook) {
          const custom = await options.gateHook(req)
          if (custom !== null) return custom
        }
        for (const op of req.ops) {
          if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
          else if (op.op === 'write') await writeFile(op.path, op.data)
        }
        return { status: 'done' }
      }
    },
    safety: {
      async listJournal() {
        return [...journal]
      },
      async undo(entryId: string) {
        const entry = journal.find((e) => e.id === entryId)
        if (!entry) return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
        entry.status = 'undone'
        // Undo leaves entry.undo unchanged. Only clearing the old copy makes it permanently unavailable.
        entry.undoneAt = now.toISOString()
        return { status: 'done', entry }
      }
    },
    session: {
      scan: options?.withScan === false ? null : makeScanWithMods(simsDir, currentVersion ?? '1.131.15.1020')
    },
    emit: () => {},
    startupRecovery: async () => ({ status: 'finished', touched: [] }),
    openWeb: async (url: string) => {
      openedUrls.push(url)
      return 'opened' as const
    }
  } as unknown as AppContext

  return {
    root,
    simsDir,
    stateDir,
    ctx,
    openedUrls,
    journal,
    setNow: (next: Date) => {
      now = next
    },
    setVersion: (next: string | null) => {
      currentVersion = next
    }
  }
}

describe('patchDayHandlers', () => {
  describe('readiness flag', () => {
    it('returns not-ready on every channel when disabled without touching ctx', async () => {
      const untouchable = new Proxy({} as AppContext, {
        get(_t, prop) {
          throw new Error(`touched ctx.${String(prop)}`)
        }
      })
      const h = patchDayHandlers(untouchable, { ready: false })
      expect((await h['patchday:state'](undefined)).ready).toBe(false)
      expect(await h['patchday:ack']({ ack: 'all-done' })).toEqual({ ok: false, refusal: { why: 'not-ready' } })
      expect(await h['patchday:set-aside-preview']({ scanId: 's' })).toEqual({ ok: false, refusal: { why: 'not-ready' } })
      expect(await h['patchday:set-aside']({ scanId: 's', planId: 'p', stepIds: ['step-1'] })).toEqual({
        ok: false,
        refusal: { why: 'not-ready' }
      })
      expect(await h['patchday:open-page']({ which: 'update-note' })).toBe('not-ready')
    })
  })

  describe('patchday:state and patchday:ack (one-way coupling & episodes)', () => {
    it('keeps patchday:state read-only by default and exposes updateNote + catalogCheckedFor', async () => {
      let gateCalls = 0
      const env = await setupEnv({
        gateHook: async () => {
          gateCalls += 1
          return null
        }
      })
      const note = {
        versionPrefix: '1.131',
        kind: 'wait-for-ea' as const,
        title: 'Wait for EA hotfix',
        body: 'Known game issue.',
        hasSource: true
      }
      const h = patchDayHandlers(env.ctx, {
        checkStatus: async (): Promise<ModStatusReport> => ({
          checkedAt: '2026-12-02T19:00:00.000Z',
          gameVersion: '1.131.15.1020',
          source: 'local-only',
          onlineStatus: 'idle',
          entries: [],
          unknownCount: 0,
          updateNote: note,
          catalogCheckedFor: '1.130.60.1030'
        })
      })

      const state = await h['patchday:state'](undefined)
      expect(gateCalls).toBe(0)
      expect(state.ready).toBe(true)
      expect(state.note).toEqual(note)
      expect(state.catalogCheckedFor).toBe('1.130.60.1030')
      expect(state.episode?.toVersion).toBe('1.131.15.1020')
      expect(state.episode?.closedAt).toBeNull()
    })

    it('patchguard:seen never closes or hides an episode, while all-done closes episode and calls markGameVersionSeen', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })

      // Calling patchguard:seen advances game-version.json, NOT Patch Day's episode!
      await markGameVersionSeen(env.ctx)
      const seenBefore = await readGameVersionState(env.stateDir)
      expect(seenBefore?.version).toBe('1.131.15.1020')

      const stateAfterSeen = await h['patchday:state'](undefined)
      expect(stateAfterSeen.episode?.toVersion).toBe('1.131.15.1020')
      expect(stateAfterSeen.episode?.closedAt).toBeNull()

      // Skip acks compose cleanly without overwriting each other.
      const skipSetAside = await h['patchday:ack']({ ack: 'skip-set-aside' })
      expect(skipSetAside.ok).toBe(true)
      if (skipSetAside.ok) {
        expect(skipSetAside.value.steps[1]!.state).toBe('skipped')
      }

      const skipRes = await h['patchday:ack']({ ack: 'skip-caches' })
      expect(skipRes.ok).toBe(true)
      if (skipRes.ok) {
        expect(skipRes.value.steps[1]!.state).toBe('skipped')
        expect(skipRes.value.steps[2]!.state).toBe('skipped')
      }

      // Reset game-version.json to older version to prove all-done advances it too.
      await writeFile(
        join(env.stateDir, 'game-version.json'),
        JSON.stringify({ format: 1, version: '1.130.60.1030', seenAt: '2026-11-20T18:00:00.000Z' })
      )

      const doneRes = await h['patchday:ack']({ ack: 'all-done' })
      expect(doneRes.ok).toBe(true)
      if (doneRes.ok) {
        expect(doneRes.value.episode?.closedAt).toBe('2026-12-02T19:00:00.000Z')
      }
      const storedPd = await readPatchDayState(env.stateDir)
      expect(storedPd?.lastDealtWithVersion).toBe('1.131.15.1020')
      const seenAfter = await readGameVersionState(env.stateDir)
      expect(seenAfter?.version).toBe('1.131.15.1020')

      // Subsequent ack on already-closed episode refuses no-episode.
      expect(await h['patchday:ack']({ ack: 'skip-set-aside' })).toEqual({
        ok: false,
        refusal: { why: 'no-episode' }
      })

      // Hotfix opens a new episode and accepts acks again.
      env.setVersion('1.131.20.1020')
      env.setNow(new Date('2026-12-05T10:00:00.000Z'))
      const hotfixState = await h['patchday:state'](undefined)
      expect(hotfixState.episode?.toVersion).toBe('1.131.20.1020')
      expect(hotfixState.episode?.fromVersion).toBe('1.131.15.1020')
      expect(hotfixState.episode?.closedAt).toBeNull()
      expect(hotfixState.steps[2]!.state).not.toBe('skipped')
    })

    it('refuses an acknowledgement queued for a patch that has since changed', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })
      expect((await h['patchday:state'](undefined)).episode?.toVersion).toBe('1.131.15.1020')
      env.setVersion('1.131.20.1020')
      expect(await h['patchday:ack']({ ack: 'all-done' })).toEqual({ ok: false, refusal: { why: 'out-of-date' } })
      expect(await readPatchDayState(env.stateDir)).toBeNull()
      expect((await readGameVersionState(env.stateDir))?.version).toBe('1.130.60.1030')
      expect((await h['patchday:state'](undefined)).episode?.closedAt).toBeNull()
      expect((await h['patchday:ack']({ ack: 'all-done' })).ok).toBe(true)
    })

    it('still closes the episode on all-done even if markGameVersionSeen write fails', async () => {
      const env = await setupEnv({
        gateHook: async (req) => {
          const writesGameVersion = req.ops.some(
            (op) => op.op === 'write' && op.path.endsWith('game-version.json')
          )
          if (writesGameVersion) {
            return { status: 'failed', opsDone: 0, detail: 'simulated failure' }
          }
          return null
        }
      })
      const h = patchDayHandlers(env.ctx, { ready: true })

      const res = await h['patchday:ack']({ ack: 'all-done' })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.value.episode?.closedAt).toBe('2026-12-02T19:00:00.000Z')
      }
      // Patch Day state closed, while game-version.json stayed at old version (banner simply stays).
      const storedPd = await readPatchDayState(env.stateDir)
      expect(storedPd?.lastDealtWithVersion).toBe('1.131.15.1020')
      const gv = await readGameVersionState(env.stateDir)
      expect(gv?.version).toBe('1.130.60.1030')
    })

    it('rejects bad-request and no-episode acks', async () => {
      const env = await setupEnv({ version: null, withScan: false })
      const h = patchDayHandlers(env.ctx, { ready: true })

      expect(await h['patchday:ack']('nope' as never)).toEqual({ ok: false, refusal: { why: 'bad-request' } })
      expect(await h['patchday:ack']({ ack: 'mark' as never })).toEqual({ ok: false, refusal: { why: 'bad-request' } })
      expect(await h['patchday:ack']({ ack: 'all-done' })).toEqual({ ok: false, refusal: { why: 'no-episode' } })
    })
  })

  describe('patchday:set-aside-preview and patchday:set-aside', () => {
    it('narrows to ticked stepIds in plan order, runs once, and reverts step 2 on autofix:undo-run', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })
      const af = autoFixHandlers(env.ctx)

      const prev = await h['patchday:set-aside-preview']({ scanId: 'scan-1' })
      expect(prev.ok).toBe(true)
      if (!prev.ok) return
      expect(prev.value.rows).toHaveLength(3)
      const [row1, , row3] = prev.value.rows

      execMock.handler = async (_ctx, plan) => {
        const runId = 'run-pd-1'
        for (let i = 0; i < plan.steps.length; i += 1) {
          const step = plan.steps[i]!
          env.journal.push({
            id: `j-${i + 1}`,
            at: '2026-12-02T19:05:00.000Z',
            action: 'disable-group',
            summary: step.preview.label,
            origin: { by: 'auto-fix', runId, issue: 'after-update' },
            folderPath: env.simsDir,
            groupId: step.preview.groupId,
            groupLabel: step.preview.label,
            hasScript: true,
            backupId: 'b-1',
            steps: [],
            status: 'done',
            undo: 'can-undo',
            undoneAt: null
          })
        }
        return {
          status: 'done',
          runId,
          issue: 'after-update',
          entries: [...env.journal],
          skippedNotes: [],
          scan: env.ctx.session.scan!
        }
      }

      // Pass stepIds out of order: narrowing must keep plan order (step-1 then step-3).
      const runRes = await h['patchday:set-aside']({
        scanId: 'scan-1',
        planId: prev.value.planId,
        stepIds: [row3!.stepId, row1!.stepId]
      })
      expect(runRes.ok).toBe(true)
      if (!runRes.ok) return
      expect(runRes.run.status).toBe('done')
      expect(execMock.calls).toEqual([
        { planId: prev.value.planId, stepIds: [row1!.stepId, row3!.stepId], issue: 'after-update' }
      ])

      // Step 2 is now done with runId.
      const afterRunState = await h['patchday:state'](undefined)
      expect(afterRunState.steps[1]).toEqual({
        id: 'set-aside',
        state: 'done',
        at: '2026-12-02T19:05:00.000Z',
        runId: 'run-pd-1',
        blockedBy: null
      })

      // Running autofix:undo-run reverts step 2 back to not-yet automatically!
      const undoRes = await af['autofix:undo-run']({ runId: 'run-pd-1' })
      expect(undoRes.status).toBe('done')
      const afterUndoState = await h['patchday:state'](undefined)
      expect(afterUndoState.steps[1]).toEqual({
        id: 'set-aside',
        state: 'not-yet',
        at: null,
        runId: null,
        blockedBy: null
      })
    })

    it('runs 50/50 check before plan lookup inside runHeldAutoFixPlan (even on malformed request)', async () => {
      const env = await setupEnv({ fiftyFifty: { phase: 'running' } })
      const h = patchDayHandlers(env.ctx, { ready: true })

      const res = await h['patchday:set-aside']({ junk: true } as never)
      expect(res).toEqual({
        ok: true,
        run: { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
      })
    })

    it('allows only one execution across two queued calls for the same planId, and keeps plan on retryable refusal', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })

      const prev = await h['patchday:set-aside-preview']({ scanId: 'scan-1' })
      expect(prev.ok).toBe(true)
      if (!prev.ok) return
      const stepId = prev.value.rows[0]!.stepId

      // Retryable refusal keeps the plan.
      execMock.handler = async () => ({ status: 'refused', refusal: { why: 'not-started' } })
      const retryable = await h['patchday:set-aside']({
        scanId: 'scan-1',
        planId: prev.value.planId,
        stepIds: [stepId]
      })
      expect(retryable).toEqual({ ok: true, run: { status: 'refused', refusal: { why: 'not-started' } } })

      // Two concurrent calls: first executes and consumes the plan inside lock; second sees out-of-date.
      execMock.handler = async () => {
        await new Promise((r) => setTimeout(r, 10))
        return {
          status: 'done',
          runId: 'run-once',
          issue: 'after-update',
          entries: [],
          skippedNotes: [],
          scan: env.ctx.session.scan!
        }
      }
      const [first, second] = await Promise.all([
        h['patchday:set-aside']({ scanId: 'scan-1', planId: prev.value.planId, stepIds: [stepId] }),
        h['patchday:set-aside']({ scanId: 'scan-1', planId: prev.value.planId, stepIds: [stepId] })
      ])
      expect(first.ok).toBe(true)
      expect(second).toEqual({ ok: false, refusal: { why: 'out-of-date' } })
      expect(execMock.calls).toHaveLength(2) // 1 retryable + 1 success, never 2 successes
    })

    it('enforces bad-request, no-scan, TTL expiry, and maxHeldPlans eviction', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })

      expect(await h['patchday:set-aside-preview']({} as never)).toEqual({ ok: false, refusal: { why: 'bad-request' } })
      expect(await h['patchday:set-aside-preview']({ scanId: 'wrong-scan' })).toEqual({
        ok: false,
        refusal: { why: 'no-scan' }
      })

      // Create maxHeldPlans + 1 previews: first plan is evicted.
      const planIds: string[] = []
      let stepId = ''
      for (let i = 0; i < PATCH_DAY_CAPS.maxHeldPlans + 1; i += 1) {
        const res = await h['patchday:set-aside-preview']({ scanId: 'scan-1' })
        expect(res.ok).toBe(true)
        if (res.ok) {
          planIds.push(res.value.planId)
          stepId = res.value.rows[0]!.stepId
        }
      }
      expect(
        await h['patchday:set-aside']({ scanId: 'scan-1', planId: planIds[0]!, stepIds: [stepId] })
      ).toEqual({ ok: false, refusal: { why: 'out-of-date' } })

      // Invalid stepIds refuse bad-request and do not consume the plan.
      const latestPlanId = planIds[planIds.length - 1]!
      for (const badStepIds of [[], ['step-999'], [stepId, stepId], [123 as never]]) {
        expect(
          await h['patchday:set-aside']({ scanId: 'scan-1', planId: latestPlanId, stepIds: badStepIds })
        ).toEqual({ ok: false, refusal: { why: 'bad-request' } })
      }

      // Expired TTL refuses out-of-date.
      env.setNow(new Date(Date.parse('2026-12-02T19:00:00.000Z') + PATCH_DAY_CAPS.previewTtlMillis + 1))
      expect(
        await h['patchday:set-aside']({ scanId: 'scan-1', planId: latestPlanId, stepIds: [stepId] })
      ).toEqual({ ok: false, refusal: { why: 'out-of-date' } })

      // Mismatched scanId refuses no-scan.
      expect(
        await h['patchday:set-aside']({ scanId: 'other-scan', planId: latestPlanId, stepIds: [stepId] })
      ).toEqual({ ok: false, refusal: { why: 'no-scan' } })
    })
  })

  describe('patchday:open-page (allow-list across all four branches)', () => {
    it('opens the advertised note and removal warning by default and refuses missing sources', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })
      expect((await h['patchday:state'](undefined)).note?.hasSource).toBe(true)
      const preview = await h['patchday:set-aside-preview']({ scanId: 'scan-1' })
      expect(preview.ok && preview.value.rows.find((r) => r.groupId === 'dir:ui-cheats')?.canOpen)
        .toContain('removal-source')
      const open = h['patchday:open-page']
      expect(await open({ which: 'update-note' })).toBe('opened')
      expect(await open({ which: 'removal-source', scanId: 'scan-1', groupId: 'dir:ui-cheats' })).toBe('opened')
      expect(await open({ which: 'removal-source', scanId: 'scan-1', groupId: 'dir:mystery' })).toBe('refused')
      env.ctx.session.scan = makeScanWithMods(env.simsDir, '1.132.0.1020')
      expect(await open({ which: 'update-note' })).toBe('refused')
      expect(env.openedUrls).toEqual(['https://scarletsrealm.com/the-mod-list/', 'https://www.patreon.com/weerbesu/posts'])
    })

    it('uses the same CurseForge id bounds for preview and opening', async () => {
      const env = await setupEnv()
      env.ctx.session.scan!.inventory.groups[1]!.curseForge!.addonId = 2_000_000_001
      const h = patchDayHandlers(env.ctx, { ready: true })
      const preview = await h['patchday:set-aside-preview']({ scanId: 'scan-1' })
      expect(preview.ok).toBe(true)
      if (!preview.ok) return
      expect(preview.value.rows.find((r) => r.groupId === 'cf:110101')!.canOpen).not.toContain('curseforge')
      expect(await h['patchday:open-page']({ which: 'curseforge', scanId: 'scan-1', groupId: 'cf:110101' })).toBe('refused')
      expect(env.openedUrls).toEqual([])
    })

    it('drops a preview and a source link when the held check-up changes during lookup', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, { ready: true })
      const pendingPreview = h['patchday:set-aside-preview']({ scanId: 'scan-1' })
      const pendingLink = h['patchday:open-page']({ scanId: 'scan-1', groupId: 'dir:ui-cheats', which: 'catalog' })
      env.ctx.session.scan = null
      expect(await pendingPreview).toEqual({ ok: false, refusal: { why: 'no-scan' } })
      expect(await pendingLink).toBe('refused')
      expect(env.openedUrls).toEqual([])
    })

    it('opens allowed URLs for catalog, curseforge, removal-source, and update-note', async () => {
      const env = await setupEnv()
      const opts: PatchDayHandlerOptions = {
        ready: true,
        links: {
          updateNoteUrl: () => 'https://scarletsrealm.com/the-mod-list/',
          removalSourceUrl: () => 'https://www.patreon.com/weerbesu'
        }
      }
      const h = patchDayHandlers(env.ctx, opts)

      expect(await h['patchday:open-page']({ which: 'catalog', scanId: 'scan-1', groupId: 'dir:ui-cheats' })).toBe(
        'opened'
      )
      expect(await h['patchday:open-page']({ which: 'curseforge', scanId: 'scan-1', groupId: 'cf:110101' })).toBe(
        'opened'
      )
      expect(
        await h['patchday:open-page']({ which: 'removal-source', scanId: 'scan-1', groupId: 'dir:ui-cheats' })
      ).toBe('opened')
      expect(await h['patchday:open-page']({ which: 'update-note' })).toBe('opened')

      expect(env.openedUrls).toEqual([
        'https://www.patreon.com/weerbesu',
        'https://www.curseforge.com/projects/110101',
        'https://www.patreon.com/weerbesu',
        'https://scarletsrealm.com/the-mod-list/'
      ])
    })

    it('refuses disallowed URLs, unknown groups, wrong scanIds, and ignores any injected URL field', async () => {
      const env = await setupEnv()
      const h = patchDayHandlers(env.ctx, {
        ready: true,
        links: {
          updateNoteUrl: () => 'https://evil.example/phish',
          catalogUrl: () => 'http://www.patreon.com/http-not-https',
          removalSourceUrl: () => 'https://evil.example/removal'
        }
      })

      expect(await h['patchday:open-page']({ which: 'update-note' })).toBe('refused')
      expect(
        await h['patchday:open-page']({
          which: 'catalog',
          scanId: 'scan-1',
          groupId: 'dir:ui-cheats',
          url: 'https://www.patreon.com/weerbesu'
        } as never)
      ).toBe('refused')
      expect(
        await h['patchday:open-page']({ which: 'removal-source', scanId: 'scan-1', groupId: 'dir:ui-cheats' })
      ).toBe('refused')
      // Group without curseForge metadata
      expect(
        await h['patchday:open-page']({ which: 'curseforge', scanId: 'scan-1', groupId: 'dir:ui-cheats' })
      ).toBe('refused')
      // Wrong scanId or unknown group
      expect(await h['patchday:open-page']({ which: 'curseforge', scanId: 'wrong', groupId: 'cf:110101' })).toBe(
        'refused'
      )
      expect(await h['patchday:open-page']({ which: 'curseforge', scanId: 'scan-1', groupId: 'dir:nope' })).toBe(
        'refused'
      )
      expect(await h['patchday:open-page']('junk' as never)).toBe('refused')
      expect(env.openedUrls).toEqual([])
    })
  })
})
