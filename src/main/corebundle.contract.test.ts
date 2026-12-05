// @vitest-environment node
// v0.9.0 Core Bundle contract tests (docs/plan/v0.9.0-core-bundle.md §2.4).
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CULPRIT_READY,
  PLAY_SETS_READY,
  SAVE_SAFETY_READY,
  SCRIPT_SAFETY_READY
} from '../shared/corebundle.ts'
import { INVOKE_CHANNELS } from '../shared/ipc.ts'
import * as model from '../shared/model.ts'
import { sampleScan } from '../shared/testing/sample.ts'
import { appPaths } from './app-paths.ts'
import { findCulprits } from './culprit/index.ts'
import { isFixCall } from './fixes/handlers.ts'
import { CHANGING_CHANNELS } from './ipc.ts'
import type { Host } from './locate/host.ts'
import { playSetsHandlers } from './playsets/handlers.ts'
import type { WriteRequest } from './ports.ts'
import { culpritPackage } from './rules/v09/culprit.ts'
import { cloudOnlyFiles, eaLaunchError } from './rules/v09/savesafety.ts'
import { riskyScript, strayProgram } from './rules/v09/scriptsafety.ts'
import { saveCopiesHandlers } from './savecopies/handlers.ts'
import { readCopyRecord } from './savecopies/store.ts'
import { beforePlayCopy } from './savesafety/before-play.ts'
import { saveSafetyHandlers } from './savesafety/handlers.ts'
import { readSaveSafety } from './savesafety/index.ts'
import { checkScripts } from './scriptsafety/index.ts'
import { riskyNow } from './scriptsafety/play-stop.ts'
import { createContext } from './services.ts'

const MAIN_DIR = dirname(fileURLToPath(import.meta.url))

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// Type-level snapshot (§2.4): WriteRequest['reason'] is unchanged by v0.9.0.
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

const EXPECTED_WRITE_ZONES_KEYS = [
  'mkdir',
  'copy-to',
  'move',
  'write-create',
  'write-replace',
  'remove',
  'append'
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

function stripComments(source: string): string {
  const out: string[] = []
  let quote: "'" | '"' | null = null
  const templateDepths: number[] = []
  let braceDepth = 0
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    const inTemplateText = templateDepths.length > 0 && templateDepths[templateDepths.length - 1] === braceDepth
    if (quote !== null) {
      out.push(ch)
      if (ch === '\\' && next !== undefined) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === quote || ch === '\n') quote = null
      i += 1
      continue
    }
    if (inTemplateText) {
      out.push(ch)
      if (ch === '\\' && next !== undefined) {
        out.push(next)
        i += 2
        continue
      }
      if (ch === '`') {
        templateDepths.pop()
      } else if (ch === '$' && next === '{') {
        out.push(next)
        braceDepth += 1
        i += 2
        continue
      }
      i += 1
      continue
    }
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
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '`') templateDepths.push(braceDepth)
    else if (ch === '{') braceDepth += 1
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1
    out.push(ch)
    i += 1
  }
  return out.join('')
}

