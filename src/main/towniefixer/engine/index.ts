// v0.10.0 townie fixer engine (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.1 to §5.2.4). Contract stub: PR-2
// owns src/main/towniefixer/engine/** and builds the raw reader, the splice writer and the independent check here.
// Pure functions over bytes: no file, no ctx, no gate, never throw.
import type { StagedReport, TownieEngine, TownieFileFacts } from '../engine-api.ts'

/**
 * The stub reads nothing. It answers one CAS part it could not read in full, so mayPatch skips every file as
 * 'unknown-layout'; it never patches, and its check passes nothing.
 */
const UNREAD: TownieFileFacts = {
  header: 'ok',
  indexEntries: 1,
  deletedEntries: 0,
  overlaps: false,
  casp: [{ version: 0, read: 'partial', compression: 0, storedBytes: 0, memBytes: 0, flagByte: null, inEaIndex: null }],
  eaIndex: 'unavailable'
}

const NOTHING_CHECKED: StagedReport = {
  headerSame: false,
  sameEntries: false,
  untouchedIdentical: false,
  indexSame: false,
  patchedOnlyTheBit: false,
  sizeAddsUp: false,
  patched: 0,
  expected: 0
}

export const townieEngine: TownieEngine = {
  facts: () => ({ ...UNREAD, casp: UNREAD.casp.map((part) => ({ ...part })) }),
  patch: () => ({ ok: false }),
  verify: () => ({ ...NOTHING_CHECKED })
}
