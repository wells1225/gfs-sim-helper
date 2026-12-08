// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CatalogCheck, PerUpdateNote } from './catalog.ts'
import { compareToPrefix, compareVersions, fitOf, matchingUpdateNote, parseGameVersion } from './version.ts'

describe('modstatus/version', () => {
  it('parses valid 2-, 3-, and 4-part game versions and rejects junk', () => {
    expect(parseGameVersion('1.130')).toEqual([1, 130])
    expect(parseGameVersion('1.122.218')).toEqual([1, 122, 218])
    expect(parseGameVersion('1.130.60.1030')).toEqual([1, 130, 60, 1030])

    for (const bad of [null, undefined, '', '1', '1.2.3.4.5', 'v1.130', '1.130 ', '1.130a', '1.-2']) {
      expect(parseGameVersion(bad as string | null | undefined), String(bad)).toBeNull()
    }
  })

  it('compares installed versions against 2-part and 3-part prefixes', () => {
    expect(compareToPrefix([1, 130, 60, 1030], [1, 130])).toBe(0)
    expect(compareToPrefix([1, 131, 0, 1020], [1, 130])).toBe(1)
    expect(compareToPrefix([1, 129, 39, 1030], [1, 130])).toBe(-1)
    // Hotfix 3-part prefix
    expect(compareToPrefix([1, 122, 218, 1020], [1, 122, 218])).toBe(0)
    expect(compareToPrefix([1, 122, 230, 1020], [1, 122, 218])).toBe(1)
    expect(compareToPrefix([1, 122, 200, 1020], [1, 122, 218])).toBe(-1)
  })

  it('compares version prefixes with compareVersions', () => {
    expect(compareVersions([1, 130], [1, 130])).toBe(0)
    expect(compareVersions([1, 129], [1, 130])).toBe(-1)
    expect(compareVersions([1, 131], [1, 130])).toBe(1)
    expect(compareVersions([1, 130, 10], [1, 130])).toBe(1)
  })

  it('computes fitOf for checked, not-checked-yet, game-older, and no-note', () => {
    const check130: CatalogCheck = {
      gameVersion: '1.130',
      verdict: 'cleared',
      sourceUrl: 'https://forums.ea.com/discussions/test/1',
      checkedOn: '2026-12-02'
    }
    const hotfixCheck: CatalogCheck = {
      gameVersion: '1.122.218',
      verdict: 'broken',
      sourceUrl: 'https://forums.ea.com/discussions/test/2',
      checkedOn: '2026-03-24'
    }

    expect(fitOf('1.130.60.1030', check130)).toBe('checked')
    expect(fitOf('1.131.15.1020', check130)).toBe('not-checked-yet')
    expect(fitOf('1.129.39.1030', check130)).toBe('game-older')
    expect(fitOf('1.130.60.1030', null)).toBe('no-note')
    expect(fitOf('1.130.60.1030', undefined)).toBe('no-note')
    expect(fitOf('', check130)).toBe('no-note')
    expect(fitOf(null, check130)).toBe('no-note')

    // Hotfix precision: 1.122.230 is newer than a 1.122.218 check -> not-checked-yet
    expect(fitOf('1.122.218.1020', hotfixCheck)).toBe('checked')
    expect(fitOf('1.122.230.1020', hotfixCheck)).toBe('not-checked-yet')
    expect(fitOf('1.122.200.1020', hotfixCheck)).toBe('game-older')
  })

  it('matches PerUpdateNote by exact prefix and picks the longest prefix on overlap', () => {
    const notes: PerUpdateNote[] = [
      {
        versionPrefix: '1.122',
        kind: 'wait-for-ea',
        title: 'Game update issue',
        body: 'General 1.122 note',
        sourceUrl: 'https://forums.ea.com/discussions/1',
        checkedOn: '2026-03-17'
      },
      {
        versionPrefix: '1.122.218',
        kind: 'heads-up',
        title: 'Hotfix note',
        body: 'Specific 1.122.218 note',
        sourceUrl: 'https://forums.ea.com/discussions/2',
        checkedOn: '2026-03-23'
      }
    ]
    expect(matchingUpdateNote('1.122.200.1020', notes)?.versionPrefix).toBe('1.122')
    expect(matchingUpdateNote('1.122.218.1020', notes)?.versionPrefix).toBe('1.122.218')
    expect(matchingUpdateNote('1.130.60.1030', notes)).toBeNull()
    expect(matchingUpdateNote(null, notes)).toBeNull()
  })
})
