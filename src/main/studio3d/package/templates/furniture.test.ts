// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compileObjectPackage } from '../compile.ts'
import { compileSwatchPackage } from '../swatch.ts'
import { decodePackage, sameKey } from '../decode.ts'
import { buildGoldenCubeTexture } from '../k1-cube.ts'
import { COMPILER_CAPS, type MeshLodInput, RESOURCE_TYPES } from '../types.ts'
import { DONOR_GAME_VERSION, NOT_FROM_DONOR, FURNITURE_ARCHETYPES, type FurnitureArchetype } from './donors-1128.ts'
import { checkFurnitureFit, FURNITURE_TEMPLATES, furnitureCompileInput, isFurnitureArchetype } from './furniture.ts'

type V3 = [number, number, number]
type Part = Omit<MeshLodInput, 'lod'>

function makeBox(min: V3, max: V3): Part {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const faces: { normal: V3; corners: [V3, V3, V3, V3] }[] = [
    { normal: [0, 0, 1], corners: [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]] },
    { normal: [0, 0, -1], corners: [[x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0]] },
    { normal: [1, 0, 0], corners: [[x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0]] },
    { normal: [-1, 0, 0], corners: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]] },
    { normal: [0, 1, 0], corners: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] },
    { normal: [0, -1, 0], corners: [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]] }
  ]
  const uv: [number, number][] = [[0, 0], [0, 1], [1, 1], [1, 0]]
  const positions = new Float32Array(72)
  const normals = new Float32Array(72)
  const uvs = new Float32Array(48)
  const indices = new Uint16Array(36)
  faces.forEach((face, f) => {
    face.corners.forEach((corner, c) => {
      positions.set(corner, (f * 4 + c) * 3)
      normals.set(face.normal, (f * 4 + c) * 3)
      uvs.set(uv[c]!, (f * 4 + c) * 2)
    })
    const b = f * 4
    indices.set([b, b + 1, b + 2, b, b + 2, b + 3], f * 6)
  })
  return { positions, normals, uvs, indices }
}

function merge(parts: readonly Part[], lod: 0 | 1 | 2 = 0): MeshLodInput {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (const part of parts) {
    const base = positions.length / 3
    positions.push(...part.positions)
    normals.push(...part.normals)
    uvs.push(...part.uvs)
    indices.push(...Array.from(part.indices, (i) => i + base))
  }
  return {
    lod,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices)
  }
}

const legs = (inner: number, outer: number, height: number): Part[] =>
  [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz) =>
      makeBox(
        [Math.min(sx * inner, sx * outer), 0, Math.min(sz * inner, sz * outer)],
        [Math.max(sx * inner, sx * outer), height, Math.max(sz * inner, sz * outer)]
      )
    )
  )

function sideTable(top = 0.741): Part[] {
  return [makeBox([-0.3, top - 0.04, -0.3], [0.3, top, 0.3]), ...legs(0.25, 0.29, top - 0.04)]
}

function lamp(height = 0.675): Part[] {
  return [
    makeBox([-0.1, 0, -0.1], [0.1, 0.03, 0.1]),
    makeBox([-0.015, 0.03, -0.015], [0.015, 0.45, 0.015]),
    makeBox([-0.18, 0.45, -0.18], [0.18, height, 0.18])
  ]
}

function diningChair(seat = 0.481): Part[] {
  return [
    makeBox([-0.22, seat - 0.05, -0.22], [0.22, seat, 0.22]),
    makeBox([-0.22, seat, -0.22], [0.22, 1.0, -0.16]),
    ...legs(0.16, 0.21, seat - 0.05)
  ]
}

function armchair(seat = 0.425): Part[] {
  return [
    makeBox([-0.3, 0, -0.35], [0.3, seat, 0.3]),
    makeBox([-0.42, 0, -0.4], [-0.3, 0.62, 0.3]),
    makeBox([0.3, 0, -0.4], [0.42, 0.62, 0.3]),
    makeBox([-0.42, seat, -0.45], [0.42, 1.0, -0.35])
  ]
}

const SAMPLES: Record<FurnitureArchetype, () => Part[]> = {
  'side-table': () => sideTable(),
  lamp: () => lamp(),
  'dining-chair': () => diningChair(),
  armchair: () => armchair()
}

const allLods = (parts: Part[]): MeshLodInput[] => [merge(parts, 0), merge(parts, 1), merge(parts, 2)]

