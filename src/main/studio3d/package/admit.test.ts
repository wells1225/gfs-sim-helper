// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { admitPackage } from './admit.ts'
import { fnv64Bit62, fnv64HighBit, STBL_GROUP, stblInstanceId } from './hash.ts'
import { COMPILER_CAPS, RESOURCE_TYPES, STUDIO3D_NAMESPACE_PREFIX } from './types.ts'
import type { AdmitPackageInput, AdmitResourceEntry, AdmitVerdict } from './types.ts'

const seed = (suffix: string): string => `${STUDIO3D_NAMESPACE_PREFIX}cube:${suffix}`

function entry(type: number, suffix: string, over: Partial<AdmitResourceEntry> = {}): AdmitResourceEntry {
  const nameSeed = seed(suffix)
  // Catalog resources (OBJD and COBJ) use the bit-62 hash; every other non-STBL resource uses the high-bit hash.
  const catalog = type === RESOURCE_TYPES.OBJD || type === RESOURCE_TYPES.COBJ
  const instance = catalog ? fnv64Bit62(nameSeed) : fnv64HighBit(nameSeed)
  return { type, group: 0, instance, byteLength: 128, nameSeed, ...over }
}

function stbl(suffix: string, locale?: number): AdmitResourceEntry {
  const nameSeed = seed(suffix)
  const base = { type: RESOURCE_TYPES.STBL, group: STBL_GROUP, byteLength: 64, nameSeed }
  return locale === undefined
    ? { ...base, instance: stblInstanceId(nameSeed) }
    : { ...base, instance: stblInstanceId(nameSeed, locale), stblLocale: locale }
}

function good(over: Partial<AdmitPackageInput> = {}): AdmitPackageInput {
  return {
    archetypeCategory: 'decor',
    packageBytes: 4096,
    resources: [
      entry(RESOURCE_TYPES.OBJD, 'objd:0'),
      entry(RESOURCE_TYPES.COBJ, 'cobj:0'),
      entry(RESOURCE_TYPES.MODL, 'modl'),
      entry(RESOURCE_TYPES.MLOD, 'mlod:0'),
      entry(RESOURCE_TYPES.DST, 'dst:0'),
      stbl('stbl')
    ],
    meshes: [{ lod: 0, vertices: 24, triangles: 12 }],
    textures: [{ width: 256, height: 256, fourCC: 'DST1' }],
    ...over
  }
}

/** The good package with resource `index` replaced (or patched). */
function withResource(index: number, patch: Partial<AdmitResourceEntry>): AdmitPackageInput {
  const base = good()
  return { ...base, resources: base.resources.map((r, i) => (i === index ? { ...r, ...patch } : r)) }
}

const plus = (...extra: AdmitResourceEntry[]): AdmitPackageInput => good({ resources: [...good().resources, ...extra] })

function reasons(verdict: AdmitVerdict): readonly string[] {
  expect(verdict.allowed).toBe(false)
  if (verdict.allowed) throw new Error('expected a denial')
  expect(verdict.reasons.length).toBeGreaterThan(0)
  return verdict.reasons
}

const denied = (input: unknown, pattern: RegExp): void => {
  expect(reasons(admitPackage(input as AdmitPackageInput)).some((r) => pattern.test(r))).toBe(true)
}

