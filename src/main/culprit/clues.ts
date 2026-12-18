// Pure clue extraction for Crash-to-Culprit v2 (docs/plan/v0.9.0-core-bundle.md §5.1.1).
// Reads decoded log text and returns what it points at: file names (E1), tuning class names (E2), big instance
// ids (E3) and resource keys (E4). Nothing here touches the disk or the inventory.
import { CORE_CAPS, type ClueKind, type CulpritClue } from '../../shared/corebundle.ts'
import type { LogKind } from '../../shared/model.ts'
import { fnv32, fnv32HighBit, fnv64, fnv64HighBit } from '../maker/pack.ts'

export const MAX_CLUE_TEXT_CHARS = 120

/**
 * A log that names more distinct files than this is a list (Better Exceptions' "Broken Mods" sections, a mod list
 * pasted into the report), not a pointer at one file, so its file-name clues are dropped.
 */
export const MAX_NAMES_PER_LOG = 3

const UINT32_MAX = 0xffffffffn
const UINT64_MAX = 0xffffffffffffffffn

/** What a clue lets the pipeline look for. Name clues match the inventory; the others match package indexes. */
export type ClueTarget =
  | { kind: 'file-name'; names: string[] } // lower-cased base names to try, longest first
  | { kind: 'tuning-name'; instances: bigint[] }
  | { kind: 'instance-id'; instances: bigint[] }
  | { kind: 'resource-key'; type: number; instances: bigint[] }

export interface FoundClue {
  key: string // identity across logs: the same key from two logs is one clue
  text: string // ≤120 chars, as the log shows it
  target: ClueTarget
}

export interface LogText {
  logFile: string
  logKind: LogKind
  logFileModifiedAt: Date
  text: string
}

/** One distinct clue across every log read, tied to the newest log that shows it. */
export interface Clue {
  key: string
  target: ClueTarget
  clue: CulpritClue
  logFileModifiedAt: Date
}

export type CollectedClues = { status: 'ok'; clues: Clue[] } | { status: 'too-many-clues' }

function capText(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > MAX_CLUE_TEXT_CHARS ? trimmed.slice(0, MAX_CLUE_TEXT_CHARS) : trimmed
}

/** Blanks out a matched span so a later extractor does not read it again (an E4 key holds an E3-looking id). */
function blank(text: string, start: number, length: number): string {
  return text.slice(0, start) + ' '.repeat(length) + text.slice(start + length)
}

// ── E4: resource keys ─────────────────────────────────────────────────────────────────────────────────────────
// S4PE and most tools write 'TTTTTTTT!GGGGGGGG!IIIIIIIIIIIIIIII' or the same with ':' (each part may carry 0x).
// Exact widths keep clock times such as 19:42:07 out.
const RESOURCE_KEY =
  /(?<![0-9a-fx])(?:0x)?([0-9a-f]{8})([!:])(?:0x)?([0-9a-f]{8})\2(?:0x)?([0-9a-f]{16})(?![0-9a-f])/gi

// ── E2: tuning class names ────────────────────────────────────────────────────────────────────────────────────
// Tuned instances are classes made at load time, so their repr is <class 'sims4.tuning.instances.<tuning name>'>.
const TUNING_NAME = /sims4\.tuning\.instances\.([A-Za-z0-9_:\-.]+)/g

