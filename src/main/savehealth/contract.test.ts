// @vitest-environment node
// v1.0.0 Tier 1a Save Health ironclad contract test (v100-fable-07-save-health.md §2, §5.3).
// Enforces that every shipped file under src/main/savehealth/ uses ONLY `readdir` and `lstat`
// from `node:fs/promises`, never opens/reads/hashes any file, never follows symlinks via `stat(`,
// never writes anything, and never touches the write gate or mutating services.
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SAVE_HEALTH_CAPS } from './types.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))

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
  return out.sort()
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'void',
  'delete',
  'throw',
  'yield',
  'await'
])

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
 * Strips comments and decodes string/template escapes while tracking nested template expressions
 * and regex boundaries (following the repo's scanSource pattern in ccinspector/contract.test.ts).
 */
function scanSource(source: string): { code: string; literals: string[] } {
  const codeOut: string[] = []
  const literals: string[] = []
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
      let inClass = false
      i += 1
      while (i < source.length && source[i] !== '\n') {
        const rc = source[i]!
        if (rc === '\\' && i + 1 < source.length) {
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
        i += 1
      }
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

  return { code: codeOut.join(''), literals }
}

interface ParsedImport {
  specifier: string
  clause: string | undefined
}

function findImports(code: string): ParsedImport[] {
  const found: ParsedImport[] = []
  const seen = new Set<number>()
  const add = (specifier: string, clause: string | undefined, at: number) => {
    if (seen.has(at)) return
    seen.add(at)
    found.push({ specifier, clause })
  }
  const withClause = /\b(?:import|export)\b\s*((?:(?!\b(?:import|export)\b)[^'"`;])*?)\s*\bfrom\s*(['"`])([^'"`]*)\2/g
  for (const m of code.matchAll(withClause)) {
    const at = m.index + m[0].lastIndexOf(m[2]! + m[3]! + m[2]!)
    add(m[3]!, m[1]!.trim(), at)
  }
  for (const m of code.matchAll(/\bfrom\s*(['"`])([^'"`]*)\1/g)) {
    add(m[2]!, undefined, m.index + m[0].indexOf(m[1]!))
  }
  for (const m of code.matchAll(/\bimport\s*\(\s*(['"`])([^'"`]*)\1/g)) {
    add(m[2]!, undefined, m.index + m[0].indexOf(m[1]!))
  }
  for (const m of code.matchAll(/\bimport\s*(['"`])([^'"`]*)\1/g)) {
    add(m[2]!, undefined, m.index + m[0].indexOf(m[1]!))
  }
  return found
}

const ALLOWED_FS_SPECIFIER = 'node:fs/promises'
const ANY_FS_SPECIFIER = /^(?:node:)?(?:fs|fs\/promises|original-fs)$/
const ALLOWED_FS_NAMES = new Set(['readdir', 'lstat'])
const NAMED_IMPORT_ITEM = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*)?$/

const FORBIDDEN_IMPORT_SEGMENTS =
  /(?:^|\/)(?:safety|fixes|share|fs-read|inventory\/dbpf|savecopies\/index|savecopies\/put-back|child_process|worker_threads|vm)(?:\.ts)?(?:\/|$)/

const FORBIDDEN_READ_IDENTIFIERS =
  /\b(readFile|readFileSync|open|openSync|openForRead|createReadStream|sha256File|statSync|fstat|fstatSync|readlink|readlinkSync|realpath|realpathSync)\b/
// Ban calling or referencing `stat` (standalone `stat(...)`, member `.stat`, or bracket `['stat']`) — must use `lstat`.
const FORBIDDEN_STAT_CALL = /(?:\bstat\s*\(|(?:\.\s*|\[\s*['"`])stat\b)/

const FORBIDDEN_WRITE_IDENTIFIERS =
  /\b(writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|mkdir|mkdirSync|rm|rmSync|rmdir|rmdirSync|truncate|truncateSync|ftruncate|utimes|utimesSync|lutimes|chmod|chmodSync|chown|chownSync|symlink|symlinkSync|link|linkSync|createWriteStream)\b/

const FORBIDDEN_GATE_OR_MUTATION = /\b(runGate|runAction|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_GATE_RUN = /\bgate\s*(?:\.\s*run|\[\s*['"`]run['"`]\s*\])/
const FORBIDDEN_CTX_ACCESS =
  /(?:\.\s*|\[\s*['"`])(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_CTX_DESTRUCTURE =
  /\{[^}]*\b(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b[^}]*\}\s*[=:)]/

const FORBIDDEN_ESCAPE_HATCHES = /\b(require|eval|Function|getBuiltinModule|createRequire)\b/
const FORBIDDEN_DYNAMIC_IMPORT = /\bimport\s*\(\s*(?!(?:'[^'`"\\]*'|"[^'`"\\]*")\s*\))/
const FORBIDDEN_FS_STRING = /^(?:node:)?(?:fs|fs\/promises|original-fs|child_process)$/

/** Checks a single non-test source file in src/main/savehealth/ against Tier 1a ironclad rules. */
export function checkSaveHealthSource(source: string): string[] {
  const { code, literals } = scanSource(source)
  const violations: string[] = []
  const imports = findImports(code)
  const importedSpecifiers = new Set(imports.map((imp) => imp.specifier))

  for (const imp of imports) {
    if (ANY_FS_SPECIFIER.test(imp.specifier)) {
      if (imp.specifier !== ALLOWED_FS_SPECIFIER) {
        violations.push(`fs import must use "${ALLOWED_FS_SPECIFIER}", not "${imp.specifier}"`)
        continue
      }
      const named = imp.clause?.match(/^(?:type\s+)?\{([^}]*)\}$/)
      if (!named) {
        violations.push(`fs import from "${imp.specifier}" must use named imports only`)
        continue
      }
      for (const part of named[1]!.split(',')) {
        const trimmed = part.trim()
        if (trimmed === '') continue
        const parsed = trimmed.match(NAMED_IMPORT_ITEM)
        if (!parsed) {
          violations.push(`unreadable fs import item "${trimmed}"`)
          continue
        }
        const name = parsed[1]!
        if (!ALLOWED_FS_NAMES.has(name)) {
          violations.push(`forbidden fs import "${name}" (only readdir and lstat are allowed)`)
        }
      }
    }

    if (FORBIDDEN_IMPORT_SEGMENTS.test(imp.specifier)) {
      violations.push(`forbidden import "${imp.specifier}"`)
    }
  }

  for (const lit of literals) {
    if (FORBIDDEN_FS_STRING.test(lit) && !importedSpecifiers.has(lit)) {
      violations.push(`forbidden fs/process module string literal "${lit}"`)
    }
  }

  const readMatch = FORBIDDEN_READ_IDENTIFIERS.exec(code)
  if (readMatch) violations.push(`forbidden file-read identifier "${readMatch[1]}"`)

  if (FORBIDDEN_STAT_CALL.test(code)) {
    violations.push('forbidden stat() call (must use lstat so symlinks are never followed)')
  }

  const writeMatch = FORBIDDEN_WRITE_IDENTIFIERS.exec(code)
  if (writeMatch) violations.push(`forbidden file-write identifier "${writeMatch[1]}"`)

  if (FORBIDDEN_GATE_RUN.test(code)) {
    violations.push('forbidden gate.run call')
  }

  const gateIdMatch = FORBIDDEN_GATE_OR_MUTATION.exec(code)
  if (gateIdMatch) violations.push(`forbidden mutating identifier "${gateIdMatch[1]}"`)

  const ctxPropMatch = FORBIDDEN_CTX_ACCESS.exec(code)
  if (ctxPropMatch) violations.push(`forbidden ctx property access "${ctxPropMatch[1]}"`)

  const ctxDestructureMatch = FORBIDDEN_CTX_DESTRUCTURE.exec(code)
  if (ctxDestructureMatch) violations.push(`forbidden ctx destructuring "${ctxDestructureMatch[1]}"`)

  const escapeMatch = FORBIDDEN_ESCAPE_HATCHES.exec(code)
  if (escapeMatch) violations.push(`forbidden dynamic loader "${escapeMatch[1]}"`)

  if (FORBIDDEN_DYNAMIC_IMPORT.test(code)) {
    violations.push('forbidden computed dynamic import()')
  }

  return violations
}

describe('v1.0.0 Tier 1a Save Health ironclad contract (§2, §5.3)', () => {
  it('keeps SAVE_HEALTH_CAPS positive and consistent with CORE_CAPS cloudMinBytes', () => {
    expect(SAVE_HEALTH_CAPS.cloudMinBytes).toBe(65_536)
    expect(SAVE_HEALTH_CAPS.dropRatio).toBeGreaterThan(0)
    expect(SAVE_HEALTH_CAPS.dropRatio).toBeLessThan(1)
    expect(SAVE_HEALTH_CAPS.dropOlderMinBytes).toBe(4 * 1024 * 1024)
    expect(SAVE_HEALTH_CAPS.jumpRatio).toBeGreaterThan(1)
    expect(SAVE_HEALTH_CAPS.jumpMinDeltaBytes).toBe(25 * 1024 * 1024)
    expect(SAVE_HEALTH_CAPS.slowGrowthRatio).toBeGreaterThanOrEqual(2)
    expect(SAVE_HEALTH_CAPS.slowGrowthMinDays).toBe(30)
  })

  it('self-tests the source checker against file reads, writes, stat(), gate.run, and evasions', () => {
    const planted: string[] = [
      // File reads
      "import { readFile } from 'node:fs/promises'",
      "import { open } from 'node:fs/promises'",
      "import { createReadStream } from 'node:fs'",
      "import { openForRead } from '../fs-read.ts'",
      "import { sha256File } from '../safety/hash.ts'",
      'const digest = await sha256File(path)',
      'const content = await readFile(path)',
      "const fh = await open(path, 'r')",
      'const stream = createReadStream(path)',
      // stat() following symlinks
      "import { stat } from 'node:fs/promises'",
      'const info = await stat(path)',
      'const info = await port.stat(path)',
      'const fn = port.stat',
      "const info = await port['stat'](path)",
      // Non-node:fs/promises or namespace imports
      "import { readdir } from 'fs/promises'",
      "import * as fs from 'node:fs/promises'",
      "const m = await import('node:fs')",
      "const name = 'node:fs/promises'",
      // File writes
      "import { writeFile } from 'node:fs/promises'",
      'await writeFile(p, data)',
      'await unlink(p)',
      'await rename(a, b)',
      'await copyFile(a, b)',
      'await mkdir(dir, { recursive: true })',
      'await rm(p, { force: true })',
      // Gate & mutating services
      'await gate.run(req)',
      'await ctx.gate.run(req)',
      "await ctx['gate'].run(req)",
      'await ctx[`gate`].run(req)',
      'const { gate } = ctx',
      'function f({ safety }: Ctx) { return safety }',
      "import { runGate } from '../safety/gate.ts'",
      "import { applyFix } from '../fixes/index.ts'",
      "import { makeSaveCopy } from '../savecopies/index.ts'",
      "import { putSaveBack } from '../savecopies/put-back.ts'",
      "import { readDbpfSummary } from '../inventory/dbpf.ts'",
      'const fsMod = require("fs")',
      'await import(modName)'
    ]

    for (const sample of planted) {
      expect(checkSaveHealthSource(sample), `expected violation for: ${sample}`).not.toEqual([])
    }

    // Unicode/hex escape evasion of 'node:fs'
    expect(checkSaveHealthSource("const s = 'node:\\x66s'")).not.toEqual([])
    expect(checkSaveHealthSource("const s = 'node:\\u0066s'")).not.toEqual([])

    // Clean Tier 1a code passes cleanly
    const clean = [
      "import { lstat, readdir } from 'node:fs/promises'\nimport { join } from 'node:path'\nexport async function ok(dir: string) { const names = await readdir(dir); return Promise.all(names.map((n) => lstat(join(dir, n)))) }",
      '// Comment mentioning readFile, open, stat(, writeFile, gate.run is ignored\nexport const SAFE = 1',
      "import type { SaveCopy } from '../../shared/model.ts'\nexport const count = (c: SaveCopy[]) => c.length"
    ]
    for (const sample of clean) {
      expect(checkSaveHealthSource(sample), `unexpected violation for clean code: ${sample}`).toEqual([])
    }
  })

  it('enforces stat-only read-only isolation across every non-test file under src/main/savehealth/', async () => {
    const files = await collectNonTestTsFiles(THIS_DIR)
    expect(files.length).toBeGreaterThan(0)

    const rels = files.map((f) => relative(THIS_DIR, f).replaceAll('\\', '/'))
    expect(rels).toContain('index.ts')
    expect(rels).toContain('list.ts')
    expect(rels).toContain('series.ts')
    expect(rels).toContain('cloud.ts')
    expect(rels).toContain('types.ts')

    for (const file of files) {
      const rel = relative(THIS_DIR, file).replaceAll('\\', '/')
      const source = await readFile(file, 'utf8')
      expect(checkSaveHealthSource(source), `${rel} broke Tier 1a ironclad contract`).toEqual([])
    }
  })
})
