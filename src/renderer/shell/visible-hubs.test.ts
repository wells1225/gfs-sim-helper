import { describe, expect, it } from 'vitest'
import { HUB_IDS } from '../../shared/patchday.ts'
import type { Route } from '../nav.tsx'
import { HUB_OF, HUBS } from './hubs.ts'
import { hubCurrent, hubTarget, visibleHubs, type ShellFlags } from './visible-hubs.ts'

const ALL_ON: ShellFlags = {
  fixes: true,
  ccInspector: true,
  playSets: true,
  saveCopies: true,
  share: true,
  maker: true,
  studio3d: true,
  themePack: true,
  requests: true
}

const ALL_OFF: ShellFlags = {
  fixes: false,
  ccInspector: false,
  playSets: false,
  saveCopies: false,
  share: false,
  maker: false,
  studio3d: false,
  themePack: false,
  requests: false
}

describe('visibleHubs, hubTarget, hubCurrent', () => {
  it('shows all six hubs in HUB_IDS order when all flags are on', () => {
    const hubs = visibleHubs(ALL_ON)
    expect(hubs.map((h) => h.id)).toEqual([...HUB_IDS])
    expect(hubs.map((h) => h.label)).toEqual(['Home', 'Patch Day', 'Mods & CC', 'Saves', 'Create', 'History'])
  })

  it('hides History when fixes is off while keeping Mods & CC via CC Inspector and Play sets', () => {
    const hubs = visibleHubs({ ...ALL_ON, fixes: false })
    expect(hubs.map((h) => h.id)).toEqual(['home', 'patch-day', 'mods-cc', 'saves', 'create'])
    const modsCc = hubs.find((h) => h.id === 'mods-cc')!
    expect(modsCc.root).toBe('cc-inspector')
    expect(modsCc.tabs.map((t) => t.screen)).toEqual(['cc-inspector', 'play-sets'])
  })

  it('hides Create when all four Create flags are off and keeps Home and Patch Day when all flags are off', () => {
    const noCreate = visibleHubs({ ...ALL_ON, maker: false, studio3d: false, themePack: false, requests: false })
    expect(noCreate.map((h) => h.id)).not.toContain('create')

    const minimal = visibleHubs(ALL_OFF)
    expect(minimal.map((h) => h.id)).toEqual(['home', 'patch-day'])
  })

  it('keeps Saves with one tab when saveCopies is on and share is off, and switches root to share when reversed', () => {
    const oneTab = visibleHubs({ ...ALL_ON, share: false })
    const saves = oneTab.find((h) => h.id === 'saves')!
    expect(saves.root).toBe('save-copies')
    expect(saves.tabs.map((t) => t.screen)).toEqual(['save-copies'])

    const shareOnly = visibleHubs({ ...ALL_ON, saveCopies: false, share: true })
    const savesShare = shareOnly.find((h) => h.id === 'saves')!
    expect(savesShare.root).toBe('share')
    expect(savesShare.tabs.map((t) => t.screen)).toEqual(['share'])
  })

  it('hubTarget ignores lastSub for Home and restores ready lastSub for other hubs', () => {
    const hubs = visibleHubs({ ...ALL_ON, playSets: false })
    const home = hubs.find((h) => h.id === 'home')!
    const modsCc = hubs.find((h) => h.id === 'mods-cc')!
    const patchDay = hubs.find((h) => h.id === 'patch-day')!

    expect(hubTarget(home, { home: 'check-up' })).toBe('what-happened')
    expect(hubTarget(modsCc, { 'mods-cc': 'cc-inspector' })).toBe('cc-inspector')
    // Non-ready remembered tab falls back to hub.root.
    expect(hubTarget(modsCc, { 'mods-cc': 'play-sets' })).toBe('mods')
    expect(hubTarget(modsCc, {})).toBe('mods')
    expect(hubTarget(patchDay, {})).toBe('patch-day')
  })

  it('hubCurrent returns page / true / undefined accurately across all 25 screens', () => {
    const screens = Object.keys(HUB_OF) as Route['screen'][]
    expect(screens).toHaveLength(25)

    for (const screen of screens) {
      const route = { screen } as Route
      const expectedHub = HUB_OF[screen]
      for (const hub of HUBS) {
        const actual = hubCurrent(hub, route)
        if (expectedHub !== hub.id) {
          expect(actual, `${screen} on hub ${hub.id}`).toBeUndefined()
        } else if (hub.tabs.length === 0 && screen === hub.root) {
          expect(actual, `${screen} on single-screen hub ${hub.id}`).toBe('page')
        } else {
          expect(actual, `${screen} on tabbed hub ${hub.id}`).toBe('true')
        }
      }
    }
  })
})
