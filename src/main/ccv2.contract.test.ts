// @vitest-environment node
// v0.10.0 contract tests (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §2.4). The runtime swap and prune checks
// named in §2.4 live in safety/actions.test.ts and safety/prune.test.ts; the guard's own tests in
// towniefixer/guard.test.ts.
import { access, readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { CcItem, CcPackage } from '../shared/ccinspector.ts'
import { CC_PERF_READY, TOWNIE_FIXER_READY, type CcPerfState } from '../shared/ccv2.ts'
import { INVOKE_CHANNELS } from '../shared/ipc.ts'
import * as model from '../shared/model.ts'
import { heavyCounts, PERF_OFF, querySnapshotItems, type CcSnapshot } from './ccinspector/snapshot.ts'
import { isFixCall } from './fixes/handlers.ts'
import { CHANGING_CHANNELS } from './ipc.ts'
import type { AppContext, WriteRequest } from './ports.ts'
import { SHIPPED_TOWNIE_FLAGS } from './towniefixer/casp-flags.ts'
import { townieEngine } from './towniefixer/engine/index.ts'
import { mayPatch } from './towniefixer/guard.ts'
import { townieFixerHandlers } from './towniefixer/handlers.ts'

const MAIN_DIR = dirname(fileURLToPath(import.meta.url))
const TOWNIE_DIR = join(MAIN_DIR, 'towniefixer')

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// Type-level snapshot (§2.4): WriteRequest['reason'] is unchanged by v0.10.0 (the v0.9.0 list).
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

// gate.ts as main has it at 1f0cfe5: v0.10.0 adds no zone and widens none.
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
const EXPECTED_JOURNAL_EXPORTS = ['entryFile', 'findEntry', 'readEntry', 'listEntries', 'saveEntry', 'removeEntry', 'removeEntryIfSame']

const TOWNIE_CHANNELS = ['towniefix:state', 'towniefix:preview', 'towniefix:apply', 'towniefix:cancel'] as const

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

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

// ---- The v0.8.0 source scanner and read-only check, copied from ccinspector/contract.test.ts (a test file may not
// ---- import another). The v0.8.0 test walks src/main/ccinspector/**, perf/** included; the self-test below plants
// ---- violations in perf/ shaped code to show the walk would catch them.
const FORBIDDEN_IMPORT_SEGMENTS = /(?:^|\/)(?:safety|fixes|share|maker|themepack|requests)(?:\/|$)/
const FORBIDDEN_IDENTIFIERS = /\b(runGate|runAction|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_CTX_ACCESS =
  /(?:\.\s*|\[\s*['"`])(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_CTX_DESTRUCTURE =
  /\{[^}]*\b(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b[^}]*\}\s*[=:)]/
const FORBIDDEN_SAVES = /saves/i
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

/** Checks a single TypeScript source file against §2 read-only isolation rules. */
function checkReadOnlySource(source: string): string[] {
  const { code, literals, regexes } = scanSource(source)
  const violations: string[] = []

  for (const specifier of findImportSpecifiers(code)) {
    if (FORBIDDEN_IMPORT_SEGMENTS.test(specifier)) {
      violations.push(`forbidden import "${specifier}"`)
    }
  }
  const idMatch = FORBIDDEN_IDENTIFIERS.exec(code)
  if (idMatch) {
    violations.push(`forbidden identifier "${idMatch[1]}"`)
  }
  const propMatch = FORBIDDEN_CTX_ACCESS.exec(code)
  if (propMatch) {
    violations.push(`forbidden write/shell property access "${propMatch[1]}"`)
  }
  const destructureMatch = FORBIDDEN_CTX_DESTRUCTURE.exec(code)
  if (destructureMatch) {
    violations.push(`forbidden write/shell destructuring "${destructureMatch[1]}"`)
  }
  for (const literal of literals) {
    if (FORBIDDEN_SAVES.test(literal)) {
      violations.push('forbidden string literal matching /saves/i')
      break
    }
  }
  for (const rx of regexes) {
    if (FORBIDDEN_SAVES.test(rx)) {
      violations.push('forbidden regex literal matching /saves/i')
      break
    }
  }
  return violations
}

// ---- v0.10.0 townie fixer source rules (§2.4)

const SAFETY_GATE_IMPORT = /(?:^|\/)safety\/gate(?:\.ts)?$/
const FS_MODULE = /^(?:node:)?(?:fs|fs\/promises|original-fs)$/
const FS_WRITE_NAMES = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp|truncate|ftruncate|utimes|lutimes|symlink|link|chmod|chown|createWriteStream|writev?)\b/
const FS_WRITE_CALL = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp|truncate|utimes|lutimes|symlink|createWriteStream)\s*\(/
const SAVES_OR_TRAY = /saves|tray/i

/** The rules for every non-test file under towniefixer/, given its path relative to towniefixer/. */
function checkTownieSource(relPath: string, source: string): string[] {
  const { code, literals, regexes } = scanSource(source)
  const violations: string[] = []
  const inEngine = relPath.startsWith('engine/')
  for (const spec of findImportSpecifiers(code)) {
    if (SAFETY_GATE_IMPORT.test(spec)) violations.push(`imports the gate "${spec}"`)
    if (FS_MODULE.test(spec)) {
      if (inEngine) violations.push(`engine loads an fs module "${spec}"`)
      const named = code.match(new RegExp(`\\bimport\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*['"\`]${spec.replace(/[/]/g, '\\/')}['"\`]`))
      if (!named || FS_WRITE_NAMES.test(named[1]!)) violations.push(`fs write import from "${spec}"`)
    }
    if (inEngine && /(?:^|\/)fs-read(?:\.ts)?$/.test(spec)) violations.push(`engine loads a file reader "${spec}"`)
    if (inEngine && /(?:^|\/)safety(?:\/|$)/.test(spec)) violations.push(`engine loads the safety core "${spec}"`)
    if (relPath === 'engine/verify.ts' && /(?:^|\/)patch(?:\.ts)?$/.test(spec)) violations.push('verify.ts imports patch.ts')
  }
  const writeCall = FS_WRITE_CALL.exec(code)
  if (writeCall) violations.push(`fs write call "${writeCall[1]}("`)
  if (relPath !== 'service.ts' && /\brunAction\b/.test(code)) violations.push('names runAction outside service.ts')
  if (inEngine && /\bctx\b/.test(code)) violations.push('engine names ctx')
  if (literals.some((text) => SAVES_OR_TRAY.test(text))) violations.push('a string matches /saves|tray/i')
  if (regexes.some((text) => SAVES_OR_TRAY.test(text))) violations.push('a regex matches /saves|tray/i')
  return violations
}

/** A context whose every property throws: a handler that touches any port fails the test. */
function untouchableContext(): AppContext {
  return new Proxy({} as AppContext, {
    get(_target, prop) {
      throw new Error(`a towniefix handler touched ctx.${String(prop)} while the fixer is not ready`)
    }
  })
}

function smallSnapshot(perf: CcPerfState): CcSnapshot {
  const pkg: CcPackage = {
    id: 'p0',
    relPath: 'CC/lamp.package',
    groupId: 'file:lamp',
    groupLabel: 'CC',
    groupFileCount: 1,
    bytes: 10,
    read: 'ok',
    itemCount: 1,
    health: [],
    trayUse: 'unknown',
    setAside: false,
    perf: null
  }
  const item: CcItem = { id: 'i0', kind: 'cas', name: 'Lamp', instance: '0x1', packageId: 'p0', health: [], trayUse: 'unknown', hasThumb: false, perf: null }
  return {
    summary: {
      snapshotId: '20261206-100000-0001',
      scanId: 'scan-1',
      builtAt: '2026-12-06T10:00:00.000Z',
      packages: 1,
      items: 1,
      trayItems: 0,
      skipped: 0,
      truncated: false,
      health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
      meshCheck: { state: 'on' },
      notInTray: { state: 'on' },
      notInTrayPackages: 0,
      perf,
      ...heavyCounts([pkg])
    },
    simsFolderPath: 'C:\\Sims',
    packages: [pkg],
    items: [item],
    trayItems: [],
    packageById: new Map([[pkg.id, pkg]]),
    packageRelPathById: new Map([[pkg.id, pkg.relPath]]),
    itemThumbById: new Map(),
    trayThumbPathsById: new Map(),
    trayItemIdsById: new Map(),
    eaIndex: null
  }
}

describe('v0.10.0 contract (§2.4)', () => {
  it('keeps WriteRequest["reason"], WRITE_ZONES and GUARDED_ZONES in gate.ts, and the journal.ts exports, unchanged', async () => {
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

    const journal = scanSource(await readFile(join(MAIN_DIR, 'safety/journal.ts'), 'utf8')).code
    const exported = [...journal.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1])
    expect(exported).toEqual(EXPECTED_JOURNAL_EXPORTS)
    expect(journal).not.toMatch(/\bexport\s*(?:\*|\{)/)
  })

  it('ships the performance check on, the townie fixer off, and the flag table empty (v0.10.0 Release)', () => {
    expect([CC_PERF_READY, TOWNIE_FIXER_READY]).toEqual([true, false])
    expect([model.CC_PERF_READY, model.TOWNIE_FIXER_READY]).toEqual([true, false])
    expect(SHIPPED_TOWNIE_FLAGS).toEqual([])
  })

  it('answers not-ready on every towniefix channel without touching any port', async () => {
    const handlers = townieFixerHandlers(untouchableContext())
    expect(await handlers['towniefix:state'](undefined)).toEqual({ ready: false, busy: false, lastEntryId: null })
    expect(await handlers['towniefix:preview']({ snapshotId: '20261206-100000-0001' })).toEqual({ ok: false, refusal: { why: 'not-ready' } })
    expect(await handlers['towniefix:preview']('not a request' as never)).toEqual({ ok: false, refusal: { why: 'not-ready' } })
    expect(await handlers['towniefix:apply']({ snapshotId: '20261206-100000-0001', previewId: '20261206-100001-0002' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await handlers['towniefix:apply']({ junk: true } as never)).toEqual({ ok: false, refusal: { why: 'not-ready' } })
    expect(await handlers['towniefix:cancel'](undefined)).toEqual({ status: 'not-ready' })
  })

  it('switched on with the empty shipped table, apply still answers not-ready and asks neither recovery nor 50/50', async () => {
    const touched = new Set<string>()
    const ctx = new Proxy({} as AppContext, {
      get(_target, prop) {
        touched.add(String(prop))
        if (prop === 'paths') return { stateDir: join(MAIN_DIR, '__no_such_state_dir__') }
        throw new Error(`apply touched ctx.${String(prop)}`)
      }
    })
    const handlers = townieFixerHandlers(ctx, { enabled: true })
    expect(await handlers['towniefix:apply']({ snapshotId: '20261206-100000-0001', previewId: '20261206-100001-0002' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    // Only the saved folder is read (it is read before the guard runs); no recovery, 50/50, scan or clock question.
    expect([...touched]).toEqual(['paths'])
    expect(await handlers['towniefix:preview']({ snapshotId: '20261206-100000-0001' })).toEqual({ ok: false, refusal: { why: 'not-ready' } })
    expect(await handlers['towniefix:preview']({ snapshotId: 'BAD' })).toEqual({ ok: false, refusal: { why: 'bad-request' } })
  })

  // Contract amendment (PR-2): the stub answered every file as one unread CAS part; the real engine reads the file and
  // answers a 64-byte file that holds no DBPF header as header 'bad', which mayPatch skips as 'damaged'.
  it('the engine skips a file it cannot read and, with the shipped table, never patches', () => {
    const table = [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x44 }]
    const facts = townieEngine.facts(new Uint8Array(64), { state: 'unavailable' }, table)
    expect(facts.header).toBe('bad')
    expect(mayPatch({ relPath: 'CC/lamp.package', link: false, bytes: 64, file: facts, table })).toBe('damaged')
    expect(townieEngine.patch(new Uint8Array(0), SHIPPED_TOWNIE_FLAGS)).toEqual({ ok: false })
    const report = townieEngine.verify(new Uint8Array(0), new Uint8Array(0), SHIPPED_TOWNIE_FLAGS)
    expect(Object.values(report).filter((v) => v === true)).toEqual([])
  })

  it('refuses a weight filter and the heaviest sort as bad-request while summary.perf is not on', () => {
    for (const perf of [PERF_OFF, { state: 'off', why: 'cancelled' }, { state: 'off', why: 'error' }] as CcPerfState[]) {
      const snap = smallSnapshot(perf)
      expect(querySnapshotItems(snap, 0, 10, { weight: 'heavy' })).toBeNull()
      expect(querySnapshotItems(snap, 0, 10, { weight: 'very-heavy' })).toBeNull()
      expect(querySnapshotItems(snap, 0, 10, undefined, 'heaviest')).toBeNull()
      expect(querySnapshotItems(snap, 0, 10)?.total).toBe(1)
    }
    const on = smallSnapshot({ state: 'on', partial: false })
    expect(querySnapshotItems(on, 0, 10, { weight: 'heavy' })?.total).toBe(0)
    expect(querySnapshotItems(on, 0, 10, undefined, 'heaviest')?.total).toBe(1)
  })

  it('registers the four towniefix channels, and only towniefix:apply counts as a change', () => {
    for (const channel of TOWNIE_CHANNELS) expect(INVOKE_CHANNELS).toContain(channel)
    expect(Object.fromEntries(TOWNIE_CHANNELS.map((c) => [c, CHANGING_CHANNELS[c]]))).toEqual({
      'towniefix:state': false,
      'towniefix:preview': false,
      'towniefix:apply': true,
      'towniefix:cancel': false
    })
    expect(CHANGING_CHANNELS['ccinspector:items']).toBe(false)
  })

  it('self-tests the townie source checker against planted violations', () => {
    const planted: [string, string][] = [
      ['files.ts', "import { runGate } from '../safety/gate.ts'"],
      ['files.ts', "import { runGate } from '../safety/gate'"],
      ['store.ts', "import { writeFile } from 'node:fs/promises'"],
      ['store.ts', "import { readFile, rename } from 'fs/promises'"],
      ['store.ts', "import * as fs from 'node:fs'"],
      ['store.ts', "import { open } from 'node:fs/promises'\nawait h.truncate(0)"],
      ['store.ts', 'await unlink(path)'],
      ['handlers.ts', 'await ctx.safety.runAction(plan)'],
      ['files.ts', "const { runAction } = ctx.safety"],
      ['engine/raw.ts', "import { lstat } from 'node:fs/promises'"],
      ['engine/raw.ts', "import { openForRead } from '../../fs-read.ts'"],
      ['engine/raw.ts', "import { oneAtATime } from '../../safety/lock.ts'"],
      ['engine/patch.ts', 'export function patch(ctx: unknown) { return ctx }'],
      ['engine/verify.ts', "import { patchCasp } from './patch.ts'"],
      ['engine/verify.ts', "import { patchCasp } from './patch'"],
      ['service.ts', "const dir = 'Saves'"],
      ['service.ts', "const dir = '\\x54ray'"],
      ['service.ts', 'const looksLikeTray = /^tray\\//i'],
      ['engine/raw.ts', 'const t = `${a}/Saves/${b}`']
    ]
    for (const [file, source] of planted) {
      expect(checkTownieSource(file, source), `${file}: ${source}`).not.toEqual([])
    }
    const fine: [string, string][] = [
      ['files.ts', "import { lstat } from 'node:fs/promises'"],
      ['files.ts', "import { openForRead } from '../fs-read.ts'\nimport { freeBytes } from '../safety/disk.ts'"],
      ['service.ts', 'await ctx.safety.runAction(plan) // the one write path'],
      ['engine/raw.ts', "import { inflateSync } from 'node:zlib'"],
      ['engine/verify.ts', "import type { StagedReport } from '../engine-api.ts'"],
      ['guard.ts', '// a comment may say Saves and Tray\nexport const x = 1']
    ]
    for (const [file, source] of fine) {
      expect(checkTownieSource(file, source), `${file}: ${source}`).toEqual([])
    }
  })

  it('every non-test file under towniefixer/ keeps the §2.4 source rules', async () => {
    const files = await collectNonTestTsFiles(TOWNIE_DIR)
    const rel = files.map((f) => relative(TOWNIE_DIR, f).replaceAll('\\', '/')).sort()
    for (const expected of ['casp-flags.ts', 'engine-api.ts', 'engine/index.ts', 'guard.ts', 'handlers.ts', 'service.ts']) {
      expect(rel).toContain(expected)
    }
    for (const file of files) {
      const path = relative(TOWNIE_DIR, file).replaceAll('\\', '/')
      expect(checkTownieSource(path, await readFile(file, 'utf8')), `${path} broke a §2.4 rule`).toEqual([])
    }
    // verify.ts is PR-2's; once it exists, the rule above holds for it too.
    if (await exists(join(TOWNIE_DIR, 'engine/verify.ts'))) expect(rel).toContain('engine/verify.ts')
  })

  it('the v0.8.0 read-only walk covers perf/, and catches what a planted perf/ file would do', async () => {
    const ccFiles = (await collectNonTestTsFiles(join(MAIN_DIR, 'ccinspector'))).map((f) =>
      relative(join(MAIN_DIR, 'ccinspector'), f).replaceAll('\\', '/')
    )
    expect(ccFiles).toContain('perf/index.ts')
    const planted = [
      "import { runGate } from '../../safety/gate.ts'",
      "import { runAction } from '../../safety/index.ts'",
      'export async function measure(ctx: Ctx) { return ctx.safety.undo(id) }',
      "const p = join(folder, 'Saves')",
      "import { applyFix } from '../../fixes/index.ts'"
    ]
    for (const source of planted) expect(checkReadOnlySource(source), source).not.toEqual([])
    expect(checkReadOnlySource(await readFile(join(MAIN_DIR, 'ccinspector/perf/index.ts'), 'utf8'))).toEqual([])
  })

  it("keeps 'townie-fix' out of FIX_IDS, so the window cannot reach it through fix:apply", async () => {
    expect(isFixCall({ via: 'finding', findingId: 'x', fix: 'townie-fix' })).toBe(false)
    const source = scanSource(await readFile(join(MAIN_DIR, 'fixes/handlers.ts'), 'utf8')).code
    const match = source.match(/const\s+FIX_IDS\b[^=]*=\s*\[([\s\S]*?)\]/)
    expect(match).not.toBeNull()
    expect(match![1]).not.toContain('townie-fix')
  })

  it('towniefix:apply calls refusalBeforeChange before anything else', async () => {
    const source = scanSource(await readFile(join(TOWNIE_DIR, 'handlers.ts'), 'utf8')).code
    const pattern = new RegExp(
      `['"]towniefix:apply['"]\\s*\\([^)]*\\)[^{]*\\{\\s*(?:return\\s+oneAtATime\\([^,]+,\\s*async\\s*\\(\\)\\s*=>\\s*\\{\\s*)?(?:const\\s+\\w+\\s*=\\s*)?await\\s+refusalBeforeChange\\(`
    )
    expect(source).toMatch(pattern)
    // The same check refuses a handler that asks anything first.
    expect("'towniefix:apply'(req) { return oneAtATime(ctx, async () => { await ctx.startupRecovery(); const r = await refusalBeforeChange(d)").not.toMatch(pattern)
  })
})
