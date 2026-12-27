// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { safeWebLink } from '../share/links.ts'
import {
  ALLOWED_STATUS_HOSTS,
  CATALOG_CHECKED_FOR,
  isAllowedStatusUrl,
  KNOWN_MODS,
  KNOWN_PATCHES,
  PER_UPDATE_NOTES,
  SCARLETS_REALM_URL,
  SOURCE_HOSTS
} from './catalog.ts'
import { compareToPrefix, compareVersions, parseGameVersion } from './version.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const SEARCH_TERM = /^[A-Za-z0-9 .'-]{2,60}$/

function isValidCalendarDate(ymd: string): boolean {
  if (!ISO_DATE.test(ymd)) return false
  const ms = Date.parse(`${ymd}T00:00:00Z`)
  if (Number.isNaN(ms)) return false
  return new Date(ms).toISOString().slice(0, 10) === ymd
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

describe('G9 catalog integrity and data-only lane', () => {
  it('gives every KNOWN_MODS entry a unique id, lower-case patterns, and an allow-listed checkUrl', () => {
    expect(KNOWN_MODS.length).toBeGreaterThanOrEqual(20)
    const ids = new Set<string>()
    for (const mod of KNOWN_MODS) {
      expect(mod.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      expect(ids.has(mod.id), `duplicate id ${mod.id}`).toBe(false)
      ids.add(mod.id)

      expect(mod.displayName.trim().length).toBeGreaterThan(0)
      expect(mod.patchNote.trim().length).toBeGreaterThan(0)
      expect(['ui', 'script', 'core-library']).toContain(mod.category)

      expect(mod.patterns.length, mod.id).toBeGreaterThan(0)
      for (const pat of mod.patterns) {
        expect(pat, `${mod.id} pattern ${pat}`).toBe(pat.toLowerCase())
        expect(pat.trim().length).toBeGreaterThan(0)
      }
      if (mod.scriptEntryPatterns) {
        for (const pat of mod.scriptEntryPatterns) {
          expect(pat, `${mod.id} script pattern ${pat}`).toBe(pat.toLowerCase())
        }
      }

      expect(isAllowedStatusUrl(mod.checkUrl), `${mod.id} checkUrl`).toBe(mod.checkUrl)
      if (mod.curseForgeSearch !== undefined) {
        expect(mod.curseForgeSearch, `${mod.id} curseForgeSearch`).toMatch(SEARCH_TERM)
      }
    }
    expect(isAllowedStatusUrl(SCARLETS_REALM_URL)).toBe(SCARLETS_REALM_URL)
  })

  it('validates every CatalogCheck against version, date, KNOWN_PATCHES, and SOURCE_HOSTS', () => {
    const catalogVersion = CATALOG_CHECKED_FOR ? parseGameVersion(CATALOG_CHECKED_FOR) : null
    if (CATALOG_CHECKED_FOR !== null) {
      expect(catalogVersion).not.toBeNull()
      expect([2, 3]).toContain(catalogVersion!.length)
    }

    for (const mod of KNOWN_MODS) {
      if (!mod.check) continue
      const parsed = parseGameVersion(mod.check.gameVersion)
      expect(parsed, `${mod.id} check.gameVersion`).not.toBeNull()
      expect([2, 3]).toContain(parsed!.length)
      expect(['broken', 'updated', 'cleared']).toContain(mod.check.verdict)

      expect(catalogVersion, 'CATALOG_CHECKED_FOR must be set when any check exists').not.toBeNull()
      expect(compareVersions(parsed!, catalogVersion!), `${mod.id} check.gameVersion <= CATALOG_CHECKED_FOR`).toBeLessThanOrEqual(0)

      expect(isValidCalendarDate(mod.check.checkedOn), `${mod.id} checkedOn`).toBe(true)
      if (mod.check.verdict === 'cleared' && mod.check.goodVersion !== undefined) {
        expect(mod.check.goodSince, `${mod.id} version-specific clearance needs a release date`).toBeDefined()
      }
      if (mod.check.goodSince !== undefined) {
        expect(isValidCalendarDate(mod.check.goodSince), `${mod.id} goodSince`).toBe(true)
        expect(mod.check.goodSince <= mod.check.checkedOn, `${mod.id} released by checkedOn`).toBe(true)
      }
      const matchingPatch = KNOWN_PATCHES.find((p) => compareToPrefix(parsed!, parseGameVersion(p.version)!) === 0)
      if (matchingPatch) {
        expect(mod.check.checkedOn >= matchingPatch.releasedOn, `${mod.id} checkedOn >= patch releasedOn`).toBe(true)
      }

      const safe = safeWebLink(mod.check.sourceUrl)
      expect(safe, `${mod.id} sourceUrl safeWebLink`).not.toBeNull()
      expect(SOURCE_HOSTS.has(safe!.host), `${mod.id} sourceUrl host`).toBe(true)
      expect(isAllowedStatusUrl(mod.check.sourceUrl), `${mod.id} sourceUrl allow-list`).toBe(mod.check.sourceUrl)
    }
  })

  it('validates every RemovalRisk (sourced, no "will", no raw URL in note, never on ui mods)', () => {
    for (const mod of KNOWN_MODS) {
      if (!mod.removalRisk) continue
      expect(mod.category, `${mod.id} ui mods carry no removalRisk`).not.toBe('ui')
      expect(mod.removalRisk.note.trim().length).toBeGreaterThan(0)
      expect(mod.removalRisk.note, `${mod.id} removalRisk must say may, not will`).not.toMatch(/\bwill\b/i)
      expect(mod.removalRisk.note).not.toMatch(/https?:\/\//i)
      expect(isValidCalendarDate(mod.removalRisk.checkedOn), `${mod.id} removalRisk checkedOn`).toBe(true)
      const safe = safeWebLink(mod.removalRisk.sourceUrl)
      expect(safe).not.toBeNull()
      expect(SOURCE_HOSTS.has(safe!.host)).toBe(true)
      expect(isAllowedStatusUrl(mod.removalRisk.sourceUrl)).toBe(mod.removalRisk.sourceUrl)
    }
  })

  it('validates KNOWN_PATCHES and PER_UPDATE_NOTES entries', () => {
    const patchVersions = new Set<string>()
    for (const patch of KNOWN_PATCHES) {
      const parsed = parseGameVersion(patch.version)
      expect(parsed, `KNOWN_PATCHES ${patch.version}`).not.toBeNull()
      expect([2, 3]).toContain(parsed!.length)
      expect(patchVersions.has(patch.version)).toBe(false)
      patchVersions.add(patch.version)
      expect(isValidCalendarDate(patch.releasedOn)).toBe(true)
      const safe = safeWebLink(patch.sourceUrl)
      expect(safe).not.toBeNull()
      expect(SOURCE_HOSTS.has(safe!.host)).toBe(true)
      expect(isAllowedStatusUrl(patch.sourceUrl)).toBe(patch.sourceUrl)
    }

    const notePrefixes = new Set<string>()
    for (const note of PER_UPDATE_NOTES) {
      const parsed = parseGameVersion(note.versionPrefix)
      expect(parsed).not.toBeNull()
      expect([2, 3]).toContain(parsed!.length)
      expect(notePrefixes.has(note.versionPrefix)).toBe(false)
      notePrefixes.add(note.versionPrefix)
      expect(['wait-for-ea', 'heads-up']).toContain(note.kind)
      expect(note.title.trim().length).toBeGreaterThan(0)
      expect(note.body.trim().length).toBeGreaterThan(0)
      expect(note.title).not.toMatch(/https?:\/\//i)
      expect(note.body).not.toMatch(/https?:\/\//i)
      expect(isValidCalendarDate(note.checkedOn)).toBe(true)
      const safe = safeWebLink(note.sourceUrl)
      expect(safe).not.toBeNull()
      expect(SOURCE_HOSTS.has(safe!.host)).toBe(true)
      expect(isAllowedStatusUrl(note.sourceUrl)).toBe(note.sourceUrl)
    }
  })

  it('keeps unverified mods honestly at check: null and ships only the Sonnet-backed MCCC 1.130 check', () => {
    const checked = KNOWN_MODS.filter((m) => m.check != null)
    expect(checked.map((m) => m.id)).toEqual(['mccc'])
    const mccc = checked[0]!
    expect(mccc.check).toMatchObject({
      gameVersion: '1.130',
      verdict: 'cleared',
      goodVersion: '2026.6.0',
      goodSince: '2026-10-25',
      checkedOn: '2026-12-02'
    })
    expect(KNOWN_MODS.find((m) => m.id === 'better-exceptions')?.checkUrl).toBe('https://twistedmexi.com/')
  })

  it('lane guard: catalog-data.ts is pure data with only type-only imports from ./catalog.ts and zero code', async () => {
    const raw = await readFile(join(THIS_DIR, 'catalog-data.ts'), 'utf8')
    const code = stripComments(raw)

    // Every import statement must be a type-only import from ./catalog.ts.
    const importLines = [...code.matchAll(/\bimport\b[\s\S]*?from\s*['"]([^'"]+)['"]/g)]
    expect(importLines.length).toBeGreaterThan(0)
    for (const match of importLines) {
      expect(match[0]).toMatch(/^import\s+type\s+\{/)
      expect(match[1]).toBe('./catalog.ts')
    }
    // No side-effect imports, dynamic imports, CommonJS loads or re-exports.
    expect(code).not.toMatch(/\b(?:import|require)\s*\(/)
    expect(code).not.toMatch(/\bimport\s*['"]/)
    expect(code).not.toMatch(/\bexport\s*(?:type\s*)?(?:\*|\{[^}]*\}\s*from\b)/)

    // Pure data only: no functions, arrows, classes, or host allow-lists.
    expect(code).not.toMatch(/\bfunction\b/)
    expect(code).not.toContain('=>')
    expect(code).not.toMatch(/\bclass\b/)
    expect(code).not.toContain('ALLOWED_STATUS_HOSTS')
    expect(code).not.toContain('isAllowedStatusUrl')
  })
})

describe('ALLOWED_STATUS_HOSTS exact-host checks (twistedmexi.com and forums.ea.com)', () => {
  it('keeps ALLOWED_STATUS_HOSTS in catalog.ts and allows exact twistedmexi.com, www.twistedmexi.com, and forums.ea.com', () => {
    expect(ALLOWED_STATUS_HOSTS.has('twistedmexi.com')).toBe(true)
    expect(ALLOWED_STATUS_HOSTS.has('www.twistedmexi.com')).toBe(true)
    expect(ALLOWED_STATUS_HOSTS.has('forums.ea.com')).toBe(true)

    expect(isAllowedStatusUrl('https://twistedmexi.com/')).toBe('https://twistedmexi.com/')
    expect(isAllowedStatusUrl('https://www.twistedmexi.com/Mods/')).toBe('https://www.twistedmexi.com/Mods/')
    expect(
      isAllowedStatusUrl(
        'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347'
      )
    ).toBe(
      'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347'
    )
  })

  it.each([
    'https://evil-twistedmexi.com/',
    'https://twistedmexi.com.evil.com/',
    'https://sub.twistedmexi.com/',
    'https://twistedmexi.com:443/',
    'https://user:pass@twistedmexi.com/',
    'http://twistedmexi.com/',
    'http://www.twistedmexi.com/',
    'https://evil-forums.ea.com/',
    'https://forums.ea.com.evil.com/',
    'https://sub.forums.ea.com/',
    'https://ea.com/',
    'https://www.ea.com/',
    'http://forums.ea.com/discussions/1'
  ])('rejects lookalike, subdomain, or non-HTTPS URL: %s', (url) => {
    expect(isAllowedStatusUrl(url)).toBeNull()
  })
})
