import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { FixRefusal, JournalOrigin, Sha256 } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import type { ActionPlan, PlannedStep } from '../ports.ts'
import { MAX_OPTIONS_INI_BYTES } from '../rules/facts.ts'

export type OptionsEditTarget = 'on' | 'off'

interface ParsedLine {
  text: string
  eol: string
}

function splitLinesPreservingEol(source: string): ParsedLine[] {
  if (source === '') return []
  const lines: ParsedLine[] = []
  let i = 0
  while (i < source.length) {
    let end = i
    while (end < source.length && source[end] !== '\r' && source[end] !== '\n') {
      end += 1
    }
    let eol = ''
    if (end < source.length) {
      if (source[end] === '\r' && source[end + 1] === '\n') {
        eol = '\r\n'
      } else {
        eol = source[end]!
      }
    }
    lines.push({ text: source.slice(i, end), eol })
    i = end + eol.length
  }
  return lines
}

function detectEol(source: string): string {
  if (source.includes('\r\n')) return '\r\n'
  if (source.includes('\n')) return '\n'
  return '\r\n'
}

const TARGET_VALUES_ON: Record<string, string> = {
  modsdisabled: '0',
  scriptmodsenabled: '1'
}

const TARGET_VALUES_OFF: Record<string, string> = {
  modsdisabled: '1',
  scriptmodsenabled: '0'
}

const KEY_ORDER = ['modsdisabled', 'scriptmodsenabled'] as const

const UTF16LE_BOM = Buffer.from([0xff, 0xfe])

function utf16leBomBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.concat([UTF16LE_BOM, Buffer.from(text, 'utf16le')]))
}

function sha256Text(text: string): Sha256 {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Sets `modsdisabled` and `scriptmodsenabled` inside `[options]`:
 * - target `'on'` (default): `modsdisabled=0`, `scriptmodsenabled=1`
 * - target `'off'`: `modsdisabled=1`, `scriptmodsenabled=0`
 * Every other byte, unknown key, section, comment, and line ending stays unchanged.
 * Missing keys are added to `[options]` (or a new `[options]` section if absent).
 */
export function editOptionsIni(source: string, target: OptionsEditTarget = 'on'): string {
  const desiredValues = target === 'off' ? TARGET_VALUES_OFF : TARGET_VALUES_ON
  const eol = detectEol(source)
  const lines = splitLinesPreservingEol(source)

  let inOptions = false
  let optionsFound = false
  let optionsLastContentIdx = -1
  let optionsHeaderIdx = -1
  const seenKeys = new Set<string>()

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const textForMatch = i === 0 && line.text.startsWith('\uFEFF') ? line.text.slice(1) : line.text
    const trimmed = textForMatch.trim()

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/)
    if (sectionMatch) {
      const name = sectionMatch[1]!.trim().toLowerCase()
      inOptions = name === 'options'
      if (inOptions && !optionsFound) {
        optionsFound = true
        optionsHeaderIdx = i
        optionsLastContentIdx = i
      }
      continue
    }

    if (!inOptions) continue

    if (trimmed !== '') {
      optionsLastContentIdx = i
    }

    const kvMatch = line.text.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)([^\r\n]*)$/)
    if (!kvMatch) continue

    const [, indent, rawKey, eq] = kvMatch
    const keyLower = rawKey!.toLowerCase()
    const desired = desiredValues[keyLower]
    if (desired === undefined) continue

    seenKeys.add(keyLower)
    lines[i] = { text: `${indent!}${rawKey!}${eq!}${desired}`, eol: line.eol }
  }

  const missing = KEY_ORDER.filter((key) => !seenKeys.has(key))

  if (missing.length > 0) {
    if (optionsFound) {
      const insertAfter = optionsLastContentIdx >= 0 ? optionsLastContentIdx : optionsHeaderIdx
      const anchor = lines[insertAfter]!
      const hadFinalEol = anchor.eol !== ''
      if (!hadFinalEol) {
        lines[insertAfter] = { text: anchor.text, eol }
      }
      const additions: ParsedLine[] = missing.map((key, idx) => ({
        text: `${key}=${desiredValues[key]!}`,
        eol: hadFinalEol || idx < missing.length - 1 ? eol : ''
      }))
      lines.splice(insertAfter + 1, 0, ...additions)
    } else {
      if (lines.length > 0 && lines[lines.length - 1]!.eol === '') {
        lines[lines.length - 1] = { text: lines[lines.length - 1]!.text, eol }
      }
      lines.push({ text: '[options]', eol })
      for (const key of missing) {
        lines.push({ text: `${key}=${desiredValues[key]!}`, eol })
      }
    }
  }

  return lines.map((l) => l.text + l.eol).join('')
}

