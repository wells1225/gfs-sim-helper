import type { DonorCobjConfig, TGIKey } from './types.ts'

export interface CobjInput {
  config: DonorCobjConfig
  nameHash: number
  descriptionHash: number
  price: number
  thumbnailHash?: bigint
  catalogGroup: bigint
  colors: readonly number[]
  swatchColorsSortPriority: number
  variantThumbImageHash?: bigint
}

class BinaryWriter {
  private buf: Uint8Array
  private view: DataView
  private offset = 0

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity)
    this.view = new DataView(this.buf.buffer)
  }

  private ensure(extra: number): void {
    const needed = this.offset + extra
    if (needed <= this.buf.length) return
    let nextLen = this.buf.length * 2
    while (nextLen < needed) nextLen *= 2
    const next = new Uint8Array(nextLen)
    next.set(this.buf.subarray(0, this.offset))
    this.buf = next
    this.view = new DataView(this.buf.buffer)
  }

  u8(v: number): void {
    this.ensure(1)
    this.buf[this.offset] = v & 0xff
    this.offset += 1
  }

  i16(v: number): void {
    this.ensure(2)
    this.view.setInt16(this.offset, v, true)
    this.offset += 2
  }

  u16(v: number): void {
    this.ensure(2)
    this.view.setUint16(this.offset, v & 0xffff, true)
    this.offset += 2
  }

  i32(v: number): void {
    this.ensure(4)
    this.view.setInt32(this.offset, v, true)
    this.offset += 4
  }

  u32(v: number): void {
    this.ensure(4)
    this.view.setUint32(this.offset, v >>> 0, true)
    this.offset += 4
  }

  u64(v: bigint): void {
    this.ensure(8)
    this.view.setBigUint64(this.offset, v, true)
    this.offset += 8
  }

  /** Writes a 16-byte key in ITG order (instance u64, type u32, group u32). */
  tgiItg(key: TGIKey): void {
    this.u64(key.instance)
    this.u32(key.type)
    this.u32(key.group)
  }

  bytes(data: readonly number[]): void {
    this.ensure(data.length)
    for (let i = 0; i < data.length; i += 1) {
      this.buf[this.offset + i] = data[i]! & 0xff
    }
    this.offset += data.length
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.offset)
  }
}

/** Encodes a Sims 4 COBJ (Catalog Object, 0x319E4F1D) resource per studio3d-formats.md §4. */
export function encodeCobj(input: CobjInput): Uint8Array {
  const cfg = input.config
  if (cfg.productStyles.length > 0xff) {
    throw new Error(`COBJ productStyles count ${cfg.productStyles.length} exceeds u8 limit`)
  }
  if (input.colors.length > 0xff) {
    throw new Error(`COBJ colors count ${input.colors.length} exceeds u8 limit`)
  }

  const w = new BinaryWriter(256)

  // §4.1 Top level: 1. version
  w.u32(cfg.version)

  // §4.2 CatalogCommon block
  w.u32(cfg.commonBlockVersion)
  w.u32(input.nameHash)
  w.u32(input.descriptionHash)
  w.u32(input.price)
  w.u64(input.thumbnailHash ?? 0n)
  w.u32(cfg.devCategoryFlags)

  // 7. productStyles: u8 count + n keys (ITG)
  w.u8(cfg.productStyles.length)
  for (const style of cfg.productStyles) {
    w.tgiItg(style)
  }

  // 8a / 8b: packId block gated on commonBlockVersion >= 10
  if (cfg.commonBlockVersion >= 10) {
    w.i16(cfg.packId)
    w.u8(cfg.packFlags)
    w.bytes([0, 0, 0, 0, 0, 0, 0, 0, 0])
  } else {
    w.u8(0) // unused2 = 0 (no unused3)
  }

  // 9a / 9b: tags gated on commonBlockVersion >= 11
  if (cfg.commonBlockVersion >= 11) {
    w.i32(cfg.tags.length)
    for (const tag of cfg.tags) w.u32(tag)
  } else {
    w.u32(cfg.tags.length)
    for (const tag of cfg.tags) {
      if (!Number.isInteger(tag) || tag < 0 || tag > 0xffff) {
        throw new Error(`COBJ tag ${tag} does not fit in u16 for commonBlockVersion ${cfg.commonBlockVersion}`)
      }
      w.u16(tag)
    }
  }

  // 10. sellingPoints: i32 count + n * (u16 commodity, i32 amount)
  w.i32(cfg.sellingPoints.length)
  for (const sp of cfg.sellingPoints) {
    w.u16(sp.commodity)
    w.i32(sp.amount)
  }

  // 11-14. unlockByHash, unlockedByHash, swatchColorsSortPriority, variantThumbImageHash
  w.u32(0)
  w.u32(0)
  w.u16(input.swatchColorsSortPriority)
  w.u64(input.variantThumbImageHash ?? cfg.variantThumbImageHash)

  // §4.1 Top level continued: 3-9 aural materials & properties
  w.u32(cfg.auralMaterialsVersion)
  w.u32(cfg.auralMaterials[0])
  w.u32(cfg.auralMaterials[1])
  w.u32(cfg.auralMaterials[2])

  w.u32(cfg.auralPropertiesVersion)
  w.u32(cfg.auralQuality)
  if (cfg.auralPropertiesVersion > 1) {
    w.u32(cfg.auralAmbientObject)
  }
  if (cfg.auralPropertiesVersion === 3) {
    w.u64(cfg.ambienceFileInstanceId)
    w.u8(cfg.isOverrideAmbience)
  }
  if (cfg.auralPropertiesVersion === 4) {
    w.u8(cfg.auralUnknown01)
  }
  // Aural properties 5 (live ClientDeltaBuild0, docs/research/v070-spikes.md §1.3 item 2): 2 more bytes, 0 on all 9
  // measured donors. Their meaning is not known, so they are written as the donors have them.
  if (cfg.auralPropertiesVersion === 5) {
    w.u16(0)
  }

  // 10. unused0..2
  w.u32(cfg.unused[0])
  w.u32(cfg.unused[1])
  w.u32(cfg.unused[2])

  // 11-15. placement, slots, catalogGroup, stateUsage
  w.u32(cfg.placementFlagsHigh)
  w.u32(cfg.placementFlagsLow)
  w.u64(cfg.slotTypeSet)
  w.u8(cfg.slotDecoSize)
  w.u64(input.catalogGroup)
  w.u8(cfg.stateUsage)

  // 16. colors: u8 count + count * u32 ARGB
  w.u8(input.colors.length)
  for (const color of input.colors) {
    w.u32(color)
  }

  // 17-19. fenceHeight, isStackable, canItemDepreciate
  w.u32(cfg.fenceHeight)
  w.u8(cfg.isStackable)
  w.u8(cfg.canItemDepreciate)

  // 20. fallbackObjectKey if version >= 0x19
  if (cfg.version >= 0x19) {
    w.tgiItg(cfg.fallbackObjectKey)
  }

  // 21. version >= 0x1A (live ClientDeltaBuild0): 16 more bytes, all 0 on all 9 measured donors.
  if (cfg.version >= 0x1a) {
    w.bytes(new Array<number>(16).fill(0))
  }

  return w.finish()
}
