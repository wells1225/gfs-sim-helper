// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { FindingWords } from './findings.ts'
import { CULPRIT_FIX_BUTTON, CULPRIT_WHY, culpritPackageWords, culpritSummaryWords } from './culprit.ts'

/** Every variant, so a wording change shows up in review. */
const ALL_WORDS: Record<string, FindingWords> = {
  'named-in-log: CurseForge mod': culpritPackageWords({
    fileName: 'wicked_wardrobe.ts4script',
    mod: { label: 'Wicked Wardrobe', source: 'curseforge' },
    match: 'named-in-log'
  }),
  'named-in-log: folder': culpritPackageWords({
    fileName: 'long_hair.package',
    mod: { label: 'Hair', source: 'folder' },
    match: 'named-in-log'
  }),
  'named-in-log: loose file': culpritPackageWords({
    fileName: 'long_hair.package',
    mod: { label: 'long_hair', source: 'loose' },
    match: 'named-in-log'
  }),
  'holds-resource: folder': culpritPackageWords({
    fileName: 'loot_override.package',
    mod: { label: 'Gameplay', source: 'folder' },
    match: 'holds-resource'
  }),
  'holds-resource: no group': culpritPackageWords({ fileName: 'loot_override.package', mod: null, match: 'holds-resource' }),
  'summary: 1': culpritSummaryWords({ hitCount: 1 }),
  'summary: 3': culpritSummaryWords({ hitCount: 3 })
}

describe('culprit words', () => {
  it('match the reviewed snapshot', () => {
    expect({ button: CULPRIT_FIX_BUTTON, why: CULPRIT_WHY, words: ALL_WORDS }).toMatchSnapshot()
  })

  it('use the plan’s exact reasons and button', () => {
    expect(CULPRIT_FIX_BUTTON).toBe('Set aside just this one and test')
    expect(ALL_WORDS['named-in-log: folder']!.detail).toContain('The error report names this file.')
    expect(ALL_WORDS['holds-resource: folder']!.detail).toContain(
      'This file changes the part of the game the error mentions.'
    )
  })

  it('say "set aside", say it can be undone in History, and never use technical or harsh words', () => {
    for (const [key, words] of Object.entries(ALL_WORDS)) {
      const text = `${words.title} ${words.detail}`
      expect(text, key).not.toMatch(/\b(dbpf|tuning|hash|journal|bytecode|delete|quarantine|resource|instance)\b/i)
      if (key.startsWith('summary')) continue
      expect(words.detail, key).toContain('Set aside')
      expect(words.detail, key).toContain('undo it any time in History')
    }
  })

  it('call a holds-resource match worth testing, not proof', () => {
    expect(ALL_WORDS['holds-resource: folder']!.detail).toContain('worth testing, not proven')
  })
})
