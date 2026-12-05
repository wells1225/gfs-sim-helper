import { STRAY_PROGRAM_EXTENSIONS, type ScriptIndicatorId } from '../../shared/corebundle.ts'

export interface KnownBadEntry {
  readonly token: string
  readonly source: string
  readonly note: string
}

/**
 * Exact known-bad loader strings backed by non-X sources in docs/research/.
 * (measure): the 2026 malware wave `out.exe` loader indicator is awaiting a verified non-X
 * source citation in docs/research/ before adding here.
 */
export const KNOWN_BAD: readonly KnownBadEntry[] = []

export const MAX_WATCH_TOKENS = 10

const FETCH_PATTERNS: readonly RegExp[] = [
  /\burlretrieve\b/,
  /\burlopen\b/,
  /\brequests\.get\b/,
  /\bhttp\.client\b/,
  /\bsocket\b/
]

const EXECUTE_PATTERNS: readonly RegExp[] = [
  /\bsubprocess\b/,
  /\bPopen\b/,
  /\bos\.system\b/,
  /\bos\.popen\b/,
  /\bos\.startfile\b/,
  /\bShellExecute(?:A|W|Ex|ExA|ExW)?\b/,
  /\bCreateProcess(?:A|W|AsUserA|AsUserW)?\b/,
  /\bWinExec\b/
]

const STARTUP_PATH_PATTERN = /(?:\\{1,2}|\/)startup(?:\\{1,2}|\/)/i
const TEMP_ENV_PATTERN = /%temp%/i
const PROGRAM_EXT_PATTERN = /\.(?:exe|bat|cmd|ps1|vbs|scr|msi)(?![a-z0-9_])/i
const PY_STRING_LITERAL_PATTERN = /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g

function hasProgramLiteral(text: string, isPySource: boolean): boolean {
  if (TEMP_ENV_PATTERN.test(text) || STARTUP_PATH_PATTERN.test(text)) return true
  if (!isPySource) {
    // In .pyc raw bytes, attribute access like `self.cmd` compiles to separate identifier constants ("self", "cmd"),
    // whereas string constants like "out.exe" appear verbatim.
    return PROGRAM_EXT_PATTERN.test(text)
  }
  PY_STRING_LITERAL_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PY_STRING_LITERAL_PATTERN.exec(text)) !== null) {
    if (PROGRAM_EXT_PATTERN.test(match[0])) return true
  }
  return false
}

const SHELL_LAUNCH_PATTERNS: readonly RegExp[] = [
  /\bpowershell(?:\.exe)?(?![a-z0-9_])/i,
  /\bcmd\.exe(?![a-z0-9_])/i,
  /-encodedcommand(?![a-z0-9_])/i,
  /\bmshta(?:\.exe)?(?![a-z0-9_])/i,
  /\brundll32(?:\.exe)?(?![a-z0-9_])/i,
  /\bregsvr32(?:\.exe)?(?![a-z0-9_])/i,
  /\bcertutil(?:\.exe)?(?![a-z0-9_])/i,
  /\bbitsadmin(?:\.exe)?(?![a-z0-9_])/i
]

const WINREG_PATTERN = /\bwinreg\b/
const STARTUP_REG_PATTERN = /currentversion(?:\\{1,2}|\/)run/i

const LOGIN_READ_MARKERS: readonly RegExp[] = [
  /login data/i,
  /local state/i,
  /(?:\\{1,2}|\/)user data(?:\\{1,2}|\/)/i,
  /\bleveldb\b/i,
  /\bwallet\.dat(?![a-z0-9_])/i,
  /(?:discord(?:canary|ptb)?(?:\\{1,2}|\/)local storage|discord(?:canary|ptb)?(?:\\{1,2}|\/)[^'"\r\n]{0,60}tokens?)/i
]

const WATCH_TEXT_TOKENS: readonly (readonly [string, RegExp])[] = [
  ['subprocess', /\bsubprocess\b/],
  ['os.system', /\bos\.system\b/],
  ['ctypes', /\bctypes\b/],
  ['WinDLL', /\bWinDLL\b/],
  ['winreg', /\bwinreg\b/]
]

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false })
const LATIN1_DECODER = new TextDecoder('latin1')

