import { describe, expect, it } from 'vitest'
import { framing } from './framing.ts'

describe('framing', () => {
  it('aims at the middle of the object and backs off far enough to see all of it', () => {
    const view = framing({ min: [-0.4, 1.2, 0], max: [0.4, 1.7, 0.03] })
    expect(view.target).toEqual([0, 1.45, 0.015])
    const distance = Math.hypot(...view.position.map((p, i) => p - view.target[i]!))
    expect(distance).toBeGreaterThan(Math.hypot(0.8, 0.5, 0.03) / 2)
    expect(view.position[2]).toBeGreaterThan(view.target[2]) // in front of a wall painting
  })

  it('looks down at a flat rug from above', () => {
    const view = framing({ min: [-1, 0, -0.6], max: [1, 0.01, 0.6] })
    expect(view.position[1] - view.target[1]).toBeGreaterThan(0.5)
  })
})
