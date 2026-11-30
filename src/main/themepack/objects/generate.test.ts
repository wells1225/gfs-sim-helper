// The Theme Pack object maker: every one of the 9 templates is made from its spec alone, on its measured 1.128 donor,
// compiles through compilePackObject, and a pack of all 9 (a chair linked to its own GameObject tuning, a lamp with
// its light, a painting and a rug) builds, decodes and is admitted by the real admitThemePack.
import { describe, expect, it, vi } from 'vitest'
import { THEMEPACK_CAPS, THEMEPACK_OBJECT_TYPES, type ThemePackAdmitInput } from '../../../shared/themepack.ts'
import { decodePackage } from '../../studio3d/package/decode.ts'
import { buildThemePack } from '../build.ts'
import { THEMEPACK_TEMPLATES, THEMEPACK_TEMPLATE_INFO, type ThemePackObjectSpec, type ThemePackTemplate } from '../planner/types.ts'
import type { ThemePackManifest } from '../store.ts'
import { makeThemePackTuningSeed, themePackTuningInstance } from '../tuning/ids.ts'
import { compilePackObject } from './compile.ts'
import { generatePackObjectSource, generatePackObjectSources, pictureTexture, themedDesign } from './generate.ts'

// The real admitThemePack, only recorded, so a test can admit again exactly what the build admitted.
const admitSeen = vi.hoisted(() => ({ inputs: [] as unknown[] }))
vi.mock('../admit.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../admit.ts')>()
  return {
    ...actual,
    admitThemePack: (input: Parameters<typeof actual.admitThemePack>[0]) => {
      admitSeen.inputs.push(input)
      return actual.admitThemePack(input)
    }
  }
})

const PACK = 'cozy-cabin'
const CHAIR_TUNING = 'cozy_cabin:object_chair'

function spec(template: ThemePackTemplate, overrides: Partial<ThemePackObjectSpec> = {}): ThemePackObjectSpec {
  return {
    id: template,
    template,
    ...THEMEPACK_TEMPLATE_INFO[template],
    swatches: 1,
    title: `Cabin ${template}`,
    description: `A cozy ${template} for the cabin.`,
    price: 100,
    prompt: `A cozy cabin ${template}.`,
    ...overrides
  }
}

function compiled(s: ThemePackObjectSpec) {
  const source = generatePackObjectSource(s)
  return compilePackObject({
    packId: PACK,
    objectId: s.id,
    category: s.category,
    isLamp: s.isLamp,
    title: source.title,
    description: source.description,
    price: source.price,
    lods: source.lods,
    swatches: source.swatches,
    donor: source.donor
  })
}

describe('generatePackObjectSource', () => {
  it.each(THEMEPACK_TEMPLATES.flatMap((t) => [1, THEMEPACK_CAPS.maxSwatchesPerObject].map((n) => [t, n] as const)))(
    'makes a %s with %i color(s) that compiles on its measured donor',
    (template, swatches) => {
      const s = spec(template, { swatches })
      const source = generatePackObjectSource(s)
      expect(source).toMatchObject({ id: template, title: s.title, description: s.description, price: 100 })
      expect(source.donor.isPlaceholder).not.toBe(true)
      expect(source.donor.archetypeCategory).toBe(s.category)
      if (s.isLamp) expect(source.donor.light).toBeDefined()
      expect(source.lods.map((l) => l.lod)).toEqual([0, 1, 2])
      expect(source.swatches).toHaveLength(swatches)
      const names = source.swatches.map((sw) => sw.name)
      expect(names[0]).toBe('Original')
      expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(swatches)
      for (const name of names) expect(name).toMatch(/^[\x20-\x7e]+$/)

      const result = compiled(s)
      if (!result.ok) throw new Error(JSON.stringify(result.issues))
      expect(result.object.objectEntry).toMatchObject({ id: template, category: s.category, isLamp: s.isLamp })
      expect(result.object.objectEntry.meshes).toHaveLength(3)
      expect(result.object.objectEntry.textures).toHaveLength(swatches)
      const lites = result.object.resources.filter((r) => r.entry.type === THEMEPACK_OBJECT_TYPES.LITE)
      expect(lites).toHaveLength(s.isLamp ? 1 : 0)
    }
  )

  it('makes the same object from the same spec every time, so a retry builds the same pack', () => {
    for (const template of THEMEPACK_TEMPLATES) {
      const s = spec(template, { swatches: 3, prompt: 'A pink and sage cabin piece with oak.' })
      const [a, b] = [generatePackObjectSource(s), generatePackObjectSource(s)]
      expect(b.lods.map((l) => [...l.positions])).toEqual(a.lods.map((l) => [...l.positions]))
      expect(b.swatches.map((sw) => [sw.name, sw.colorArgb, [...sw.diffuse.rgba]])).toEqual(a.swatches.map((sw) => [sw.name, sw.colorArgb, [...sw.diffuse.rgba]]))
    }
  })

  it('picks styles, colors and size from the words in her spec, and keeps the defaults otherwise', () => {
    expect(themedDesign('tabletop-decor', { title: 'Blush Bud Vase', prompt: 'A small round vase with flowers, in pink and navy.' })).toEqual({
      archetype: 'tabletop-decor',
      size: 0.9,
      styles: { vase: 'bulb', extra: 'flowers' },
      materials: { vase: 'blush', extra: 'navy' }
    })
    expect(themedDesign('lamp', { title: 'Lantern Lamp', prompt: 'An iron lamp with a dome shade on a brass cone base.' })).toEqual({
      archetype: 'lamp',
      size: 1,
      styles: { base: 'cone', stem: 'slim', shade: 'dome' },
      materials: { base: 'brass', stem: 'brass', shade: 'charcoal' }
    })
    // The leaves stay green whatever colors she names.
    expect(themedDesign('floor-plant', { title: 'Fig', prompt: 'A little tree in a white pot, with red berries.' })).toMatchObject({
      styles: { pot: 'straight', plant: 'tree' },
      materials: { pot: 'white', plant: 'leaf' }
    })
    expect(themedDesign('armchair', { title: 'Reading Chair', prompt: 'A comfy chair.' })).toEqual({
      archetype: 'armchair',
      size: 1,
      styles: { seat: 'box', arms: 'track', back: 'tall', legs: 'short' },
      materials: { seat: 'sage', arms: 'sage', back: 'sage', legs: 'walnut' }
    })
  })

  it('paints a picture in her colors, opaque, 128 pixels square', () => {
    const a = pictureTexture('wall-painting', { title: 'Sunset', prompt: 'A pink and orange sunset over the hills.' })
    const b = pictureTexture('wall-painting', { title: 'Sea', prompt: 'A blue sea and a navy sky.' })
    const rug = pictureTexture('rug', { title: 'Rug', prompt: 'A cozy rug.' })
    for (const image of [a, b, rug]) {
      expect([image.width, image.height, image.rgba.length]).toEqual([128, 128, 128 * 128 * 4])
      for (let i = 3; i < image.rgba.length; i += 4) expect(image.rgba[i]).toBe(255)
    }
    expect(a.rgba).not.toEqual(b.rgba)
  })

  it('never makes more than the cap of colors, and refuses a template it has no maker for', () => {
    expect(generatePackObjectSource(spec('rug', { swatches: 40 })).swatches).toHaveLength(THEMEPACK_CAPS.maxSwatchesPerObject)
    expect(generatePackObjectSource(spec('rug', { swatches: 0 })).swatches).toHaveLength(1)
    expect(() => generatePackObjectSource({ ...spec('rug'), template: 'bathtub' as ThemePackTemplate })).toThrow(/bathtub/)
  })
})

