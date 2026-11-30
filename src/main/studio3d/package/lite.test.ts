// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { decodeLite } from './decode.ts'
import { encodeLiteChunk, encodeLiteResource, lampLights, LITE_VERSION } from './lite.ts'
import { COMPILER_CAPS, type DonorLightConfig, type LiteLight, RESOURCE_TYPES, type TGIKey } from './types.ts'

// Hand-built test light: every value is exact in f32, so a round trip compares with toEqual.
const LIGHT: LiteLight = {
  type: 5,
  position: [0.25, 0.5, -0.125],
  color: [1, 0.75, 0.5],
  intensity: 100,
  falloff: [0.125, 4, 0.25],
  mode: 0,
  tint: [1, 1, 1, 1],
  shape: [0, 1, 0, 40, 1, 55, 0.375, 0.375, 0.25, 0],
  flags: 0
}
const KEY: TGIKey = { type: RESOURCE_TYPES.LITE, group: 0, instance: 0x8123456789abcdefn }
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength)

describe('encodeLiteChunk', () => {
  it('lays out the header and one 128-byte emitter', () => {
    const chunk = encodeLiteChunk({ version: LITE_VERSION, lights: [LIGHT] })
    const v = view(chunk)
    expect(chunk.length).toBe(16 + 128)
    expect(String.fromCharCode(...chunk.subarray(0, 4))).toBe('LITE')
    expect(v.getUint32(4, true)).toBe(8)
    expect(v.getUint32(8, true)).toBe(4 + 128) // 4 + 128 per light + 14 per record
    expect(chunk[12]).toBe(1) // light count
    expect(chunk[13]).toBe(0) // record count
    expect(v.getUint16(14, true)).toBe(0) // 14 per record
    const at = 16
    expect(v.getUint32(at, true)).toBe(5)
    expect([4, 8, 12].map((o) => v.getFloat32(at + o, true))).toEqual([0.25, 0.5, -0.125])
    expect([16, 20, 24].map((o) => v.getFloat32(at + o, true))).toEqual([1, 0.75, 0.5])
    expect(v.getFloat32(at + 28, true)).toBe(100)
    expect([32, 36, 40].map((o) => v.getFloat32(at + o, true))).toEqual([0.125, 4, 0.25])
    expect(v.getUint32(at + 44, true)).toBe(0)
    expect(v.getUint32(at + 48, true)).toBe(0)
    expect([52, 56, 60, 64].map((o) => v.getFloat32(at + o, true))).toEqual([1, 1, 1, 1])
    expect(Array.from({ length: 10 }, (_, i) => v.getFloat32(at + 68 + 4 * i, true))).toEqual([...LIGHT.shape])
    expect(v.getUint32(at + 108, true)).toBe(0)
    expect([...chunk.subarray(at + 112, at + 128)]).toEqual(new Array(16).fill(0))
  })

  it('sizes the header from the light count', () => {
    const chunk = encodeLiteChunk({ version: LITE_VERSION, lights: [LIGHT, { ...LIGHT, type: 7, flags: 1 }] })
    expect(chunk.length).toBe(16 + 256)
    expect(view(chunk).getUint32(8, true)).toBe(4 + 256)
    expect(chunk[12]).toBe(2)
    expect(view(chunk).getUint32(16 + 128, true)).toBe(7)
    expect(view(chunk).getUint32(16 + 128 + 108, true)).toBe(1)
  })

  it('refuses a light list or field it cannot write faithfully', () => {
    const bad = (lights: readonly LiteLight[], version = LITE_VERSION): (() => Uint8Array) => () => encodeLiteChunk({ version, lights })
    expect(bad([])).toThrow(/light/)
    expect(bad(new Array<LiteLight>(COMPILER_CAPS.maxLights + 1).fill(LIGHT))).toThrow(/light/)
    expect(bad([LIGHT], 6)).toThrow(/version/)
    expect(bad([{ ...LIGHT, type: -1 }])).toThrow(/type/)
    expect(bad([{ ...LIGHT, flags: 1.5 }])).toThrow(/flags/)
    expect(bad([{ ...LIGHT, intensity: NaN }])).toThrow(/intensity/)
    expect(bad([{ ...LIGHT, position: [0, Infinity, 0] }])).toThrow(/position/)
    expect(bad([{ ...LIGHT, shape: [0, 1, 0] as unknown as LiteLight['shape'] }])).toThrow(/shape/)
    expect(bad([{ ...LIGHT, intensity: 1e40 }])).toThrow(/intensity/) // overflows f32 to Infinity
  })
})