const SWATCH = { name: 'original', colorArgb: 0xff806040, diffuse: buildGoldenCubeTexture(64), diffuseFormat: 'DST1' as const }

describe('furniture templates: the measured 1.128.90.1030 ClientDeltaBuild0 donors', () => {
  it('carries each donor exactly as measured', () => {
    const expected = {
      'side-table': ['tableEndQA1x1_01_country01', 0xd4fan, 'decor', 'object_TableEnd', 0x25f6an, 0x7e047f5bb883f702n, 0x5957371ca8d0a4c9n, 0x0, 0x0n, 0],
      lamp: ['lightTableQA_01_set1', 0x047bn, 'decor', 'object_light_table', 0x3a59n, 0xf621777c038aec96n, 0x1d08ce7254c5830bn, 0x1000, 0xe0e05e611f225c2bn, 2],
      'dining-chair': ['sitDiningQA_01_country01', 0xceb2n, 'seating', 'object_sitDiningQA_01', 0x8f54n, 0x1194cab67150d15fn, 0x4b7fcc5ca56e2e54n, 0x1000, 0x3ddfe3ee4cf7c09en, 0],
      armchair: ['sitLivingQA_01_country01', 0xf135n, 'seating', 'object_sitLivingQA_01', 0x9e59n, 0xcd86a76f03b9831fn, 0xb9a71a025553bc14n, 0x1000, 0xa7f713203b98169en, 0]
    } as const
    for (const archetype of FURNITURE_ARCHETYPES) {
      const [name, objd, category, tuningName, tuningId, rigSlot, footprint, placementLow, slotTypeSet, slotDecoSize] = expected[archetype]
      const { measured, donor } = FURNITURE_TEMPLATES[archetype]
      expect(measured.name).toBe(name)
      expect(measured.objdInstance).toBe(objd)
      expect(donor.id).toBe(`${name}@1.128.90.1030`)
      expect(donor.gameVersion).toBe(DONOR_GAME_VERSION)
      expect(donor.archetypeCategory).toBe(category)
      expect(donor.tuningName).toBe(tuningName)
      expect(donor.tuningId).toBe(tuningId)
      expect(donor.rigKey).toEqual({ type: 0x8eaf13de, group: 0, instance: rigSlot })
      expect(donor.slotKey).toEqual({ type: 0xd3044521, group: 0, instance: rigSlot })
      expect(donor.footprintKey).toEqual({ type: 0xd382bf57, group: 0, instance: footprint })
      expect(donor.cobj.placementFlagsLow).toBe(placementLow)
      expect(donor.cobj.slotTypeSet).toBe(slotTypeSet)
      expect(donor.cobj.slotDecoSize).toBe(slotDecoSize)
    }
  })

  it('uses the real heights: side table top 0.741, dining seat 0.481, armchair seat 0.425, lamp 0.675', () => {
    expect(FURNITURE_TEMPLATES['side-table'].fit.contactPlane?.targetHeight).toBe(0.741)
    expect(FURNITURE_TEMPLATES['side-table'].fit.slots).toEqual([{ id: 'top-center', position: [0, 0.741, 0], tolerance: 0.015 }])
    expect(FURNITURE_TEMPLATES['dining-chair'].fit.contactPlane?.targetHeight).toBe(0.481)
    expect(FURNITURE_TEMPLATES.armchair.fit.contactPlane?.targetHeight).toBe(0.425)
    expect(FURNITURE_TEMPLATES.lamp.measured.modlBounds.max[1]).toBe(0.675)
    expect(FURNITURE_TEMPLATES.lamp.fit.contactPlane).toBeNull()
    for (const archetype of FURNITURE_ARCHETYPES) {
      const t = FURNITURE_TEMPLATES[archetype]
      expect(t.fit.contactPlane?.targetHeight ?? null).toBe(t.measured.contactHeight)
      if (t.fit.contactPlane !== null) {
        // The seat or top lands within 1 cm, after at most a 10% vertical correction.
        expect(t.fit.contactPlane.tolerance).toBe(0.01)
        expect(t.fit.contactPlane.maxCorrectionRatio).toBe(0.1)
      }
    }
  })

  it('keeps the envelope, keep-out boxes and slots inside one space that holds the donor', () => {
    for (const archetype of FURNITURE_ARCHETYPES) {
      const { fit, donor, measured } = FURNITURE_TEMPLATES[archetype]
      expect(donor.envelope).toBe(fit.envelope)
      for (let axis = 0; axis < 3; axis += 1) {
        // x and z sit inside the donor's own bounds (the live dining chair is a little wider than its fit envelope);
        // y may add headroom over the donor's height, never less.
        if (axis !== 1) {
          expect(fit.envelope.min[axis]).toBeGreaterThanOrEqual(measured.modlBounds.min[axis]!)
          expect(fit.envelope.max[axis]).toBeLessThanOrEqual(measured.modlBounds.max[axis]!)
        }
        expect(fit.envelope.min[1]).toBe(0)
        expect(fit.envelope.max[1]).toBeGreaterThanOrEqual(measured.modlBounds.max[1])
        expect(fit.envelope.max[1] - measured.modlBounds.max[1]).toBeLessThanOrEqual(0.05)
        for (const box of fit.keepOutBoxes) {
          expect(box.min[axis]).toBeGreaterThanOrEqual(fit.envelope.min[axis]!)
          expect(box.max[axis]).toBeLessThanOrEqual(fit.envelope.max[axis]!)
        }
        for (const slot of fit.slots) {
          expect(slot.position[axis]).toBeGreaterThanOrEqual(fit.envelope.min[axis]!)
          expect(slot.position[axis]).toBeLessThanOrEqual(fit.envelope.max[axis]!)
        }
      }
      if (fit.contactPlane !== null) {
        const { targetHeight, tolerance, bandMin, bandMax } = fit.contactPlane
        expect(targetHeight + tolerance).toBeLessThanOrEqual(fit.envelope.max[1])
        expect(bandMin).toBeLessThan(targetHeight * 0.9)
        expect(bandMax).toBeGreaterThan(targetHeight * 1.1)
        for (const box of fit.keepOutBoxes.filter((b) => b.id === 'sitting-volume')) {
          expect(box.min[1]).toBeGreaterThan(targetHeight + tolerance)
        }
      }
    }
    expect(FURNITURE_TEMPLATES['side-table'].fit.keepOutBoxes.map((b) => b.id)).toEqual(['knee-room'])
    expect(FURNITURE_TEMPLATES['dining-chair'].fit.keepOutBoxes.map((b) => b.id)).toEqual(['sitting-volume'])
    expect(FURNITURE_TEMPLATES.armchair.fit.keepOutBoxes.map((b) => b.id)).toEqual(['sitting-volume'])
  })

  it('ships measured donors, approved for v0.6.0, and says which fields were not measured', () => {
    for (const archetype of FURNITURE_ARCHETYPES) expect(FURNITURE_TEMPLATES[archetype].donor.isPlaceholder).toBe(false)
    expect(NOT_FROM_DONOR.length).toBeGreaterThan(0)
    expect(isFurnitureArchetype('armchair')).toBe(true)
    expect(isFurnitureArchetype('rug')).toBe(false)
    expect(isFurnitureArchetype('toString')).toBe(false)
  })
})

