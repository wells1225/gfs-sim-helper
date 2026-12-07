// @vitest-environment node
// Band threshold tests for v0.10.0 PR-1 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.4, §7).
import { describe, expect, it } from 'vitest'
import {
  bandForCasPoints,
  bandForObjectTriangles,
  bandForPicturePixels,
  buildFilePerfFacts,
  buildItemPerfFacts,
  computeBand,
  PERF_LIMITS
} from './bands.ts'

describe('perf/bands', () => {
  it('bands CAS meshPoints at exact thresholds (20,000 heavy; 50,000 very-heavy)', () => {
    expect(bandForCasPoints(0)).toBe('normal')
    expect(bandForCasPoints(PERF_LIMITS.casPointsHeavy - 1)).toBe('normal')
    expect(bandForCasPoints(PERF_LIMITS.casPointsHeavy)).toBe('heavy')
    expect(bandForCasPoints(PERF_LIMITS.casPointsVeryHeavy - 1)).toBe('heavy')
    expect(bandForCasPoints(PERF_LIMITS.casPointsVeryHeavy)).toBe('very-heavy')
  })

  it('bands object triangles at exact thresholds (60,000 heavy; 150,000 very-heavy)', () => {
    expect(bandForObjectTriangles(0)).toBe('normal')
    expect(bandForObjectTriangles(PERF_LIMITS.objectTrianglesHeavy - 1)).toBe('normal')
    expect(bandForObjectTriangles(PERF_LIMITS.objectTrianglesHeavy)).toBe('heavy')
    expect(bandForObjectTriangles(PERF_LIMITS.objectTrianglesVeryHeavy - 1)).toBe('heavy')
    expect(bandForObjectTriangles(PERF_LIMITS.objectTrianglesVeryHeavy)).toBe('very-heavy')
    // Literal L-P4 limits, so a silent change to PERF_LIMITS fails here.
    expect(bandForObjectTriangles(54_475)).toBe('normal') // EA's largest Build/Buy object (pack deltas)
    expect(bandForObjectTriangles(59_999)).toBe('normal')
    expect(bandForObjectTriangles(60_000)).toBe('heavy')
    expect(bandForObjectTriangles(149_999)).toBe('heavy')
    expect(bandForObjectTriangles(150_000)).toBe('very-heavy')
  })

  it('bands picture pixels strictly above 2048x2048 (heavy) and strictly above 4096x4096 (very-heavy)', () => {
    expect(bandForPicturePixels(2048 * 2048)).toBe('normal')
    expect(bandForPicturePixels(4096 * 1024)).toBe('normal') // 4,194,304 pixels = 2K area
    expect(bandForPicturePixels(4096 * 2048)).toBe('heavy')
    expect(bandForPicturePixels(4096 * 4096)).toBe('heavy') // 16,777,216 pixels = 4K
    expect(bandForPicturePixels(4096 * 4096 + 1)).toBe('very-heavy')
    expect(bandForPicturePixels(8192 * 4096)).toBe('very-heavy')
    expect(bandForPicturePixels(8192 * 8192)).toBe('very-heavy')
  })

  it('computes combined band and winning reasons, returning null when nothing was measured', () => {
    expect(computeBand({ meshPoints: null, triangles: null, picturePixels: null })).toEqual({
      weight: null,
      why: []
    })
    expect(computeBand({ meshPoints: 5_000, triangles: null, picturePixels: 2048 * 2048 })).toEqual({
      weight: 'normal',
      why: []
    })
    expect(computeBand({ meshPoints: 20_000, triangles: null, picturePixels: 2048 * 2048 })).toEqual({
      weight: 'heavy',
      why: ['mesh']
    })
    expect(computeBand({ meshPoints: 5_000, triangles: null, picturePixels: 4096 * 4096 })).toEqual({
      weight: 'heavy',
      why: ['picture']
    })
    expect(computeBand({ meshPoints: 25_000, triangles: null, picturePixels: 4096 * 4096 })).toEqual({
      weight: 'heavy',
      why: ['mesh', 'picture']
    })
    // Mesh drives very-heavy even when picture is heavy
    expect(computeBand({ meshPoints: 60_000, triangles: null, picturePixels: 4096 * 4096 })).toEqual({
      weight: 'very-heavy',
      why: ['mesh']
    })
    // Object triangles heavy (not very-heavy) lose to a very-heavy picture
    expect(computeBand({ meshPoints: null, triangles: 80_000, picturePixels: 8192 * 4096 })).toEqual({
      weight: 'very-heavy',
      why: ['picture']
    })
    // Both very-heavy
    expect(computeBand({ meshPoints: null, triangles: 160_000, picturePixels: 8192 * 4096 })).toEqual({
      weight: 'very-heavy',
      why: ['mesh', 'picture']
    })
  })

  it('never sets a band from pictureBytes alone when nothing was measured', () => {
    expect(
      buildFilePerfFacts({
        meshPoints: null,
        triangles: null,
        pictureSide: null,
        picturePixels: null,
        pictureBytes: 50 * 1024 * 1024
      })
    ).toEqual({
      weight: null,
      why: [],
      meshPoints: null,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    })

    expect(buildItemPerfFacts({ meshPoints: null, triangles: null })).toBeNull()
    expect(buildItemPerfFacts({ meshPoints: 24_000, triangles: null })).toEqual({
      weight: 'heavy',
      why: ['mesh'],
      meshPoints: 24_000,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    })
  })
})
