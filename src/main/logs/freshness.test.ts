// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { classifyFreshness, DIAG_CAPS, isFreshReport } from './freshness.ts'

describe('isFreshReport and classifyFreshness', () => {
  const scanAt = '2026-12-08T12:00:00.000Z'
  const gameUpdatedAt = '2026-12-01T10:00:00.000Z'
  const baseCtx = {
    gameVersion: '1.130.10.1030',
    gameUpdatedAt,
    scanAt
  }

  it('uses DIAG_CAPS.freshLogDays = 14 as default', () => {
    expect(DIAG_CAPS.freshLogDays).toBe(14)
    expect(DIAG_CAPS.sameIncidentSeconds).toBe(120)
  })

  it('marks a recent report matching game version and after game update as fresh', () => {
    const report = {
      gameVersion: '1.130.10.1030',
      fileModifiedAt: '2026-12-07T18:00:00.000Z'
    }
    expect(isFreshReport(report, baseCtx)).toBe(true)
    expect(classifyFreshness(report, baseCtx)).toEqual({ fresh: true, reason: null })
  })

  it('allows null report.gameVersion or unset ctx.gameVersion', () => {
    expect(
      isFreshReport({ gameVersion: null, fileModifiedAt: '2026-12-05T12:00:00.000Z' }, baseCtx)
    ).toBe(true)

    expect(
      isFreshReport(
        { gameVersion: '1.129.39.1030', fileModifiedAt: '2026-12-05T12:00:00.000Z' },
        { gameVersion: null, gameUpdatedAt, scanAt }
      )
    ).toBe(true)

    expect(
      isFreshReport(
        { gameVersion: '1.129.39.1030', fileModifiedAt: '2026-12-05T12:00:00.000Z' },
        { scanAt }
      )
    ).toBe(true)
  })

  it('rejects a report from a different game version even if recent (H5)', () => {
    const report = {
      gameVersion: '1.129.39.1030',
      fileModifiedAt: '2026-12-08T11:00:00.000Z'
    }
    expect(isFreshReport(report, baseCtx)).toBe(false)
    expect(classifyFreshness(report, baseCtx)).toEqual({
      fresh: false,
      reason: 'older-game-version'
    })
  })

  it('rejects a report older than gameUpdatedAt and accepts exact equality', () => {
    expect(
      classifyFreshness(
        { gameVersion: '1.130.10.1030', fileModifiedAt: '2026-12-01T09:59:59.999Z' },
        baseCtx
      )
    ).toEqual({ fresh: false, reason: 'before-game-update' })

    expect(
      classifyFreshness(
        { gameVersion: '1.130.10.1030', fileModifiedAt: gameUpdatedAt },
        baseCtx
      )
    ).toEqual({ fresh: true, reason: null })
  })

  it('enforces the 14-day boundary against scanAt', () => {
    const ctxNoUpdate = { gameVersion: '1.130.10.1030', gameUpdatedAt: null, scanAt }

    // Exactly 14 days old -> fresh
    expect(
      isFreshReport({ gameVersion: '1.130.10.1030', fileModifiedAt: '2026-11-24T12:00:00.000Z' }, ctxNoUpdate)
    ).toBe(true)

    // 14 days + 1 ms old -> stale
    expect(
      classifyFreshness(
        { gameVersion: '1.130.10.1030', fileModifiedAt: '2026-11-24T11:59:59.999Z' },
        ctxNoUpdate
      )
    ).toEqual({ fresh: false, reason: 'too-old' })

    // Supports custom freshLogDays override
    expect(
      isFreshReport(
        { gameVersion: '1.130.10.1030', fileModifiedAt: '2026-12-04T12:00:00.000Z' },
        { ...ctxNoUpdate, freshLogDays: 3 }
      )
    ).toBe(false)
  })

  it('fails closed on invalid timestamps or negative freshLogDays', () => {
    expect(classifyFreshness({ gameVersion: null, fileModifiedAt: 'not-a-date' }, baseCtx)).toEqual({
      fresh: false,
      reason: 'invalid-time'
    })
    expect(
      classifyFreshness(
        { gameVersion: null, fileModifiedAt: '2026-12-07T00:00:00.000Z' },
        { scanAt: 'invalid' }
      )
    ).toEqual({ fresh: false, reason: 'invalid-time' })
    expect(
      classifyFreshness(
        { gameVersion: null, fileModifiedAt: '2026-12-07T00:00:00.000Z' },
        { gameUpdatedAt: 'bad-date', scanAt }
      )
    ).toEqual({ fresh: false, reason: 'invalid-time' })
    expect(
      classifyFreshness(
        { gameVersion: null, fileModifiedAt: '2026-12-07T00:00:00.000Z' },
        { scanAt, freshLogDays: -1 }
      )
    ).toEqual({ fresh: false, reason: 'invalid-time' })
  })
})