// ── E3: instance ids ──────────────────────────────────────────────────────────────────────────────────────────
// 0x plus 9–16 hex digits, bare hex of 9–16 digits with at least one letter, or a decimal run. All must be above
// 32 bits; smaller numbers (line numbers, EA's own tuning ids, times) are never looked up on their own.
const HEX_ID = /(?<![0-9a-z_.])0x([0-9a-f]{9,16})(?![0-9a-z_])/gi
const BARE_HEX_ID = /(?<![0-9a-z_.])((?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{9,16})(?![0-9a-z_])/gi
const DECIMAL_ID = /(?<![0-9a-z_.])([0-9]{10,20})(?![0-9a-z_.])/gi

// ── E1: file names ────────────────────────────────────────────────────────────────────────────────────────────
// A run of name characters ending in .package or .ts4script. Path separators, quotes and markup end a run, so only
// the base name is kept (it never carries her Windows user name).
const FILE_EXTENSION = /\.(?:package|ts4script)(?![0-9a-z_])/gi
const NAME_STOP = new Set(['\\', '/', '\r', '\n', '\t', '"', "'", '<', '>', '|', '*', '?', ':', ';', ',', '(', ')', '[', ']', '{', '}', '='])
const MAX_NAME_RUN = 200
// Better Exceptions lists every installed mod as 'relative\path.package*MM/DD/YYYY|...'. Such a name is a list
// entry, not a pointer, and is never a clue.
const MOD_LIST_TAIL = /^\*\s*\d{1,2}\/\d{1,2}\/\d{2,4}/

function nameCandidates(run: string): string[] {
  // 'Error loading Long Wavy Hair.package' → 'error loading long wavy hair.package', 'loading long wavy hair.package',
  // 'long wavy hair.package', 'wavy hair.package', 'hair.package'. The pipeline checks every candidate for ambiguity,
  // and refuses to blame a single-word suffix stripped from a multi-word prose run on its own.
  const lower = run.trim().toLowerCase()
  const out: string[] = [lower]
  for (let i = lower.indexOf(' '); i !== -1; i = lower.indexOf(' ', i + 1)) {
    const rest = lower.slice(i + 1).trim()
    if (rest.length > 0 && !rest.startsWith('.') && !out.includes(rest)) out.push(rest)
  }
  return out
}

function extractFileNames(text: string): FoundClue[] {
  const found = new Map<string, FoundClue>()
  for (const match of text.matchAll(FILE_EXTENSION)) {
    const end = match.index! + match[0].length
    if (MOD_LIST_TAIL.test(text.slice(end, end + 16))) continue
    let start = match.index!
    while (start > 0 && match.index! - start < MAX_NAME_RUN && !NAME_STOP.has(text[start - 1]!)) start -= 1
    if (start > 0 && !NAME_STOP.has(text[start - 1]!)) continue // longer than any real file name
    const raw = text.slice(start, end)
    const run = raw.trim()
    if (run === '' || run.startsWith('.')) continue
    // After a path separator the run is a whole base name; in prose, words before it may not be part of the name.
    const before = text[start - 1]
    const names = (before === '\\' || before === '/') && raw === run ? [run.toLowerCase()] : nameCandidates(run)
    const key = `file-name:${names[0]}`
    if (!found.has(key)) found.set(key, { key, text: capText(run), target: { kind: 'file-name', names } })
  }
  return [...found.values()]
}

function tuningHashes(name: string): bigint[] {
  return [...new Set([fnv64(name), fnv64HighBit(name), BigInt(fnv32(name)), BigInt(fnv32HighBit(name))])]
}

/** Every clue one log's decoded text holds. Pure. */
export function extractClues(input: string): FoundClue[] {
  let text = input
  const out: FoundClue[] = []

  for (const match of input.matchAll(RESOURCE_KEY)) {
    const type = Number.parseInt(match[1]!, 16)
    const instance = BigInt(`0x${match[4]!}`)
    out.push({
      key: `resource-key:${type}:${instance}`,
      text: capText(match[0]),
      target: { kind: 'resource-key', type, instances: [instance] }
    })
    text = blank(text, match.index!, match[0].length)
  }

  for (const match of input.matchAll(TUNING_NAME)) {
    const name = match[1]!.replace(/[.:\-]+$/, '')
    if (name === '') continue
    out.push({
      key: `tuning-name:${name.toLowerCase()}`,
      text: capText(`sims4.tuning.instances.${name}`),
      target: { kind: 'tuning-name', instances: tuningHashes(name) }
    })
    text = blank(text, match.index!, match[0].length)
  }

  const pushId = (instance: bigint, shown: string): void => {
    if (instance <= UINT32_MAX || instance > UINT64_MAX) return
    out.push({ key: `instance-id:${instance}`, text: capText(shown), target: { kind: 'instance-id', instances: [instance] } })
  }
  for (const match of text.matchAll(HEX_ID)) pushId(BigInt(`0x${match[1]!}`), match[0])
  text = text.replace(HEX_ID, (m) => ' '.repeat(m.length))
  for (const match of text.matchAll(BARE_HEX_ID)) pushId(BigInt(`0x${match[1]!}`), match[0])
  text = text.replace(BARE_HEX_ID, (m) => ' '.repeat(m.length))
  for (const match of text.matchAll(DECIMAL_ID)) pushId(BigInt(match[1]!), match[0])

  // Count files by their shortest candidate, so 'x.package' and 'Update or remove x.package' are one file.
  const names = extractFileNames(input)
  const files = new Set(names.map((c) => (c.target.kind === 'file-name' ? c.target.names.at(-1) : c.key)))
  if (files.size <= MAX_NAMES_PER_LOG) out.push(...names)

  const seen = new Set<string>()
  return out.filter((clue) => (seen.has(clue.key) ? false : (seen.add(clue.key), true)))
}

/**
 * Distinct clues across logs. A clue seen in several logs is tied to the newest of them, which is the date rule 2
 * of §5.1.3 compares against. More than CORE_CAPS.maxClues distinct clues gives too-many-clues.
 */
export function collectClues(logs: readonly LogText[]): CollectedClues {
  const byKey = new Map<string, Clue>()
  for (const log of logs) {
    for (const found of extractClues(log.text)) {
      const existing = byKey.get(found.key)
      if (existing && !(log.logFileModifiedAt.getTime() > existing.logFileModifiedAt.getTime())) continue
      byKey.set(found.key, {
        key: found.key,
        target: found.target,
        clue: { kind: found.target.kind satisfies ClueKind, text: found.text, logFile: log.logFile, logKind: log.logKind },
        logFileModifiedAt: log.logFileModifiedAt
      })
      if (byKey.size > CORE_CAPS.maxClues) return { status: 'too-many-clues' }
    }
  }
  return { status: 'ok', clues: [...byKey.values()] }
}
