import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BeforePlayCopy, RiskyScript } from '../../shared/corebundle.ts'
import type { GameRunState, PlayAnswer } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { beforePlayCopy as defaultBeforePlayCopy } from '../savesafety/before-play.ts'
import { riskyNow as defaultRiskyNow } from '../scriptsafety/play-stop.ts'
import { checkGameVersionReadOnly, locateCurrentInstall } from './watch.ts'

async function askGameState(ctx: AppContext): Promise<GameRunState> {
  try {
    const state = await ctx.gameState()
    return state === 'running' || state === 'not-running' ? state : 'unknown'
  } catch {
    return 'unknown'
  }
}

export interface PlayGameSeams {
  riskyNow?: (ctx: AppContext) => Promise<RiskyScript[]>
  beforePlayCopy?: (ctx: AppContext) => Promise<BeforePlayCopy>
}

/**
 * Starts The Sims 4 through <install>/Game/Bin/TS4_x64.exe (never TS4_DX9_x64.exe).
 * May stop once for a game update or risky script mod (both overridable), and may make a
 * before-play save copy into app data through the gate before opening the game. Never
 * changes her saves, Tray, or Mods.
 */
export async function playGame(
  ctx: AppContext,
  req: { ignoreUpdate: boolean; ignoreRisk?: boolean } | null | undefined,
  seams: PlayGameSeams = {}
): Promise<PlayAnswer> {
  const ignoreUpdate = (req as { ignoreUpdate?: unknown } | null | undefined)?.ignoreUpdate === true
  const ignoreRisk = (req as { ignoreRisk?: unknown } | null | undefined)?.ignoreRisk === true

  // v0.6.0: a 3D GPU job and the game must never share the GPU. The job polls for the game too.
  if (ctx.gpuJobRunning()) {
    return { kind: 'refused', why: 'gpu-job-running' }
  }

  const state = await askGameState(ctx)
  if (state === 'running') {
    return { kind: 'refused', why: 'already-running' }
  }
  if (state !== 'not-running') {
    return { kind: 'refused', why: 'error' }
  }

  const install = await locateCurrentInstall(ctx)
  const watch = await checkGameVersionReadOnly(ctx, install)
  if (watch.changed && !ignoreUpdate) {
    return { kind: 'stopped', why: 'game-updated', watch }
  }

  if (install === null) {
    return { kind: 'refused', why: 'no-install' }
  }

  const exePath = join(install.path, 'Game', 'Bin', 'TS4_x64.exe')
  const exeInfo = await stat(exePath).catch(() => null)
  if (!exeInfo?.isFile()) {
    return { kind: 'refused', why: 'no-install' }
  }

  // v0.9.0 (§5.2.5): stop once for risky script mods still in Mods; any error fails open to [].
  if (!ignoreRisk) {
    const checkRisky = seams.riskyNow ?? defaultRiskyNow
    let risky: RiskyScript[] = []
    try {
      risky = await checkRisky(ctx)
    } catch {
      risky = []
    }
    if (risky.length > 0) {
      return { kind: 'stopped', why: 'risky-script', risky }
    }
  }

  // v0.9.0 (§5.3.1): optional save copy into app data before Play; never refuses Play.
  const runBeforePlayCopy = seams.beforePlayCopy ?? defaultBeforePlayCopy
  let saveCopy: BeforePlayCopy
  try {
    saveCopy = await runBeforePlayCopy(ctx)
  } catch {
    saveCopy = { kind: 'not-made', why: 'error' }
  }

  try {
    await ctx.openGame(exePath)
    return { kind: 'started', saveCopy }
  } catch {
    return { kind: 'refused', why: 'error' }
  }
}