export function isStrayProgramName(name: string): boolean {
  const lower = name.toLowerCase()
  return STRAY_PROGRAM_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export function isPydEntryName(name: string): boolean {
  return name.toLowerCase().endsWith('.pyd')
}

/**
 * True when bytes start with the DOS 'MZ' magic and point via e_lfanew (0x3c) to a valid 'PE\0\0' signature.
 * Checking e_lfanew prevents random binary blobs starting with 'MZ' from false-positiving.
 */
export function hasPeHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 0x40) return false
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false
  const peOffset = (bytes[0x3c]! | (bytes[0x3d]! << 8) | (bytes[0x3e]! << 16) | (bytes[0x3f]! << 24)) >>> 0
  if (peOffset < 0x40 || peOffset + 4 > bytes.length) return false
  return (
    bytes[peOffset] === 0x50 &&
    bytes[peOffset + 1] === 0x45 &&
    bytes[peOffset + 2] === 0x00 &&
    bytes[peOffset + 3] === 0x00
  )
}

export interface EntryScanResult {
  indicators: ScriptIndicatorId[]
  watchTokens: string[]
}

/**
 * Checks a zip entry's name alone (no inflation required).
 * Raises `program-inside` for stray program extensions and records `.pyd` as a watch token.
 */
export function scanEntryName(entryName: string): EntryScanResult {
  const indicators: ScriptIndicatorId[] = []
  const watchTokens: string[] = []
  if (isStrayProgramName(entryName)) {
    indicators.push('program-inside')
  }
  if (isPydEntryName(entryName)) {
    watchTokens.push('.pyd')
  }
  return { indicators, watchTokens }
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  for (const pattern of patterns) {
    if (pattern.test(text)) return true
  }
  return false
}

function decodeEntryBytes(entryName: string, bytes: Uint8Array): string {
  // .py is scanned as UTF-8 text; .pyc and other entries are scanned as raw Latin-1 bytes
  // so ASCII strings inside marshal data stay intact without ever unmarshalling or executing code.
  return entryName.toLowerCase().endsWith('.py') ? UTF8_DECODER.decode(bytes) : LATIN1_DECODER.decode(bytes)
}

/**
 * Evaluates a single zip entry's raw bytes against all 7 danger indicators and watch tokens.
 * All tokens of one indicator MUST appear in this same entry.
 */
export function scanEntryBytes(
  entryName: string,
  bytes: Uint8Array,
  knownBad: readonly KnownBadEntry[] = KNOWN_BAD
): EntryScanResult {
  const nameResult = scanEntryName(entryName)
  const indicators = new Set<ScriptIndicatorId>(nameResult.indicators)
  const watchTokens = new Set<string>(nameResult.watchTokens)

  // Per §5.2.2, real .pyd Python C extensions carry a PE header and stay watch-only (never raise a card).
  if (!isPydEntryName(entryName) && hasPeHeader(bytes)) {
    indicators.add('hidden-program')
  }

  const lowerName = entryName.toLowerCase()
  const isPySource = lowerName.endsWith('.py')
  const isCodeEntry = isPySource || lowerName.endsWith('.pyc')
  if (!isCodeEntry) {
    return {
      indicators: [...indicators],
      watchTokens: [...watchTokens].slice(0, MAX_WATCH_TOKENS)
    }
  }

  const text = decodeEntryBytes(entryName, bytes)

  for (const entry of knownBad) {
    if (entry.token.length > 0 && text.includes(entry.token)) {
      indicators.add('known-bad')
      break
    }
  }

  const hasExecute = matchesAny(text, EXECUTE_PATTERNS)
  if (hasExecute) {
    if (matchesAny(text, FETCH_PATTERNS) && hasProgramLiteral(text, isPySource)) {
      indicators.add('download-and-run')
    }
    if (matchesAny(text, SHELL_LAUNCH_PATTERNS)) {
      indicators.add('shell-launch')
    }
  }

  if (WINREG_PATTERN.test(text) && (STARTUP_REG_PATTERN.test(text) || STARTUP_PATH_PATTERN.test(text))) {
    indicators.add('startup-entry')
  }

  let loginMarkerHits = 0
  for (const marker of LOGIN_READ_MARKERS) {
    if (marker.test(text)) {
      loginMarkerHits += 1
      if (loginMarkerHits >= 2) {
        indicators.add('reads-logins')
        break
      }
    }
  }

  for (const [token, pattern] of WATCH_TEXT_TOKENS) {
    if (pattern.test(text)) {
      watchTokens.add(token)
    }
  }

  return {
    indicators: [...indicators],
    watchTokens: [...watchTokens].slice(0, MAX_WATCH_TOKENS)
  }
}
