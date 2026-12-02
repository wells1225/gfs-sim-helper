import { describe, expect, it } from 'vitest'
import { COLORS_IN_GAME_YET, SWATCH_NAME_AT_MOST, SWATCHES_AT_MOST } from '../../../renderer/studio3d/swatches/palette.ts'
import type { Studio3dSwatch } from '../../../shared/model.ts'
import { admitPackage } from './admit.ts'
import { compileObjectPackage } from './compile.ts'
import { decodeMatdChunk, decodeMtstChunk, decodePackage, decodeRcol, findRefChunk } from './decode.ts'
import { fnv32 } from './hash.ts'
import { createGoldenCubeInput } from './k1-cube.ts'
import {
  compileSwatchPackage,
  MULTI_SWATCH_LIVE_CHECKED,
  MTST_SWATCH_STATE,
  parseSwatchHex,
  planSwatches,
  STUDIO3D_SWATCHES_AT_MOST,
  SWATCH_NAME_CODE_POINTS_AT_MOST,
  swatchCompileInputs,
  swatchPreviewTexture,
  swatchVariantName,
  tintTexture,
  withSwatches
} from './swatch.ts'
import { COMPILER_CAPS, MATD_PARAM_HASHES, RESOURCE_TYPES, type CompileObjectInput, type LiteLight, type RgbaImage } from './types.ts'

const ORIGINAL: Studio3dSwatch = { index: 0, name: 'Original', colorHex: '#c88a4a' }
const PALETTE = ['#e8b4b8', '#a3c4bc', '#f2d388', '#7d9ec0', '#b5838d', '#6b705c', '#cb997e']

function flat(width: number, height: number, rgba: readonly [number, number, number, number]): RgbaImage {
  const out = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) out.set(rgba, i * 4)
  return { width, height, rgba: out }
}

/** The K1 cube with her original plus `hexes` as colors, the way install builds it. */
function cubeWith(hexes: readonly string[], options: { textureSize?: number } = {}): CompileObjectInput {
  const base = createGoldenCubeInput({ textureSize: options.textureSize ?? 64 })
  const plan = planSwatches(ORIGINAL, hexes.map((colorHex, i) => ({ name: `C${i}`, colorHex })))
  if (plan === null) throw new Error('plan refused')
  return { ...base, allowPlaceholderDonor: true, swatches: swatchCompileInputs({ ...base.swatches[0]!, name: 'original' }, plan) }
}

const compileAll = (input: CompileObjectInput) => compileSwatchPackage(input, { allowUncheckedSwatches: true })

function catalogKeys(bytes: Uint8Array): bigint[] {
  return decodePackage(bytes)
    .resources.filter((r) => r.entry.type === RESOURCE_TYPES.OBJD)
    .map((r) => r.entry.instance)
}

describe('planSwatches', () => {
  it('keeps the original first and unchanged, then her colors in order with clean names', () => {
    const plan = planSwatches(ORIGINAL, [
      { name: '  Rose\u0007 pink  ', colorHex: '#E8B4B8' },
      { name: '', colorHex: '#a3c4bc' }
    ])
    expect(plan).toEqual([
      ORIGINAL,
      { index: 1, name: 'Rose pink', colorHex: '#e8b4b8' },
      { index: 2, name: 'Color 2', colorHex: '#a3c4bc' }
    ])
  })

  it('refuses a non-list, a bad color, a repeated color (the original chip too) and too many colors', () => {
    expect(planSwatches(ORIGINAL, 'red')).toBeNull()
    expect(planSwatches(ORIGINAL, [{ name: 'x', colorHex: 'red' }])).toBeNull()
    expect(planSwatches(ORIGINAL, [{ name: 'x', colorHex: '#c88a4a' }])).toBeNull()
    expect(planSwatches(ORIGINAL, [{ name: 'a', colorHex: '#111111' }, { name: 'b', colorHex: '#111111' }])).toBeNull()
    const many = Array.from({ length: STUDIO3D_SWATCHES_AT_MOST }, (_, i) => ({ name: 'c', colorHex: `#00000${i}` }))
    expect(planSwatches(ORIGINAL, many)).toBeNull()
    expect(planSwatches(ORIGINAL, many.slice(1))).toHaveLength(STUDIO3D_SWATCHES_AT_MOST)
    expect(planSwatches(ORIGINAL, [])).toEqual([ORIGINAL])
  })

  it('stores the original chip in lowercase, the way the project store reads it back', () => {
    expect(planSwatches({ ...ORIGINAL, colorHex: '#C88A4A' }, [])![0]!.colorHex).toBe('#c88a4a')
    expect(planSwatches({ ...ORIGINAL, colorHex: '#C88A4A' }, [{ name: 'x', colorHex: '#c88a4a' }])).toBeNull()
  })

  it('cuts a long name to 30 code points', () => {
    const plan = planSwatches(ORIGINAL, [{ name: '🌸'.repeat(40), colorHex: '#ffffff' }])
    expect(Array.from(plan![1]!.name)).toHaveLength(30)
  })
})

