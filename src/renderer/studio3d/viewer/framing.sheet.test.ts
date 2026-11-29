import { describe, expect, it } from 'vitest'
import { contactSheetViews } from './framing.ts'

describe('contactSheetViews', () => {
  it('gives four views in order, all looking at the middle of the object from outside it', () => {
    const views = contactSheetViews({ min: [-0.1, 0, -0.1], max: [0.1, 0.4, 0.1] })
    expect(views.map((v) => v.name)).toEqual(['front', 'right', 'back', 'top'])
    for (const v of views) {
      expect(v.target).toEqual([0, 0.2, 0])
      expect(Math.hypot(v.position[0] - 0, v.position[1] - 0.2, v.position[2] - 0)).toBeGreaterThan(0.25)
    }
    expect(views[3]!.position[1]).toBeGreaterThan(0.4)
  })
})
