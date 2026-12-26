// @vitest-environment node
// Source-level read-only isolation contract for src/main/cleanup/analyzers/**.
// Asserts zero writes, zero gate.run, zero /saves|tray/i references, and zero guard.ts edits or imports.
import { access, readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const CLEANUP_ROOT = dirname(THIS_DIR)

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

const FORBIDDEN_IMPORT_MODULES =
  /^(?:(?:node:)?(?:fs|fs\/promises|child_process|original-fs)|.*(?:^|\/)(?:safety|fixes|share|maker|themepack|requests)(?:\/|$)|.*(?:^|\/)guard(?:\.tsx?)?$)/
const FORBIDDEN_IDENTIFIERS =
  /\b(runGate|runAction|writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rename|renameSync|copyFile|copyFileSync|mkdir|mkdirSync|truncate|truncateSync|chmod|chown|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_GATE_RUN = /\bgate\s*(?:\.\s*run\b|\[\s*['"`]run['"`]\s*\])/
const FORBIDDEN_CTX_ACCESS =
  /(?:\.\s*|\[\s*['"`])(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b/
const FORBIDDEN_CTX_DESTRUCTURE =
  /\{[^}]*\b(gate|safety|fixes|share|keyStore|updater|pickImage|reveal|openWeb|openGame|pickFolder)\b[^}]*\}\s*[=:)]/
const FORBIDDEN_SAVES_OR_TRAY = /saves|tray/i
const FORBIDDEN_GUARD_REF = /\bguard\.ts\b/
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

function checkAnalyzerReadOnlySource(source: string): string[] {
  const { code, literals, regexes } = scanSource(source)
  const violations: string[] = []

  for (const specifier of findImportSpecifiers(code)) {
    if (FORBIDDEN_IMPORT_MODULES.test(specifier)) {
      violations.push(`forbidden import "${specifier}"`)
    }
  }
  const idMatch = FORBIDDEN_IDENTIFIERS.exec(code)
  if (idMatch) {
    violations.push(`forbidden write/shell identifier "${idMatch[1]}"`)
  }
  if (FORBIDDEN_GATE_RUN.test(code)) {
    violations.push('forbidden gate.run invocation')
  }
  const propMatch = FORBIDDEN_CTX_ACCESS.exec(code)
  if (propMatch) {
    violations.push(`forbidden property access "${propMatch[1]}"`)
  }
  const destructureMatch = FORBIDDEN_CTX_DESTRUCTURE.exec(code)
  if (destructureMatch) {
    violations.push(`forbidden destructuring "${destructureMatch[1]}"`)
  }
  if (FORBIDDEN_GUARD_REF.test(source)) {
    violations.push('forbidden guard.ts reference')
  }
  if (FORBIDDEN_SAVES_OR_TRAY.test(source)) {
    violations.push('forbidden /saves|tray/i reference in source')
  }
  for (const literal of literals) {
    if (FORBIDDEN_SAVES_OR_TRAY.test(literal)) {
      violations.push('forbidden /saves|tray/i string literal')
      break
    }
  }
  for (const rx of regexes) {
    if (FORBIDDEN_SAVES_OR_TRAY.test(rx)) {
      violations.push('forbidden /saves|tray/i regex literal')
      break
    }
  }
  return violations
}

describe('v0.12.0 cleanup/analyzers read-only isolation contract', () => {
  it('self-tests the source checker against evasion tricks, gate.run, writes, and guard.ts imports', () => {
    expect(checkAnalyzerReadOnlySource("const a = '\\x53aves'")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("const a = '\\u0054ray'")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource('const re = /tray/i')).not.toEqual([])
    expect(checkAnalyzerReadOnlySource('gate.run(req)')).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("ctx['gate'].run(req)")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("import { writeFile } from 'node:fs/promises'")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("import { runAction } from '../../safety/index.ts'")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("import { guard } from '../guard.ts'")).not.toEqual([])
    expect(checkAnalyzerReadOnlySource("import { openForRead } from '../../fs-read.ts'\nexport const ok = 1")).toEqual([])
  })

  it('enforces zero writes, zero gate.run, zero /saves|tray/i, and zero guard.ts across all non-test analyzer files', async () => {
    const files = await collectNonTestTsFiles(THIS_DIR)
    expect(files.length).toBeGreaterThanOrEqual(4)

    for (const file of files) {
      const rel = relative(THIS_DIR, file)
      expect(rel).not.toMatch(/guard\.ts$/)
      const source = await readFile(file, 'utf8')
      expect(checkAnalyzerReadOnlySource(source), `${rel} violated cleanup analyzer read-only contract`).toEqual([])
    }
  })

  it('never creates or touches src/main/cleanup/guard.ts', async () => {
    await expect(access(join(CLEANUP_ROOT, 'guard.ts'))).rejects.toThrow()
  })
})