describe('parseSwatchHex and swatchVariantName', () => {
  it('reads #rrggbb as opaque ARGB and nothing else', () => {
    expect(parseSwatchHex('#C88A4A')).toBe(0xffc88a4a)
    expect(parseSwatchHex('#c88a4')).toBeNull()
    expect(parseSwatchHex('c88a4a')).toBeNull()
    expect(parseSwatchHex(0xc88a4a)).toBeNull()
  })

  it('names a color by its chip, never its place in the list', () => {
    expect(swatchVariantName({ index: 0, colorHex: '#123456' })).toBe('original')
    expect(swatchVariantName({ index: 3, colorHex: '#A3C4BC' })).toBe('color-a3c4bc')
    expect(swatchVariantName({ index: 1, colorHex: '#a3c4bc' })).toBe('color-a3c4bc')
  })
})

describe('tintTexture', () => {
  it('turns a flat picture into the flat chip and keeps alpha', () => {
    const out = tintTexture(flat(4, 4, [200, 120, 60, 128]), '#7d9ec0')
    for (let i = 0; i < 16; i += 1) expect(Array.from(out.rgba.subarray(i * 4, i * 4 + 4))).toEqual([0x7d, 0x9e, 0xc0, 128])
  })

  it('keeps the pattern: darker stays darker, lighter stays lighter, and the average lands near the chip', () => {
    const base = flat(2, 1, [40, 40, 40, 255])
    base.rgba.set([200, 200, 200, 255], 4)
    const out = tintTexture(base, '#808080')
    expect(out.rgba[0]!).toBeLessThan(out.rgba[4]!)
    const avg = (out.rgba[0]! + out.rgba[4]!) / 2
    expect(Math.abs(avg - 0x80)).toBeLessThanOrEqual(24)
    expect(tintTexture(base, '#808080').rgba).toEqual(out.rgba) // the same every time
  })

  it('ignores see-through pixels, so a cutout on a clear background keeps its color', () => {
    // Left half clear black, right half an opaque flat color: the opaque half must become the chip, not white.
    const img = flat(4, 1, [0, 0, 0, 0])
    for (let x = 2; x < 4; x += 1) img.rgba.set([200, 120, 60, 255], x * 4)
    const out = tintTexture(img, '#a3b18a')
    expect(Array.from(out.rgba.subarray(8, 12))).toEqual([0xa3, 0xb1, 0x8a, 255])
    expect(out.rgba[3]).toBe(0)
  })

  it('handles an all-black picture without dividing by zero', () => {
    const out = tintTexture(flat(2, 2, [0, 0, 0, 255]), '#e8b4b8')
    expect(Array.from(out.rgba.subarray(0, 4))).toEqual([0xe8, 0xb4, 0xb8, 255])
  })
})

describe('swatchPreviewTexture', () => {
  const base = flat(2, 2, [200, 120, 60, 255])
  const swatches = planSwatches(ORIGINAL, [{ name: 'Sage', colorHex: '#a3c4bc' }])!

  it('shows her picture at 0 and the same tint the package gets for a color', () => {
    expect(swatchPreviewTexture(base, swatches, 0)).toBe(base)
    const inputs = swatchCompileInputs({ name: 'original', colorArgb: 0xffc88a4a, diffuse: base }, swatches)
    expect(swatchPreviewTexture(base, swatches, 1)!.rgba).toEqual(inputs[1]!.diffuse.rgba)
  })

  it('answers null for a color she does not have', () => {
    expect(swatchPreviewTexture(base, swatches, 2)).toBeNull()
    expect(swatchPreviewTexture(base, swatches, -1)).toBeNull()
    expect(swatchPreviewTexture(base, swatches, 0.5)).toBeNull()
  })
})

