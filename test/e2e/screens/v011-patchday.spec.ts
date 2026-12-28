import { expect, test } from '@playwright/test'
import { PATCH_DAY_COPY } from '../../../src/shared/copy/patchday.ts'
import type { IpcInvoke } from '../../../src/shared/ipc.ts'
import type { GameVersionWatch, StartupRecovery, WaitingOnMod } from '../../../src/shared/model.ts'
import { HUBS_READY, PATCH_DAY_READY, PATCH_DAY_STEPS, notReadyPatchDayState } from '../../../src/shared/patchday.ts'
import { samplePatchDayPreview, samplePatchDayState } from '../../../src/shared/testing/patchday.ts'
import { sampleScan } from '../../../src/shared/testing/sample.ts'
import { launchApp, type LaunchedApp, openScreen, seenSettings, shoot, stubIpc } from '../support/app.ts'

const PR_SLUG = 'v011-patchday'

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }

const UPDATED_WATCH: GameVersionWatch = {
  current: '1.131.15.1020',
  lastSeen: '1.130.60.1030',
  changed: true,
  seenAt: '2026-12-01T18:00:00.000Z'
}

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const SAMPLE_WAITING: WaitingOnMod[] = [
  {
    groupId: 'cf:160101',
    label: 'MC Command Center',
    entryId: 'e-wait-1',
    setAsideAt: '2026-12-08T10:06:00.000Z',
    state: 'waiting',
    updatedAt: null
  },
  {
    groupId: 'cf:160102',
    label: 'UI Cheats Extension',
    entryId: 'e-upd-2',
    setAsideAt: '2026-12-08T10:06:00.000Z',
    state: 'updated',
    updatedAt: '2026-12-08T12:00:00.000Z'
  }
]

async function openPatchDay(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  const getReady = running.page.getByRole('button', { name: HUBS_READY ? 'Open Patch Day' : 'Get ready', exact: true })
  if ((await getReady.count()) > 0) {
    await getReady.click()
  } else {
    await openScreen(running.page, 'Patch Day')
  }
}