describe('admitPackage', () => {
  it('allows a package where every invariant holds', () => {
    expect(admitPackage(good())).toEqual({ allowed: true })
    expect(
      admitPackage(
        good({
          archetypeCategory: 'seating',
          packageBytes: COMPILER_CAPS.maxPackageBytes,
          meshes: [
            { lod: 0, vertices: COMPILER_CAPS.maxVerticesPerLod, triangles: COMPILER_CAPS.maxLod0TrianglesSeating },
            { lod: 1, vertices: 900, triangles: COMPILER_CAPS.maxLod1Triangles },
            { lod: 2, vertices: 300, triangles: COMPILER_CAPS.maxLod2Triangles }
          ],
          textures: [
            { width: 1024, height: 1024, fourCC: 'DST5' },
            { width: 1, height: 1, fourCC: 'DST1' }
          ],
          resources: [
            ...good().resources,
            entry(RESOURCE_TYPES.OBJD, 'objd:1'),
            entry(RESOURCE_TYPES.COBJ, 'cobj:1'),
            entry(RESOURCE_TYPES.MLOD, 'mlod:1', { group: 0xffffffff, byteLength: 0 }),
            stbl('stbl', 0x0c)
          ],
          donorKeys: [{ type: RESOURCE_TYPES.RIG, group: 0, instance: 0x1234n }]
        })
      )
    ).toEqual({ allowed: true })
  })

  it('denies input that is not a package description at all', () => {
    for (const junk of [null, undefined, 7, 'x', [], {}]) reasons(admitPackage(junk as unknown as AdmitPackageInput))
    const hostile = new Proxy(good(), {
      get: () => {
        throw new Error('boom')
      }
    })
    reasons(admitPackage(hostile))
  })

  it('denies a bad category or package size', () => {
    denied(good({ archetypeCategory: 'lighting' as 'decor' }), /archetypeCategory/)
    for (const bytes of [0, -1, 1.5, NaN, Infinity, COMPILER_CAPS.maxPackageBytes + 1, '4096']) {
      denied(good({ packageBytes: bytes as number }), /packageBytes/)
    }
  })

  it('denies a missing, empty or oversized resource list', () => {
    denied(good({ resources: [] }), /resources/)
    denied(good({ resources: 'nope' as unknown as AdmitResourceEntry[] }), /resources/)
    const many = Array.from({ length: COMPILER_CAPS.maxResources + 1 }, (_, i) => entry(RESOURCE_TYPES.DST, `dst:${i}`))
    denied(good({ resources: many }), /resources/)
    denied(good({ resources: [null as unknown as AdmitResourceEntry] }), /resources\[0\]/)
  })

  it('denies a package missing any required resource type', () => {
    for (const [index, name] of ['OBJD', 'COBJ', 'MODL', 'MLOD', 'DST', 'STBL'].entries()) {
      const resources = good().resources.filter((_, i) => i !== index)
      denied(good({ resources }), new RegExp(`missing ${name}`))
    }
  })

  it('denies every resource type outside the allowlist', () => {
    const banned = ['OBJECT_TUNING', 'FTPT', 'RSLT', 'RIG', 'LITE', 'VRTF', 'VBUF', 'IBUF', 'MATD', 'MTST'] as const
    for (const name of banned) denied(plus(entry(RESOURCE_TYPES[name], `x:${name}`)), /type/)
    for (const type of [0x015a1849, 0, -1, 1.5, 0x100000000, NaN]) denied(plus(entry(type, 'x')), /type/)
    denied(plus(entry('3235601127' as unknown as number, 'x')), /type/)
  })

  it('denies an unsafe group, instance or byte length', () => {
    for (const group of [-1, 0x100000000, 1.5, NaN]) denied(withResource(2, { group }), /group/)
    for (const instance of [-1n, 0x10000000000000000n, 5 as unknown as bigint]) {
      denied(withResource(2, { instance }), /instance/)
    }
    for (const byteLength of [-1, 1.5, NaN, Infinity, COMPILER_CAPS.maxPackageBytes + 1]) {
      denied(withResource(2, { byteLength }), /byteLength/)
    }
  })

  it('denies duplicate resource keys', () => {
    denied(plus(entry(RESOURCE_TYPES.DST, 'dst:0')), /duplicate/)
    expect(admitPackage(plus(entry(RESOURCE_TYPES.DST, 'dst:0', { group: 1 })))).toEqual({ allowed: true })
  })

  it('denies any collision with a donor key', () => {
    const [objd] = good().resources
    if (!objd) throw new Error('no resource')
    const text = good().resources[5]
    if (!text) throw new Error('no resource')
    const key = (r: AdmitResourceEntry, group = r.group) => ({ type: r.type, group, instance: r.instance })
    denied(good({ donorKeys: [key(objd)] }), /donor/)
    // Same type and instance in another group still shadows the donor for non-STBL resources.
    denied(good({ donorKeys: [key(objd, 77)] }), /donor/)
    denied(good({ donorKeys: [key(text)] }), /donor/)
    expect(admitPackage(good({ donorKeys: [key(text, 0)] }))).toEqual({ allowed: true })
    expect(admitPackage(good({ donorKeys: [{ ...key(objd), type: RESOURCE_TYPES.RIG }] }))).toEqual({ allowed: true })
    denied(good({ donorKeys: 'x' as unknown as [] }), /donorKeys/)
    denied(good({ donorKeys: [null as unknown as { type: number; group: number; instance: bigint }] }), /donorKeys/)
    denied(good({ donorKeys: [{ type: 1, group: 0, instance: 5 as unknown as bigint }] }), /donorKeys/)
  })

  it('denies a name seed outside the Studio 3D namespace', () => {
    const outside = 'chair_base_game'
    denied(withResource(2, { nameSeed: outside, instance: fnv64HighBit(outside) }), /nameSeed/)
    const bare = STUDIO3D_NAMESPACE_PREFIX
    denied(withResource(2, { nameSeed: bare, instance: fnv64HighBit(bare) }), /nameSeed/)
    const upper = STUDIO3D_NAMESPACE_PREFIX.toUpperCase() + 'cube'
    denied(withResource(2, { nameSeed: upper, instance: fnv64HighBit(upper) }), /nameSeed/)
    const accent = seed('café')
    denied(withResource(2, { nameSeed: accent, instance: fnv64HighBit(accent) }), /nameSeed/)
    const control = seed('a\nb')
    denied(withResource(2, { nameSeed: control, instance: fnv64HighBit(control) }), /nameSeed/)
    denied(withResource(2, { nameSeed: undefined as unknown as string }), /nameSeed/)
  })

  it('denies a non-STBL instance that is not the high-bit hash of its seed', () => {
    const real = fnv64HighBit(seed('modl'))
    denied(withResource(2, { instance: real & 0x7fffffffffffffffn }), /bit 63/)
    denied(withResource(2, { instance: real ^ 1n }), /hash/)
    // A hand-picked base-game style instance is refused even with a well-formed seed.
    denied(withResource(2, { instance: 0x000000000000a1b2n }), /bit 63/)
  })

  it('allows an OBJD and COBJ only in group 0 with bit 63 clear and bit 62 set', () => {
    for (const [index, suffix] of [[0, 'objd:0'], [1, 'cobj:0']] as const) {
      const real = fnv64Bit62(seed(suffix))
      expect(real >= 0x4000000000000000n && real <= 0x7fffffffffffffffn).toBe(true)
      // Bit 63 set: the old high-bit hash of the same seed.
      denied(withResource(index, { instance: fnv64HighBit(seed(suffix)) }), /bit 63 clear and bit 62 set/)
      denied(withResource(index, { instance: real | 0x8000000000000000n }), /bit 63 clear and bit 62 set/)
      // Bit 62 clear: EA's low range, and the seed's own hash with both top bits cleared.
      denied(withResource(index, { instance: 0xceb2n }), /bit 63 clear and bit 62 set/)
      denied(withResource(index, { instance: real & 0x3fffffffffffffffn }), /bit 63 clear and bit 62 set/)
      // In range but not the seed's hash.
      denied(withResource(index, { instance: real ^ 1n }), /bit-62 hash/)
      // Any group other than 0, even with the right instance.
      for (const group of [0x80000000, 1, 0xffffffff]) {
        const verdict = admitPackage(withResource(index, { group }))
        expect(reasons(verdict)).toEqual([`resources[${index}] catalog group is not 0`])
      }
    }
  })

  it('still denies a MODL, MLOD, DST or LITE with bit 63 clear', () => {
    for (const [index, suffix] of [[2, 'modl'], [3, 'mlod:0'], [4, 'dst:0']] as const) {
      const verdict = admitPackage(withResource(index, { instance: fnv64Bit62(seed(suffix)) }))
      expect(reasons(verdict)).toEqual(expect.arrayContaining([expect.stringMatching(/instance does not have bit 63 set/)]))
    }
    const modlSeed = seed('modl')
    const resources = good().resources.map((r, i) => (i === 2 ? { ...r, instance: fnv64Bit62(modlSeed) } : r))
    const lite = { type: RESOURCE_TYPES.LITE, group: 0, instance: fnv64Bit62(modlSeed), byteLength: 44 + 16 + 128, nameSeed: modlSeed }
    const verdict = admitPackage(good({ emitsLight: true, light: { lightCount: 1, recordCount: 0 }, resources: [...resources, lite] }))
    expect(reasons(verdict)).toEqual(expect.arrayContaining([expect.stringMatching(/resources\[6\] instance does not have bit 63 set/)]))
  })

  it('denies an STBL with the wrong group, locale or instance', () => {
    denied(withResource(5, { group: 0 }), /STBL group/)
    denied(withResource(5, { instance: stblInstanceId(seed('stbl')) ^ 1n }), /hash/)
    denied(withResource(5, { instance: stblInstanceId(seed('stbl'), 0x0c) }), /hash/)
    for (const stblLocale of [-1, 0x100, 1.5, NaN, '0' as unknown as number]) {
      denied(withResource(5, { stblLocale }), /stblLocale/)
    }
  })

  it('denies bad LOD sets', () => {
    denied(good({ meshes: [] }), /meshes/)
    denied(good({ meshes: undefined as unknown as [] }), /meshes/)
    denied(good({ meshes: [{ lod: 1, vertices: 24, triangles: 12 }] }), /LOD 0/)
    const lod0 = { lod: 0, vertices: 24, triangles: 12 } as const
    denied(good({ meshes: [lod0, lod0] }), /duplicate/)
    denied(good({ meshes: [lod0, { lod: 3 as 2, vertices: 24, triangles: 12 }] }), /lod/)
    denied(good({ meshes: [lod0, null as unknown as typeof lod0] }), /meshes\[1\]/)
  })

  it('denies meshes over the vertex or triangle caps', () => {
    const mesh = (lod: 0 | 1 | 2, vertices: number, triangles: number): AdmitPackageInput =>
      good({ meshes: lod === 0 ? [{ lod, vertices, triangles }] : [{ lod: 0, vertices: 24, triangles: 12 }, { lod, vertices, triangles }] })
    for (const vertices of [0, -3, 1.5, NaN, COMPILER_CAPS.maxVerticesPerLod + 1]) denied(mesh(0, vertices, 12), /vertices/)
    for (const triangles of [0, -1, 2.5, NaN, Infinity]) denied(mesh(0, 24, triangles), /triangles/)
    expect(admitPackage(mesh(0, 24, COMPILER_CAPS.maxLod0TrianglesDecor))).toEqual({ allowed: true })
    denied(mesh(0, 24, COMPILER_CAPS.maxLod0TrianglesDecor + 1), /triangles/)
    denied({ ...mesh(0, 24, COMPILER_CAPS.maxLod0TrianglesSeating + 1), archetypeCategory: 'seating' }, /triangles/)
    denied(mesh(1, 24, COMPILER_CAPS.maxLod1Triangles + 1), /triangles/)
    denied(mesh(2, 24, COMPILER_CAPS.maxLod2Triangles + 1), /triangles/)
    // An unknown category gets no triangle allowance at all.
    denied({ ...mesh(0, 24, 12), archetypeCategory: 'lighting' }, /triangles/)
  })

  it('denies bad textures', () => {
    denied(good({ textures: [] }), /textures/)
    denied(good({ textures: {} as unknown as [] }), /textures/)
    for (const width of [0, 1025, 1.5, NaN]) denied(good({ textures: [{ width, height: 64, fourCC: 'DST1' }] }), /width/)
    for (const height of [0, 1025, 1.5, NaN]) denied(good({ textures: [{ width: 64, height, fourCC: 'DST5' }] }), /height/)
    for (const fourCC of ['DXT1', 'DST3', 'dst1', '', undefined]) {
      denied(good({ textures: [{ width: 64, height: 64, fourCC: fourCC as 'DST1' }] }), /fourCC/)
    }
    denied(good({ textures: [null as unknown as { width: number; height: number; fourCC: 'DST1' }] }), /textures\[0\]/)
  })

  it('denies a swatch count that is out of range or unbalanced', () => {
    denied(plus(entry(RESOURCE_TYPES.OBJD, 'objd:1')), /swatch/)
    denied(plus(entry(RESOURCE_TYPES.COBJ, 'cobj:1')), /swatch/)
    const pairs = (count: number): AdmitResourceEntry[] =>
      Array.from({ length: count }, (_, i) => [entry(RESOURCE_TYPES.OBJD, `objd:${i + 1}`), entry(RESOURCE_TYPES.COBJ, `cobj:${i + 1}`)]).flat()
    expect(admitPackage(plus(...pairs(COMPILER_CAPS.maxSwatches - 1)))).toEqual({ allowed: true })
    denied(plus(...pairs(COMPILER_CAPS.maxSwatches)), /swatch/)
  })

  it('keeps checking a resource after one of its fields is bad', () => {
    const found = reasons(admitPackage(withResource(5, { instance: -1n, nameSeed: 'elsewhere', group: 0, stblLocale: 999 })))
    for (const pattern of [/instance/, /nameSeed/, /STBL group/, /stblLocale/]) {
      expect(found.some((r) => pattern.test(r))).toBe(true)
    }
    const both = reasons(admitPackage({ ...withResource(2, { group: -1 }), donorKeys: 'x' as unknown as [] }))
    for (const pattern of [/donorKeys/, /group/]) expect(both.some((r) => pattern.test(r))).toBe(true)
  })

  it('collects every reason instead of stopping at the first', () => {
    const found = reasons(
      admitPackage({
        ...withResource(2, { group: -1, byteLength: -1 }),
        packageBytes: 0,
        textures: [{ width: 4096, height: 4096, fourCC: 'DST1' }]
      })
    )
    for (const pattern of [/packageBytes/, /group/, /byteLength/, /width/, /height/]) {
      expect(found.some((r) => pattern.test(r))).toBe(true)
    }
  })
})