describe('compileSwatchPackage', () => {
  it('compiles one color to the exact bytes compileObjectPackage makes', () => {
    const input = cubeWith([])
    const single = compileObjectPackage(input)
    const viaSwatch = compileSwatchPackage(input)
    expect(single.ok && viaSwatch.ok).toBe(true)
    if (!single.ok || !viaSwatch.ok) return
    expect(viaSwatch.sha256).toBe(single.sha256)
  })

  it('compiles more than one color with no opt-in, as shipped in v0.6.0', () => {
    expect(MULTI_SWATCH_LIVE_CHECKED).toBe(true)
    const result = compileSwatchPackage(cubeWith(PALETTE.slice(0, 1)))
    expect(result.ok, result.ok ? '' : result.reasons.join('\n')).toBe(true)
  })

  for (const count of [2, 5, STUDIO3D_SWATCHES_AT_MOST]) {
    it(`round-trips ${count} colors: decodes with no errors, links each color, and passes admit`, () => {
      const input = cubeWith(PALETTE.slice(0, count - 1))
      const result = compileAll(input)
      expect(result.ok, result.ok ? '' : result.reasons.join('\n')).toBe(true)
      if (!result.ok) return
      expect(result.stats.swatches).toBe(count)
      // Shared geometry: one MODL and three MLODs whatever the color count; per color one DST, OBJD and COBJ.
      const byType = (type: number) => result.resources.filter((r) => r.type === type).length
      expect(byType(RESOURCE_TYPES.MODL)).toBe(1)
      expect(byType(RESOURCE_TYPES.MLOD)).toBe(3)
      expect(byType(RESOURCE_TYPES.STBL)).toBe(1)
      expect(byType(RESOURCE_TYPES.DST)).toBe(count)
      expect(byType(RESOURCE_TYPES.OBJD)).toBe(count)
      expect(byType(RESOURCE_TYPES.COBJ)).toBe(count)

      const decoded = decodePackage(result.bytes)
      expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
      const objds = decoded.resources.flatMap((r) => (r.decoded.kind === 'OBJD' ? [{ instance: r.entry.instance, objd: r.decoded.value }] : []))
      const cobjs = new Map(decoded.resources.flatMap((r) => (r.decoded.kind === 'COBJ' ? [[r.entry.instance, r.decoded.value] as const] : [])))
      const variants = objds.map(({ objd }) => {
        const mv = objd.byName.MaterialVariant
        return mv?.kind === 'string' ? mv.text : ''
      })
      expect(new Set(variants).size).toBe(count)
      const groups = new Set([...cobjs.values()].map((c) => c.catalogGroup))
      expect(groups.size).toBe(1)
      const chips = objds.map(({ instance }) => cobjs.get(instance)?.colors)
      expect(chips).toEqual(input.swatches.map((sw) => [sw.colorArgb >>> 0]))

      for (const res of decoded.resources) {
        if (res.decoded.kind !== 'MLOD') continue
        const { rcol, lod } = res.decoded.value
        const mesh = lod.meshes[0]!
        expect(mesh.problems).toEqual([])
        expect(mesh.refRules.material).toBe('both')
        const mtstChunk = rcol.chunks[4]!
        expect(mtstChunk.tag).toBe('MTST')
        expect(mtstChunk.key.group).not.toBe(0)
        const mtst = decodeMtstChunk(mtstChunk.data)
        expect(mtst.defaultMaterial).toBe(0)
        const expectedVariants = [0, ...variants.map((v) => fnv32(v)).sort((a, b) => (a >>> 0) - (b >>> 0))]
        expect(mtst.entries.map((e) => e.materialVariant)).toEqual(expectedVariants)
        mtst.entries.forEach((entry, i) => {
          expect(entry.state).toBe(MTST_SWATCH_STATE)
          const hit = findRefChunk(rcol, entry.material, 4, ['MATD'])
          expect(hit?.chunk.index).toBe(5 + i)
          // Live 1.130: every Phong material MATD has UVScales, Diffuse, Specular, Shininess, and unknown2 = value byte count.
          const matd = decodeMatdChunk(hit!.chunk.data)
          const uv = matd.parameters.find((p) => p.fieldHash === MATD_PARAM_HASHES.UVScales)
          expect(uv?.value).toEqual({ kind: 'float', values: [1, 1, 0, 0] })
          expect(matd.parameters.find((p) => p.fieldHash === MATD_PARAM_HASHES.Diffuse)?.value).toEqual({ kind: 'float', values: [1, 1, 1, 1] })
          expect(matd.parameters.find((p) => p.fieldHash === MATD_PARAM_HASHES.Specular)?.value).toEqual({ kind: 'float', values: [0.5, 0.5, 0.5] })
          expect(matd.parameters.find((p) => p.fieldHash === MATD_PARAM_HASHES.Shininess)?.value).toEqual({ kind: 'float', values: [20] })
          expect(matd.unknown2).toBe(matd.parameters.reduce((sum, p) => sum + p.count * 4, 0))
        })
        // Live 1.130: chunk 5 is variant-0 default MATD, 6..5+count are sorted swatch MATDs, last chunk is scaleOffset MATD.
        expect(rcol.chunks.map((c) => c.tag)).toEqual(['MLOD', 'VRTF', 'VBUF', 'IBUF', 'MTST', ...Array<string>(count + 1).fill('MATD'), 'MATD'])
        expect(mesh.refRules.scaleOffset).toBe('both')
        expect(mesh.scaleOffset?.matdChunkIndex).toBe(6 + count)
        const posScale = mesh.scaleOffset?.matd.parameters.find((p) => p.fieldHash === MATD_PARAM_HASHES.PosScale)
        expect(posScale?.value).toEqual({ kind: 'float', values: [1, 1, 1, 1] })
      }
      // Live 1.129 swatch test: OBJD and COBJ in group 0 with bit 63 clear and bit 62 set, so each chip places its
      // own texture; MODL, MLOD and DST keep bit 63.
      for (const r of result.resources) {
        if (r.type === RESOURCE_TYPES.OBJD || r.type === RESOURCE_TYPES.COBJ) {
          expect(r.group).toBe(0)
          expect(r.instance >= 0x4000000000000000n && r.instance <= 0x7fffffffffffffffn).toBe(true)
        } else if (r.type === RESOURCE_TYPES.MODL || r.type === RESOURCE_TYPES.MLOD || r.type === RESOURCE_TYPES.DST) {
          expect(r.instance >= 0x8000000000000000n).toBe(true)
        }
      }

      expect(admitPackage({
        archetypeCategory: input.donor.archetypeCategory,
        packageBytes: result.bytes.length,
        resources: result.resources,
        meshes: result.stats.lods,
        textures: result.stats.textures
      })).toEqual({ allowed: true })
    })
  }

  it('keeps every color’s catalog key when a color is added, removed or moved', () => {
    const solo = compileObjectPackage(cubeWith([]))
    const three = compileAll(cubeWith(PALETTE.slice(0, 2)))
    const moved = compileAll(cubeWith([PALETTE[1]!, PALETTE[0]!]))
    const fewer = compileAll(cubeWith([PALETTE[1]!]))
    expect(solo.ok && three.ok && moved.ok && fewer.ok).toBe(true)
    if (!solo.ok || !three.ok || !moved.ok || !fewer.ok) return
    const [original] = catalogKeys(solo.bytes)
    const keys = new Set(catalogKeys(three.bytes))
    expect(keys.has(original!)).toBe(true)
    expect(new Set(catalogKeys(moved.bytes))).toEqual(keys)
    for (const key of catalogKeys(fewer.bytes)) expect(keys.has(key)).toBe(true)
  })

  it('fits the most colors at the largest see-through texture inside the package cap', () => {
    const base = createGoldenCubeInput({ textureSize: 8 })
    const big = flat(COMPILER_CAPS.maxTextureWidth, COMPILER_CAPS.maxTextureHeight, [180, 120, 90, 200])
    const plan = planSwatches(ORIGINAL, PALETTE.slice(0, STUDIO3D_SWATCHES_AT_MOST - 1).map((colorHex) => ({ name: 'c', colorHex })))!
    const input: CompileObjectInput = {
      ...base,
      allowPlaceholderDonor: true,
      swatches: swatchCompileInputs({ name: 'original', colorArgb: 0xffb4785a, diffuse: big, diffuseFormat: 'DST5' }, plan)
    }
    const result = compileAll(input)
    expect(result.ok, result.ok ? '' : result.reasons.join('\n')).toBe(true)
    if (result.ok) expect(result.bytes.length).toBeLessThan(COMPILER_CAPS.maxPackageBytes)
  }, 60_000)

  it('packs a shared normal and shiny map once for all colors, and fits the cap at the largest size', () => {
    const base = createGoldenCubeInput({ textureSize: 8 })
    const w = COMPILER_CAPS.maxTextureWidth
    const h = COMPILER_CAPS.maxTextureHeight
    const plan = planSwatches(ORIGINAL, PALETTE.slice(0, STUDIO3D_SWATCHES_AT_MOST - 1).map((colorHex) => ({ name: 'c', colorHex })))!
    const input: CompileObjectInput = {
      ...base,
      allowPlaceholderDonor: true,
      swatches: swatchCompileInputs(
        {
          name: 'original',
          colorArgb: 0xffb4785a,
          diffuse: flat(w, h, [180, 120, 90, 200]),
          diffuseFormat: 'DST5',
          normal: flat(w, h, [128, 128, 255, 255]),
          specular: flat(w, h, [40, 40, 40, 255])
        },
        plan
      )
    }
    const result = compileAll(input)
    expect(result.ok, result.ok ? '' : result.reasons.join('\n')).toBe(true)
    if (!result.ok) return
    expect(result.bytes.length).toBeLessThan(COMPILER_CAPS.maxPackageBytes)
    const dsts = decodePackage(result.bytes).resources.filter((r) => r.entry.type === RESOURCE_TYPES.DST)
    expect(dsts).toHaveLength(STUDIO3D_SWATCHES_AT_MOST + 2)
    // Every color's material points at its own diffuse and the one shared normal and shiny map.
    const lod0 = decodePackage(result.bytes).resources.find((r) => r.entry.type === RESOURCE_TYPES.MLOD)!
    const rcol = decodeRcol(lod0.entry.data)
    // Chunk 5 is the variant-0 default MATD, 6..5+k are the sorted color MATDs, and the last chunk is the untagged scaleOffset MATD.
    const matds = rcol.chunks.slice(5, -1).map((c) => decodeMatdChunk(c.data))
    expect(matds).toHaveLength(STUDIO3D_SWATCHES_AT_MOST + 1)
    expect(new Set(matds.map((m) => m.diffuseMap!.instance)).size).toBe(STUDIO3D_SWATCHES_AT_MOST)
    expect(new Set(matds.map((m) => m.normalMap?.instance)).size).toBe(1)
    expect(new Set(matds.map((m) => m.specularMap?.instance)).size).toBe(1)
    expect(matds[0]!.normalMap).not.toBeNull()
    expect(matds[0]!.specularMap).not.toBeNull()
  }, 120_000)

  it('refuses a color whose name is not text instead of crashing', () => {
    const input = cubeWith(PALETTE.slice(0, 1))
    const bad = { ...input, swatches: [input.swatches[0]!, { ...input.swatches[1]!, name: 7 as unknown as string }] }
    const result = compileAll(bad)
    expect(result.ok).toBe(false)
  })

  it('refuses too many colors, a repeated name and a donor whose MTST has no variant field', () => {
    const nine = cubeWith(PALETTE.slice(0, 7))
    const tooMany = { ...nine, swatches: [...nine.swatches, { ...nine.swatches[1]!, name: 'extra' }] }
    expect(compileAll(tooMany).ok).toBe(false)
    const twice = cubeWith(PALETTE.slice(0, 1))
    expect(compileAll({ ...twice, swatches: [twice.swatches[0]!, { ...twice.swatches[1]!, name: 'ORIGINAL' }] }).ok).toBe(false)
    const old = cubeWith(PALETTE.slice(0, 1))
    const oldDonor = { ...old.donor, rcol: { ...old.donor.rcol, mtstVersion: 0x200 } }
    const refused = compileAll({ ...old, donor: oldDonor })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reasons.join('\n')).toMatch(/MTST version/)
  })

  it('checks each color’s textures with the frozen validator', () => {
    const input = cubeWith(PALETTE.slice(0, 1))
    const broken = { ...input, swatches: [input.swatches[0]!, { ...input.swatches[1]!, diffuse: { width: 4, height: 4, rgba: new Uint8Array(3) } }] }
    const result = compileAll(broken)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reasons.join('\n')).toMatch(/swatch\[0\]\.diffuse RGBA buffer length/)
  })
})

