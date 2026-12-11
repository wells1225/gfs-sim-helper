// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { SaveCopy, SaveCopyReason } from '../../shared/model.ts'
import { copiesToKeep, KEEP_BEFORE_PLAY, KEEP_NEWEST } from './keep.ts'

function makeCopy(
  id: string,
  at: string,
  reason: SaveCopyReason = 'by-hand',
  gameVersion: string | null = '1.130.12.1020',
  status: 'checked' | 'broken' = 'checked'
): SaveCopy {
  return {
    id,
    at,
    reason,
    gameVersion,
    saves: [],
    trayFiles: 0,
    bytes: 1024,
    status
  }
}

describe('copiesToKeep (v0.9.0 before-play bucket)', () => {
  it('keeps up to CORE_CAPS.keepBeforePlay newest before-play copies in their own bucket', () => {
    expect(KEEP_BEFORE_PLAY).toBe(CORE_CAPS.keepBeforePlay)
    const copies: SaveCopy[] = []
    for (let i = 0; i < 8; i += 1) {
      copies.push(makeCopy(`bp-${i}`, new Date(Date.UTC(2026, 11, 1 + i)).toISOString(), 'before-play'))
    }
    const keep = copiesToKeep(copies)
    // Newest 5: bp-7, bp-6, bp-5, bp-4, bp-3, plus oldest checked for version 1.130.12.1020 (bp-0)
    expect(keep.has('bp-7')).toBe(true)
    expect(keep.has('bp-6')).toBe(true)
    expect(keep.has('bp-5')).toBe(true)
    expect(keep.has('bp-4')).toBe(true)
    expect(keep.has('bp-3')).toBe(true)
    expect(keep.has('bp-0')).toBe(true) // oldest checked anchor for 1.130.12.1020
    expect(keep.has('bp-1')).toBe(false)
    expect(keep.has('bp-2')).toBe(false)
    expect(keep.size).toBe(6)
  })

  it('never lets before-play copies evict by-hand, before-change, or game-updated copies', () => {
    const copies: SaveCopy[] = []
    // 10 regular copies (older than all before-play copies)
    const reasons: SaveCopyReason[] = ['by-hand', 'before-change', 'game-updated']
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      copies.push(
        makeCopy(`reg-${i}`, new Date(Date.UTC(2026, 10, 1 + i)).toISOString(), reasons[i % reasons.length]!)
      )
    }
    // 8 newer before-play copies
    for (let i = 0; i < 8; i += 1) {
      copies.push(makeCopy(`bp-${i}`, new Date(Date.UTC(2026, 11, 1 + i)).toISOString(), 'before-play'))
    }
    const keep = copiesToKeep(copies)
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      expect(keep.has(`reg-${i}`), `regular copy reg-${i} must stay kept`).toBe(true)
    }
    for (let i = 3; i < 8; i += 1) {
      expect(keep.has(`bp-${i}`), `newest before-play bp-${i} must stay kept`).toBe(true)
    }
    expect(keep.has('bp-0')).toBe(false)
    expect(keep.has('bp-1')).toBe(false)
    expect(keep.has('bp-2')).toBe(false)
    expect(keep.size).toBe(KEEP_NEWEST + KEEP_BEFORE_PLAY)
  })

  it('still applies the per-game-version anchor rule across both buckets', () => {
    const copies: SaveCopy[] = [
      // Oldest checked copy of 1.128 is a before-play copy
      makeCopy('bp-v128-oldest', '2026-09-01T00:00:00.000Z', 'before-play', '1.128.0.0'),
      // Oldest checked copy of 1.129 is a regular copy
      makeCopy('reg-v129-oldest', '2026-10-01T00:00:00.000Z', 'game-updated', '1.129.0.0'),
      // Oldest checked copy of 1.130 is a regular copy
      makeCopy('reg-v130-oldest', '2026-11-01T00:00:00.000Z', 'by-hand', '1.130.0.0')
    ]
    // Fill both buckets with newer 1.130 copies
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      copies.push(makeCopy(`reg-new-${i}`, new Date(Date.UTC(2026, 11, 2 + i)).toISOString(), 'by-hand', '1.130.0.0'))
    }
    for (let i = 0; i < KEEP_BEFORE_PLAY; i += 1) {
      copies.push(
        makeCopy(`bp-new-${i}`, new Date(Date.UTC(2026, 11, 20 + i)).toISOString(), 'before-play', '1.130.0.0')
      )
    }
    const keep = copiesToKeep(copies)
    expect(keep.has('bp-v128-oldest')).toBe(true)
    expect(keep.has('reg-v129-oldest')).toBe(true)
    expect(keep.has('reg-v130-oldest')).toBe(true)
    expect(keep.size).toBe(KEEP_NEWEST + KEEP_BEFORE_PLAY + 3)
  })

  it('never lets broken copies occupy KEEP_NEWEST or KEEP_BEFORE_PLAY slots and evict usable checked copies', () => {
    const copies: SaveCopy[] = []
    // 10 older checked regular copies + 5 older checked before-play copies
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      copies.push(makeCopy(`reg-ok-${i}`, new Date(Date.UTC(2026, 9, 1 + i)).toISOString(), 'by-hand', '1.130.0.0', 'checked'))
    }
    for (let i = 0; i < KEEP_BEFORE_PLAY; i += 1) {
      copies.push(makeCopy(`bp-ok-${i}`, new Date(Date.UTC(2026, 9, 20 + i)).toISOString(), 'before-play', '1.130.0.0', 'checked'))
    }
    // 10 newer broken regular copies + 5 newer broken before-play copies
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      copies.push(makeCopy(`reg-bad-${i}`, new Date(Date.UTC(2026, 11, 1 + i)).toISOString(), 'by-hand', '1.130.0.0', 'broken'))
    }
    for (let i = 0; i < KEEP_BEFORE_PLAY; i += 1) {
      copies.push(makeCopy(`bp-bad-${i}`, new Date(Date.UTC(2026, 11, 20 + i)).toISOString(), 'before-play', '1.130.0.0', 'broken'))
    }

    const keep = copiesToKeep(copies)
    for (let i = 0; i < KEEP_NEWEST; i += 1) {
      expect(keep.has(`reg-ok-${i}`), `checked regular copy reg-ok-${i} must be kept`).toBe(true)
      expect(keep.has(`reg-bad-${i}`), `broken regular copy reg-bad-${i} must not occupy a keep slot`).toBe(false)
    }
    for (let i = 0; i < KEEP_BEFORE_PLAY; i += 1) {
      expect(keep.has(`bp-ok-${i}`), `checked before-play copy bp-ok-${i} must be kept`).toBe(true)
      expect(keep.has(`bp-bad-${i}`), `broken before-play copy bp-bad-${i} must not occupy a keep slot`).toBe(false)
    }
    expect(keep.size).toBe(KEEP_NEWEST + KEEP_BEFORE_PLAY)
  })
})
