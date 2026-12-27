// v0.11.0 hub tables (docs/plan/v0.11.0-patch-day.md). Contract-owned and frozen after the Contract PR: PR-1 imports
// these, it does not edit them. Every table is exhaustive over Route['screen'], so a new screen without a decision
// fails typecheck. nav.tsx does not import this file; the shell passes PARENT_OF in as back()'s fallback.
//
// Welcome and folder setup: the hub row stays visible and enabled on 'welcome' and 'pick-folder' (as today's nav does).
// Those screens have no hub (HUB_OF null), so no hub is marked current there, but every hub can still be clicked.
import { CC_INSPECTOR_READY, PLAY_SETS_READY, STUDIO3D_READY, THEMEPACK_READY } from '../../shared/model.ts'
import type { HubId } from '../../shared/patchday.ts'
import { FIXES_READY } from '../fixes/feature.ts'
import { MAKER_READY } from '../maker/feature.ts'
import type { Route } from '../nav.tsx'
import { REQUESTS_READY } from '../requests/feature.ts'
import { SAVE_COPIES_READY } from '../savecopies/feature.ts'
import { SHARE_READY } from '../share/feature.ts'

type Screen = Route['screen']

/** First run, setup and settings screens have no current hub. */
export const HUB_OF: Readonly<Record<Screen, HubId | null>> = {
  start: null,
  welcome: null,
  'setup-wizard': null,
  'pick-folder': null,
  'what-happened': 'home',
  'check-up': 'home',
  'send-to-tyler': 'home',
  'fifty-fifty': 'home',
  'ask-for-help': 'home',
  'patch-day': 'patch-day',
  mods: 'mods-cc',
  'cc-inspector': 'mods-cc',
  'play-sets': 'mods-cc',
  'save-copies': 'saves',
  share: 'saves',
  'share-setup': 'saves',
  'share-old-saves': 'saves',
  'share-settings': 'saves',
  'mod-maker': 'create',
  studio3d: 'create',
  'theme-packs': 'create',
  'ask-tyler': 'create',
  'ask-tyler-setup': 'create',
  history: 'history',
  about: null,
  'ai-helpers': null,
  'key-setup': null
}

/** The sub-tab lit for each screen. null: the hub has no tabs, or the screen has no hub. */
export const SUBTAB_OF = {
  start: null,
  welcome: null,
  'setup-wizard': null,
  'pick-folder': null,
  'what-happened': 'what-happened',
  'check-up': 'check-up',
  'send-to-tyler': 'check-up',
  'fifty-fifty': 'check-up',
  'ask-for-help': 'check-up',
  'patch-day': null,
  mods: 'mods',
  'cc-inspector': 'cc-inspector',
  'play-sets': 'play-sets',
  'save-copies': 'save-copies',
  share: 'share',
  'share-setup': 'share',
  'share-old-saves': 'share',
  'share-settings': 'share',
  'mod-maker': 'mod-maker',
  studio3d: 'studio3d',
  'theme-packs': 'theme-packs',
  'ask-tyler': 'ask-tyler',
  'ask-tyler-setup': 'ask-tyler',
  history: null,
  about: null,
  'ai-helpers': null,
  'key-setup': null
} as const satisfies Record<Screen, Screen | null>

/** Where Back goes when the stack has one entry (a deep link, a test initialRoute). null: nowhere. */
export const PARENT_OF = {
  start: null,
  welcome: null,
  'setup-wizard': 'about',
  'pick-folder': null,
  'what-happened': null,
  'check-up': null,
  'send-to-tyler': 'check-up',
  'fifty-fifty': 'check-up',
  'ask-for-help': 'check-up',
  'patch-day': null,
  mods: null,
  'cc-inspector': null,
  'play-sets': null,
  'save-copies': null,
  share: null,
  'share-setup': 'share',
  'share-old-saves': 'share',
  'share-settings': 'share',
  'mod-maker': null,
  studio3d: null,
  'theme-packs': null,
  'ask-tyler': null,
  'ask-tyler-setup': 'ask-tyler',
  history: null,
  about: null,
  'ai-helpers': null,
  'key-setup': 'about'
} as const satisfies Record<Screen, Screen | null>

/** The plain name of each screen (Back labels, the screen region's aria-label, the route announcer). */
export const TITLE_OF = {
  start: 'Starting',
  welcome: 'Welcome',
  'setup-wizard': 'Setup guide',
  'pick-folder': 'Choose your game folder',
  'what-happened': 'What happened?',
  'check-up': 'Check-up',
  'send-to-tyler': 'Send to Tyler',
  'fifty-fifty': '50/50 test',
  'ask-for-help': 'Ask for help',
  'patch-day': 'Patch Day',
  mods: 'Your mods',
  'cc-inspector': 'Custom content',
  'play-sets': 'Play sets',
  'save-copies': 'Save copies',
  share: 'Share saves',
  'share-setup': 'Set up sharing',
  'share-old-saves': 'Older saves',
  'share-settings': 'Sharing settings',
  'mod-maker': 'Make a mod',
  studio3d: 'Make furniture',
  'theme-packs': 'Theme Packs',
  'ask-tyler': 'Ask Tyler for a mod',
  'ask-tyler-setup': 'Ask Tyler setup',
  history: 'History',
  about: 'About',
  'ai-helpers': 'AI helpers',
  'key-setup': 'AI key setup'
} as const satisfies Record<Screen, string>

export interface HubTab {
  screen: Screen
  label: string // the old nav label, so selectors survive the flip
  ready: boolean
}

export interface Hub {
  id: HubId
  label: string
  root: Screen
  tabs: readonly HubTab[]
}

/**
 * The six hubs in on-screen order (HUB_IDS order). A hub is shown when it has no tabs (Patch Day always; History when
 * FIXES_READY, as today) or at least one ready tab. Its root is the first ready tab when the listed root is not ready.
 */
export const HUBS: readonly Hub[] = [
  {
    id: 'home',
    label: 'Home',
    root: 'what-happened',
    tabs: [
      { screen: 'what-happened', label: 'What happened?', ready: true },
      { screen: 'check-up', label: 'Check-up', ready: true }
    ]
  },
  { id: 'patch-day', label: 'Patch Day', root: 'patch-day', tabs: [] },
  {
    id: 'mods-cc',
    label: 'Mods & CC',
    root: 'mods',
    tabs: [
      { screen: 'mods', label: 'Your mods', ready: FIXES_READY },
      { screen: 'cc-inspector', label: 'Custom content', ready: CC_INSPECTOR_READY },
      { screen: 'play-sets', label: 'Play sets', ready: PLAY_SETS_READY }
    ]
  },
  {
    id: 'saves',
    label: 'Saves',
    root: 'save-copies',
    tabs: [
      { screen: 'save-copies', label: 'Save copies', ready: SAVE_COPIES_READY },
      { screen: 'share', label: 'Share saves', ready: SHARE_READY }
    ]
  },
  {
    id: 'create',
    label: 'Create',
    root: 'mod-maker',
    tabs: [
      { screen: 'mod-maker', label: 'Make a mod', ready: MAKER_READY },
      { screen: 'studio3d', label: 'Make furniture', ready: STUDIO3D_READY },
      { screen: 'theme-packs', label: 'Theme Packs', ready: THEMEPACK_READY },
      { screen: 'ask-tyler', label: 'Ask Tyler for a mod', ready: REQUESTS_READY }
    ]
  },
  { id: 'history', label: 'History', root: 'history', tabs: [] }
]
