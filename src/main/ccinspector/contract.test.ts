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

function extractStringLiterals(source: string): string[] {
  const found: string[] = []
  let i = 0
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
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let buf = ''
      i += 1
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < source.length) {
          buf += source[i + 1]!
          i += 2
          continue
        }
        buf += source[i]!
        i += 1
      }
      found.push(buf)
      i += 1
      continue
    }
    i += 1
  }
  return found
}

describe('v0.8.0 CC Inspector contract (§2, §3, §5)', () => {
  it('keeps CC_INSPECTOR_READY false until live-PC §9 passes', () => {
    expect(CC_INSPECTOR_READY).toBe(false)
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

  it('enforces §2 read-only isolation across every non-test file under src/main/ccinspector/', async () => {
    const files = await collectNonTestTsFiles(THIS_DIR)
    expect(files.length).toBeGreaterThan(0)

    const forbiddenGateImport = /safety\/gate(?:\.ts)?/
    const forbiddenNames = /\b(runGate|runAction|reveal|openWeb|openGame|pickFolder)\b/
    const forbiddenSaves = /saves/i

    for (const file of files) {
      const rel = relative(THIS_DIR, file)
      const source = await readFile(file, 'utf8')
      expect(source, `${rel} must not reference safety/gate`).not.toMatch(forbiddenGateImport)
      expect(source, `${rel} must not name forbidden write/shell symbols`).not.toMatch(forbiddenNames)
      for (const literal of extractStringLiterals(source)) {
        expect(literal, `${rel} must not contain a string matching /saves/i`).not.toMatch(forbiddenSaves)
      }
    }
  })
})
