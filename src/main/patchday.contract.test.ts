// @vitest-environment node
// v0.11.0 "Patch Day" contract tests (docs/plan/v0.11.0-patch-day.md §Contract tests).
// C14 lives in src/renderer/shell/hubs.test.ts (a main test may not import renderer code).
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INVOKE_CHANNELS, type IpcInvoke } from '../shared/ipc.ts'
import * as model from '../shared/model.ts'
import type { AutoFixIssue, AutoFixPlanPreview, AutoFixRunOutcome, Scan } from '../shared/model.ts'
import {
  ALWAYS_SHOWN_BANNERS,
  BANNER_IDS,
  HUB_IDS,
  HUBS_READY,
  PATCH_DAY_ACKS,
  PATCH_DAY_READY,
  PATCH_DAY_STEPS,
  type ModStatusPatchFacts,
  type PatchDayOpenPage,
  type PatchDaySetAsideRow,
  type PatchDayUpdateNote
} from '../shared/patchday.ts'
import { sampleScan } from '../shared/testing/sample.ts'
import { autoFixHandlers } from './autofix/handlers.ts'
import { buildDeterministicAutoFixPlan, issueToSymptom, narrowAutoFixPlan, type StoredAutoFixPlan } from './autofix/index.ts'
import { CHANGING_CHANNELS } from './ipc.ts'
import { patchDayHandlers } from './patchday/handlers.ts'
import type { AppContext, AssistMessage, KeyStore, WriteRequest } from './ports.ts'

// C8 needs a run that finishes without touching a disk: executeAutoFixPlan is swapped for a counting stand-in only
// while `exec.outcome` is set; every other export of autofix/index.ts is the real one.
const exec = vi.hoisted(() => ({ outcome: null as null | AutoFixRunOutcome, calls: [] as string[] }))
vi.mock('./autofix/index.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./autofix/index.ts')>()
  return {
    ...real,
    executeAutoFixPlan: async (...args: Parameters<typeof real.executeAutoFixPlan>) => {
      if (exec.outcome === null) return real.executeAutoFixPlan(...args)
      exec.calls.push(args[1].planId)
      await new Promise((r) => setTimeout(r, 5))
      return exec.outcome
    }
  }
})

const MAIN_DIR = dirname(fileURLToPath(import.meta.url))
const PATCHDAY_DIR = join(MAIN_DIR, 'patchday')

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// C2: WriteRequest['reason'] is unchanged by v0.11.0 (the v0.10.0 list).
type ExpectedWriteReason =
  | 'backup'
  | 'journal'
  | 'state'
  | 'report'
  | 'key'
  | 'fix'
  | 'undo'
  | 'share'
  | 'share-save'
  | 'save-copy'
  | `save-put-${'back'}`
  | 'mod-request'
  | 'mod-install'
  | 'pc-report'
  | 'addon'
const WRITE_REASON_UNCHANGED: AssertEqual<WriteRequest['reason'], ExpectedWriteReason> = true

// C3: one new member, 'after-update'.
const AUTOFIX_ISSUES_V011: AssertEqual<
  AutoFixIssue,
  'crashing' | 'broken-ui' | 'mods-not-showing' | 'world-select-loop' | 'other' | 'after-update'
> = true

// C15: the shapes the window sees carry no URL.
const PATCH_FACTS_KEYS: AssertEqual<keyof ModStatusPatchFacts, 'checkedFor' | 'newSinceUpdate' | 'removalRisk' | 'canOpen'> = true
const UPDATE_NOTE_KEYS: AssertEqual<keyof PatchDayUpdateNote, 'versionPrefix' | 'kind' | 'title' | 'body' | 'hasSource'> = true
const ROW_KEYS: AssertEqual<
  keyof PatchDaySetAsideRow,
  'stepId' | 'groupId' | 'label' | 'reason' | 'preTicked' | 'removalRisk' | 'canOpen'
> = true
type OpenPageKeys = PatchDayOpenPage extends infer U ? (U extends unknown ? keyof U : never) : never
const OPEN_PAGE_KEYS: AssertEqual<OpenPageKeys, 'which' | 'scanId' | 'groupId'> = true

const EXPECTED_WRITE_ZONES: Record<string, string[]> = {
  mkdir: ['mods', 'app-data', 'mod-folder', 'addon'],
  'copy-to': ['app-data', 'addon'],
  move: ['mods', 'resource-cfg', 'app-data', 'addon'],
  'write-create': ['app-data', 'report', 'mod-folder', 'addon'],
  'write-replace': ['options', 'resource-cfg', 'app-data', 'addon'],
  remove: ['caches', 'app-data', 'addon'],
  append: ['addon']
}
const EXPECTED_GUARDED_ZONES = ['mods', 'resource-cfg', 'caches', 'options']