describe('furniture templates compile into packages the decoder and admit accept', () => {
  it.each(FURNITURE_ARCHETYPES)('%s: refuses a placeholder donor unless allowed, and its shipped donor round-trips with zero errors', (archetype) => {
    const input = furnitureCompileInput({
      projectId: `s3-20261129-120000-${archetype.slice(0, 4)}`,
      title: `My ${archetype}`,
      archetype,
      lods: allLods(SAMPLES[archetype]()),
      swatches: [SWATCH]
    })

    const placeholder = { ...input, donor: { ...input.donor, isPlaceholder: true } }
    const refused = compileObjectPackage(placeholder)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reasons.join(' ')).toMatch(/placeholder/i)
    expect(compileObjectPackage({ ...placeholder, allowPlaceholderDonor: true }).ok).toBe(true)

    const compiled = compileObjectPackage(input)
    if (!compiled.ok) throw new Error(`${archetype} did not compile: ${compiled.reasons.join('; ')}`)

    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    expect(decoded.resources.length).toBe(archetype === 'lamp' ? 9 : 8)

    const donor = FURNITURE_TEMPLATES[archetype].donor
    const objd = decoded.resources.find((r) => r.decoded.kind === 'OBJD')!.decoded
    if (objd.kind !== 'OBJD') throw new Error('expected OBJD')
    expect(objd.value.byName.Tuning).toEqual({ kind: 'string', text: donor.tuningName })
    expect(objd.value.byName.TuningID).toMatchObject({ kind: 'u64', value: donor.tuningId })
    expect(objd.value.byName.SimoleonPrice).toEqual({ kind: 'number', value: FURNITURE_TEMPLATES[archetype].price })
    for (const [prop, key] of [['Rig', donor.rigKey], ['Slot', donor.slotKey], ['Footprint', donor.footprintKey]] as const) {
      const value = objd.value.byName[prop]
      expect(value?.kind).toBe('keys')
      if (value?.kind === 'keys') expect(sameKey(value.keys[0]!, key)).toBe(true)
    }

    const cobj = decoded.resources.find((r) => r.decoded.kind === 'COBJ')!.decoded
    if (cobj.kind !== 'COBJ') throw new Error('expected COBJ')
    expect(cobj.value.trailingBytes).toBe(0)
    expect(cobj.value.placementFlagsLow).toBe(donor.cobj.placementFlagsLow)
    expect(cobj.value.slotTypeSet).toBe(donor.cobj.slotTypeSet)
    expect(cobj.value.slotDecoSize).toBe(donor.cobj.slotDecoSize)

    // Only our own resource types go in; the donor's rig, slots and footprint are referenced, never embedded.
    for (const r of decoded.resources) {
      expect([RESOURCE_TYPES.RIG, RESOURCE_TYPES.RSLT, RESOURCE_TYPES.FTPT]).not.toContain(r.entry.type)
    }
    // The lamp alone carries its own light, at its own MODL instance and group 0.
    const lites = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.LITE)
    const modl = decoded.resources.find((r) => r.entry.type === RESOURCE_TYPES.MODL)!
    expect(lites.map((r) => [r.entry.group, r.entry.instance])).toEqual(archetype === 'lamp' ? [[0, modl.entry.instance]] : [])
  })

  it('lets seating use the higher 10k LOD0 cap and keeps decor at 6k', () => {
    expect(FURNITURE_TEMPLATES['dining-chair'].donor.archetypeCategory).toBe('seating')
    expect(FURNITURE_TEMPLATES.armchair.donor.archetypeCategory).toBe('seating')
    expect(FURNITURE_TEMPLATES['side-table'].donor.archetypeCategory).toBe('decor')
    expect(FURNITURE_TEMPLATES.lamp.donor.archetypeCategory).toBe('decor')
    expect(COMPILER_CAPS.maxLod0TrianglesSeating).toBeGreaterThan(COMPILER_CAPS.maxLod0TrianglesDecor)
  })
})