describe('encodeLiteResource + decodeLite', () => {
  it('wraps the chunk in a one-chunk RCOL keyed by the resource’s own key', () => {
    const bytes = encodeLiteResource({ key: KEY, rcolVersion: 3, version: LITE_VERSION, lights: [LIGHT] })
    const v = view(bytes)
    expect(bytes.length).toBe(44 + 16 + 128)
    expect([0, 4, 8, 12, 16].map((o) => v.getUint32(o, true))).toEqual([3, 1, 0, 0, 1])
    // Chunk key, ITG order: instance low, instance high, type, group.
    expect(v.getUint32(20, true)).toBe(0x89abcdef)
    expect(v.getUint32(24, true)).toBe(0x81234567)
    expect(v.getUint32(28, true)).toBe(RESOURCE_TYPES.LITE)
    expect(v.getUint32(32, true)).toBe(0)
    expect(v.getUint32(36, true)).toBe(0x2c)
    expect(v.getUint32(40, true)).toBe(144)
  })

  it('round-trips every field through the independent decoder', () => {
    const lights: LiteLight[] = [LIGHT, { ...LIGHT, type: 7, position: [0, 1.5, 0], flags: 1 }]
    const decoded = decodeLite(encodeLiteResource({ key: KEY, rcolVersion: 3, version: LITE_VERSION, lights }), KEY)
    expect(decoded.version).toBe(8)
    expect(decoded.recordCount).toBe(0)
    expect(decoded.lights).toEqual(lights)
  })

  it('rejects a LITE whose wrapper, header or size does not match the layout', () => {
    const good = (): Uint8Array => encodeLiteResource({ key: KEY, rcolVersion: 3, version: LITE_VERSION, lights: [LIGHT] })
    const patched = (offset: number, set: (v: DataView) => void): Uint8Array => {
      const b = good()
      set(new DataView(b.buffer, b.byteOffset + offset))
      return b
    }
    expect(() => decodeLite(good(), { ...KEY, instance: 0x8000000000000001n })).toThrow(/key/)
    expect(() => decodeLite(good(), { ...KEY, group: 1 })).toThrow(/key/)
    expect(() => decodeLite(patched(44, (v) => v.setUint8(0, 0x58)), KEY)).toThrow(/LITE/)
    expect(() => decodeLite(patched(48, (v) => v.setUint32(0, 6, true)), KEY)).toThrow(/version/)
    expect(() => decodeLite(patched(52, (v) => v.setUint32(0, 0x85, true)), KEY)).toThrow(/size/)
    expect(() => decodeLite(patched(56, (v) => v.setUint8(0, 2)), KEY)).toThrow(/light/)
    expect(() => decodeLite(patched(58, (v) => v.setUint16(0, 14, true)), KEY)).toThrow(/record/)
    expect(() => decodeLite(patched(16, (v) => v.setUint32(0, 2, true)), KEY)).toThrow(/chunk/)
    expect(() => decodeLite(good(), { ...KEY, type: RESOURCE_TYPES.MODL })).toThrow(/key/)
    expect(() => decodeLite(patched(0, (v) => v.setUint32(0, 99, true)), KEY)).toThrow(/RCOL version/)
    expect(() => decodeLite(patched(44 + 16 + 44, (v) => v.setUint32(0, 1, true)), KEY)).toThrow(/reserved/)
    expect(() => decodeLite(patched(44 + 16 + 120, (v) => v.setUint8(0, 1)), KEY)).toThrow(/reserved/)
    expect(() => decodeLite(patched(44 + 16 + 28, (v) => v.setUint32(0, 0x7fc00000, true)), KEY)).toThrow(/finite/)
    const trailing = new Uint8Array(good().length + 4)
    trailing.set(good())
    expect(() => decodeLite(trailing, KEY)).toThrow()
    expect(() => decodeLite(good().subarray(0, 100), KEY)).toThrow()
  })
})

describe('lampLights', () => {
  const config: DonorLightConfig = { version: LITE_VERSION, referenceTop: 0.5, lights: [LIGHT] }

  it('keeps the donor light and scales its height to the custom lamp’s top', () => {
    const [scaled] = lampLights(config, { min: [-0.2, 0, -0.2], max: [0.2, 1, 0.2] })
    expect(scaled).toEqual({ ...LIGHT, position: [0.25, 1, -0.125] })
    expect(lampLights(config, { min: [0, 0, 0], max: [0, 0.5, 0] })).toEqual([LIGHT])
  })

  it('refuses a lamp or reference with no height', () => {
    expect(() => lampLights(config, { min: [0, 0, 0], max: [0, 0, 0] })).toThrow(/top/)
    expect(() => lampLights({ ...config, referenceTop: 0 }, { min: [0, 0, 0], max: [0, 1, 0] })).toThrow(/top/)
    expect(() => lampLights({ ...config, referenceTop: Infinity }, { min: [0, 0, 0], max: [0, 1, 0] })).toThrow(/top/)
    expect(() => lampLights(config, { min: [0, 0, 0], max: [0, Infinity, 0] })).toThrow(/top/)
  })
})
