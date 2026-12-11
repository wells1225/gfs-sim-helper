// @vitest-environment node
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { CORE_CAPS, type BeforePlayCopy } from '../../shared/corebundle.ts'
import type { GameRunState, JournalEntry } from '../../shared/model.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import { playGame } from '../patchguard/play.ts'
import type { AppContext, Gate, GateDeps } from '../ports.ts'
import { runGate } from '../safety/gate.ts'
import { oneAtATime } from '../safety/lock.ts'
import { listSaveCopies, makeSaveCopy } from '../savecopies/index.ts'
import { createContext } from '../services.ts'
import { beforePlayCopy } from './before-play.ts'
import { saveSafetyHandlers } from './handlers.ts'
import { readSaveSafetySettings, SAVESAFETY_FILE } from './settings.ts'

const SPECS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures/specs')
const SIMS_REL = ['Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4']
const INSTALL_REL = ['Program Files', 'EA Games', 'The Sims 4']

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

interface World {
  root: string
  folder: string
  installDir: string
  ctx: AppContext
  game: { state: GameRunState | 'throws' }
  journal: JournalEntry[]
  now: { at: Date }
  opened: string[]
}

async function makeWorld(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-savesafety-')))
  roots.push(root)
  await generateFixture(await loadSpec(join(SPECS_DIR, 'p15-save-copies.json')), join(root, 'pc'))
  const folder = join(root, 'pc', ...SIMS_REL)
  const installDir = join(root, 'pc', ...INSTALL_REL)
  const player = join(root, 'pc', 'Users', 'Player')
  await mkdir(join(player, 'Desktop'), { recursive: true })
  const paths = appPaths({ localAppData: join(player, 'AppData', 'Local'), desktopDir: join(player, 'Desktop') })
  await mkdir(paths.stateDir, { recursive: true })
  await writeFile(join(paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: folder }))

  const game: World['game'] = { state: 'not-running' }
  const gameState = async (): Promise<GameRunState> => {
    if (game.state === 'throws') throw new Error('no process list')
    return game.state
  }

  const host: Host = {
    documentsDir: join(player, 'Documents'),
    env: { USERNAME: 'Player' },
    async readRegistry() {
      return installDir
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return '1.130.12.1020'
    }
  }

  const now = { at: new Date('2026-12-05T12:00:00.000Z') }
  let ids = 0
  const opened: string[] = []
  const journal: JournalEntry[] = []

  const base = createContext({
    host,
    paths,
    clock: { now: () => now.at },
    newId: () => `20261205-120000-${String((ids += 1)).padStart(4, '0')}`,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: (data) => Buffer.from(data).toString('utf8')
    },
    emit: () => {},
    reveal: () => {},
    openGame: async (exePath) => {
      opened.push(exePath)
    }
  })

  const gateDeps: GateDeps = {
    paths,
    gameState,
    backupStatus: async () => ({ state: 'none' }),
    shareRoot: async () => null,
    modFolderRoot: () => null
  }
  const gate: Gate = { run: (req) => runGate(gateDeps, req) }

  const ctx: AppContext = {
    ...base,
    gameState,
    gate,
    safety: {
      ...base.safety,
      listJournal: async () => [...journal]
    }
  }

  return { root, folder, installDir, ctx, game, journal, now, opened }
}

