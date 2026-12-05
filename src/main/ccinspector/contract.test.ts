// @vitest-environment node
// v0.8.0 CC Inspector contract tests (docs/plan/v0.8.0-cc-inspector.md §2, §3, §5, §8).
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CC_CAPS, CC_READ_TYPES, CC_TYPES } from '../../shared/ccinspector.ts'
import { INVOKE_CHANNELS } from '../../shared/ipc.ts'
import { CC_INSPECTOR_READY } from '../../shared/model.ts'
import { THEMEPACK_OBJECT_TYPES, THEMEPACK_STBL_TYPE } from '../../shared/themepack.ts'
import { CHANGING_CHANNELS } from '../ipc.ts'
import { RESOURCE_TYPES } from '../studio3d/package/types.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))

const CC_CHANNELS = [
  'ccinspector:status',
  'ccinspector:build',
  'ccinspector:cancel',
  'ccinspector:items',
  'ccinspector:tray',
  'ccinspector:thumbnail'
] as const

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

describe('v0.8.0 CC Inspector contract (§2, §3, §5)', () => {
  it('ships CC_INSPECTOR_READY enabled in v0.8.0 after live-PC §9 passed', () => {
    expect(CC_INSPECTOR_READY).toBe(true)
  })

  it('registers every ccinspector:* channel in INVOKE_CHANNELS and sets CHANGING_CHANNELS to false', () => {
    for (const channel of CC_CHANNELS) {
      expect(INVOKE_CHANNELS).toContain(channel)
      expect(CHANGING_CHANNELS[channel]).toBe(false)
    }
  })

  it('keeps CC_TYPES distinct and aligned with THEMEPACK and Studio 3D resource type IDs', () => {
    const values = Object.values(CC_TYPES)
    expect(new Set(values).size).toBe(values.length)
    for (const v of values) {
      expect(Number.isInteger(v) && v >= 0 && v <= 0xffffffff).toBe(true)
    }
    expect(CC_TYPES.COBJ).toBe(THEMEPACK_OBJECT_TYPES.COBJ)
    expect(CC_TYPES.OBJD).toBe(THEMEPACK_OBJECT_TYPES.OBJD)
    expect(CC_TYPES.MODL).toBe(THEMEPACK_OBJECT_TYPES.MODL)
    expect(CC_TYPES.MLOD).toBe(THEMEPACK_OBJECT_TYPES.MLOD)
    expect(CC_TYPES.STBL).toBe(THEMEPACK_STBL_TYPE)
    expect(CC_TYPES.COBJ).toBe(RESOURCE_TYPES.COBJ)
    expect(CC_TYPES.OBJD).toBe(RESOURCE_TYPES.OBJD)
    expect(CC_TYPES.MODL).toBe(RESOURCE_TYPES.MODL)
    expect(CC_TYPES.MLOD).toBe(RESOURCE_TYPES.MLOD)
    expect(CC_TYPES.STBL).toBe(RESOURCE_TYPES.STBL)
    for (const t of CC_READ_TYPES) {
      expect(values).toContain(t)
    }
  })

  it('keeps memory and concurrency caps positive and bounded', () => {
    expect(CC_CAPS.maxConcurrentReaders).toBe(2)
    expect(CC_CAPS.maxResourceBytes).toBe(8 * 1024 * 1024)
    expect(CC_CAPS.maxMissingMeshShare).toBeGreaterThan(0)
    expect(CC_CAPS.maxMissingMeshShare).toBeLessThan(1)
  })

  it('self-tests the §2 source checker against evasion tricks and indirect write routes', () => {
    expect(checkReadOnlySource("const a = '\\x53aves'")).not.toEqual([])
    expect(checkReadOnlySource("const a = '\\u0053aves'")).not.toEqual([])
    expect(checkReadOnlySource("const a = '\\u{53}aves'")).not.toEqual([])
    expect(checkReadOnlySource('const re = /^Saves\\//')).not.toEqual([])
    expect(checkReadOnlySource('function f(p: string) { return /saves/i.test(p) }')).not.toEqual([])
    expect(checkReadOnlySource("function f() { return /'/; }\nconst b = 'Saves'")).not.toEqual([])
    expect(checkReadOnlySource('const re = /["\']/; const b = "Saves"')).not.toEqual([])
    expect(checkReadOnlySource('const t = `a ${`b`} Saves`')).not.toEqual([])
    expect(checkReadOnlySource('ctx.gate.run(req)')).not.toEqual([])
    expect(checkReadOnlySource('ctx["safety"].undo(id)')).not.toEqual([])
    expect(checkReadOnlySource('ctx[ `gate` ].run(req)')).not.toEqual([])
    expect(checkReadOnlySource("ctx[ 'gate' ].run(req)")).not.toEqual([])
    expect(checkReadOnlySource('const { fixes } = ctx')).not.toEqual([])
    expect(checkReadOnlySource('function f({ gate }: Ctx) { return gate }')).not.toEqual([])
    expect(checkReadOnlySource('const f = ({ safety }) => safety')).not.toEqual([])
    expect(checkReadOnlySource("import { runAction } from '../safety/index.ts'")).not.toEqual([])
    expect(checkReadOnlySource('import(`../safety/gate.ts`)')).not.toEqual([])
    expect(checkReadOnlySource("import { applyFix } from '../fixes/index.ts'")).not.toEqual([])
    expect(checkReadOnlySource("import { createShare } from '../share/index.ts'")).not.toEqual([])
    expect(checkReadOnlySource("import { openForRead } from '../fs-read.ts'\nexport const x = 'Tray'")).toEqual([])
  })

  it('enforces §2 read-only isolation across every non-test file under src/main/ccinspector/', async () => {
    const files = await collectNonTestTsFiles(THIS_DIR)
    expect(files.length).toBeGreaterThan(0)

    for (const file of files) {
      const rel = relative(THIS_DIR, file)
      const source = await readFile(file, 'utf8')
      expect(checkReadOnlySource(source), `${rel} violated §2 read-only rules`).toEqual([])
    }
  })
})