describe('checkFurnitureFit: seat and top planes, keep-out boxes and slots', () => {
  it.each(FURNITURE_ARCHETYPES)('%s: accepts a well-made sample', (archetype) => {
    expect(checkFurnitureFit(archetype, allLods(SAMPLES[archetype]()))).toEqual({ ok: true })
  })

  it('refuses a dining chair whose seat is more than 1 cm off, in her words', () => {
    expect(checkFurnitureFit('dining-chair', allLods(diningChair(0.489)))).toEqual({ ok: true })
    const off = checkFurnitureFit('dining-chair', allLods(diningChair(0.505)))
    expect(off).toMatchObject({
      ok: false,
      reason: 'contact-height-mismatch',
      message: "This doesn't fit as a dining chair, try Armchair or Decor."
    })
    // The old 0.45 m seat is now 3 cm short of the real chair.
    expect(checkFurnitureFit('dining-chair', allLods(diningChair(0.45)))).toMatchObject({ ok: false, reason: 'contact-height-mismatch' })
  })

  it('refuses an armchair with its seat at dining height', () => {
    expect(checkFurnitureFit('armchair', allLods(armchair(0.481)))).toMatchObject({
      ok: false,
      reason: 'contact-height-mismatch',
      message: "This doesn't fit as an armchair, try Dining Chair or Decor."
    })
  })

  it('refuses anything in the sitting area above the seat', () => {
    const blocked = [...diningChair(), makeBox([-0.05, 0.481, 0], [0.05, 0.85, 0.1])]
    expect(checkFurnitureFit('dining-chair', allLods(blocked))).toMatchObject({ ok: false, reason: 'keep-out-intrusion' })

    const cushionPile = [...armchair(), makeBox([-0.15, 0.425, -0.05], [0.15, 0.6, 0.2])]
    expect(checkFurnitureFit('armchair', allLods(cushionPile))).toMatchObject({ ok: false, reason: 'keep-out-intrusion' })
  })

  it('refuses a side table with no knee room, a hollow top or a sunken top', () => {
    const cabinet = [...sideTable(), makeBox([-0.28, 0, 0.2], [0.28, 0.7, 0.28])]
    expect(checkFurnitureFit('side-table', allLods(cabinet))).toMatchObject({
      ok: false,
      reason: 'keep-out-intrusion',
      message: "This doesn't fit as a side table. Try Tabletop Decor or Floor Plant instead."
    })

    const ring = [
      makeBox([-0.3, 0.701, -0.3], [-0.1, 0.741, 0.3]),
      makeBox([0.1, 0.701, -0.3], [0.3, 0.741, 0.3]),
      ...legs(0.25, 0.29, 0.701)
    ]
    expect(checkFurnitureFit('side-table', allLods(ring))).toMatchObject({ ok: false, reason: 'slot-unsupported' })

    expect(checkFurnitureFit('side-table', allLods(sideTable(0.65)))).toMatchObject({ ok: false, reason: 'contact-height-mismatch' })
  })

  it('refuses a lamp taller or wider than the donor lamp space', () => {
    expect(checkFurnitureFit('lamp', allLods(lamp(0.8)))).toMatchObject({
      ok: false,
      reason: 'exceeds-envelope',
      message: "This doesn't fit as a lamp. Try Tabletop Decor or Floor Plant instead."
    })
    const wide = [...lamp(), makeBox([-0.25, 0.45, -0.18], [0.25, 0.6, 0.18])]
    expect(checkFurnitureFit('lamp', allLods(wide))).toMatchObject({ ok: false, reason: 'exceeds-envelope' })
  })

  it('checks every LOD, not only LOD0: a sunken LOD2 is refused', () => {
    const lods = allLods(diningChair())
    const sunk = merge(diningChair(), 2)
    for (let i = 1; i < sunk.positions.length; i += 3) if (sunk.positions[i]! <= 0) sunk.positions[i] = -0.027
    lods[2] = sunk
    expect(checkFurnitureFit('dining-chair', lods)).toMatchObject({ ok: false, reason: 'exceeds-envelope' })

    expect(checkFurnitureFit('dining-chair', [merge(diningChair(), 1)])).toMatchObject({ ok: false, reason: 'empty-mesh' })

    // A lower LOD that lost the top 10 cm of its backrest is still inside the envelope but far from LOD0.
    const shortBack = diningChair().map((part, i) => (i === 1 ? makeBox([-0.22, 0.481, -0.22], [0.22, 0.9, -0.16]) : part))
    const drifted = [merge(diningChair(), 0), merge(shortBack, 1), merge(diningChair(), 2)]
    expect(checkFurnitureFit('dining-chair', drifted)).toMatchObject({ ok: false, reason: 'invalid-mesh' })
  })
})

