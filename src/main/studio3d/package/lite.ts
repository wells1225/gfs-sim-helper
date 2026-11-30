// The lamp light (LITE, 0x03B4C61D). The live game keys a lamp's LITE by its MODL instance at group 0 and never lists
// it in the MODL's external keys, so a custom lamp with its own MODL instance has to carry its own LITE
// (docs/research/v070-spikes.md §1.3 #6). Clean-room layout from structural measurement of the live game's LITE
// resources (§1.4 D): a one-chunk RCOL whose chunk is a 16-byte header and one 128-byte block per light. Ours never
// writes the 56-byte occluder records EA's non-lamp objects carry.
import { encodeRcolContainer } from './rcol.ts'
import { type BoundingBox3D, COMPILER_CAPS, type DonorLightConfig, type LiteLight, type TGIKey } from './types.ts'

/** The LITE chunk version of the live 1.128 game (ClientFullBuild0 still holds older version 6 copies). */
export const LITE_VERSION = 8
const HEADER_BYTES = 16
const LIGHT_BYTES = 128
/** The header's size word counts 4 bytes, then 128 per light and 14 per occluder record. */
const SIZE_WORD_BASE = 4

const u32Ok = (v: number): boolean => Number.isInteger(v) && v >= 0 && v <= 0xffffffff

function floats(what: string, values: readonly number[], length: number): readonly number[] {
  if (values.length !== length || !values.every((v) => Number.isFinite(Math.fround(v)))) {
    throw new Error(`LITE ${what} must be ${length} numbers that are finite as 32-bit floats`)
  }
  return values
}

/** Encodes a LITE chunk with 1..maxLights emitters and no occluder records. */
export function encodeLiteChunk(input: { version: number; lights: readonly LiteLight[] }): Uint8Array {
  const { version, lights } = input
  if (version !== LITE_VERSION) throw new Error(`LITE version ${version} is not ${LITE_VERSION}`)
  if (lights.length < 1 || lights.length > COMPILER_CAPS.maxLights) {
    throw new Error(`LITE must carry 1..${COMPILER_CAPS.maxLights} lights, not ${lights.length}`)
  }
  const out = new Uint8Array(HEADER_BYTES + LIGHT_BYTES * lights.length)
  const v = new DataView(out.buffer)
  out.set([0x4c, 0x49, 0x54, 0x45], 0) // 'LITE'
  v.setUint32(4, version, true)
  v.setUint32(8, SIZE_WORD_BASE + LIGHT_BYTES * lights.length, true)
  v.setUint8(12, lights.length)
  v.setUint8(13, 0) // occluder records
  v.setUint16(14, 0, true) // 14 per occluder record

  lights.forEach((light, i) => {
    const at = HEADER_BYTES + LIGHT_BYTES * i
    const f32 = (offset: number, values: readonly number[]): void => {
      values.forEach((value, k) => v.setFloat32(at + offset + 4 * k, value, true))
    }
    if (!u32Ok(light.type)) throw new Error(`LITE light ${i} type is not a uint32`)
    if (!u32Ok(light.mode)) throw new Error(`LITE light ${i} mode is not a uint32`)
    if (!u32Ok(light.flags)) throw new Error(`LITE light ${i} flags is not a uint32`)
    v.setUint32(at, light.type, true)
    f32(4, floats(`light ${i} position`, light.position, 3))
    f32(16, floats(`light ${i} color`, light.color, 3))
    f32(28, floats(`light ${i} intensity`, [light.intensity], 1))
    f32(32, floats(`light ${i} falloff`, light.falloff, 3))
    // 44: always 0.
    v.setUint32(at + 48, light.mode, true)
    f32(52, floats(`light ${i} tint`, light.tint, 4))
    f32(68, floats(`light ${i} shape`, light.shape, 10))
    v.setUint32(at + 108, light.flags, true)
    // 112..127: always 0.
  })
  return out
}

/** Encodes a whole LITE resource: one RCOL chunk keyed by the resource's own key, no external keys. */
export function encodeLiteResource(input: { key: TGIKey; rcolVersion: number; version: number; lights: readonly LiteLight[] }): Uint8Array {
  return encodeRcolContainer({
    version: input.rcolVersion,
    publicChunks: 1,
    unused: 0,
    chunks: [{ key: input.key, data: encodeLiteChunk(input) }],
    externalKeys: []
  })
}

/**
 * The donor's lights for a custom lamp: the same light, with its height scaled by the custom lamp's top over the
 * donor's, so the bulb stays inside a taller or shorter shade. Whether the game lights it there is checked in K1.
 */
export function lampLights(config: DonorLightConfig, modelBounds: BoundingBox3D): LiteLight[] {
  const top = modelBounds.max[1]
  const positive = (v: number): boolean => Number.isFinite(v) && v > 0
  if (!positive(top) || !positive(config.referenceTop)) throw new Error('LITE needs a lamp and a donor top above the floor')
  const scale = top / config.referenceTop
  return config.lights.map((light) => ({ ...light, position: [light.position[0], light.position[1] * scale, light.position[2]] }))
}
