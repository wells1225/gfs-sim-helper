// The game guard during a job (v0.6.0-3d-creator.md, section 2.4): asks at once and then every 5 seconds whether the
// game runs, and
// stops the job the first time the answer is anything but 'not-running'. Before the start, admit.ts decides.
import type { GameRunState } from '../../../shared/model.ts'

export const SAVE_AND_CLOSE = 'Save and close The Sims 4, then try again. Keep it closed until the job finishes.'

export async function gameEligibility(deps: { gameState(): Promise<GameRunState> }) {
  // Fails closed: an unknown answer is treated as running, as the job guard does.
  const game = await deps.gameState().catch((): GameRunState => 'unknown')
  if (game !== 'not-running') return { kind: 'game-running' } as const
  return { kind: 'ok' } as const
}

export const GAME_POLL_MS = 5000

export interface GuardTimers {
  every(ms: number, fn: () => void): () => void
}

export const realTimers: GuardTimers = {
  every(ms, fn) {
    const timer = setInterval(fn, ms)
    return () => clearInterval(timer)
  }
}

/** Starts polling. Calls onGameSeen once, with what it saw; the returned function stops the polling. */
export function watchGame(
  gameState: () => Promise<GameRunState>,
  onGameSeen: (state: Exclude<GameRunState, 'not-running'>) => void,
  timers: GuardTimers = realTimers,
  ms: number = GAME_POLL_MS
): () => void {
  let done = false
  let asking = false
  let stopTimer: () => void = () => undefined
  const ask = () => {
    if (done || asking) return
    asking = true
    gameState()
      .catch((): GameRunState => 'unknown')
      .then((state) => {
        asking = false
        if (done || state === 'not-running') return
        done = true
        stopTimer()
        onGameSeen(state)
      })
  }
  stopTimer = timers.every(ms, ask)
  ask() // once at once: admit's reading is already a moment old when the job starts
  return () => {
    done = true
    stopTimer()
  }
}
