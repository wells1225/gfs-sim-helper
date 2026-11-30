import { describe, expect, it } from 'vitest'
import {
  buildModularMesh,
  defaultDesign,
  designFromParts,
  MODULAR_ARCHETYPES,
  MODULAR_KINDS,
  MODULAR_KIT_ID,
  MODULAR_SIZES,
  modularTexture,
  partsFromDesign,
  type ModularArchetype,
  type ModularDesign
} from '../../../renderer/studio3d/builder/kit.ts'
import { compileObjectPackage } from '../package/compile.ts'
import { checkModularFit, modularCompileInput, modularDonor, modularLods } from './templates.ts'

/** Every style combination of a kind, at every size. */
function everyDesign(archetype: ModularArchetype): ModularDesign[] {
  let combos: Record<string, string>[] = [{}]
  for (const slot of MODULAR_KINDS[archetype].slots) {
    combos = combos.flatMap((c) => slot.styles.map((s) => ({ ...c, [slot.id]: s.id })))
  }
  const base = defaultDesign(archetype)
  return combos.flatMap((styles) => MODULAR_SIZES.map((size) => ({ ...base, size, styles })))
}

describe('modular kit', () => {
  for (const archetype of MODULAR_ARCHETYPES) {
    it(`${archetype}: every style and size passes the compiler's fit rules on all three LODs`, () => {
      const designs = everyDesign(archetype)
      expect(designs.length).toBeGreaterThan(2)
      for (const design of designs) {
        const fit = checkModularFit(archetype, modularLods(design))
        expect(fit, `${archetype} ${JSON.stringify(design.styles)} size ${design.size}`).toEqual({ ok: true })
      }
    })
  }

  it('builds unit normals, in-range UVs and lighter lower LODs', () => {
    for (const archetype of MODULAR_ARCHETYPES) {
      const design = defaultDesign(archetype)
      const [l0, l1, l2] = [0, 1, 2].map((lod) => buildModularMesh(design, lod as 0 | 1 | 2))
      expect(l0!.indices.length).toBeGreaterThanOrEqual(l1!.indices.length)
      expect(l1!.indices.length).toBeGreaterThanOrEqual(l2!.indices.length)
      for (let i = 0; i < l0!.normals.length; i += 3) {
        expect(Math.hypot(l0!.normals[i]!, l0!.normals[i + 1]!, l0!.normals[i + 2]!)).toBeCloseTo(1, 5)
      }
      expect(l0!.uvs.every((v) => v > 0 && v < 1)).toBe(true)
    }
  })

  it('reads its own parts back, and refuses anything it would not make', () => {
    const design = {
      ...defaultDesign('lamp'),
      size: 0.95 as const,
      styles: { base: 'cone', stem: 'chunky', shade: 'dome' }
    }
    const parts = partsFromDesign(design)
    expect(designFromParts('lamp', MODULAR_KIT_ID, parts)).toEqual(design)

    const bad = (change: (p: ReturnType<typeof partsFromDesign>) => unknown, archetype: unknown = 'lamp', kit: unknown = MODULAR_KIT_ID) =>
      designFromParts(archetype, kit, change(structuredClone(parts)))
    expect(bad((p) => p, 'rug')).toBeNull()
    expect(bad((p) => p, 'lamp', 'other-kit')).toBeNull()
    expect(bad((p) => p.slice(1))).toBeNull()
    expect(bad((p) => [p[1], p[0], p[2]])).toBeNull()
    expect(bad((p) => ((p[0]!.partId = 'base:spiky'), p))).toBeNull()
    expect(bad((p) => ((p[0]!.position = [0.5, 0, 0]), p))).toBeNull()
    expect(bad((p) => ((p[0]!.rotationDeg = 90), p))).toBeNull()
    expect(bad((p) => ((p[0]!.scale = 3), p))).toBeNull()
    expect(bad((p) => ((p[1]!.scale = 1), p))).toBeNull()
    expect(bad((p) => ((p[2]!.materialId = 'gold-leaf'), p))).toBeNull()
    expect(bad((p) => ((p[2]!.materialId = null), p))).toBeNull()
    expect(bad(() => 'not a list')).toBeNull()
  })

  it('compiles every kind into a package once its donor is measured (placeholder allowed in this test only)', () => {
    const texture = modularTexture()
    for (const archetype of MODULAR_ARCHETYPES) {
      expect(modularDonor(archetype).isPlaceholder).toBe(true) // nothing reaches Mods before Tyler's live check
      const input = modularCompileInput({
        projectId: 's3-20261129-120000-abcd',
        title: 'My builder piece',
        archetype,
        lods: modularLods(defaultDesign(archetype)),
        swatch: {
          name: 'original',
          colorArgb: 0xff808080,
          diffuse: texture,
          sortPriority: 0
        }
      })
      expect(compileObjectPackage(input).ok).toBe(false)
      const compiled = compileObjectPackage({
        ...input,
        allowPlaceholderDonor: true
      })
      expect(compiled.ok, compiled.ok ? '' : compiled.reasons.join('; ')).toBe(true)
    }
  })

  it('builds furniture the same on both sides (Neon review: the left padded arm grew instead of shrinking)', () => {
    for (const archetype of ['side-table', 'dining-chair', 'armchair'] as const) {
      for (const design of everyDesign(archetype)) {
        const { bounds } = buildModularMesh(design, 0)
        expect(bounds.min[0], `${archetype} ${JSON.stringify(design.styles)}`).toBeCloseTo(-bounds.max[0], 6)
      }
    }
  })
})
