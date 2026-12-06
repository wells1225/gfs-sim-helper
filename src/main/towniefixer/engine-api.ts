export interface TownieFlagRule { version: number; flagOffsetAfterName: number; clearMask: number }
export type TownieFlagTable = readonly TownieFlagRule[] // empty: nothing may be patched
export type EaCheck = { state: 'complete'; has(type: number, instance: bigint): boolean } | { state: 'unavailable' }
export interface TownieCaspFact {
  version: number; read: 'full' | 'partial'; compression: number
  storedBytes: number; memBytes: number; flagByte: number | null; inEaIndex: boolean | null
}
export interface TownieFileFacts {
  header: 'ok' | 'bad'; indexEntries: number; deletedEntries: number; overlaps: boolean
  casp: TownieCaspFact[]; eaIndex: 'complete' | 'unavailable'
}
export interface StagedReport {
  headerSame: boolean // equal except the index position fields
  sameEntries: boolean // same count, order, keys, compression, decompressed sizes and index flag bits
  untouchedIdentical: boolean // every entry that was not patched: same stored size and same stored bytes
  indexSame: boolean // index bytes equal except the offset and stored-size fields the splice had to move
  patchedOnlyTheBit: boolean // each patched part, decompressed: same length, decodes `full`, same key table, and
  //                            differs from the original in exactly the masked bits of exactly one byte
  sizeAddsUp: boolean // file size change equals the sum of the patched parts' stored-size changes
  patched: number; expected: number
}
export interface TownieEngine {
  facts(file: Uint8Array, ea: EaCheck, table: TownieFlagTable): TownieFileFacts
  patch(file: Uint8Array, table: TownieFlagTable): { ok: true; data: Uint8Array; items: number } | { ok: false }
  verify(original: Uint8Array, staged: Uint8Array, table: TownieFlagTable): StagedReport
}