describe('a multi-color lamp carries its own light (LITE)', () => {
  const LIGHT: LiteLight = {
    type: 5,
    position: [0, 0.25, 0],
    color: [1, 0.75, 0.5],
    intensity: 100,
    falloff: [0.125, 4, 0.25],
    mode: 0,
    tint: [1, 1, 1, 1],
    shape: [0, 1, 0, 40, 1, 55, 0.375, 0.375, 0.25, 0],
    flags: 0
  }
  const lampWith = (hexes: readonly string[]): CompileObjectInput => {
    const input = cubeWith(hexes)
    return { ...input, donor: { ...input.donor, light: { version: 8, referenceTop: 0.5, lights: [LIGHT] } } }
  }

  it('emits one LITE at group 0 and the shared MODL instance, and admits the package', () => {
    const input = lampWith(PALETTE.slice(0, 2))
    const compiled = compileAll(input)
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const lites = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.LITE)
    const modls = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.MODL)
    expect(modls).toHaveLength(1)
    expect(lites).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    expect(lites[0]!.entry.instance).toBe(modls[0]!.entry.instance)
    const lite = lites[0]!.decoded
    if (lite.kind !== 'LITE') throw new Error('expected a decoded LITE')
    expect(lite.value.recordCount).toBe(0)
    expect(lite.value.lights).toHaveLength(1)
    expect(lite.value.lights[0]!.position[1]).toBeCloseTo((0.25 * compiled.stats.bounds.max[1]) / 0.5, 5)
    expect(lite.value.lights[0]!.color).toEqual([...LIGHT.color])
    const plain = compileAll(cubeWith(PALETTE.slice(0, 2)))
    if (!plain.ok) throw new Error(plain.reasons.join('; '))
    expect(compiled.stats.resourceCount).toBe(plain.stats.resourceCount + 1)
    expect(compiled.stats.swatches).toBe(3)
  })

  it('emits no LITE for a multi-color object whose donor has no light', () => {
    const compiled = compileAll(cubeWith(PALETTE.slice(0, 2)))
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    expect(compiled.resources.some((r) => r.type === RESOURCE_TYPES.LITE)).toBe(false)
  })

  it('refuses a multi-color lamp whose light cannot be written', () => {
    const input = lampWith(PALETTE.slice(0, 1))
    const refused = compileAll({ ...input, donor: { ...input.donor, light: { ...input.donor.light!, lights: [] } } })
    expect(refused.ok).toBe(false)
  })
})

