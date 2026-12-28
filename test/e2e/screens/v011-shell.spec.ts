import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { PlaySetsState } from '../../../src/shared/corebundle.ts'
import type { GameVersionWatch, StartupRecovery } from '../../../src/shared/model.ts'
import { HUBS_READY, PATCH_DAY_READY } from '../../../src/shared/patchday.ts'
import { samplePatchDayPreview, samplePatchDayState } from '../../../src/shared/testing/patchday.ts'
import { sampleJournalEntry, sampleScan } from '../../../src/shared/testing/sample.ts'
import {
  HUB,
  currentEntry,
  launchApp,
  openAbout,
  openAiHelpers,
  openScreen,
  primaryNav,
  sectionNav,
  seenSettings,
  setColorScheme,
  stubIpc,
  type LaunchedApp
} from '../support/app.ts'

const PR_SLUG = 'v011-shell'
const SIMS_FOLDER = 'C:\\Users\\Player\\Documents\\Electronic Arts\\The Sims 4'

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const UPDATED_WATCH: GameVersionWatch = {
  current: '1.131.15.1020',
  lastSeen: '1.130.60.1030',
  changed: true,
  seenAt: '2026-12-01T18:00:00.000Z'
}

const MODS_OFF_PLAYSETS: PlaySetsState = {
  ready: true,
  folderPath: SIMS_FOLDER,
  sets: [],
  activeSetId: null,
  matchesActive: false,
  modsOff: { at: new Date('2026-12-05T12:00:00.000Z'), entryId: 'e-mods-off' },
  interrupted: null,
  heldByPlaySets: 0
}

async function shootAt1024(page: Page, name: string): Promise<void> {
  const outDir = resolve(process.cwd(), 'test-results', 'screens', PR_SLUG)
  await mkdir(outDir, { recursive: true })
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.emulateMedia({ reducedMotion: 'reduce' })

  await setColorScheme(page, 'light')
  await page.screenshot({ path: join(outDir, `${name}-light.png`) })

  await setColorScheme(page, 'dark')
  await page.screenshot({ path: join(outDir, `${name}-dark.png`) })

  await page.emulateMedia({ colorScheme: 'light' })
}

interface MinimalElement {
  tagName: string
  textContent: string | null
  getAttribute(name: string): string | null
  closest(selector: string): unknown
  contains(other: unknown): boolean
}

interface MinimalDocument {
  activeElement: MinimalElement | null
  getElementById(id: string): MinimalElement | null
}

async function assertFocusInsideScreen(page: Page): Promise<void> {
  const ok = await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: MinimalDocument }).document
    const screenEl = doc.getElementById('screen')
    const active = doc.activeElement
    if (!screenEl || !active) return false
    if (active === screenEl) return Boolean(screenEl.getAttribute('aria-label'))
    if (!screenEl.contains(active)) return false
    return (
      active.tagName === 'H1' ||
      active.tagName === 'H2' ||
      active.getAttribute('data-slot') === 'card-title'
    )
  })
  expect(ok).toBe(true)
}

async function assertFitsWindow(page: Page): Promise<void> {
  const overflow = await page.locator('html').evaluate(root => root.scrollWidth - root.clientWidth)
  expect(overflow).toBe(0)
}

async function tabUntilFocused(page: Page, targetLabel: string, scope: 'Primary' | 'Section'): Promise<void> {
  // Start each walk at the first control, even when the previous screen has dozens of inputs.
  await page.getByRole('button', { name: 'Skip to screen', exact: true }).focus()
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press('Tab')
    const matched = await page.evaluate(
      ({ label, navName }) => {
        const doc = (globalThis as unknown as { document: MinimalDocument }).document
        const active = doc.activeElement
        if (!active || active.tagName !== 'BUTTON') return false
        const nav = active.closest(`nav[aria-label="${navName}"]`)
        return nav !== null && active.textContent?.trim() === label
      },
      { label: targetLabel, navName: scope }
    )
    if (matched) return
  }
  throw new Error(`Could not reach "${targetLabel}" in ${scope} nav via Tab`)
}