export interface OptionsSnapshot {
  optionsText: string
  optionsEncoding?: 'utf8' | 'utf16le-bom'
  optionsBeforeSha256?: Sha256
}

/**
 * Reads Options.ini from a Sims folder and verifies an exact UTF-8 or UTF-16LE (BOM) round trip.
 * Returns null if the file is missing, unreadable, or holds bytes that would not survive a round trip.
 */
export async function readOptionsSnapshot(folderPath: string): Promise<OptionsSnapshot | null> {
  let handle
  try {
    handle = await openForRead(join(folderPath, 'Options.ini'))
  } catch {
    return null
  }

  let bytes: Buffer
  try {
    if (!handle.identity?.isFile || handle.size > MAX_OPTIONS_INI_BYTES) {
      return null
    }
    const chunks: Buffer[] = []
    let offset = 0
    let nextChunkSize = Math.min(Math.max(handle.size, 4096), MAX_OPTIONS_INI_BYTES + 1)
    while (offset <= MAX_OPTIONS_INI_BYTES) {
      const want = Math.min(nextChunkSize, MAX_OPTIONS_INI_BYTES + 1 - offset)
      const buf = Buffer.allocUnsafe(want)
      const bytesRead = await handle.read(buf, offset, want)
      if (bytesRead === 0) break
      offset += bytesRead
      if (offset > MAX_OPTIONS_INI_BYTES) {
        return null
      }
      chunks.push(bytesRead === want ? buf : buf.subarray(0, bytesRead))
      nextChunkSize = 64 * 1024
    }
    bytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, offset)
  } catch {
    return null
  } finally {
    await handle.close()
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    const decoded = bytes.subarray(2).toString('utf16le')
    if (!Buffer.from(utf16leBomBytes(decoded)).equals(bytes)) {
      return null
    }
    return {
      optionsText: decoded,
      optionsEncoding: 'utf16le-bom',
      optionsBeforeSha256: createHash('sha256').update(bytes).digest('hex')
    }
  }
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    return null
  }
  return { optionsText: text }
}

export interface PlanOptionsEditAt {
  folderPath: string
  entryId: string
  origin?: JournalOrigin
  optionsText?: string
  optionsEncoding?: 'utf8' | 'utf16le-bom'
  optionsBeforeSha256?: Sha256
}

/**
 * Plans an Options.ini edit for turning mods `'on'` or `'off'`.
 * Lifted from the `turn-mods-on` case of `planFix`; `'on'` behavior is byte-identical.
 */
export function planOptionsEdit(
  at: PlanOptionsEditAt,
  target: OptionsEditTarget = 'on'
): { status: 'planned'; plan: ActionPlan } | { status: 'refused'; refusal: FixRefusal } {
  // The edit is built only from the text read from disk: without it there is nothing safe to write.
  if (at.optionsText === undefined) {
    return { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
  }
  const newText = editOptionsIni(at.optionsText, target)
  if (newText === at.optionsText) {
    return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
  }
  const path = join(at.folderPath, 'Options.ini')
  let step: PlannedStep
  if (at.optionsEncoding === 'utf16le-bom') {
    // The hash is of the raw bytes read; the new bytes keep the byte order mark and UTF-16LE.
    if (at.optionsBeforeSha256 === undefined) {
      return { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
    }
    step = { kind: 'edit', path, newText, newBytes: utf16leBomBytes(newText), beforeSha256: at.optionsBeforeSha256 }
  } else {
    // The UTF-8 round trip in applyFix/readOptionsSnapshot makes these the very bytes it read.
    step = { kind: 'edit', path, newText, beforeSha256: sha256Text(at.optionsText) }
  }

  return {
    status: 'planned',
    plan: {
      entryId: at.entryId,
      action: target === 'off' ? 'turn-mods-off' : 'turn-mods-on',
      summary: target === 'off' ? 'Switched mods off' : 'Turned mods and script mods back on',
      origin: at.origin ?? { by: 'fix' },
      folderPath: at.folderPath,
      groupId: null,
      groupLabel: null,
      hasScript: false,
      steps: [step]
    }
  }
}
