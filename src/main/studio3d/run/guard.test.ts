import { describe, expect, it, vi } from 'vitest'
import type { GameRunState } from '../../../shared/model.ts'
import { GAME_POLL_MS, watchGame, type GuardTimers } from './guard.ts'

function manualTimers(): GuardTimers & { tick(): Promise<void>; ms: number[]; live: number } {
  let fns: Array<() => void> = []
  const t = {
    ms: [] as number[],
    live: 0,
    every(ms: number, fn: () => void) {
      t.ms.push(ms)
      fns.push(fn)
      t.live += 1
      return () => {
        if (fns.includes(fn)) t.live -= 1
        fns = fns.filter((f) => f !== fn)
      }
    },
    async tick() {
      for (const fn of fns) fn()
      await new Promise((r) => setTimeout(r, 0))
    }
  }
  return t
}

describe('watchGame', () => {
  it('asks at once, then every 5 seconds, and stays quiet while the game is not running', async () => {
    const timers = manualTimers()
    const seen = vi.fn()
    const ask = vi.fn(async (): Promise<GameRunState> => 'not-running')
    watchGame(ask, seen, timers)
    expect(ask).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 0))
    await timers.tick()
    await timers.tick()
    expect(ask).toHaveBeenCalledTimes(3)
    expect(timers.ms).toEqual([GAME_POLL_MS])
    expect(GAME_POLL_MS).toBe(5000)
    expect(seen).not.toHaveBeenCalled()
  })

  it.each<[GameRunState | 'throws', string]>([
    ['running', 'running'],
    ['unknown', 'unknown'],
    ['throws', 'unknown']
  ])('stops once on %s', async (state, expected) => {
    const timers = manualTimers()
    const seen = vi.fn()
    watchGame(async () => {
      if (state === 'throws') throw new Error('no answer')
      return state
    }, seen, timers)
    await timers.tick()
    await timers.tick()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(seen).toHaveBeenCalledWith(expected)
    expect(timers.live).toBe(0)
  })

  it('stops at once when the game is already running as the job starts', async () => {
    const timers = manualTimers()
    const seen = vi.fn()
    watchGame(async () => 'running', seen, timers)
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).toHaveBeenCalledWith('running')
    expect(timers.live).toBe(0)
  })

  it('says nothing after it was stopped, even for an answer already on its way', async () => {
    const timers = manualTimers()
    const seen = vi.fn()
    let answer: (s: GameRunState) => void = () => undefined
    const stop = watchGame(() => new Promise<GameRunState>((r) => (answer = r)), seen, timers)
    stop()
    answer('running')
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).not.toHaveBeenCalled()
    expect(timers.live).toBe(0)
  })
})