describe('beforePlayCopy (§5.3.1)', () => {
  it('returns not-needed: not-ready when disabled and does not write state', async () => {
    const w = await makeWorld()
    const outcome = await beforePlayCopy(w.ctx, { enabled: false })
    expect(outcome).toEqual({ kind: 'not-needed', why: 'not-ready' })
    await expect(readFile(join(w.ctx.paths.stateDir, SAVESAFETY_FILE), 'utf8')).rejects.toThrow()
  })

  it('returns not-needed: switched-off when beforePlayCopy setting is off', async () => {
    const w = await makeWorld()
    const handlers = saveSafetyHandlers(w.ctx, { enabled: true })
    await handlers['savesafety:set-before-play']({ on: false })

    const outcome = await beforePlayCopy(w.ctx, { enabled: true })
    expect(outcome).toEqual({ kind: 'not-needed', why: 'switched-off' })
    const saved = await readSaveSafetySettings(w.ctx.paths.stateDir)
    expect(saved.beforePlayCopy).toBe('off')
    expect(saved.last?.outcome).toEqual({ kind: 'not-needed', why: 'switched-off' })
  })

  it('returns not-made: game-running and game-state-unknown appropriately', async () => {
    const w = await makeWorld()
    w.game.state = 'running'
    expect(await beforePlayCopy(w.ctx, { enabled: true })).toEqual({ kind: 'not-made', why: 'game-running' })

    w.game.state = 'unknown'
    expect(await beforePlayCopy(w.ctx, { enabled: true })).toEqual({ kind: 'not-made', why: 'game-state-unknown' })

    w.game.state = 'throws'
    expect(await beforePlayCopy(w.ctx, { enabled: true })).toEqual({ kind: 'not-made', why: 'game-state-unknown' })
  })

  it('returns not-made: no-folder when no Sims folder is known or valid', async () => {
    const w = await makeWorld()
    await rm(join(w.ctx.paths.stateDir, 'settings.json'))
    expect(await beforePlayCopy(w.ctx, { enabled: true })).toEqual({ kind: 'not-made', why: 'no-folder' })
  })

  it('makes a before-play copy on first Play, then returns nothing-changed when saves match', async () => {
    const w = await makeWorld()
    const first = await beforePlayCopy(w.ctx, { enabled: true })
    expect(first.kind).toBe('made')
    if (first.kind !== 'made') return

    const copies = await listSaveCopies(w.ctx.paths)
    expect(copies).toHaveLength(1)
    expect(copies[0]!.id).toBe(first.copyId)
    expect(copies[0]!.reason).toBe('before-play')

    // Second Play with unchanged saves -> nothing-changed
    const second = await beforePlayCopy(w.ctx, { enabled: true })
    expect(second).toEqual({ kind: 'not-needed', why: 'nothing-changed' })

    const persisted = await readSaveSafetySettings(w.ctx.paths.stateDir)
    expect(persisted.last?.outcome).toEqual({ kind: 'not-needed', why: 'nothing-changed' })
  })

  it('returns made-recently within 6h if saves changed and no journal entry is newer; makes a new copy if a journal entry is newer', async () => {
    const w = await makeWorld()
    const first = await beforePlayCopy(w.ctx, { enabled: true })
    expect(first.kind).toBe('made')

    // Modify save 1 hour later
    w.now.at = new Date(w.now.at.getTime() + 60 * 60 * 1000)
    const saveFile = join(w.folder, 'saves', 'Slot_00000002.save')
    await writeFile(saveFile, 'updated save content after playing')
    await utimes(saveFile, w.now.at, w.now.at)

    // Still within 6h and no journal entry -> made-recently
    expect(await beforePlayCopy(w.ctx, { enabled: true })).toEqual({ kind: 'not-needed', why: 'made-recently' })

    // Add a journal entry newer than the before-play copy -> makes a new copy!
    w.journal.push({
      id: 'j-1',
      at: new Date(w.now.at.getTime() - 1000).toISOString(),
      action: 'turn-mods-off',
      summary: 'Turned mods off',
      origin: { by: 'play-set', setId: null, switchId: 'sw-1' },
      folderPath: w.folder,
      groupId: null,
      groupLabel: null,
      hasScript: false,
      backupId: 'b-1',
      steps: [],
      status: 'done',
      undo: 'can-undo',
      undoneAt: null
    })
    const afterJournal = await beforePlayCopy(w.ctx, { enabled: true })
    expect(afterJournal.kind).toBe('made')

    // After 6h+ with a new save change -> makes a new copy even without journal
    w.journal.length = 0
    w.now.at = new Date(w.now.at.getTime() + CORE_CAPS.beforePlayEveryMs + 60_000)
    await writeFile(saveFile, 'updated save content 7 hours later')
    await utimes(saveFile, w.now.at, w.now.at)
    const afterCooldown = await beforePlayCopy(w.ctx, { enabled: true })
    expect(afterCooldown.kind).toBe('made')
  })

  it('scopes before-play throttling to the current Sims folder and ignores future-dated copies', async () => {
    const w = await makeWorld()
    const first = await beforePlayCopy(w.ctx, { enabled: true })
    expect(first.kind).toBe('made')

    // Create a second valid Sims folder B with different saves and switch settings.json to it within 1 hour
    const folderB = join(w.root, 'SimsFolderB')
    await mkdir(join(folderB, 'saves'), { recursive: true })
    await mkdir(join(folderB, 'Tray'), { recursive: true })
    await writeFile(join(folderB, 'Options.ini'), '[options]\n')
    await writeFile(join(folderB, 'saves', 'Slot_00000003.save'), 'folder B save data')
    await writeFile(join(w.ctx.paths.stateDir, 'settings.json'), JSON.stringify({ folderPath: folderB }))

    w.now.at = new Date(w.now.at.getTime() + 30 * 60 * 1000)
    const folderBOutcome = await beforePlayCopy(w.ctx, { enabled: true })
    expect(folderBOutcome.kind).toBe('made')

    // Clock jumps backwards by 2 hours while Folder B saves change: future-dated copy must NOT suppress a fresh copy
    const saveB = join(folderB, 'saves', 'Slot_00000003.save')
    await writeFile(saveB, 'folder B save modified after clock went back')
    w.now.at = new Date(w.now.at.getTime() - 2 * 60 * 60 * 1000)
    await utimes(saveB, w.now.at, w.now.at)
    const afterBackwardsClock = await beforePlayCopy(w.ctx, { enabled: true })
    expect(afterBackwardsClock.kind).toBe('made')
  })

  it('returns not-made: too-big when saves + Tray exceed maxBytes', async () => {
    const w = await makeWorld()
    const outcome = await beforePlayCopy(w.ctx, { enabled: true, maxBytes: 1 })
    expect(outcome).toEqual({ kind: 'not-made', why: 'too-big' })
  })

  it('maps disk-full refusal from makeSaveCopy and catches unexpected throws as error', async () => {
    const w = await makeWorld()
    const full = await beforePlayCopy(w.ctx, { enabled: true, freeBytes: async () => 0 })
    expect(full).toEqual({ kind: 'not-made', why: 'disk-full' })

    // Throwing freeBytes -> error
    const err = await beforePlayCopy(w.ctx, {
      enabled: true,
      freeBytes: async () => {
        throw new Error('statfs boom')
      }
    })
    expect(err).toEqual({ kind: 'not-made', why: 'error' })
  })

  it('Play still starts on every not-made beforePlayCopy outcome', async () => {
    const w = await makeWorld()
    // Ensure a checked copy doesn't short-circuit
    await makeSaveCopy(w.ctx, w.folder, 'by-hand')
    const notMadeReasons: Array<Extract<BeforePlayCopy, { kind: 'not-made' }>['why']> = [
      'game-running',
      'game-state-unknown',
      'no-folder',
      'disk-full',
      'too-big',
      'error'
    ]
    for (const why of notMadeReasons) {
      const answer = await playGame(
        w.ctx,
        { ignoreUpdate: true, ignoreRisk: true },
        {
          riskyNow: async () => [],
          beforePlayCopy: async () => ({ kind: 'not-made', why })
        }
      )
      expect(answer).toEqual({ kind: 'started', saveCopy: { kind: 'not-made', why } })
    }
    expect(w.opened).toHaveLength(notMadeReasons.length)
  })
})

