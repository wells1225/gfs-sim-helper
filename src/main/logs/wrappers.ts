import type { LogFrame } from '../../shared/model.ts'

export type WrapperKind =
  | 'mccc'
  | 'better-exceptions'
  | 'sims4communitylib'
  | 'lot51-core'
  | 'xml-injector'
  | 'generic-injector'
  | 'wrapper-fn'

export interface WrapperFrameInput extends LogFrame {
  /** Optional Python function name from `File "...", line N, in <fn>`. */
  fn?: string | null
}

export interface FrameClassification {
  frame: LogFrame
  role: 'game' | 'wrapper' | 'mod'
  wrapperKind: WrapperKind | null
}

export interface TracebackAttribution {
  /** True when the innermost frame is a non-wrapper mod frame. */
  innermostIsMod: boolean
  /** Innermost non-wrapper mod frame, or null when only game/wrapper frames appear. */
  primaryModFrame: LogFrame | null
  /** Outer non-wrapper mod frames (nearest to outermost). */
  outerModFrames: LogFrame[]
  /** Pass-through / shared injector / diagnostic observer frames (nearest to outermost). */
  wrapperFrames: Array<{ frame: LogFrame; wrapperKind: WrapperKind }>
  /** True when mod frames appear, but every one of them is a wrapper/pass-through frame. */
  passThroughOnly: boolean
}

export const MAX_WRAPPER_PATH_CHARS = 1024
export const MAX_WRAPPER_FN_CHARS = 128

// Bounded, ReDoS-safe pattern from Opus #5 §2.3 (applied only to fn <= 128 chars).
const WRAPPER_FN_PATTERN =
  /^(?:_?wrap(?:per|ped)?(?:_[a-z]{1,20}){0,3}|inner|_?inject(?:ed|ion)?(?:_[a-z]{1,20}){0,3}|_?hook(?:ed)?(?:_[a-z]{1,20}){0,3}|__call__|decorated?|_original)$/i

const SEGMENT_TO_WRAPPER_KIND: Readonly<Record<string, Exclude<WrapperKind, 'generic-injector' | 'wrapper-fn'>>> = {
  mc_cmd_center: 'mccc',
  mc_injections: 'mccc',
  mc_injection: 'mccc',
  tmex_betterexceptions: 'better-exceptions',
  betterexceptions: 'better-exceptions',
  better_exceptions: 'better-exceptions',
  'tmex-betterexceptions': 'better-exceptions',
  sims4communitylib: 'sims4communitylib',
  s4cl: 'sims4communitylib',
  lot51_core: 'lot51-core',
  'lot51-core': 'lot51-core',
  xml_injector: 'xml-injector',
  'xml-injector': 'xml-injector',
  scumbumbo_xmlinjector: 'xml-injector'
}

const GENERIC_INJECTOR_STEMS: ReadonlySet<string> = new Set([
  'injector',
  'injectors',
  'injection_utils',
  'common_injection_utils'
])

function stripPyExtension(segment: string): string {
  if (segment.endsWith('.pyc') || segment.endsWith('.pyo')) return segment.slice(0, -4)
  if (segment.endsWith('.py')) return segment.slice(0, -3)
  return segment
}

function stripScriptArchiveExtension(segment: string): string {
  return segment.endsWith('.ts4script') ? segment.slice(0, -'.ts4script'.length) : segment
}

/** True when a Python function name matches a known wrapper/injector helper (bounded, ReDoS-safe). */
export function isWrapperFunctionName(fn: string | null | undefined): boolean {
  if (!fn) return false
  const trimmed = fn.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_WRAPPER_FN_CHARS) return false
  return WRAPPER_FN_PATTERN.test(trimmed)
}