test('at 500×520 keyboard and mouse shortcuts focus all five steps without taking action', async () => {
  expect([HUBS_READY, PATCH_DAY_READY]).toEqual([true, true])
  const running = await launchApp({ fixture: 'clean' })
  const { app, page } = running
  try {
    await page.setViewportSize({ width: 500, height: 520 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const scan = sampleScan()
    await stubIpc(app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': seenSettings(scan.folder.path),
      'patchguard:watch': UPDATED_WATCH,
      'patchguard:waiting': SAMPLE_WAITING,
      'scan:run': { status: 'done', scan },
      'patchday:state': samplePatchDayState(),
      'patchday:set-aside-preview': { ok: true, value: samplePatchDayPreview(scan.id) }
    })
    await page.getByRole('button', { name: /closes by itself/i }).click()
    await expect(page.getByRole('heading', { name: 'Do this first', exact: true })).toBeVisible()

    // Allow state and preview reads, but intercept any request to act, launch or open a link.
    const channels = [
      'patchday:ack', 'patchday:set-aside', 'patchday:open-page', 'savecopies:make',
      'autofix:undo-run', 'fix:apply', 'journal:undo', 'patchguard:clear-holding',
      'patchguard:play', 'patchguard:seen', 'scan:run'
    ] satisfies (keyof IpcInvoke)[]
    const actions = await app.evaluateHandle(({ ipcMain }, names) => {
      const calls: string[] = []
      for (const name of names) {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, () => { calls.push(name) })
      }
      return calls
    }, channels)

    const open = page.getByRole('button', { name: 'Open Patch Day', exact: true })
    await open.press('Enter')
    await expect(page.getByRole('heading', { name: 'Patch Day', exact: true })).toBeFocused()
    const shortcut = page.getByRole('button', { name: 'Jump to step 2 · Review mods', exact: true })
    await expect(shortcut).toBeVisible()
    await expect(open).toHaveCount(0)
    await expect(page.getByRole('status', { name: 'Game update' })).toHaveCount(0)
    const selected = page.getByRole('checkbox', { name: 'Set aside UI Cheats Extension', exact: true })
    await expect(selected).toBeChecked()

    const rail = page.getByTestId('patch-day-rail')
    await expect(rail.getByRole('button')).toHaveCount(5)
    const labels = ['Save copies', 'Review mods', 'Game caches', 'Play and see', 'Mods set aside']
    const checkTarget = async (index: number) => {
      const section = page.getByRole('region', { name: `Step ${index + 1} · ${labels[index]}`, exact: true })
      await expect(section).toBeFocused()
      await expect(section.getByTestId(`patch-day-step-${PATCH_DAY_STEPS[index]}`)).toBeInViewport()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(await page.locator('html').evaluate(root => root.scrollWidth - root.clientWidth)).toBe(0)
    }

    await page.keyboard.press('Tab')
    await expect(shortcut).toBeFocused()
    await page.keyboard.press('Enter')
    await checkTarget(1)
    await shortcut.click()
    await checkTarget(1)
    for (const [index, id] of PATCH_DAY_STEPS.entries()) {
      const row = rail.getByTestId(`patch-day-rail-${id}`)
      await row.press('Space')
      await checkTarget(index)
      await row.click()
      await checkTarget(index)
    }
    await expect(selected).toBeChecked()
    expect(await actions.jsonValue()).toEqual([])
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('Patch Day offers a safe fallback when the checklist is unavailable', async () => {
  const running = await launchApp()
  const scan = sampleScan()
  try {
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': seenSettings(scan.folder.path),
      'patchguard:watch': UPDATED_WATCH,
      'patchguard:waiting': [],
      'patchday:state': notReadyPatchDayState(),
      'groups:disabled': [],
      'journal:list': []
    })
    await openPatchDay(running)
    if (PATCH_DAY_READY) {
      await expect(running.page.getByText(PATCH_DAY_COPY.notReadyTitle, { exact: true })).toBeVisible()
      await expect(running.page.getByTestId('patch-day-rail')).toHaveCount(0)
      await expect(running.page.getByRole('button', { name: 'Open Your mods' })).toBeEnabled()
    } else {
      await expect(running.page.getByRole('heading', { name: 'Patch-day script check', exact: true })).toBeVisible()
      await expect(running.page.getByTestId('patch-day-checklist')).toHaveCount(0)
    }
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.beforeEach(() => {
    expect(PATCH_DAY_READY).toBe(true)
  })

  test('shot: patch-day-active', async () => {
    const running = await launchApp()
    const scan = sampleScan()
    try {
      await stubIpc(running.app, {
        'journal:recovery': NOTHING_RECOVERED,
        'settings:get': seenSettings(scan.folder.path),
        'patchguard:watch': UPDATED_WATCH,
        'scan:run': { status: 'done', scan },
        'patchday:state': samplePatchDayState(),
        'patchday:set-aside-preview': { ok: true, value: samplePatchDayPreview(scan.id) },
        'patchguard:waiting': SAMPLE_WAITING
      })
      await openPatchDay(running)
      await expect(running.page.getByRole('heading', { name: PATCH_DAY_COPY.pageTitle, exact: true })).toBeVisible()
      await expect(running.page.getByTestId('patch-day-rail')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'patch-day-active')
    } finally {
      await running.close()
    }
  })

  test('shot: patch-day-wait-for-ea', async () => {
    const running = await launchApp()
    const scan = sampleScan()
    try {
      await stubIpc(running.app, {
        'journal:recovery': NOTHING_RECOVERED,
        'settings:get': seenSettings(scan.folder.path),
        'patchguard:watch': UPDATED_WATCH,
        'patchday:state': samplePatchDayState({
          note: {
            versionPrefix: '1.131',
            kind: 'wait-for-ea',
            title: 'This update has a problem in the game itself',
            body: 'Players are seeing loading loops even without mods. EA is working on a hotfix.',
            hasSource: true
          }
        }),
        'patchguard:waiting': []
      })
      await openPatchDay(running)
      await expect(running.page.getByTestId('patch-day-update-note')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'patch-day-wait-for-ea')
    } finally {
      await running.close()
    }
  })

  test('shot: patch-day-finished', async () => {
    const running = await launchApp()
    const scan = sampleScan()
    try {
      await stubIpc(running.app, {
        'journal:recovery': NOTHING_RECOVERED,
        'settings:get': seenSettings(scan.folder.path),
        'patchguard:watch': { ...UPDATED_WATCH, lastSeen: UPDATED_WATCH.current, changed: false },
        'patchday:state': samplePatchDayState({
          episode: {
            fromVersion: '1.130.60.1030',
            toVersion: '1.131.15.1020',
            noticedAt: '2026-12-08T10:00:00.000Z',
            closedAt: '2026-12-08T12:00:00.000Z'
          },
          steps: PATCH_DAY_STEPS.map((id) => ({
            id,
            state: id === 'put-back' ? 'not-needed' : 'done',
            at: id === 'put-back' ? null : '2026-12-08T11:30:00.000Z',
            runId: null,
            blockedBy: null
          }))
        }),
        'patchguard:waiting': []
      })
      await openPatchDay(running)
      await expect(running.page.getByTestId('patch-day-phase-line')).toContainText('Patch Day is done')
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'patch-day-finished')
    } finally {
      await running.close()
    }
  })
})