function findImportSpecifiers(code: string): string[] {
  const specs: string[] = []
  for (const m of code.matchAll(/\bfrom\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  for (const m of code.matchAll(/\bimport\s*\(\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  for (const m of code.matchAll(/\bimport\s*(['"`])([^'"`]*)\1/g)) specs.push(m[2]!)
  return specs
}

const FORBIDDEN_SAFETY_OR_FIXES = /(?:^|\/)(?:safety|fixes)(?:\/|$)/
const FORBIDDEN_SAFETY_GATE = /(?:^|\/)safety\/gate(?:\.ts)?$/
const FORBIDDEN_FS_WRITE_CALLS = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp)\s*\(/
const FORBIDDEN_FS_WRITE_IMPORTS = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp)\b/
const FORBIDDEN_SCRIPT_SAFETY_EXEC = /\b(child_process|node:vm)\b|\beval\s*\(|\bnew\s+Function\b/

function checkReadOnlyPillarSource(source: string): string[] {
  const code = stripComments(source)
  const violations: string[] = []
  for (const spec of findImportSpecifiers(code)) {
    if (FORBIDDEN_SAFETY_OR_FIXES.test(spec)) {
      violations.push(`forbidden import "${spec}"`)
    }
    if (/^(?:node:)?fs(?:\/promises)?$/.test(spec) && FORBIDDEN_FS_WRITE_IMPORTS.test(code)) {
      violations.push(`forbidden fs write import in "${spec}"`)
    }
  }
  const writeCall = FORBIDDEN_FS_WRITE_CALLS.exec(code)
  if (writeCall) {
    violations.push(`forbidden fs write call "${writeCall[1]}("`)
  }
  return violations
}

function checkScriptSafetyExecSource(source: string): string[] {
  const code = stripComments(source)
  const violations: string[] = []
  for (const spec of findImportSpecifiers(code)) {
    if (/^(?:node:)?(?:child_process|vm)$/.test(spec)) {
      violations.push(`forbidden execution import "${spec}"`)
    }
  }
  const execMatch = FORBIDDEN_SCRIPT_SAFETY_EXEC.exec(code)
  if (execMatch) {
    violations.push(`forbidden execution construct "${execMatch[0]}"`)
  }
  return violations
}

function checkPlaySetsSource(source: string): string[] {
  const code = stripComments(source)
  const violations: string[] = []
  for (const spec of findImportSpecifiers(code)) {
    if (FORBIDDEN_SAFETY_GATE.test(spec)) {
      violations.push(`forbidden import "${spec}"`)
    }
    if (/^(?:node:)?fs(?:\/promises)?$/.test(spec)) {
      const importMatch = code.match(/\bimport\s*\{([^}]*)\}\s*from\s*['"](?:node:)?fs(?:\/promises)?['"]/)
      if (!importMatch || FORBIDDEN_FS_WRITE_IMPORTS.test(importMatch[1]!)) {
        violations.push(`forbidden node:fs write import "${spec}"`)
      }
    }
  }
  const writeCall = FORBIDDEN_FS_WRITE_CALLS.exec(code)
  if (writeCall) {
    violations.push(`forbidden fs write call "${writeCall[1]}("`)
  }
  return violations
}

function makeFakeHost(): Host {
  return {
    documentsDir: '/fake/Documents',
    env: { USERNAME: 'Lila' },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    }
  }
}

function makeContext() {
  return createContext({
    host: makeFakeHost(),
    paths: appPaths({
      localAppData: '/fake/LocalAppData',
      appData: '/fake/Roaming',
      desktopDir: '/fake/Desktop',
      env: {}
    }),
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: (data) => Buffer.from(data).toString('utf8')
    },
    emit: () => {},
    reveal: () => {}
  })
}

describe('v0.9.0 Core Bundle contract (§2.4)', () => {
  it('self-tests the §2.4 source checkers against violations', () => {
    expect(checkReadOnlyPillarSource("import { runGate } from '../safety/gate.ts'")).not.toEqual([])
    expect(checkReadOnlyPillarSource("import { applyFix } from '../fixes/index.ts'")).not.toEqual([])
    expect(checkReadOnlyPillarSource("import { writeFile } from 'node:fs/promises'\nwriteFile('a', 'b')")).not.toEqual([])
    expect(checkReadOnlyPillarSource("import { readFile } from 'node:fs/promises'\nreadFile('a')")).toEqual([])
    expect(checkScriptSafetyExecSource("import { spawn } from 'node:child_process'")).not.toEqual([])
    expect(checkScriptSafetyExecSource("import vm from 'node:vm'")).not.toEqual([])
    expect(checkScriptSafetyExecSource('eval("1+1")')).not.toEqual([])
    expect(checkScriptSafetyExecSource('new Function("return 1")')).not.toEqual([])
    expect(checkPlaySetsSource("import { runGate } from '../safety/gate.ts'")).not.toEqual([])
    expect(checkPlaySetsSource("import { unlink } from 'node:fs/promises'\nunlink('x')")).not.toEqual([])
    expect(checkPlaySetsSource("import { oneAtATime } from '../safety/lock.ts'")).toEqual([])
  })

  it('enforces read-only isolation across culprit/**, scriptsafety/**, and savesafety/** (except before-play.ts)', async () => {
    const dirs = ['culprit', 'scriptsafety', 'savesafety'] as const
    for (const dir of dirs) {
      const files = await collectNonTestTsFiles(join(MAIN_DIR, dir))
      expect(files.length, `expected files in ${dir}/`).toBeGreaterThan(0)
      for (const file of files) {
        const rel = relative(MAIN_DIR, file).replaceAll('\\', '/')
        if (rel === 'savesafety/before-play.ts') continue
        const source = await readFile(file, 'utf8')
        expect(checkReadOnlyPillarSource(source), `${rel} violated §2.4 read-only isolation`).toEqual([])
      }
    }
  })

  it('forbids child_process, node:vm, eval(, and new Function in scriptsafety/**', async () => {
    const files = await collectNonTestTsFiles(join(MAIN_DIR, 'scriptsafety'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const rel = relative(MAIN_DIR, file).replaceAll('\\', '/')
      const source = await readFile(file, 'utf8')
      expect(checkScriptSafetyExecSource(source), `${rel} violated §2.4 no-exec rule`).toEqual([])
    }
  })

  it('forbids safety/gate imports and node:fs write calls in playsets/**', async () => {
    const files = await collectNonTestTsFiles(join(MAIN_DIR, 'playsets'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const rel = relative(MAIN_DIR, file).replaceAll('\\', '/')
      const source = await readFile(file, 'utf8')
      expect(checkPlaySetsSource(source), `${rel} violated §2.4 playsets isolation`).toEqual([])
    }
  })

  it('requires every moving playsets channel to call refusalBeforeChange first', async () => {
    const source = stripComments(await readFile(join(MAIN_DIR, 'playsets/handlers.ts'), 'utf8'))
    const moving = ['playsets:switch', 'playsets:restore-all', 'playsets:mods-off', 'playsets:mods-on'] as const
    for (const channel of moving) {
      const pattern = new RegExp(
        `['"]${channel}['"]\\s*\\([^)]*\\)[^{]*\\{\\s*(?:return\\s+oneAtATime\\([^,]+,\\s*async\\s*\\(\\)\\s*=>\\s*\\{\\s*)?(?:const\\s+\\w+\\s*=\\s*)?await\\s+refusalBeforeChange\\(`
      )
      expect(source, `${channel} must call refusalBeforeChange before anything else`).toMatch(pattern)
    }
  })

  it('keeps turn-mods-off out of FIX_IDS so the window cannot invoke it through fix:apply', async () => {
    expect(isFixCall({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-off' })).toBe(false)
    expect(isFixCall({ via: 'finding', findingId: 'mods-off', fix: 'turn-mods-on' })).toBe(true)

    const source = stripComments(await readFile(join(MAIN_DIR, 'fixes/handlers.ts'), 'utf8'))
    const match = source.match(/const\s+FIX_IDS\b[^=]*=\s*\[([\s\S]*?)\]/)
    expect(match).not.toBeNull()
    expect(match![1]).not.toContain('turn-mods-off')
  })

  it('accepts before-play in savecopies store but refuses it from the window in savecopies:make', async () => {
    const record = readCopyRecord(
      JSON.stringify({
        id: 'c-bp-1',
        at: '2026-12-05T12:00:00.000Z',
        reason: 'before-play',
        gameVersion: '1.130.60.1030',
        saves: [],
        trayFiles: 0,
        bytes: 0,
        status: 'checked'
      }),
      'c-bp-1'
    )
    expect(record?.reason).toBe('before-play')

    const handlers = saveCopiesHandlers(makeContext())
    const made = await handlers['savecopies:make']({ reason: 'before-play' })
    expect(made).toEqual({ kind: 'refused', why: 'error' })
  })

  it('keeps WriteRequest["reason"] and WRITE_ZONES keys unchanged in gate.ts', async () => {
    expect(WRITE_REASON_UNCHANGED).toBe(true)

    const gateSource = stripComments(await readFile(join(MAIN_DIR, 'safety/gate.ts'), 'utf8'))
    const match = gateSource.match(/const\s+WRITE_ZONES\s*:\s*Record<WriteUse,\s*readonly\s+Zone\[\]>\s*=\s*\{([\s\S]*?)\}/)
    expect(match).not.toBeNull()
    const keys = [...match![1]!.matchAll(/(?:^|\n)\s*(?:'([^']+)'|([a-zA-Z0-9_-]+))\s*:/g)].map(
      (m) => m[1] ?? m[2]!
    )
    expect(keys).toEqual([...EXPECTED_WRITE_ZONES_KEYS])
  })

  it('registers all 11 v0.9.0 IPC channels with exact CHANGING_CHANNELS flags', () => {
    const expected: Record<string, boolean> = {
      'savesafety:settings': false,
      'savesafety:set-before-play': true,
      'playsets:state': false,
      'playsets:preview': false,
      'playsets:save': true,
      'playsets:rename': true,
      'playsets:delete': true,
      'playsets:switch': true,
      'playsets:restore-all': true,
      'playsets:mods-off': true,
      'playsets:mods-on': true
    }
    for (const [channel, changing] of Object.entries(expected)) {
      expect(INVOKE_CHANNELS).toContain(channel)
      expect(CHANGING_CHANNELS[channel as keyof typeof CHANGING_CHANNELS]).toBe(changing)
    }
  })

  it('ships all four readiness flags enabled in v0.9.0 after live-PC §9 passed', () => {
    expect([CULPRIT_READY, SCRIPT_SAFETY_READY, SAVE_SAFETY_READY, PLAY_SETS_READY]).toEqual([true, true, true, true])
    expect([
      model.CULPRIT_READY,
      model.SCRIPT_SAFETY_READY,
      model.SAVE_SAFETY_READY,
      model.PLAY_SETS_READY
    ]).toEqual([true, true, true, true])
  })

  it('answers off/[]/not-ready everywhere when a pillar is not ready', async () => {
    const off = { enabled: false }

    const { findings: _f, ...scan } = sampleScan()
    expect(
      await findCulprits({ folderPath: scan.folder.path, inventory: scan.inventory, logs: scan.logs }, off)
    ).toEqual({ status: 'off', why: 'not-ready' })
    expect(await checkScripts({ folderPath: scan.folder.path, inventory: scan.inventory }, off)).toEqual({
      status: 'off',
      why: 'not-ready'
    })
    expect(
      await readSaveSafety({ folder: scan.folder, inventory: scan.inventory, logs: scan.logs, ...off })
    ).toEqual({ status: 'off', why: 'not-ready' })

    expect(culpritPackage(scan, off)).toEqual([])
    expect(riskyScript(scan, off)).toEqual([])
    expect(strayProgram(scan, off)).toEqual([])
    expect(cloudOnlyFiles(scan, off)).toEqual([])
    expect(eaLaunchError(scan, off)).toEqual([])

    const ctx = makeContext()
    expect(await riskyNow(ctx, off)).toEqual([])
    expect(await beforePlayCopy(ctx, off)).toEqual({ kind: 'not-needed', why: 'not-ready' })

    const ss = saveSafetyHandlers(ctx, off)
    expect(await ss['savesafety:settings'](undefined)).toEqual({ beforePlayCopy: 'off', last: null })
    expect(await ss['savesafety:set-before-play']({ on: true })).toEqual({ beforePlayCopy: 'off', last: null })

    const ps = playSetsHandlers(ctx, off)
    expect(await ps['playsets:state'](undefined)).toEqual({
      ready: false,
      folderPath: null,
      sets: [],
      activeSetId: null,
      matchesActive: false,
      modsOff: null,
      interrupted: null,
      heldByPlaySets: 0
    })
    expect(await ps['playsets:preview']({ scanId: 'scan-1', setId: 'set-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:save']({ scanId: 'scan-1', name: 'Cozy' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:rename']({ setId: 'set-1', name: 'Cozy 2' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:delete']({ setId: 'set-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:switch']({ scanId: 'scan-1', setId: 'set-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:restore-all']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:mods-off']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
    expect(await ps['playsets:mods-on']({ scanId: 'scan-1' })).toEqual({
      ok: false,
      refusal: { why: 'not-ready' }
    })
  })
})