describe('the picker and main agree', () => {
  it('on the most colors, the longest name, and whether colors go into the game yet', () => {
    expect(SWATCHES_AT_MOST).toBe(STUDIO3D_SWATCHES_AT_MOST)
    expect(SWATCH_NAME_AT_MOST).toBe(SWATCH_NAME_CODE_POINTS_AT_MOST)
    expect(COLORS_IN_GAME_YET).toBe(MULTI_SWATCH_LIVE_CHECKED)
    expect(STUDIO3D_SWATCHES_AT_MOST).toBeLessThanOrEqual(COMPILER_CAPS.maxSwatches)
  })
})

describe('withSwatches', () => {
  const plan = planSwatches(ORIGINAL, [{ name: 'Sage', colorHex: '#a3b18a' }])!

  it('keeps only the original when the flag is off, so the package is what it was before colors', () => {
    const input = cubeWith([])
    expect(withSwatches(input, plan, false).swatches).toEqual(input.swatches)
    const before = compileObjectPackage(input)
    const now = compileSwatchPackage(withSwatches(input, plan, false))
    expect(before.ok && now.ok && before.sha256 === now.sha256).toBe(true)
  })

  it('puts every color in once checked, which is the shipped default', () => {
    const input = cubeWith([])
    expect(withSwatches(input, plan).swatches).toEqual(withSwatches(input, plan, true).swatches)
    const all = withSwatches(input, plan, true)
    expect(all.swatches.map((s) => s.name)).toEqual(['original', 'color-a3b18a'])
    expect(compileAll(all).ok).toBe(true)
  })
})