/** C13: the exported names of each file v0.11.0 must not touch, as main has them at ae47071 (v0.10.0). */
const UNTOUCHED_EXPORTS: Record<string, string[]> = {
  'safety/gate.ts': ['Zone', 'GateRoots', 'SortedPath', 'sortPath', 'runGate'],
  'safety/journal.ts': ['entryFile', 'findEntry', 'readEntry', 'listEntries', 'saveEntry', 'removeEntry', 'removeEntryIfSame'],
  'safety/actions.ts': ['backupFirst', 'runActionNow', 'revert', 'undoNow', 'recoverNow'],
  'safety/prune.ts': [
    'OpenReadFile',
    'canReadFilePayload',
    'VerifyHoldingIo',
    'verifyHoldingDirReadyToRemove',
    'StoredCopiesHashIo',
    'storedCopiesHashIntact',
    'readBackupSummary',
    'pruneBackupsNow'
  ],
  'fixes/handlers.ts': ['FixChannel', 'isFiftyFiftyRunning', 'readSavedFolderPath', 'isFixCall', 'FixHandlerOptions', 'fixHandlers'],
  'share/links.ts': ['safeWebLink', 'curseForgePage', 'placeOf'],
  'autofix/ai-guard.ts': ['AiOpaqueIdMaps', 'ValidatedAiDiagnosis', 'AI_AUTOFIX_MAX_SUSPECTS', 'validateAiAutoFixResponse'],
  'playsets/guard.ts': [
    'PlaySetsRequests',
    'PlaySetsChannel',
    'PlaySetsMovingChannel',
    'isValidPlaySetName',
    'isPlaySetsRequest',
    'PlaySetGuardDeps',
    'refusalBeforeChange'
  ],
  'patchguard/waiting.ts': ['listWaitingOnMods', 'clearHoldingEntry']
}

/** C13: allow/deny function bodies, whitespace collapsed, as main has them at ae47071. */
const PINNED_BODIES: { file: string; name: string; body: string }[] = [
  {
    file: 'fixes/handlers.ts',
    name: 'isFixCall',
    body: "export function isFixCall(call: unknown): call is FixCall { if (!call || typeof call !== 'object') return false const c = call as Record<string, unknown> if (c.via === 'finding') { return typeof c.findingId === 'string' && typeof c.fix === 'string' && FIX_IDS.includes(c.fix) } if (c.via === 'group') { return ( typeof c.groupId === 'string' && (c.fix === 'disable-group' || c.fix === 'enable-group') ) } if (c.via === 'cc-inspector') { // Plan v0.8.0 \u00a77 step 1. Deny unless every clause holds; nothing here throws on a hostile value. // A plain object only: no array, no null-prototype or class instance (an IPC message is always plain). if (Array.isArray(call) || Object.getPrototypeOf(call) !== Object.prototype) return false // Exactly the four keys, each an own plain data property (no getter that could answer differently later). // Reflect.ownKeys also counts symbol and hidden keys, so no fifth key of any kind gets through. const keys = Reflect.ownKeys(call) if (keys.length !== CC_SET_ASIDE_KEYS.length) return false for (const key of CC_SET_ASIDE_KEYS) { const own = Object.getOwnPropertyDescriptor(call, key) if (!own || !('value' in own)) return false } if (c.fix !== 'set-aside-files') return false const snapshotId = c.snapshotId if (typeof snapshotId !== 'string' || !CC_SNAPSHOT_ID_PATTERN.test(snapshotId)) return false const ids: unknown = c.packageIds if (!Array.isArray(ids) || Object.getPrototypeOf(ids) !== Array.prototype) return false const count = ids.length if (!Number.isInteger(count) || count < 1 || count > CC_CAPS.maxSetAsidePackages) return false // Own keys are the indexes plus 'length': a hole leaves too few, an extra property too many. if (Reflect.ownKeys(ids).length !== count + 1) return false const seen = new Set<string>() for (let i = 0; i < count; i++) { const own = Object.getOwnPropertyDescriptor(ids, i) if (!own || !('value' in own)) return false const id: unknown = own.value if (typeof id !== 'string' || !CC_SET_ASIDE_PACKAGE_ID.test(id) || seen.has(id)) return false seen.add(id) } return true } return false }"
  },
  {
    file: 'share/links.ts',
    name: 'safeWebLink',
    body: "export function safeWebLink(text: string): { url: string; host: string } | null { if (typeof text !== 'string') return null const trimmed = text.trim() if (trimmed.length === 0 || trimmed.length > MAX_LENGTH) return null if (HIDDEN_CHARACTER.test(trimmed) || trimmed.includes('\\\\')) return null const typed = TYPED_SHAPE.exec(trimmed) if (typed === null) return null const typedHost = typed[1] if (typedHost === undefined || NOT_IN_TYPED_HOST.test(typedHost)) return null let parsed: URL try { parsed = new URL(trimmed) } catch { return null } if (parsed.protocol !== 'https:') return null if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null const host = parsed.hostname if (host !== host.toLowerCase() || parsed.host !== host) return null if (!DOTTED_NAME.test(host) || IPV4_HOST.test(host)) return null const lastLabel = host.slice(host.lastIndexOf('.') + 1) if (!/[a-z]/.test(lastLabel)) return null if (host === 'localhost' || host.endsWith('.localhost')) return null const url = parsed.toString() if (url.length > MAX_LENGTH) return null if (!url.startsWith(`https://${host}/`)) return null return { url, host } }"
  },
  {
    file: 'modstatus/catalog.ts',
    name: 'isAllowedStatusUrl',
    body: "export function isAllowedStatusUrl(raw: unknown): string | null { if (typeof raw !== 'string') return null const safe = safeWebLink(raw) if (!safe) return null if (!ALLOWED_STATUS_HOSTS.has(safe.host)) return null return safe.url }"
  },
]