async function setupBaseApp(): Promise<LaunchedApp> {
  const running = await launchApp()
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.setViewportSize({ width: 1024, height: 768 })
  await stubIpc(running.app, {
    'settings:get': seenSettings(SIMS_FOLDER),
    'journal:recovery': { status: 'finished', touched: [] },
    'journal:list': [],
    'fifty:get': null,
    'scan:run': { status: 'done', scan: sampleScan({ id: 'scan-shell-1' }) },
    'patchday:state': samplePatchDayState(),
    'patchday:set-aside-preview': { ok: true, value: samplePatchDayPreview('scan-shell-1') },
    'patchguard:waiting': []
  })
  await expect(primaryNav(running.page)).toBeVisible()
  await expect(running.page.getByRole('heading', { name: 'What happened?', exact: true })).toBeVisible()
  return running
}

test.describe('v0.11.0 hub shell', () => {
  test.beforeEach(() => {
    expect([HUBS_READY, PATCH_DAY_READY]).toEqual([true, true])
  })

  test('keyboard-only walk reaches every visible hub and section tab on one row and moves focus to headings', async () => {
    const running = await setupBaseApp()
    try {
      const { page } = running

      // Primary nav buttons stay on a single horizontal row at 1024 px width.
      const primaryButtons = primaryNav(page).getByRole('button')
      const count = await primaryButtons.count()
      const tops = new Set<number>()
      const labels: string[] = []
      for (let i = 0; i < count; i += 1) {
        const btn = primaryButtons.nth(i)
        const box = await btn.boundingBox()
        expect(box).not.toBeNull()
        tops.add(Math.round(box!.y))
        labels.push((await btn.textContent())!.trim())
      }
      expect(tops.size).toBe(1)
      expect(labels).toEqual(Object.values(HUB))

      // Walk every hub via Tab + Enter (no mouse).
      for (const hubLabel of labels) {
        await tabUntilFocused(page, hubLabel, 'Primary')
        await page.keyboard.press('Enter')
        await assertFocusInsideScreen(page)

        // Walk every visible section, including Home and the single Save copies tab.
        if (hubLabel !== HUB.patchDay && hubLabel !== HUB.history) {
          const tabs = sectionNav(page).getByRole('button')
          const tabCount = await tabs.count()
          const tabLabels: string[] = []
          for (let j = 0; j < tabCount; j += 1) {
            tabLabels.push((await tabs.nth(j).textContent())!.trim())
          }
          for (const tabLabel of tabLabels) {
            await tabUntilFocused(page, tabLabel, 'Section')
            await page.keyboard.press('Enter')
            await assertFocusInsideScreen(page)
          }
        }
      }

      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  test('Back and Forward buttons and shortcuts replay the path until a hub clears both stacks', async () => {
    const running = await setupBaseApp()
    try {
      const { page } = running

      // what-happened -> symptom -> check-up -> Send to Tyler.
      await page.getByRole('button', { name: /crash/i }).first().click()
      await expect(page.getByRole('button', { name: /Send to Tyler/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Send to Tyler/i }).first().click()

      await expect(page.getByRole('button', { name: 'Back to Check-up', exact: true })).toBeVisible()

      await page.keyboard.press('Alt+ArrowLeft')
      await expect(page.getByRole('button', { name: 'Back to What happened?', exact: true })).toBeVisible()

      await page.keyboard.press('Alt+ArrowLeft')
      await expect(page.getByRole('button', { name: /^Back to / })).toHaveCount(0)

      await expect(page.getByRole('button', { name: 'Forward to Check-up', exact: true })).toBeVisible()
      await page.keyboard.press('Alt+ArrowRight')
      await expect(page.locator('#screen')).toHaveAttribute('aria-label', 'Check-up')
      await page.getByRole('button', { name: 'Forward to Send to Tyler', exact: true }).click()
      await expect(page.locator('#screen')).toHaveAttribute('aria-label', 'Send to Tyler')
      await expect(page.getByRole('button', { name: /^Forward to / })).toHaveCount(0)
      await page.getByRole('button', { name: 'Back to Check-up', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Back to What happened?', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Forward to Send to Tyler', exact: true })).toBeVisible()
      await openScreen(page, 'Patch Day')
      await expect(page.getByRole('button', { name: /^(Back|Forward) to / })).toHaveCount(0)

      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  for (const [width, height] of [[500, 520], [430, 860], [1600, 1000]] as const) {
    test(`keeps shell actions and the offline builder reachable at ${width}x${height}`, async () => {
      const running = await setupBaseApp()
      try {
        const { page } = running
        await page.setViewportSize({ width, height })
        for (const scheme of ['light', 'dark'] as const) {
          await setColorScheme(page, scheme)
          await openScreen(page, 'What happened?')
          await expect(await currentEntry(page, 'What happened?')).toHaveAttribute('aria-current', 'page')
          await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
          await assertFitsWindow(page)

          const primary = primaryNav(page)
          await primary.getByRole('button', { name: 'Home', exact: true }).focus()
          await page.keyboard.press('End')
          const history = primary.getByRole('button', { name: 'History', exact: true })
          await expect(history).toBeFocused()
          await expect(history).toBeInViewport({ ratio: 1 })
          await page.keyboard.press('Enter')
          await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible()
          await assertFitsWindow(page)

          await openAiHelpers(page)
          await expect(page.getByRole('heading', { name: 'AI helpers', exact: true })).toBeVisible()
          await assertFitsWindow(page)
          await openAbout(page)
          await expect(page.getByRole('region', { name: 'Updates' })).toBeVisible()
          await expect(page.getByTestId('setup-guide-card')).toContainText('Setup guide')
          await assertFitsWindow(page)
          await openScreen(page, 'Patch Day')
          await expect(page.getByRole('heading', { name: 'Patch Day', exact: true })).toBeVisible()
          await expect(page.getByTestId('patch-day-rail')).toBeVisible()
          await expect(page.getByTestId(/^patch-day-rail-/)).toHaveCount(5)
          await assertFitsWindow(page)
          await openScreen(page, 'Make furniture')
          await expect(await currentEntry(page, 'Make furniture')).toHaveAttribute('aria-current', 'page')
          const builder = page.getByTestId('studio3d-builder')
          await builder.getByRole('button', { name: 'Start building' }).click()
          await expect(builder.getByRole('heading', { name: '1. What should it be?' })).toBeVisible()
          await assertFitsWindow(page)
        }
        expect(running.consoleErrors).toEqual([])
      } finally {
        await running.close()
      }
    })
  }

  test('at 200% zoom the primary row scrolls within the page and keeps the focused hub visible', async () => {
    const running = await setupBaseApp()
    try {
      const { app, page } = running
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2)
      })
      await expect.poll(() => page.locator('html').evaluate(root => root.clientWidth)).toBeLessThanOrEqual(512)
      const primary = primaryNav(page)
      await primary.getByRole('button', { name: 'Home', exact: true }).focus()
      await page.keyboard.press('End')
      const history = primary.getByRole('button', { name: 'History', exact: true })
      await expect(history).toBeFocused()
      await expect(history).toBeInViewport({ ratio: 1 })
      await assertFitsWindow(page)
      await page.keyboard.press('Home')
      await expect(primary.getByRole('button', { name: 'Home', exact: true })).toBeInViewport({ ratio: 1 })
      await openScreen(page, 'Make furniture')
      await expect(page.getByTestId('studio3d-builder')).toBeVisible()
      await assertFitsWindow(page)
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  test('leaves Alt+Left to the Patch Day dialog and the creation sort menu until dismissed', async () => {
    const running = await setupBaseApp()
    try {
      const { app, page } = running
      await stubIpc(app, {
        'patchguard:waiting': [{
          groupId: 'cf:160103', label: 'Wardrobe', entryId: 'e-wardrobe',
          setAsideAt: '2026-11-22T12:00:03.000Z', state: 'back-in-mods', updatedAt: null
        }],
        'studio3d:projects': [{
          id: 's3-shell', createdAt: '2026-12-13T12:00:00.000Z', updatedAt: '2026-12-13T12:00:00.000Z',
          title: 'Family portrait', mode: 'picture', archetype: 'wall-painting', status: 'ready',
          swatchCount: 1, swatches: [{ index: 0, name: 'Original', colorHex: '#428676' }],
          triangles: 12, spentCents: 0, installedFolder: null, installedGroupId: null, lastEntryId: null, lastError: null
        }]
      })
      const back = page.getByRole('button', { name: 'Back to What happened?', exact: true })
      await page.getByRole('button', { name: /The Sims 4 just updated/ }).click()
      await expect(back).toBeVisible()
      await page.getByRole('button', { name: 'Clear the old copy', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Clear the old copy of Wardrobe?' })
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
      await page.keyboard.press('Alt+ArrowLeft')

      await page.getByRole('button', { name: /Frame a family screenshot/ }).click()
      await expect(back).toBeVisible()
      await page.getByRole('button', { name: /Sort creations/ }).click()
      const menu = page.getByRole('menu')
      await expect(menu).toBeVisible()
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(menu).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(page.getByRole('heading', { name: 'What happened?', exact: true })).toBeVisible()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  test('disables all nav buttons and hides Play while startup recovery runs, then enables them', async () => {
    const running = await launchApp()
    try {
      const { page } = running
      await page.addInitScript({ content: NO_TRANSITIONS })
      await page.setViewportSize({ width: 1024, height: 768 })

      await running.app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('journal:recovery')
        ipcMain.handle(
          'journal:recovery',
          () =>
            new Promise<StartupRecovery>((resolveRecovery) => {
              setTimeout(() => resolveRecovery({ status: 'finished', touched: [] }), 900)
            })
        )
      })
      await stubIpc(running.app, {
        'settings:get': seenSettings(SIMS_FOLDER),
        'journal:list': [],
        'fifty:get': null
      })

      await expect(page.getByText('Checking your last session...')).toBeVisible()
      const headerButtons = page.getByRole('banner').getByRole('button')
      const count = await headerButtons.count()
      for (let i = 0; i < count; i += 1) {
        await expect(headerButtons.nth(i)).toBeDisabled()
      }
      await expect(page.getByRole('banner').getByRole('button', { name: 'Play', exact: true })).toHaveCount(0)

      await expect(page.getByText('Checking your last session...')).toHaveCount(0)
      await expect(primaryNav(page).getByRole('button', { name: HUB.home, exact: true })).toBeEnabled()
      await expect(page.getByRole('banner').getByRole('button', { name: 'About', exact: true })).toBeEnabled()
      await expect(page.getByRole('banner').getByRole('button', { name: 'Play', exact: true })).toBeVisible()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  test('prioritizes banners, folds lower notices behind Show more, resets on navigation, and pins recovery first', async () => {
    const running = await launchApp()
    try {
      const { page } = running
      await page.addInitScript({ content: NO_TRANSITIONS })
      await page.setViewportSize({ width: 1024, height: 768 })

      await stubIpc(running.app, {
        'settings:get': seenSettings(SIMS_FOLDER),
        'journal:recovery': { status: 'finished', touched: [] },
        'journal:list': [],
        'fifty:get': null,
        'playsets:state': MODS_OFF_PLAYSETS,
        'patchguard:watch': UPDATED_WATCH,
        'update:get': { state: 'ready', current: '0.10.0', next: '0.11.0' },
        'update:check': { state: 'ready', current: '0.10.0', next: '0.11.0' }
      })

      // Play-sets alert and Game update shown; App update folded behind "Show 1 more notice".
      await expect(page.getByRole('status', { name: 'Mods switched off' })).toBeVisible()
      await expect(page.getByRole('status', { name: 'Game update' })).toBeVisible()
      await expect(page.getByRole('status', { name: 'Update', exact: true })).toBeHidden()
      const toggle = page.getByRole('button', { name: 'Show 1 more notice', exact: true })
      await expect(toggle).toBeVisible()

      await toggle.click()
      await expect(page.getByRole('status', { name: 'Update', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Hide extra notices', exact: true })).toBeVisible()

      // Patch Day removes the duplicate game notice, leaving room for the app update.
      await primaryNav(page).getByRole('button', { name: HUB.patchDay, exact: true }).click()
      await expect(page.getByRole('heading', { name: HUB.patchDay, exact: true })).toBeVisible()
      await expect(page.getByRole('status', { name: 'Game update' })).toHaveCount(0)
      await expect(page.getByRole('status', { name: 'Mods switched off' })).toBeVisible()
      await expect(page.getByRole('status', { name: 'Update', exact: true })).toBeVisible()
      await expect(toggle).toHaveCount(0)

      // Returning to three notices must restore the game notice and reset expansion.
      await primaryNav(page).getByRole('button', { name: HUB.home, exact: true }).click()
      await expect(page.getByRole('status', { name: 'Game update' })).toBeVisible()
      await expect(toggle).toBeVisible()
      await expect(page.getByRole('status', { name: 'Update', exact: true })).toBeHidden()

      // Finished recovery with a put-back entry shows RecoveryNotice first on every hub.
      const putBack = sampleJournalEntry({
        id: 'e-shell-recovery',
        summary: 'Set aside Hair',
        status: 'undone',
        undo: 'can-undo',
        undoneAt: '2026-12-05T12:20:00.000Z'
      })
      await stubIpc(running.app, {
        'settings:get': seenSettings(SIMS_FOLDER),
        'journal:recovery': { status: 'finished', touched: [putBack] },
        'journal:list': [putBack],
        'fifty:get': null,
        'patchguard:watch': UPDATED_WATCH
      })

      for (const hubLabel of [HUB.home, HUB.patchDay, HUB.modsCc, HUB.saves, HUB.create, HUB.history]) {
        const btn = primaryNav(page).getByRole('button', { name: hubLabel, exact: true })
        if ((await btn.count()) === 0) continue
        await btn.click()
        const firstBanner = page.locator('[data-banner]:not([hidden]):not(:empty)').first()
        await expect(firstBanner).toHaveAttribute('data-banner', 'recovery')
      }

      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })

  test('captures light and dark screenshots at 1024x768 for every hub root and a level-2 screen with Back bar', async () => {
    const running = await setupBaseApp()
    try {
      const { page } = running

      const hubShots: [string, string][] = [
        [HUB.home, 'hub-home'],
        [HUB.patchDay, 'hub-patch-day'],
        [HUB.modsCc, 'hub-mods-cc'],
        [HUB.saves, 'hub-saves'],
        [HUB.create, 'hub-create'],
        [HUB.history, 'hub-history']
      ]

      for (const [label, slug] of hubShots) {
        const btn = primaryNav(page).getByRole('button', { name: label, exact: true })
        if ((await btn.count()) === 0) continue
        await btn.click()
        await shootAt1024(page, slug)
      }

      await openAbout(page)
      await shootAt1024(page, 'hub-about')

      // Level-2 screen with Back bar (what-happened -> check-up -> Send to Tyler).
      await primaryNav(page).getByRole('button', { name: HUB.home, exact: true }).click()
      await page.getByRole('button', { name: /crash/i }).first().click()
      await page.getByRole('button', { name: /Send to Tyler/i }).first().click()
      await expect(page.getByRole('button', { name: 'Back to Check-up', exact: true })).toBeVisible()
      await shootAt1024(page, 'level-2-back-bar')

      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
})