/** Classifies a mod frame path against known shared injectors and diagnostic hooks. */
function classifyWrapperPath(rawPath: string): Exclude<WrapperKind, 'wrapper-fn'> | null {
  const bounded = rawPath.length > MAX_WRAPPER_PATH_CHARS ? rawPath.slice(0, MAX_WRAPPER_PATH_CHARS) : rawPath
  const normalized = bounded.replaceAll('\\', '/').toLowerCase()
  const rawSegments = normalized.split('/')

  let lastNonEmpty = ''
  for (let i = rawSegments.length - 1; i >= 0; i -= 1) {
    const rawSeg = rawSegments[i]!.trim()
    if (rawSeg.length === 0) continue

    const isLast = lastNonEmpty.length === 0
    const stem = isLast ? stripPyExtension(rawSeg) : stripScriptArchiveExtension(rawSeg)
    if (isLast) lastNonEmpty = stem

    if (Object.hasOwn(SEGMENT_TO_WRAPPER_KIND, stem)) return SEGMENT_TO_WRAPPER_KIND[stem]!
  }

  if (lastNonEmpty.length > 0 && GENERIC_INJECTOR_STEMS.has(lastNonEmpty)) {
    return 'generic-injector'
  }

  return null
}

/**
 * Identifies whether a single traceback frame belongs to a shared injector, core library,
 * diagnostic hook, or wrapper function (Fable #8 §3.1, Opus #5 §2.3).
 */
export function classifyWrapperFrame(frame: WrapperFrameInput): WrapperKind | null {
  if (frame.origin !== 'mod') return null
  const byPath = classifyWrapperPath(frame.path)
  if (byPath !== null) return byPath
  if (isWrapperFunctionName(frame.fn)) return 'wrapper-fn'
  return null
}

/** True when `classifyWrapperFrame(frame)` returns a wrapper/observer classification. */
export function isWrapperFrame(frame: WrapperFrameInput): boolean {
  return classifyWrapperFrame(frame) !== null
}

function toBaseFrame(frame: WrapperFrameInput): LogFrame {
  return { path: frame.path, line: frame.line, origin: frame.origin }
}

/**
 * Classifies each frame in a traceback (ordered innermost last, matching `LogReport.frames`).
 *
 * Known shared injectors/observers are always marked `'wrapper'`. Name-only wrappers
 * (`wrapper-fn`) are marked `'wrapper'` only when they sit outside the innermost frame (passing
 * execution down to game code or another mod).
 */
export function classifyFrames(frames: readonly WrapperFrameInput[]): FrameClassification[] {
  const lastIndex = frames.length - 1
  return frames.map((input, index) => {
    const frame = toBaseFrame(input)
    if (input.origin !== 'mod') {
      return { frame, role: 'game', wrapperKind: null }
    }

    const byPath = classifyWrapperPath(input.path)
    if (byPath !== null) {
      return { frame, role: 'wrapper', wrapperKind: byPath }
    }

    if (index < lastIndex && isWrapperFunctionName(input.fn)) {
      return { frame, role: 'wrapper', wrapperKind: 'wrapper-fn' }
    }

    return { frame, role: 'mod', wrapperKind: null }
  })
}

/**
 * Separates pass-through/observer frames from the innermost failing mod frame and any outer mod frames.
 * Input frames must be ordered innermost last (matching `LogReport.frames`).
 */
export function analyzeTracebackFrames(frames: readonly WrapperFrameInput[]): TracebackAttribution {
  const classified = classifyFrames(frames)
  let primaryModFrame: LogFrame | null = null
  const outerModFrames: LogFrame[] = []
  const wrapperFrames: Array<{ frame: LogFrame; wrapperKind: WrapperKind }> = []

  for (let i = classified.length - 1; i >= 0; i -= 1) {
    const entry = classified[i]!
    if (entry.role === 'wrapper' && entry.wrapperKind !== null) {
      wrapperFrames.push({ frame: entry.frame, wrapperKind: entry.wrapperKind })
    } else if (entry.role === 'mod') {
      if (primaryModFrame === null) {
        primaryModFrame = entry.frame
      } else {
        outerModFrames.push(entry.frame)
      }
    }
  }

  const innermost = classified.length > 0 ? classified[classified.length - 1]! : null
  const innermostIsMod = innermost !== null && innermost.role === 'mod'
  const passThroughOnly = primaryModFrame === null && wrapperFrames.length > 0

  return {
    innermostIsMod,
    primaryModFrame,
    outerModFrames,
    wrapperFrames,
    passThroughOnly
  }
}