describe('generatePackObjectSources into a whole pack', () => {
  it('builds all 9 templates, a chair linked to its own GameObject tuning, into a pack the real admission allows', () => {
    const specs = THEMEPACK_TEMPLATES.map((t) =>
      spec(t, {
        swatches: t === 'dining-chair' ? 3 : t === 'rug' ? 2 : 1,
        ...(t === 'dining-chair' ? { tuningId: 'chair-tuning' } : {})
      })
    )
    const manifest: ThemePackManifest = {
      format: 1,
      packId: PACK,
      title: 'Cozy Cabin',
      objects: specs.map((s) => ({
        id: s.id,
        template: s.template,
        category: s.category,
        isLamp: s.isLamp,
        swatches: s.swatches,
        ...(s.tuningId !== undefined ? { tuningId: s.tuningId } : {})
      })),
      tunings: [{ id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: CHAIR_TUNING }],
      strings: []
    }
    const before = admitSeen.inputs.length
    const result = buildThemePack({
      manifest,
      objects: generatePackObjectSources(specs),
      tunings: [{ id: 'chair-tuning', xml: `<I c="GameObject" i="object" m="objects.game_object" n="${CHAIR_TUNING}"/>` }]
    })
    if (!result.ok) throw new Error(JSON.stringify(result))
    expect(result.stats).toMatchObject({ objects: 9, tunings: 1 })

    expect(admitSeen.inputs.length - before).toBe(1)
    const admitted = admitSeen.inputs.at(-1) as ThemePackAdmitInput
    expect(admitted.objects.map((o) => [o.id, o.isLamp, o.meshes.length, o.textures.length])).toEqual(
      specs.map((s) => [s.id, s.isLamp, 3, s.swatches])
    )

    const decoded = decodePackage(result.artifacts[0]!.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    expect(decoded.resources.filter((r) => r.entry.type === THEMEPACK_OBJECT_TYPES.LITE)).toHaveLength(1)
    const objds = decoded.resources.filter((r) => r.decoded.kind === 'OBJD').map((r) => (r.decoded.kind === 'OBJD' ? r.decoded.value.byName : null))
    expect(objds).toHaveLength(specs.reduce((n, s) => n + s.swatches, 0))
    const instance = themePackTuningInstance(makeThemePackTuningSeed(PACK, 'chair-tuning', CHAIR_TUNING), 'object', 'GameObject')
    const linked = objds.filter((byName) => byName?.Tuning?.kind === 'string' && byName.Tuning.text === CHAIR_TUNING)
    expect(linked).toHaveLength(3)
    for (const byName of linked) expect(byName?.TuningID?.kind === 'u64' ? byName.TuningID.value : undefined).toBe(instance)
  })
})
