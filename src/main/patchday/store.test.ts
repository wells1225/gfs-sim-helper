// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppContext, GateResult, WriteRequest } from '../ports.ts'
import {
  PATCH_DAY_FILE,
  readPatchDayState,
  readSavedFolderPath,
  resolveEpisode,
  writePatchDayState,
  type StoredPatchDayState
} from './store.ts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-helper-pd-store-'))
  tempDirs.push(dir)
  return dir
}

function fakeContext(stateDir: string, onGate?: (req: WriteRequest) => Promise<GateResult>): AppContext {
  return {
    paths: { stateDir },
    gate: {
      async run(req: WriteRequest): Promise<GateResult> {
        if (onGate) return await onGate(req)
        for (const op of req.ops) {
          if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
          else if (op.op === 'write') await writeFile(op.path, op.data)
        }
        return { status: 'done' }
      }
    }
  } as unknown as AppContext
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('patchday/store', () => {
  it('writes and reads StoredPatchDayState through ctx.gate.run with reason state', async () => {
    const stateDir = join(await makeTempDir(), 'state')
    const seenReqs: WriteRequest[] = []
    const ctx = fakeContext(stateDir, async (req) => {
      seenReqs.push(req)
      for (const op of req.ops) {
        if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
        else if (op.op === 'write') await writeFile(op.path, op.data)
      }
      return { status: 'done' }
    })

    const state: StoredPatchDayState = {
      format: 1,
      lastDealtWithVersion: '1.130.60.1030',
      episode: {
        fromVersion: '1.130.60.1030',
        toVersion: '1.131.15.1020',
        noticedAt: '2026-12-02T18:00:00.000Z',
        closedAt: null,
        acks: { skipCachesAt: '2026-12-02T18:10:00.000Z' }
      }
    }

    expect(await writePatchDayState(ctx, state)).toBe(true)
    expect(seenReqs).toHaveLength(1)
    expect(seenReqs[0]!.reason).toBe('state')
    expect(seenReqs[0]!.folderPath).toBeNull()

    const loaded = await readPatchDayState(stateDir)
    expect(loaded).toEqual(state)
    const raw = await readFile(join(stateDir, PATCH_DAY_FILE), 'utf8')
    expect(JSON.parse(raw)).toEqual(state)
  })

  it('returns null when patch-day.json is missing, malformed, wrong format, oversized, or symlinked', async () => {
    const stateDir = await makeTempDir()
    expect(await readPatchDayState(stateDir)).toBeNull()

    const filePath = join(stateDir, PATCH_DAY_FILE)
    for (const bad of [
      'not-json',
      '[]',
      JSON.stringify({ format: 2, lastDealtWithVersion: null, episode: null }),
      JSON.stringify({ format: 1, lastDealtWithVersion: '', episode: null }),
      JSON.stringify({
        format: 1,
        lastDealtWithVersion: null,
        episode: { fromVersion: null, toVersion: '1.131', noticedAt: 'yesterday', closedAt: null, acks: {} }
      }),
      JSON.stringify({
        format: 1,
        lastDealtWithVersion: null,
        episode: {
          fromVersion: null,
          toVersion: '1.131',
          noticedAt: '2026-12-02T18:00:00.000Z',
          closedAt: null,
          acks: { skipCachesAt: 'not-a-date' }
        }
      })
    ]) {
      await writeFile(filePath, bad)
      expect(await readPatchDayState(stateDir), bad).toBeNull()
    }

    // Oversized file (> 64 KB)
    await writeFile(filePath, ' '.repeat(70 * 1024))
    expect(await readPatchDayState(stateDir)).toBeNull()

    // Symlink rejected
    const target = join(stateDir, 'real.json')
    await writeFile(target, JSON.stringify({ format: 1, lastDealtWithVersion: null, episode: null }))
    await rm(filePath)
    await symlink(target, filePath)
    expect(await readPatchDayState(stateDir)).toBeNull()
  })

  it('returns false when gate refuses or throws on writePatchDayState', async () => {
    const stateDir = await makeTempDir()
    const refusedCtx = fakeContext(stateDir, async () => ({
      status: 'refused',
      refusal: { reason: 'check-failed', path: stateDir }
    }))
    expect(
      await writePatchDayState(refusedCtx, { format: 1, lastDealtWithVersion: null, episode: null })
    ).toBe(false)

    const throwingCtx = fakeContext(stateDir, async () => {
      throw new Error('disk full')
    })
    expect(
      await writePatchDayState(throwingCtx, { format: 1, lastDealtWithVersion: null, episode: null })
    ).toBe(false)
  })

  it('reads saved folderPath from settings.json safely', async () => {
    const stateDir = await makeTempDir()
    expect(await readSavedFolderPath(stateDir)).toBeNull()

    await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ folderPath: 'C:\\Sims4' }))
    expect(await readSavedFolderPath(stateDir)).toBe('C:\\Sims4')

    await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ folderPath: '' }))
    expect(await readSavedFolderPath(stateDir)).toBeNull()
  })

  describe('resolveEpisode', () => {
    it('returns no episode when currentVersion is null', () => {
      const ctx = fakeContext('/tmp')
      expect(
        resolveEpisode({
          ctx,
          currentVersion: null,
          stored: null,
          lastSeenGameVersion: '1.130.60.1030',
          exeMtimeIso: null,
          scanGameUpdatedAt: null,
          nowIso: '2026-12-02T19:00:00.000Z'
        })
      ).toEqual({ episode: null, acks: {}, isOpen: false })
    })

    it('keeps an episode open even if game-version.json already matches currentVersion (one-way coupling)', () => {
      const ctx = fakeContext('/tmp')
      const resolved = resolveEpisode({
        ctx,
        currentVersion: '1.131.15.1020',
        stored: null,
        lastSeenGameVersion: '1.131.15.1020', // patchguard:seen already ran
        exeMtimeIso: '2026-12-02T18:00:00.000Z',
        scanGameUpdatedAt: null,
        nowIso: '2026-12-02T19:00:00.000Z'
      })
      expect(resolved.isOpen).toBe(true)
      expect(resolved.episode).toEqual({
        fromVersion: null,
        toVersion: '1.131.15.1020',
        noticedAt: '2026-12-02T18:00:00.000Z',
        closedAt: null
      })
    })

    it('marks episode closed only when lastDealtWithVersion matches currentVersion', () => {
      const ctx = fakeContext('/tmp')
      const stored: StoredPatchDayState = {
        format: 1,
        lastDealtWithVersion: '1.131.15.1020',
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-02T18:00:00.000Z',
          closedAt: '2026-12-02T20:00:00.000Z',
          acks: { skipCachesAt: '2026-12-02T18:30:00.000Z' }
        }
      }
      const resolved = resolveEpisode({
        ctx,
        currentVersion: '1.131.15.1020',
        stored,
        lastSeenGameVersion: '1.131.15.1020',
        exeMtimeIso: '2026-12-02T18:00:00.000Z',
        scanGameUpdatedAt: null,
        nowIso: '2026-12-03T10:00:00.000Z'
      })
      expect(resolved.isOpen).toBe(false)
      expect(resolved.episode?.closedAt).toBe('2026-12-02T20:00:00.000Z')
    })

    it('opens a fresh episode with empty acks when a hotfix arrives during an open episode', () => {
      const ctx = fakeContext('/tmp')
      const stored: StoredPatchDayState = {
        format: 1,
        lastDealtWithVersion: '1.130.60.1030',
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-02T18:00:00.000Z',
          closedAt: null,
          acks: { skipSetAsideAt: '2026-12-02T18:10:00.000Z', skipCachesAt: '2026-12-02T18:11:00.000Z' }
        }
      }
      const resolved = resolveEpisode({
        ctx,
        currentVersion: '1.131.20.1020',
        stored,
        lastSeenGameVersion: '1.131.15.1020',
        exeMtimeIso: '2026-12-04T15:00:00.000Z',
        scanGameUpdatedAt: null,
        nowIso: '2026-12-04T16:00:00.000Z'
      })
      expect(resolved.isOpen).toBe(true)
      expect(resolved.acks).toEqual({})
      expect(resolved.episode).toEqual({
        fromVersion: '1.130.60.1030',
        toVersion: '1.131.20.1020',
        noticedAt: '2026-12-04T15:00:00.000Z',
        closedAt: null
      })
    })

    it('clamps noticedAt from below by previous closedAt so prior episode actions never satisfy a new version', () => {
      const ctx = fakeContext('/tmp')
      const stored: StoredPatchDayState = {
        format: 1,
        lastDealtWithVersion: '1.131.15.1020',
        episode: {
          fromVersion: '1.130.60.1030',
          toVersion: '1.131.15.1020',
          noticedAt: '2026-12-02T18:00:00.000Z',
          closedAt: '2026-12-04T12:00:00.000Z',
          acks: {}
        }
      }
      const resolved = resolveEpisode({
        ctx,
        currentVersion: '1.131.20.1020',
        stored,
        lastSeenGameVersion: '1.131.15.1020',
        exeMtimeIso: '2026-12-03T10:00:00.000Z', // earlier than previous closedAt
        scanGameUpdatedAt: null,
        nowIso: '2026-12-05T10:00:00.000Z'
      })
      expect(resolved.episode?.noticedAt).toBe('2026-12-04T12:00:00.000Z')
    })

    it('memoizes noticedAt per session when no disk timestamp is available so repeated reads never drift', () => {
      const ctx = fakeContext('/tmp')
      const first = resolveEpisode({
        ctx,
        currentVersion: '1.131.15.1020',
        stored: null,
        lastSeenGameVersion: null,
        exeMtimeIso: null,
        scanGameUpdatedAt: null,
        nowIso: '2026-12-02T18:00:00.000Z'
      })
      const second = resolveEpisode({
        ctx,
        currentVersion: '1.131.15.1020',
        stored: null,
        lastSeenGameVersion: null,
        exeMtimeIso: null,
        scanGameUpdatedAt: null,
        nowIso: '2026-12-02T18:05:00.000Z'
      })
      expect(second.episode?.noticedAt).toBe(first.episode?.noticedAt)
    })
  })
})