// ---- The v0.10.0 source scanner, copied from ccv2.contract.test.ts (a test file may not import another).

async function collectNonTestTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectNonTestTsFiles(full)))
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}
const REGEX_PREFIX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'yield', 'await'])

function decodeJsStringEscapes(raw: string): string {
  return raw.replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([nrtbfv'"\\`]))/g,
    (match, braceHex?: string, u4?: string, x2?: string, simple?: string) => {
      if (braceHex) {
        const cp = Number.parseInt(braceHex, 16)
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : match
      }
      if (u4) return String.fromCharCode(Number.parseInt(u4, 16))
      if (x2) return String.fromCharCode(Number.parseInt(x2, 16))
      switch (simple) {
        case 'n':
          return '\n'
        case 'r':
          return '\r'
        case 't':
          return '\t'
        case 'b':
          return '\b'
        case 'f':
          return '\f'
        case 'v':
          return '\v'
        default:
          return simple ?? match
      }
    }
  )
}

/**
 * Strips comments and extracts decoded string literals, template chunks, and regex literals while
 * tracking nested template `${...}` expressions and regex slash boundaries (including after keywords).
 */
function scanSource(source: string): { code: string; literals: string[]; regexes: string[] } {
  const codeOut: string[] = []
  const literals: string[] = []
  const regexes: string[] = []
  const templateBraceStack: number[] = []
  let braceDepth = 0
  let lastSig = ''
  let lastWord = ''
  let i = 0

  const canStartRegex = (): boolean =>
    lastSig === '' || '(=,:[!&|?{};+-*%^~<>'.includes(lastSig) || REGEX_PREFIX_KEYWORDS.has(lastWord)

  const readTemplateChunk = (isStart: boolean): void => {
    let raw = ''
    while (i < source.length) {
      const ch = source[i]!
      if (ch === '\\' && i + 1 < source.length) {
        raw += ch + source[i + 1]!
        i += 2
        continue
      }
      if (ch === '`') {
        const decoded = decodeJsStringEscapes(raw)
        literals.push(decoded)
        // Keep plain no-substitution template text in codeOut so bracket/import checks see it.
        codeOut.push(isStart ? `\`${decoded.replaceAll('`', '')}\`` : '""')
        i += 1
        lastSig = '`'
        lastWord = ''
        return
      }
      if (ch === '$' && source[i + 1] === '{') {
        literals.push(decodeJsStringEscapes(raw))
        codeOut.push('""+')
        templateBraceStack.push(braceDepth)
        braceDepth += 1
        i += 2
        lastSig = '{'
        lastWord = ''
        return
      }
      raw += ch
      i += 1
    }
    literals.push(decodeJsStringEscapes(raw))
  }

  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]

    if (ch === '/' && next === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      let raw = ''
      i += 1
      while (i < source.length && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < source.length) {
          raw += source[i]! + source[i + 1]!
          i += 2
          continue
        }
        raw += source[i]!
        i += 1
      }
      if (source[i] === quote) i += 1
      const decoded = decodeJsStringEscapes(raw)
      literals.push(decoded)
      codeOut.push(`${quote}${decoded.replaceAll(quote, '')}${quote}`)
      lastSig = quote
      lastWord = ''
      continue
    }
    if (ch === '`') {
      i += 1
      readTemplateChunk(true)
      continue
    }
    if (ch === '/' && canStartRegex()) {
      let body = ''
      let inClass = false
      i += 1
      while (i < source.length && source[i] !== '\n') {
        const rc = source[i]!
        if (rc === '\\' && i + 1 < source.length) {
          body += rc + source[i + 1]!
          i += 2
          continue
        }
        if (rc === '[') inClass = true
        else if (rc === ']') inClass = false
        else if (rc === '/' && !inClass) {
          i += 1
          while (i < source.length && /[a-z]/i.test(source[i]!)) i += 1
          break
        }
        body += rc
        i += 1
      }
      regexes.push(decodeJsStringEscapes(body))
      codeOut.push('/_/')
      lastSig = '/'
      lastWord = ''
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let word = ch
      i += 1
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) {
        word += source[i]!
        i += 1
      }
      codeOut.push(word)
      lastSig = word[word.length - 1]!
      lastWord = word
      continue
    }
    if (ch === '{') {
      braceDepth += 1
      codeOut.push(ch)
      lastSig = ch
      lastWord = ''
      i += 1
      continue
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth -= 1
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop()
        codeOut.push('+')
        i += 1
        readTemplateChunk(false)
        continue
      }
      codeOut.push(ch)
      lastSig = ch
      lastWord = ''
      i += 1
      continue
    }

    codeOut.push(ch)
    if (!/\s/.test(ch)) {
      lastSig = ch
      lastWord = ''
    }
    i += 1
  }

  return { code: codeOut.join(''), literals, regexes }
}