describe('the shipped lamp with several colors (v0.6.0)', () => {
  it('compiles with its measured donor and no opt-ins: one shared LITE at group 0 and the MODL instance, admitted', () => {
    const lods = allLods(SAMPLES.lamp())
    const one = furnitureCompileInput({ projectId: 's3-20261129-120000-lamp', title: 'My lamp', archetype: 'lamp', lods, swatches: [SWATCH] })
    expect(one.donor.isPlaceholder).toBe(false)
    expect(one.donor.light).toBeDefined()
    const three = { ...one, swatches: [SWATCH, { ...SWATCH, name: 'teal', colorArgb: 0xff2a9d8f }, { ...SWATCH, name: 'gold', colorArgb: 0xffe9c46a }] }

    const single = compileObjectPackage(one)
    if (!single.ok) throw new Error(single.reasons.join('; '))
    const compiled = compileSwatchPackage(three)
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    expect(compiled.stats.swatches).toBe(3)

    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const modls = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.MODL)
    const lites = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.LITE)
    expect(modls).toHaveLength(1)
    expect(lites).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    expect(lites[0]!.entry.instance).toBe(modls[0]!.entry.instance)
    // Two more colors add one diffuse DST, one OBJD and one COBJ each; geometry, light and names stay shared.
    expect(compiled.stats.resourceCount).toBe(single.stats.resourceCount + 2 * 3)
  })
})