describe('admitPackage: a lamp light (LITE)', () => {
  /** RCOL wrapper (44 bytes) + LITE chunk header (16 bytes) + 128 bytes per light. */
  const liteBytes = (lights: number): number => 44 + 16 + 128 * lights
  const modl = (): AdmitResourceEntry => good().resources[2]!
  const lite = (over: Partial<AdmitResourceEntry> = {}): AdmitResourceEntry => ({
    ...modl(),
    type: RESOURCE_TYPES.LITE,
    group: 0,
    byteLength: liteBytes(1),
    ...over
  })
  const lamp = (over: Partial<AdmitPackageInput> = {}): AdmitPackageInput =>
    good({ resources: [...good().resources, lite()], emitsLight: true, light: { lightCount: 1, recordCount: 0 }, ...over })

  it('allows one LITE at the lamp’s own MODL instance, group 0, with 1..maxLights emitters', () => {
    expect(admitPackage(lamp())).toEqual({ allowed: true })
    for (const lightCount of [1, COMPILER_CAPS.maxLights]) {
      const resources = [...good().resources, lite({ byteLength: liteBytes(lightCount) })]
      expect(admitPackage(lamp({ resources, light: { lightCount, recordCount: 0 } }))).toEqual({ allowed: true })
    }
  })

  it('denies a LITE on anything that does not emit light', () => {
    const withLite = [...good().resources, lite()]
    denied(good({ resources: withLite }), /LITE/)
    denied(good({ resources: withLite, light: { lightCount: 1, recordCount: 0 } }), /LITE/)
    denied(good({ light: { lightCount: 1, recordCount: 0 } }), /light must be absent/)
    for (const emitsLight of [false, 'true', 1, null, {}]) {
      denied({ ...lamp(), emitsLight }, /LITE/)
    }
    denied({ ...lamp(), archetypeCategory: 'seating', meshes: [{ lod: 0, vertices: 24, triangles: 12 }] }, /light/)
  })

  it('denies a lamp with no LITE or with more than one', () => {
    denied(lamp({ resources: good().resources }), /LITE/)
    denied(lamp({ resources: good().resources, light: undefined }), /LITE/)
    const second = lite({ nameSeed: seed('lite:2'), instance: fnv64HighBit(seed('lite:2')) })
    denied(lamp({ resources: [...good().resources, lite(), second] }), /LITE/)
  })

  it('denies a LITE that is not at group 0 and the MODL instance', () => {
    for (const group of [1, 0x00000001, 0x80000000]) denied(lamp({ resources: [...good().resources, lite({ group })] }), /LITE/)
    const ownSeed = lite({ nameSeed: seed('lite'), instance: fnv64HighBit(seed('lite')) })
    denied(lamp({ resources: [...good().resources, ownSeed] }), /MODL instance/)
    const twoModls = [...good().resources, entry(RESOURCE_TYPES.MODL, 'modl:2', { group: 1 }), lite()]
    denied(lamp({ resources: twoModls }), /MODL/)
  })

  it('denies a LITE whose size is not exactly its emitter count', () => {
    for (const byteLength of [liteBytes(1) - 1, liteBytes(1) + 1, liteBytes(0), liteBytes(2), liteBytes(1) + 56]) {
      denied(lamp({ resources: [...good().resources, lite({ byteLength })] }), /LITE/)
    }
  })

  it('denies missing or out-of-range emitter counts', () => {
    denied(lamp({ light: undefined }), /light/)
    for (const light of [null, 'x', [], { lightCount: 1 }, { recordCount: 0 }]) {
      denied(lamp({ light: light as unknown as AdmitPackageInput['light'] }), /light/)
    }
    for (const lightCount of [0, -1, 1.5, NaN, COMPILER_CAPS.maxLights + 1, '1']) {
      const byteLength = typeof lightCount === 'number' && Number.isInteger(lightCount) && lightCount >= 0 ? liteBytes(lightCount) : liteBytes(1)
      denied(
        lamp({ resources: [...good().resources, lite({ byteLength })], light: { lightCount: lightCount as number, recordCount: 0 } }),
        /light/
      )
    }
    for (const recordCount of [1, -1, 0.5, NaN]) denied(lamp({ light: { lightCount: 1, recordCount } }), /record/)
  })

  it('denies a LITE that collides with a donor key or breaks the namespace rules', () => {
    denied(lamp({ donorKeys: [{ type: RESOURCE_TYPES.LITE, group: 0, instance: modl().instance }] }), /donor/)
    denied(lamp({ resources: [...good().resources, lite({ nameSeed: 'ea:lamp' })] }), /nameSeed/)
  })
})