function findImportSpecifiers(code: string): string[] {
  const specs: string[] = []
  for (const m of code.matchAll(/\bfrom\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  for (const m of code.matchAll(/\bimport\s*\(\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  for (const m of code.matchAll(/\bimport\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  return specs
}


// ---- C12: the source rules for every non-test file under src/main/patchday/.

const PD_FORBIDDEN_IMPORT = /(?:^|\/)(?:safety\/actions(?:\.ts)?|fixes(?:\/|$)|autofix\/ai-guard(?:\.ts)?$)/
const PD_FS_MODULE = /^(?:node:)?(?:fs|fs\/promises|original-fs)$/
const PD_FS_WRITE_NAMES = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp|truncate|ftruncate|utimes|lutimes|symlink|link|chmod|chown|createWriteStream|writev?)\b/
const PD_FS_WRITE_CALL = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp|truncate|utimes|lutimes|symlink|createWriteStream)\s*\(/
const PD_FORBIDDEN_IDENTIFIERS = /\b(keyStore|sendReviewedAiPreview|createAutoFixPlan|buildDeterministicAutoFixPlan|expiredAiPreviewPlan|ASSIST_MODEL)\b/
const PD_SAVES_OR_TRAY = /saves|tray/i
/**
 * The one allowed shape for opening a page (as modstatus:open-link): the address comes from isAllowedStatusUrl,
 * a null answer refuses, and only then is it opened. Every branch of patchday:open-page ('catalog', 'curseforge',
 * 'removal-source', 'update-note') goes through it; a bare safeWebLink result is not enough.
 */
const PD_OPEN_WEB_SHAPE =
  /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*isAllowedStatusUrl\([^\n]*\)\s*;?\s*if\s*\(\s*!\s*\1\s*\)\s*return\b[^\n]*\n\s*(?:return\s+)?(?:await\s+)?ctx\.openWeb\(\s*\1\s*\)/g

function checkPatchDaySource(source: string): string[] {
  const { code, literals, regexes } = scanSource(source)
  const violations: string[] = []
  for (const spec of findImportSpecifiers(code)) {
    if (PD_FORBIDDEN_IMPORT.test(spec)) violations.push(`forbidden import "${spec}"`)
    if (PD_FS_MODULE.test(spec)) {
      const named = code.match(new RegExp(`\\bimport\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*['"\`]${spec.replace(/[/]/g, '\\/')}['"\`]`))
      if (!named || PD_FS_WRITE_NAMES.test(named[1]!)) violations.push(`fs write import from "${spec}"`)
    }
  }
  const writeCall = PD_FS_WRITE_CALL.exec(code)
  if (writeCall) violations.push(`fs write call "${writeCall[1]}("`)
  const id = PD_FORBIDDEN_IDENTIFIERS.exec(code)
  if (id) violations.push(`forbidden identifier "${id[1]}"`)
  const openWebUses = (code.match(/\bopenWeb\b/g) ?? []).length
  const allowedOpens = [...code.matchAll(PD_OPEN_WEB_SHAPE)].length
  if (openWebUses !== allowedOpens) violations.push('openWeb used without a fresh isAllowedStatusUrl check right before it')
  if (literals.some((text) => PD_SAVES_OR_TRAY.test(text))) violations.push('a string matches /saves|tray/i')
  if (regexes.some((text) => PD_SAVES_OR_TRAY.test(text))) violations.push('a regex matches /saves|tray/i')
  return violations
}

/** The body of a top-level `export function name(` up to its closing `}` at column 0, whitespace collapsed. */
function functionBody(source: string, name: string): string | null {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.startsWith(`export function ${name}(`))
  if (start < 0) return null
  const end = lines.findIndex((line, i) => i > start && line === '}')
  if (end < 0) return null
  return lines.slice(start, end + 1).join('\n').replace(/\s+/g, ' ').trim()
}

function exportedNames(source: string): string[] {
  const code = scanSource(source).code
  return [
    ...code.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z0-9_$]+)/g)
  ].map((m) => m[1]!)
}

/** A context whose every property throws: a handler that touches any port fails the test. */
function untouchableContext(): AppContext {
  return new Proxy({} as AppContext, {
    get(_target, prop) {
      throw new Error(`a patchday handler touched ctx.${String(prop)} while Patch Day is not ready`)
    }
  })
}

function autoFixContext(options: { stateDir: string; scan?: Scan | null; sent?: AssistMessage[] }) {
  let n = 0
  const sent = options.sent ?? []
  const keyStore = {
    async status() {
      return 'set'
    },
    async send(message: AssistMessage) {
      sent.push(message)
      return { status: 'text', text: '{}' }
    }
  } as unknown as KeyStore
  const ctx = {
    keyStore,
    redact: (s: string) => s,
    newId: () => `id-${++n}`,
    session: { scan: options.scan === undefined ? sampleScan({ symptom: 'closes', findings: [] }) : options.scan },
    paths: { stateDir: options.stateDir },
    emit: () => {},
    startupRecovery: async () => ({ status: 'nothing' })
  } as unknown as AppContext
  return { ctx, sent }
}

function heldPlan(): StoredAutoFixPlan {
  const step = (n: number) => ({
    preview: {
      id: `step-${n}`,
      fix: 'disable-group' as const,
      label: `Set aside mod ${n}`,
      detail: '',
      undoable: true,
      source: 'deterministic' as const,
      findingId: null,
      groupId: `dir:mod${n}`
    },
    request: { fix: 'disable-group' as const, groupId: `dir:mod${n}` },
    findingId: null,
    approvedFiles: null,
    approvedGroupFiles: [`Mod${n}/mod${n}.package`],
    rule: null
  })
  const steps = [step(1), step(2), step(3)]
  const preview: AutoFixPlanPreview = {
    planId: 'plan-1',
    issue: 'after-update',
    headline: 'Ready to set aside the mods you picked',
    summary: '',
    steps: steps.map((s) => s.preview),
    advisories: [],
    canOfferAi: false,
    aiPreviewText: null,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }
  return {
    planId: 'plan-1',
    scanId: 'scan-1',
    folderPath: 'C:\\Sims',
    issue: 'after-update',
    preview,
    steps,
    aiConsent: { scanId: 'scan-1', issue: 'other', promptText: 'x', opaqueToGroupId: new Map(), opaqueToFindingId: new Map(), scanSnapshot: sampleScan() }
  }
}

const tempDirs: string[] = []
async function stateDirWith(fifty: unknown | null): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-helper-v011-'))
  tempDirs.push(dir)
  if (fifty !== null) {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'fiftyfifty.json'), JSON.stringify(fifty))
  }
  return dir
}

