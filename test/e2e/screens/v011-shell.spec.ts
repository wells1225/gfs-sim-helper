import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { PlaySetsState } from '../../../src/shared/corebundle.ts'
import type { GameVersionWatch, StartupRecovery } from '../../../src/shared/model.ts'
import { HUBS_READY } from '../../../src/shared/patchday.ts'
import { sampleJournalEntry, sampleScan } from '../../../src/shared/testing/sample.ts'
import {
  HUB,
  launchApp,
  openAbout,
  primaryNav,
  sectionNav,
  seenSettings,
  setColorScheme,
  stubIpc,
  type LaunchedApp
} from '../support/app.ts'

const PR_SLUG = 'v011-shell'
const READY_NOTE = 'Hub shell stays hidden until the L11-1 live check passes (HUBS_READY is false)'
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
  blur(): void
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

async function blurActive(page: Page): Promise<void> {
  await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: MinimalDocument }).document
    doc.activeElement?.blur()
  })
}

async function tabUntilFocused(page: Page, targetLabel: string, scope: 'Primary' | 'Section'): Promise<void> {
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
    'scan:run': { status: 'done', scan: sampleScan({ id: 'scan-shell-1' }) }
  })
  await expect(primaryNav(running.page)).toBeVisible()
  return running
}

test.describe('v0.11.0 hub shell', () => {
  test.skip(!HUBS_READY, READY_NOTE)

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

      // Walk every hub via Tab + Enter (no mouse).
      for (const hubLabel of labels) {
        await blurActive(page)
        await tabUntilFocused(page, hubLabel, 'Primary')
        await page.keyboard.press('Enter')
        await assertFocusInsideScreen(page)

        // For Mods & CC and Create, also walk every section tab by keyboard.
        if (hubLabel === HUB.modsCc || hubLabel === HUB.create) {
          const tabs = sectionNav(page).getByRole('button')
          const tabCount = await tabs.count()
          const tabLabels: string[] = []
          for (let j = 0; j < tabCount; j += 1) {
            tabLabels.push((await tabs.nth(j).textContent())!.trim())
          }
          for (const tabLabel of tabLabels) {
            await blurActive(page)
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

  test('Back bar shows parent title, Alt+Left pops the stack, and hub click clears Back', async () => {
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

      // Hub click clears Back even from a deeper route.
      await page.getByRole('button', { name: /crash/i }).first().click()
      await expect(page.getByRole('button', { name: 'Back to What happened?', exact: true })).toBeVisible()
      await primaryNav(page).getByRole('button', { name: HUB.patchDay, exact: true }).click()
      await expect(page.getByRole('button', { name: /^Back to / })).toHaveCount(0)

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
      await expect(page.getByRole('status', { name: 'Update' })).toBeHidden()
      const toggle = page.getByRole('button', { name: 'Show 1 more notice', exact: true })
      await expect(toggle).toBeVisible()

      await toggle.click()
      await expect(page.getByRole('status', { name: 'Update' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Hide extra notices', exact: true })).toBeVisible()

      // Navigating resets expanded back to collapsed.
      await primaryNav(page).getByRole('button', { name: HUB.patchDay, exact: true }).click()
      await expect(page.getByRole('button', { name: 'Show 1 more notice', exact: true })).toBeVisible()
      await expect(page.getByRole('status', { name: 'Update' })).toBeHidden()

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
