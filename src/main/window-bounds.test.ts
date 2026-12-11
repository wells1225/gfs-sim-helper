// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { clampWindowBounds } from './window-bounds.ts'

describe('clampWindowBounds', () => {
  it('uses the default 960x700 window and 500x420 minimums on a 1080p display at 100% or 125%', () => {
    expect(clampWindowBounds({ width: 1920, height: 1032 })).toEqual({
      width: 960,
      height: 700,
      minWidth: 500,
      minHeight: 420
    })

    expect(clampWindowBounds({ width: 1536, height: 816 })).toEqual({
      width: 960,
      height: 700,
      minWidth: 500,
      minHeight: 420
    })
  })

  it('clamps height on 1080p at 150% and 1366x768 at 125% without exceeding work area', () => {
    expect(clampWindowBounds({ width: 1280, height: 672 })).toEqual({
      width: 960,
      height: 672,
      minWidth: 500,
      minHeight: 420
    })

    expect(clampWindowBounds({ width: 1093, height: 566 })).toEqual({
      width: 960,
      height: 566,
      minWidth: 500,
      minHeight: 420
    })
  })

  it('fits 1366x768 at 150% (911x464) and 1280x720 at 150% (853x432) above the taskbar', () => {
    const laptop150 = clampWindowBounds({ width: 911, height: 464 })
    expect(laptop150).toEqual({
      width: 911,
      height: 464,
      minWidth: 500,
      minHeight: 420
    })
    expect(laptop150.height).toBeLessThanOrEqual(464)
    expect(laptop150.minHeight).toBeLessThanOrEqual(464)

    const hd720At150 = clampWindowBounds({ width: 853, height: 432 })
    expect(hd720At150).toEqual({
      width: 853,
      height: 432,
      minWidth: 500,
      minHeight: 420
    })
    expect(hd720At150.height).toBeLessThanOrEqual(432)
    expect(hd720At150.minHeight).toBeLessThanOrEqual(432)
  })

  it('clamps both initial and minimum bounds on tiny work areas', () => {
    const tiny = clampWindowBounds({ width: 420, height: 340 })
    expect(tiny).toEqual({
      width: 420,
      height: 340,
      minWidth: 420,
      minHeight: 340
    })
    expect(tiny.minWidth).toBeLessThanOrEqual(tiny.width)
    expect(tiny.minHeight).toBeLessThanOrEqual(tiny.height)
  })

  it('floors fractional work areas and handles degenerate dimensions safely', () => {
    expect(clampWindowBounds({ width: 910.7, height: 463.9 })).toEqual({
      width: 910,
      height: 463,
      minWidth: 500,
      minHeight: 420
    })

    expect(clampWindowBounds({ width: 0, height: -10 })).toEqual({
      width: 1,
      height: 1,
      minWidth: 1,
      minHeight: 1
    })

    expect(clampWindowBounds({ width: Number.NaN, height: Number.POSITIVE_INFINITY })).toEqual({
      width: 960,
      height: 700,
      minWidth: 500,
      minHeight: 420
    })
  })
})
