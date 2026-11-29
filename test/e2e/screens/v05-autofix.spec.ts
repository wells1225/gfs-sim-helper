import { expect, test } from '@playwright/test'
import type {
  AutoFixPlanPreview,
  AutoFixRunOutcome,
  GameVersionWatch,
  JournalEntry,
  ModStatusReport,
  Scan,
  StartupRecovery
} from '../../../src/shared/model.ts'
import { sampleFinding, sampleJournalEntry, sampleScan } from '../../../src/shared/testing/sample.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const SLUG = 'v05-autofix'

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }
const NO_GAME_UPDATE: GameVersionWatch = { current: null, lastSeen: null, changed: false, seenAt: null }
const SETTINGS_SEEN = { welcome: 'seen', folderPath: 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4' } as const

const SAMPLE_SCAN: Scan = sampleScan({
  symptom: 'broken-ui',
  findings: [
    sampleFinding({
      id: 'known-ui-mod:dir:uicheats',
      rule: 'known-ui-mod',
      severity: 'warn',
      certainty: 'likely',
      title: 'UI Cheats Extension changes menus and often breaks after updates',
      detail:
        'When buttons or menus look blank or scrambled, UI mods like UI Cheats Extension are the #1 cause. Setting it aside safely tests if that fixes your screen while leaving your clothes and furniture untouched.',
      groupIds: ['dir:uicheats'],
      fixes: [{ fix: 'disable-group', groupId: 'dir:uicheats' }]
    }),
    sampleFinding({
      id: 'missing-dependency:xml-injector',
      rule: 'missing-dependency',
      severity: 'warn',
      certainty: 'likely',
      title: 'XML Injector looks missing',
      detail:
        'Two of your mods appear to need XML Injector to work properly. Downloading the latest XML Injector from its creator usually brings missing menus and interactions back.',
      fixes: []
    })
  ],
  exceptionVerdict: {
    kind: 'set-aside',
    headline: 'We spotted a likely UI mod behind these errors',
    summary:
      'Your recent UI exception log points at a menu-changing mod. Setting it aside is safe and keeps all of your clothes and furniture.',
    suspectGroupIds: ['dir:uicheats'],
    suspectLabels: ['UI Cheats Extension'],
    logFiles: ['lastUIException.txt']
  }
})

const PREVIEW: AutoFixPlanPreview = {
  planId: 'plan-v05-demo',
  issue: 'broken-ui',
  headline: 'Ready to fix your broken menus and buttons',
  summary:
    "We'll run 2 safe steps without touching your Saves or Tray. Every mod and setting change can be undone in one click from History. Cleared cache files rebuild automatically when you play.",
  steps: [
    {
      id: 'step-1',
      fix: 'disable-group',
      label: 'Set aside UI Cheats Extension',
      detail: 'Sets aside this UI mod so menus can recover while keeping your clothes and furniture untouched.',
      undoable: true,
      source: 'deterministic',
      findingId: 'known-ui-mod:dir:uicheats',
      groupId: 'dir:uicheats'
    },
    {
      id: 'step-2',
      fix: 'clear-caches',
      label: 'Clear temporary game cache files',
      detail: 'Clears localthumbcache after changing mods so the game reloads cleanly. Rebuilds automatically when you play.',
      undoable: false,
      source: 'deterministic',
      findingId: null,
      groupId: null
    }
  ],
  advisories: [
    'XML Injector looks missing: Two of your mods appear to need XML Injector to work properly.'
  ],
  canOfferAi: false,
  aiUsed: false,
  aiVerdict: 'set-aside',
  aiExplanation: null,
  recommendSmartFiftyFifty: false,
  prioritizedFiftyGroupIds: ['dir:uicheats']
}

const MOD_STATUS: ModStatusReport = {
  checkedAt: '2026-11-28T19:00:00.000Z',
  gameVersion: '1.129.39.1030',
  source: 'local-only',
  onlineStatus: 'idle',
  unknownCount: 1,
  entries: [
    {
      groupId: 'dir:uicheats',
      label: 'UI Cheats Extension',
      knownModId: 'ui-cheats',
      category: 'ui',
      status: 'broken',
      source: 'local-rules',
      note: 'Mentioned in a recent Sims 4 error log. Set it aside or check the creator page for an updated version.',
      checkUrl: 'https://www.patreon.com/weerbesu'
    },
    {
      groupId: 'dir:morecols',
      label: 'More Columns in CAS',
      knownModId: 'more-columns',
      category: 'ui',
      status: 'update-needed',
      source: 'local-rules',
      note: 'More Columns in CAS changes Create-a-Sim menus and frequently breaks after game updates.',
      checkUrl: 'https://www.patreon.com/weerbesu'
    },
    {
      groupId: 'dir:mccc',
      label: 'MC Command Center',
      knownModId: 'mccc',
      category: 'script',
      status: 'updated',
      source: 'local-rules',
      note: 'Your installed copy is newer than your latest Sims 4 update.',
      checkUrl: 'https://deaderpool-mccc.com/'
    },
    {
      groupId: 'dir:mystery',
      label: 'Cozy Bakery Script',
      knownModId: null,
      category: 'script',
      status: 'unknown',
      source: 'local-rules',
      note: 'Script mod — check the creator page after a Sims 4 update if you see errors.',
      checkUrl: 'https://scarletsrealm.com/the-mod-list/'
    }
  ]
}

const AUTOFIX_ENTRIES: JournalEntry[] = [
  sampleJournalEntry({
    id: '20261128-190002-aa02',
    at: '2026-11-28T19:00:02.000Z',
    action: 'clear-caches',
    summary: 'Cleared 2 temporary cache items',
    origin: { by: 'auto-fix', runId: 'run-demo-1', issue: 'broken-ui' },
    undo: 'cannot-undo'
  }),
  sampleJournalEntry({
    id: '20261128-190001-aa01',
    at: '2026-11-28T19:00:01.000Z',
    action: 'disable-group',
    summary: 'Set aside UI Cheats Extension',
    groupId: 'dir:uicheats',
    groupLabel: 'UI Cheats Extension',
    hasScript: true,
    origin: { by: 'auto-fix', runId: 'run-demo-1', issue: 'broken-ui' },
    undo: 'can-undo'
  })
]

const RUN_DONE: AutoFixRunOutcome = {
  status: 'done',
  runId: 'run-demo-1',
  issue: 'broken-ui',
  entries: AUTOFIX_ENTRIES,
  skippedNotes: [],
  scan: sampleScan({
    symptom: 'broken-ui',
    findings: [],
    exceptionVerdict: {
      kind: 'safe-to-ignore',
      headline: 'No remaining mod errors spotted',
      summary: 'Your UI mod is safely set aside. Try opening The Sims 4 to see if your menus look normal again.',
      suspectGroupIds: [],
      suspectLabels: [],
      logFiles: []
    }
  })
}

let running: LaunchedApp

test.beforeAll(async () => {
  running = await launchApp()
  await running.page.addInitScript({
    content: `(() => {
      const style = document.createElement('style');
      style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
      const attach = () => { if (!style.isConnected) (document.head || document.documentElement).appendChild(style) };
      if (document.head) attach(); else window.addEventListener('DOMContentLoaded', attach, { once: true });
    })();`
  })
})

test.afterAll(async () => {
  await running?.close()
})

test('captures light and dark screenshots of v0.5.0 auto-fix, verdict, mod status, and history', async () => {
  const { page, app } = running

  await stubIpc(app, {
    'settings:get': SETTINGS_SEEN,
    'journal:recovery': NOTHING_RECOVERED,
    'patchguard:watch': NO_GAME_UPDATE,
    'locate:run': {
      folders: [SAMPLE_SCAN.folder],
      game: SAMPLE_SCAN.game,
      gameRunning: 'not-running'
    },
    'scan:run': { status: 'done', scan: SAMPLE_SCAN },
    'autofix:preview': PREVIEW,
    'autofix:run': RUN_DONE,
    'modstatus:check': MOD_STATUS,
    'journal:list': AUTOFIX_ENTRIES,
    'assist:status': { key: 'not-set', offer: 'hide' }
  })

  // 1. Check-up with Exception Verdict + Auto-Fix confirm preview + Post-Patch Mod Status
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Check-up' }).click()
  await expect(page.getByTestId('exception-verdict-card')).toBeVisible()
  await expect(page.getByTestId('autofix-panel')).toBeVisible()
  await expect(page.getByTestId('mod-status-card')).toBeVisible()

  await page.getByRole('button', { name: /Fix why my menus look broken/i }).click()
  const previewBox = page.getByTestId('autofix-preview')
  await expect(previewBox).toBeVisible()
  await previewBox.scrollIntoViewIfNeeded()
  await page.mouse.move(480, 650)
  await shoot(page, SLUG, 'checkup-autofix-preview')

  // 2. After clicking "Fix this for me"
  await page.getByRole('button', { name: /Fix this for me/i }).click()
  await expect(page.getByTestId('autofix-done')).toBeVisible()
  await page.mouse.move(480, 650)
  await shoot(page, SLUG, 'checkup-autofix-done')

  // 3. History showing folded Guided auto-fix group with Undo this fix
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'History' }).click()
  await expect(page.getByText('Guided auto-fix')).toBeVisible()
  await page.getByRole('button', { name: /Show details/i }).click()
  await page.mouse.move(480, 650)
  await shoot(page, SLUG, 'history-autofix-group')

  expect(running.consoleErrors).toEqual([])
})