describe('saveSafetyHandlers', () => {
  it('defaults to beforePlayCopy: on when enabled and persists toggles via gate', async () => {
    const w = await makeWorld()
    const handlers = saveSafetyHandlers(w.ctx, { enabled: true })

    expect(await handlers['savesafety:settings'](undefined)).toEqual({
      beforePlayCopy: 'on',
      last: null
    })

    const off = await handlers['savesafety:set-before-play']({ on: false })
    expect(off).toEqual({ beforePlayCopy: 'off', last: null })
    expect(await handlers['savesafety:settings'](undefined)).toEqual({
      beforePlayCopy: 'off',
      last: null
    })

    const onAgain = await handlers['savesafety:set-before-play']({ on: true })
    expect(onAgain).toEqual({ beforePlayCopy: 'on', last: null })
  })

  it('does not deadlock when called inside patchguard:play oneAtATime lock, and never overwrites an off toggle', async () => {
    const w = await makeWorld()
    const handlers = saveSafetyHandlers(w.ctx, { enabled: true })

    let releaseCopy!: () => void
    let copyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      copyStarted = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseCopy = resolve
    })

    // Mirror patchguard:play, which holds oneAtATime(ctx) while running playGame -> beforePlayCopy.
    const playPromise = oneAtATime(w.ctx, () =>
      playGame(
        w.ctx,
        { ignoreUpdate: true, ignoreRisk: true },
        {
          riskyNow: async () => [],
          beforePlayCopy: (c) =>
            beforePlayCopy(c, {
              enabled: true,
              freeBytes: async () => {
                copyStarted()
                await gate
                return 10 * 1024 * 1024 * 1024
              }
            })
        }
      )
    )

    const startedOrDeadlock = await Promise.race([
      started.then(() => 'started' as const),
      new Promise<'deadlock'>((resolve) => setTimeout(() => resolve('deadlock'), 1500))
    ])
    expect(startedOrDeadlock).toBe('started')

    const togglePromise = handlers['savesafety:set-before-play']({ on: false })
    await new Promise((r) => setTimeout(r, 25))
    releaseCopy()

    const [playAnswer, toggleResult] = await Promise.all([playPromise, togglePromise])
    expect(playAnswer.kind).toBe('started')
    if (playAnswer.kind !== 'started') return
    expect(playAnswer.saveCopy?.kind).toBe('made')
    expect(toggleResult.beforePlayCopy).toBe('off')
    const saved = await readSaveSafetySettings(w.ctx.paths.stateDir)
    expect(saved.beforePlayCopy).toBe('off')
    expect(saved.last?.outcome).toEqual(playAnswer.saveCopy)
  })

  it('ignores malformed savesafety:set-before-play payloads without flipping the setting off', async () => {
    const w = await makeWorld()
    const handlers = saveSafetyHandlers(w.ctx, { enabled: true })
    const rawSet = handlers['savesafety:set-before-play'] as (req: unknown) => Promise<unknown>

    for (const bad of [null, undefined, {}, { on: 'yes' }, { on: 1 }, { on: 0 }, { on: null }, ['on'], { on: false, extra: 1 }]) {
      const res = await rawSet(bad)
      expect(res).toEqual({ beforePlayCopy: 'on', last: null })
      expect(await readSaveSafetySettings(w.ctx.paths.stateDir)).toEqual({ beforePlayCopy: 'on', last: null })
    }
  })
})
