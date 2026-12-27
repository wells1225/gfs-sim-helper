// v0.11.0 contract (C14): the hub tables in shell/hubs.ts cover every screen, and only with HubId or null.
import { describe, expect, it } from 'vitest'
import { HUB_IDS, type HubId } from '../../shared/patchday.ts'
import { HUB_OF, HUBS, PARENT_OF, SUBTAB_OF, TITLE_OF } from './hubs.ts'

const SCREENS = Object.keys(HUB_OF) as (keyof typeof HUB_OF)[]

describe('hub tables (v0.11.0 contract, C14)', () => {
  it('HUB_OF covers all 27 screens, with a HubId or null', () => {
    expect(SCREENS).toHaveLength(27)
    for (const screen of SCREENS) expect([...HUB_IDS, null]).toContain(HUB_OF[screen])
    expect(HUB_OF['patch-day']).toBe('patch-day')
    expect(HUB_OF['ask-for-help']).toBe('home')
    for (const screen of ['start', 'welcome', 'setup-wizard', 'pick-folder', 'about', 'ai-helpers', 'key-setup'] as const) {
      expect(HUB_OF[screen]).toBeNull()
    }
    expect(PARENT_OF['setup-wizard']).toBe('about')
    expect(PARENT_OF['ask-for-help']).toBe('check-up')
  })

  it('SUBTAB_OF, PARENT_OF and TITLE_OF cover the same screens', () => {
    for (const table of [SUBTAB_OF, PARENT_OF, TITLE_OF]) expect(Object.keys(table).sort()).toEqual([...SCREENS].sort())
  })

  it('a parent sits in the same hub (or is About), never start or welcome, and no parent chain loops', () => {
    for (const screen of SCREENS) {
      const parent = PARENT_OF[screen]
      if (parent === null) continue
      expect(parent === 'about' || HUB_OF[parent] === HUB_OF[screen], `${screen} -> ${parent}`).toBe(true)
      expect(['start', 'welcome']).not.toContain(parent)
      const seen = new Set<string>([screen])
      let at: string | null = parent
      while (at !== null) {
        expect(seen.has(at), `parent loop from ${screen}`).toBe(false)
        seen.add(at)
        at = PARENT_OF[at as keyof typeof PARENT_OF]
      }
    }
  })

  it('a lit sub-tab is a tab of the same hub', () => {
    for (const screen of SCREENS) {
      const tab = SUBTAB_OF[screen]
      if (tab === null) continue
      const hub = HUBS.find((h) => h.id === HUB_OF[screen])
      expect(hub?.tabs.map((t) => t.screen), screen).toContain(tab)
    }
  })

  it('HUBS lists the six hubs in HUB_IDS order, each tab in its own hub', () => {
    expect(HUBS.map((h) => h.id)).toEqual([...HUB_IDS])
    for (const hub of HUBS) {
      for (const tab of hub.tabs) expect(HUB_OF[tab.screen], tab.screen).toBe(hub.id satisfies HubId)
      expect(HUB_OF[hub.root]).toBe(hub.id)
    }
    expect(HUBS.map((h) => h.label)).toEqual(['Home', 'Patch Day', 'Mods & CC', 'Saves', 'Create', 'History'])
  })
})
