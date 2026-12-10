// Generic, schema-free protobuf wire walker for Sims 4 Library (Tray/) files (docs/plan/v0.8.0-cc-inspector.md §4.5).
// Never throws. Collects all 64-bit candidate IDs (> 0xFFFFFFFF) and clean UTF-8 top-level strings.
import { CC_CAPS } from '../../../shared/ccinspector.ts'
import { sanitizeCcName } from '../package/stbl.ts'

const MAX_32 = 0xffffffffn
const MIN_EA_ID = 0x100n
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })

// Exact measured Sims 4 1.130 .householdbinary protobuf field paths carrying Sim CASP part IDs:
// - 1.6.21.1.5.1: packed fixed64 outfit CASP part IDs (50/50 matched EA CASP on live 1.130)
// - 1.6.28.5.1.1: varint genetic/base CASP part IDs (8/8 matched EA CASP on live 1.130)
const HH_OUTFIT_CASP_PATH = [1, 6, 21, 1, 5, 1] as const
const HH_BASE_CASP_PATH = [1, 6, 28, 5, 1, 1] as const

function pathEquals(stack: readonly number[], expected: readonly number[]): boolean {
  if (stack.length !== expected.length) return false
  for (let i = 0; i < expected.length; i += 1) {
    if (stack[i] !== expected[i]) return false
  }
  return true
}

export interface WireWalkResult {
  status: 'ok' | 'partial'
  /** All varint and fixed64 values strictly greater than 0xFFFFFFFF collected up to maxValues. */
  candidates: Set<bigint>
  /** Measured 1.130 household outfit/base CASP part IDs (0x100..0xFFFFFFFF) from exact schema paths only. */
  eaCandidates: Set<bigint>
  /** Valid, sanitized UTF-8 string values at top-level field numbers (first valid string per field). */
  topStrings: Map<number, string>
  hitCap: boolean
}

function readVarint(bytes: Uint8Array, start: number, end: number): { value: bigint; next: number } | null {
  let value = 0n
  let shift = 0n
  let pos = start
  for (let i = 0; i < 10; i += 1) {
    if (pos >= end) return null
    const b = bytes[pos]!
    pos += 1
    // On the 10th byte (shift === 63n), only bit 0 is valid for an unsigned 64-bit varint.
    if (i === 9 && (b & 0xfe) !== 0) return null
    value |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) {
      return { value: BigInt.asUintN(64, value), next: pos }
    }
    shift += 7n
  }
  return null
}

function readFixed64(bytes: Uint8Array, pos: number): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset + pos, 8)
  return view.getBigUint64(0, true)
}

function tryDecodeUtf8String(bytes: Uint8Array, start: number, end: number): string | null {
  const len = end - start
  if (len <= 0 || len > CC_CAPS.maxNameChars * 4) return null
  try {
    const raw = UTF8_STRICT.decode(bytes.subarray(start, end))
    // Reject strings containing embedded control characters (binary noise masquerading as UTF-8).
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i)
      if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
        return null
      }
    }
    // §4.5: accept only if at most maxNameChars after trimming (reject overlong strings instead of cutting).
    if (raw.trim().length > CC_CAPS.maxNameChars) return null
    return sanitizeCcName(raw)
  } catch {
    return null
  }
}

interface WalkBudget {
  remaining: number
}

interface WalkState {
  candidates: Set<bigint>
  eaCandidates: Set<bigint>
  topStrings: Map<number, string>
  maxDepth: number
  maxValues: number
  maxEaValues: number
  budget: WalkBudget
  hitCap: boolean
}

const MIN_WORK_BUDGET = 100_000
const MAX_WORK_BUDGET = 4_000_000

function consumeWork(state: WalkState): boolean {
  if (state.budget.remaining <= 0) {
    state.hitCap = true
    return false
  }
  state.budget.remaining -= 1
  return true
}

function addCandidate(state: WalkState, value: bigint): boolean {
  if (value <= MAX_32) return true
  if (state.candidates.has(value)) return true
  if (state.candidates.size >= state.maxValues) {
    state.hitCap = true
    return false
  }
  state.candidates.add(value)
  return true
}

function addEaCandidate(state: WalkState, value: bigint): boolean {
  if (value < MIN_EA_ID || value > MAX_32) return true
  if (state.eaCandidates.has(value)) return true
  if (state.eaCandidates.size >= state.maxEaValues) {
    state.hitCap = true
    return false
  }
  state.eaCandidates.add(value)
  return true
}

/**
 * Streams packed varints directly into `state.candidates` with incremental `maxValues` and global work-budget checks.
 * Never allocates an unbounded intermediate array for sub-32-bit runs (such as zero padding).
 * Returns false only if `state.hitCap` was triggered (stopping the walk).
 */
function scanPackedVarints(bytes: Uint8Array, start: number, end: number, state: WalkState): boolean {
  let pos = start
  let count = 0
  const maxLoop = end - start
  const pending = new Set<bigint>()

  while (pos < end && count < maxLoop) {
    if (!consumeWork(state)) return false
    const v = readVarint(bytes, pos, end)
    if (!v) return true
    pos = v.next
    count += 1
    if (v.value > MAX_32 && !state.candidates.has(v.value) && !pending.has(v.value)) {
      if (state.candidates.size + pending.size >= state.maxValues) {
        for (const c of pending) state.candidates.add(c)
        state.hitCap = true
        return false
      }
      pending.add(v.value)
    }
  }

  if (pos === end && count > 0) {
    for (const c of pending) {
      if (!addCandidate(state, c)) return false
    }
  }
  return true
}

/**
 * Walks one protobuf message slice `[start, end)`.
 * Returns true only if the slice parsed cleanly to `end` with valid wire tags and no truncation.
 */