afterEach(async () => {
  exec.outcome = null
  exec.calls = []
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const PATCHDAY_CHANNELS = [
  'patchday:state',
  'patchday:ack',
  'patchday:set-aside-preview',
  'patchday:set-aside',
  'patchday:open-page'
] as const satisfies readonly (keyof IpcInvoke)[]

describe('v0.11.0 contract (docs/plan/v0.11.0-patch-day.md)', () => {
  it('C1: enables both hubs and the Patch Day checklist for Windows testing, and model.ts re-exports both', () => {
    expect([HUBS_READY, PATCH_DAY_READY]).toEqual([true, true])
    expect([model.HUBS_READY, model.PATCH_DAY_READY]).toEqual([true, true])
  })

  it('C2: keeps WriteRequest["reason"], WRITE_ZONES and GUARDED_ZONES in gate.ts unchanged', async () => {
    expect(WRITE_REASON_UNCHANGED).toBe(true)
    const gate = scanSource(await readFile(join(MAIN_DIR, 'safety/gate.ts'), 'utf8')).code
    const zones = gate.match(/const\s+WRITE_ZONES\s*:\s*Record<WriteUse,\s*readonly\s+Zone\[\]>\s*=\s*\{([\s\S]*?)\n\}/)
    expect(zones).not.toBeNull()
    const parsed: Record<string, string[]> = {}
    for (const m of zones![1]!.matchAll(/(?:'([^']+)'|([a-zA-Z0-9_-]+))\s*:\s*\[([^\]]*)\]/g)) {
      parsed[m[1] ?? m[2]!] = [...m[3]!.matchAll(/'([^']+)'/g)].map((z) => z[1]!)
    }
    expect(parsed).toEqual(EXPECTED_WRITE_ZONES)
    const guarded = gate.match(/const\s+GUARDED_ZONES\s*:\s*readonly\s+Zone\[\]\s*=\s*\[([^\]]*)\]/)
    expect(guarded).not.toBeNull()
    expect([...guarded![1]!.matchAll(/'([^']+)'/g)].map((z) => z[1])).toEqual(EXPECTED_GUARDED_ZONES)
  })

  it("C3: 'after-update' is an AutoFixIssue and every exhaustive table has it", async () => {
    expect(AUTOFIX_ISSUES_V011).toBe(true)
    expect(issueToSymptom('after-update', 'closes')).toBe('closes')
    expect(issueToSymptom('after-update', 'broken-ui')).toBe('broken-ui')
    // No rule plans for it: even a stray call makes zero steps.
    const scan = sampleScan()
    const plan = buildDeterministicAutoFixPlan(scan, 'after-update', 'p-1', false)
    expect(plan.steps).toEqual([])
    expect(plan.preview.issue).toBe('after-update')
    expect(plan.preview.headline).toBe('Nothing picked to set aside')
    // maker/install.ts reads Patch Day History rows as whole entries.
    const install = scanSource(await readFile(join(MAIN_DIR, 'maker/install.ts'), 'utf8')).code
    const table = install.match(/const\s+AUTO_FIX_ISSUES\s*:[^=]*=\s*\{([\s\S]*?)\}/)
    expect(table).not.toBeNull()
    expect(table![1]).toMatch(/'after-update'\s*:\s*true/)
  })

  it("C3b: 'after-update' never offers AI or prepares consent even with an AI key and no steps", () => {
    const plan = buildDeterministicAutoFixPlan(sampleScan(), 'after-update', 'p-1', true)
    expect(plan.steps).toEqual([])
    expect(plan.preview.canOfferAi).toBe(false)
    expect(plan.preview.aiPreviewText).toBeNull()
    expect(plan.aiConsent).toBeNull()
  })

  it("C4: autofix/handlers.ts VALID_ISSUES does not hold 'after-update'", async () => {
    const source = scanSource(await readFile(join(MAIN_DIR, 'autofix/handlers.ts'), 'utf8')).code
    const match = source.match(/const\s+VALID_ISSUES\s*=\s*new\s+Set<AutoFixIssue>\(\[([\s\S]*?)\]\)/)
    expect(match).not.toBeNull()
    expect([...match![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([
      'crashing',
      'broken-ui',
      'mods-not-showing',
      'world-select-loop',
      'other'
    ])
  })

  it("C5: autofix:preview with issue 'after-update' plans as 'other'", async () => {
    const { ctx } = autoFixContext({ stateDir: await stateDirWith(null) })
    const preview = await autoFixHandlers(ctx)['autofix:preview']({ issue: 'after-update' })
    expect(preview.issue).toBe('other')
  })

  it("C6: autofix:preview never sends an 'after-update' request to AI", async () => {
    const { ctx, sent } = autoFixContext({ stateDir: await stateDirWith(null) })
    const handlers = autoFixHandlers(ctx)
    // No consent at all: nothing is sent.
    const expired = await handlers['autofix:preview']({ issue: 'after-update', useAi: true, aiPreviewId: 'id-1' })
    expect(sent).toEqual([])
    expect(expired.issue).toBe('other')
    // Every preview built for it, with or without a key, is an 'other' preview: no consent is ever made for 'after-update'.
    const shown = await handlers['autofix:preview']({ issue: 'after-update' })
    expect(shown.issue).toBe('other')
    const answered = await handlers['autofix:preview']({ issue: 'after-update', useAi: true, aiPreviewId: shown.planId })
    expect(answered.issue).toBe('other')
    expect(sent.length).toBeLessThanOrEqual(1)
  })

  it('C7: narrowAutoFixPlan only removes steps', () => {
    const plan = heldPlan()
    for (const bad of [[], ['nope'], ['step-1', 'step-1'], [1], 'step-1', null, undefined, ['step-1', 'nope'], [{}]]) {
      expect(narrowAutoFixPlan(plan, bad), JSON.stringify(bad)).toBeNull()
    }
    const cut = narrowAutoFixPlan(plan, ['step-3', 'step-1'])!
    expect(cut.steps.map((s) => s.preview.id)).toEqual(['step-1', 'step-3'])
    expect(cut.preview.steps.map((s) => s.id)).toEqual(['step-1', 'step-3'])
    expect(cut.aiConsent).toBeNull()
    expect([cut.planId, cut.scanId, cut.folderPath, cut.issue]).toEqual([plan.planId, plan.scanId, plan.folderPath, plan.issue])
    expect(cut.steps[0]).toBe(plan.steps[0]) // the same step, not a changed copy
    // The plan it was cut from is unchanged.
    expect(plan.steps).toHaveLength(3)
    expect(plan.aiConsent).not.toBeNull()
    expect(narrowAutoFixPlan(plan, ['step-1', 'step-2', 'step-3'])!.steps).toHaveLength(3)
  })

  describe('C8: autofix:run behaves as before after the runHeldAutoFixPlan extraction', () => {
    it('refuses a missing planId as unknown-finding and an unknown one as file-changed', async () => {
      const { ctx } = autoFixContext({ stateDir: await stateDirWith(null) })
      const run = autoFixHandlers(ctx)['autofix:run']
      expect(await run({} as never)).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } })
      expect(await run({ planId: '' })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } })
      expect(await run({ planId: 'never-given' })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    })

    it('refuses while a 50/50 test runs, and checks that before the planId (a malformed one still reads fifty-fifty-running)', async () => {
      const { ctx } = autoFixContext({ stateDir: await stateDirWith({ phase: 'running' }) })
      const run = autoFixHandlers(ctx)['autofix:run']
      const fifty = { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
      expect(await run({ planId: 'never-given' })).toEqual(fifty)
      expect(await run({} as never)).toEqual(fifty)
      expect(await run(7 as never)).toEqual(fifty)
    })

    it('two queued runs of the same planId give one run and one out-of-date/file-changed', async () => {
      const { ctx } = autoFixContext({ stateDir: await stateDirWith(null) })
      const handlers = autoFixHandlers(ctx)
      const shown = await handlers['autofix:preview']({ issue: 'crashing' })
      exec.outcome = { status: 'done', runId: 'run-1', issue: 'crashing', entries: [], skippedNotes: [], scan: sampleScan() }
      const [first, second] = await Promise.all([handlers['autofix:run']({ planId: shown.planId }), handlers['autofix:run']({ planId: shown.planId })])
      expect(first.status).toBe('done')
      expect(second).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
      expect(exec.calls).toEqual([shown.planId]) // executed once, not twice
    })

    it('keeps the plan after a retryable refusal, so a second click runs it', async () => {
      const { ctx } = autoFixContext({ stateDir: await stateDirWith(null) })
      const handlers = autoFixHandlers(ctx)
      const shown = await handlers['autofix:preview']({ issue: 'crashing' })
      exec.outcome = { status: 'refused', refusal: { why: 'not-started' } }
      expect((await handlers['autofix:run']({ planId: shown.planId })).status).toBe('refused')
      exec.outcome = { status: 'done', runId: 'run-1', issue: 'crashing', entries: [], skippedNotes: [], scan: sampleScan() }
      expect((await handlers['autofix:run']({ planId: shown.planId })).status).toBe('done')
      expect(exec.calls).toEqual([shown.planId, shown.planId])
    })
  })

  it('C9: registers the five patchday channels with exact CHANGING_CHANNELS flags', () => {
    expect(INVOKE_CHANNELS.filter((c) => c.startsWith('patchday:'))).toEqual([...PATCHDAY_CHANNELS])
    expect(Object.fromEntries(PATCHDAY_CHANNELS.map((c) => [c, CHANGING_CHANNELS[c]]))).toEqual({
      'patchday:state': false,
      'patchday:ack': true,
      'patchday:set-aside-preview': false,
      'patchday:set-aside': true,
      'patchday:open-page': false
    })
    expect(INVOKE_CHANNELS).not.toContain('patchday:catalog-note')
  })

  it('C10: when disabled, answers not-ready on every patchday channel without touching any port', async () => {
    const handlers = patchDayHandlers(untouchableContext(), { ready: false })
    const state = await handlers['patchday:state'](undefined)
    expect(state).toEqual({
      ready: false,
      gameVersion: null,
      catalogCheckedFor: null,
      episode: null,
      note: null,
      steps: PATCH_DAY_STEPS.map((id) => ({ id, state: 'not-yet', at: null, runId: null, blockedBy: null }))
    })
    const notReady = { ok: false, refusal: { why: 'not-ready' } }
    expect(await handlers['patchday:ack']({ ack: 'all-done' })).toEqual(notReady)
    expect(await handlers['patchday:ack']('junk' as never)).toEqual(notReady)
    expect(await handlers['patchday:set-aside-preview']({ scanId: 'scan-1' })).toEqual(notReady)
    expect(await handlers['patchday:set-aside']({ scanId: 'scan-1', planId: 'p', stepIds: ['step-1'] })).toEqual(notReady)
    expect(await handlers['patchday:set-aside']({ junk: true } as never)).toEqual(notReady)
    expect(await handlers['patchday:open-page']({ which: 'update-note' })).toBe('not-ready')
    expect(await handlers['patchday:open-page']({ which: 'removal-source', scanId: 's', groupId: 'g' })).toBe('not-ready')
  })

  it('C11: no patchday:* request type has a field named url, path, folder, folderPath or file', async () => {
    expect(OPEN_PAGE_KEYS).toBe(true)
    const source = await readFile(join(MAIN_DIR, '../shared/ipc.ts'), 'utf8')
    const lines = source.split(/\r?\n/).filter((line) => /^\s*'patchday:[a-z-]+'\s*:\s*\{\s*req:/.test(line))
    expect(lines).toHaveLength(PATCHDAY_CHANNELS.length)
    for (const line of lines) {
      const req = line.slice(line.indexOf('req:'), line.indexOf('res:'))
      expect(req, line).not.toMatch(/\b(url|path|folder|folderPath|file|dir)\b/i)
    }
  })

  it('C12: self-tests the patchday source checker against planted violations', () => {
    const planted = [
      "import { writeFile } from 'node:fs/promises'",
      "import * as fs from 'node:fs'",
      'await rename(a, b)',
      "import { runActionNow } from '../safety/actions.ts'",
      "import { isFixCall } from '../fixes/handlers.ts'",
      "import { validateAiAutoFixResponse } from '../autofix/ai-guard.ts'",
      'await ctx.keyStore.send(msg)',
      'const plan = await createAutoFixPlan(ctx, scan, issue)',
      'const plan = buildDeterministicAutoFixPlan(scan, issue, id, false)',
      "const dir = 'Saves'",
      'const looksLikeTray = /^tray\\//i',
      // A page opened with no check, or with only safeWebLink, on every branch (catalog, update-note, removal-source).
      'return ctx.openWeb(entry.url)',
      "const link = safeWebLink(note.sourceUrl)\nif (!link) return 'refused'\nreturn await ctx.openWeb(link.url)",
      "const url = safeWebLink(entry.removalRisk.sourceUrl)?.url\nif (!url) return 'refused'\nreturn await ctx.openWeb(url)",
      "const url = isAllowedStatusUrl(note.sourceUrl)\nreturn await ctx.openWeb(url)",
      "const url = isAllowedStatusUrl(a)\nif (!url) return 'refused'\nreturn await ctx.openWeb(url)\nreturn ctx.openWeb(other)",
      'const { openWeb } = ctx',
      'const open = ctx.openWeb'
    ]
    for (const source of planted) expect(checkPatchDaySource(source), source).not.toEqual([])
    const fine = [
      "import { readFile } from 'node:fs/promises'",
      "import { runHeldAutoFixPlan } from '../autofix/handlers.ts'\nimport { narrowAutoFixPlan } from '../autofix/index.ts'",
      "import { isAllowedStatusUrl } from '../modstatus/catalog.ts'",
      "const url = isAllowedStatusUrl(page)\nif (!url) return 'refused'\nreturn await ctx.openWeb(url)",
      "if (req.which === 'update-note') {\n  const url = isAllowedStatusUrl(note.sourceUrl)\n  if (!url) return 'refused'\n  return await ctx.openWeb(url)\n}\nconst address = isAllowedStatusUrl(entry.sourceUrl)\nif (!address) return 'refused'\nreturn await ctx.openWeb(address)",
      '// a comment may say Saves and Tray\nexport const x = 1'
    ]
    for (const source of fine) expect(checkPatchDaySource(source), source).toEqual([])
  })

  it('C12: every non-test file under src/main/patchday/ keeps the source rules', async () => {
    const files = await collectNonTestTsFiles(PATCHDAY_DIR)
    const rel = files.map((f) => relative(PATCHDAY_DIR, f).replaceAll('\\', '/')).sort()
    for (const expected of ['handlers.ts', 'service.ts']) expect(rel).toContain(expected)
    for (const file of files) {
      const path = relative(PATCHDAY_DIR, file).replaceAll('\\', '/')
      expect(checkPatchDaySource(await readFile(file, 'utf8')), `${path} broke a v0.11.0 source rule`).toEqual([])
    }
  })

  it('C13: the files v0.11.0 must not touch keep their exports and allow/deny bodies', async () => {
    for (const [file, names] of Object.entries(UNTOUCHED_EXPORTS)) {
      const source = await readFile(join(MAIN_DIR, file), 'utf8')
      expect(exportedNames(source), file).toEqual(names)
      expect(scanSource(source).code, `${file} re-exports`).not.toMatch(/\bexport\s*(?:\*|\{)/)
    }
    for (const { file, name, body } of PINNED_BODIES) {
      expect(functionBody(await readFile(join(MAIN_DIR, file), 'utf8'), name), `${file} ${name}`).toBe(body)
    }
  })

  it('C15: the shapes the window sees carry no URL', () => {
    expect([PATCH_FACTS_KEYS, UPDATE_NOTE_KEYS, ROW_KEYS, OPEN_PAGE_KEYS]).toEqual([true, true, true, true])
  })

  it('C16: PATCH_DAY_STEPS, PATCH_DAY_ACKS, HUB_IDS and BANNER_IDS are the frozen lists', () => {
    expect(PATCH_DAY_STEPS).toEqual(['saves-copied', 'set-aside', 'caches-cleared', 'played', 'put-back'])
    expect(PATCH_DAY_ACKS).toEqual(['skip-set-aside', 'skip-caches', 'all-done'])
    expect(HUB_IDS).toEqual(['home', 'patch-day', 'mods-cc', 'saves', 'create', 'history'])
    expect(BANNER_IDS).toEqual([
      'recovery',
      'playsets-interrupted',
      'playsets-mods-off',
      'fifty',
      'play-notice',
      'game-update',
      'app-update',
      'share'
    ])
    expect(ALWAYS_SHOWN_BANNERS).toEqual(['recovery'])
  })
})