function walkMessage(
  bytes: Uint8Array,
  start: number,
  end: number,
  depth: number,
  path: number[],
  state: WalkState
): boolean {
  let pos = start
  const maxSteps = end - start
  let steps = 0

  while (pos < end) {
    if (steps >= maxSteps) return false
    steps += 1
    if (state.hitCap || !consumeWork(state)) return false

    const tagRead = readVarint(bytes, pos, end)
    if (!tagRead) return false
    pos = tagRead.next

    const wireType = Number(tagRead.value & 7n)
    const fieldNumber = tagRead.value >> 3n
    if (fieldNumber === 0n || fieldNumber > 0x1fffffffn) return false
    const fNum = Number(fieldNumber)

    if (wireType === 0) {
      const valRead = readVarint(bytes, pos, end)
      if (!valRead) return false
      pos = valRead.next
      if (!addCandidate(state, valRead.value)) return false
      path.push(fNum)
      if (pathEquals(path, HH_BASE_CASP_PATH)) {
        if (!addEaCandidate(state, valRead.value)) {
          path.pop()
          return false
        }
      }
      path.pop()
    } else if (wireType === 1) {
      if (pos + 8 > end) return false
      const val = readFixed64(bytes, pos)
      pos += 8
      if (!addCandidate(state, val)) return false
    } else if (wireType === 5) {
      if (pos + 4 > end) return false
      pos += 4
    } else if (wireType === 2) {
      const lenRead = readVarint(bytes, pos, end)
      if (!lenRead) return false
      const lenNum = Number(lenRead.value)
      if (!Number.isSafeInteger(lenNum) || lenNum < 0 || lenRead.next + lenNum > end) {
        return false
      }
      const subStart = lenRead.next
      const subEnd = subStart + lenNum
      pos = subEnd

      if (lenNum === 0) continue

      if (depth === 0) {
        if (!state.topStrings.has(fNum)) {
          const decoded = tryDecodeUtf8String(bytes, subStart, subEnd)
          if (decoded !== null) {
            state.topStrings.set(fNum, decoded)
          }
        }
      }

      path.push(fNum)
      const isOutfitCaspPackedField = pathEquals(path, HH_OUTFIT_CASP_PATH)

      // Per §4.5: try nested message, packed varints, and packed fixed64 — keeping every valid result.
      if (depth < state.maxDepth) {
        const probeState: WalkState = {
          candidates: new Set<bigint>(),
          eaCandidates: new Set<bigint>(),
          topStrings: new Map(),
          maxDepth: state.maxDepth,
          maxValues: state.maxValues - state.candidates.size,
          maxEaValues: state.maxEaValues - state.eaCandidates.size,
          budget: state.budget,
          hitCap: false
        }
        const nestedOk = walkMessage(bytes, subStart, subEnd, depth + 1, path, probeState)
        if (probeState.hitCap) {
          for (const c of probeState.candidates) addCandidate(state, c)
          for (const ec of probeState.eaCandidates) addEaCandidate(state, ec)
          state.hitCap = true
          path.pop()
          return false
        }
        if (nestedOk) {
          for (const c of probeState.candidates) {
            if (!addCandidate(state, c)) {
              path.pop()
              return false
            }
          }
          for (const ec of probeState.eaCandidates) {
            if (!addEaCandidate(state, ec)) {
              path.pop()
              return false
            }
          }
        }
      }

      if (!scanPackedVarints(bytes, subStart, subEnd, state)) {
        path.pop()
        return false
      }

      if (lenNum >= 8 && lenNum % 8 === 0) {
        for (let p = subStart; p < subEnd; p += 8) {
          if (!consumeWork(state)) {
            path.pop()
            return false
          }
          const val = readFixed64(bytes, p)
          if (!addCandidate(state, val)) {
            path.pop()
            return false
          }
          if (isOutfitCaspPackedField) {
            if (!addEaCandidate(state, val)) {
              path.pop()
              return false
            }
          }
        }
      }
      path.pop()
    } else {
      // Wire types 3, 4, 6, 7 are unsupported -> partial.
      return false
    }
  }

  return pos === end
}

/**
 * Parses a protobuf binary buffer generically without a schema (§4.5). Never throws.
 */
export function walkProtobufWire(
  bytes: Uint8Array,
  options: { maxDepth?: number; maxValues?: number; maxWorkSteps?: number } = {}
): WireWalkResult {
  const maxDepth = options.maxDepth ?? CC_CAPS.maxWireDepth
  const maxValues = options.maxValues ?? CC_CAPS.maxWireValuesPerFile
  const maxWorkSteps =
    options.maxWorkSteps ?? Math.min(Math.max(bytes.byteLength * 2, MIN_WORK_BUDGET), MAX_WORK_BUDGET)
  const state: WalkState = {
    candidates: new Set<bigint>(),
    eaCandidates: new Set<bigint>(),
    topStrings: new Map<number, string>(),
    maxDepth,
    maxValues,
    maxEaValues: maxValues,
    budget: { remaining: maxWorkSteps },
    hitCap: false
  }

  if (bytes.byteLength === 0) {
    return {
      status: 'partial',
      candidates: state.candidates,
      eaCandidates: state.eaCandidates,
      topStrings: state.topStrings,
      hitCap: false
    }
  }

  const ok = walkMessage(bytes, 0, bytes.byteLength, 0, [], state)
  return {
    status: ok && !state.hitCap ? 'ok' : 'partial',
    candidates: state.candidates,
    eaCandidates: state.eaCandidates,
    topStrings: state.topStrings,
    hitCap: state.hitCap
  }
}
