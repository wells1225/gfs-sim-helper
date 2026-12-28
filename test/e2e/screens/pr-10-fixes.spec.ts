import { expect, test, type Locator } from '@playwright/test'
import type { DisabledGroup, JournalEntry, StartupRecovery } from '../../../src/shared/model.ts'
import { SAMPLE_SHA_A, SAMPLE_SHA_B, sampleJournalEntry, sampleScan } from '../../../src/shared/testing/sample.ts'
import { inOrder, launchApp, openScreen, shoot, stubIpc, type StubIpcMap } from '../support/app.ts'

const PR_SLUG = 'pr-10-fixes'

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }

const NO_BACKUPS_SUMMARY = {
  status: { state: 'none' as const },
  verifiedCount: 0,
  totalBytes: 0,
  reclaimableBytes: 0,
  reclaimableBackups: 0,
  canPrune: false
}

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

async function openCheckUp(extraStubs: StubIpcMap = {}) {
  const scan = sampleScan()
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': [],
      'groups:disabled': [],
      'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
      'scan:run': { status: 'done', scan },
      ...extraStubs
    })
    await running.page.getByRole('button', { name: /closes by itself/i }).click()
    await expect(running.page.getByRole('heading', { name: 'Do this first', exact: true })).toBeVisible()
    return { running, scan }
  } catch (err) {
    await running.close()
    throw err
  }
}

function buildHistoryEntries(): JournalEntry[] {
  const folderPath = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'
  const modsDir = `${folderPath}\\Mods`
  const holdingRoot = 'C:\\Users\\Lila\\AppData\\Local\\SimsHelper\\holding'

  return [
    sampleJournalEntry({
      id: '20261124-122000-aa01',
      at: '2026-11-24T12:20:00.000Z',
      action: 'set-aside-files',
      summary: 'Set aside 3 zip files from Mods',
      steps: [
        {
          kind: 'move',
          from: `${modsDir}\\bundle_1.zip`,
          to: `${holdingRoot}\\20261124-122000-aa01\\Mods\\bundle_1.zip`,
          bytes: 51_200,
          sha256: SAMPLE_SHA_A,
          state: 'applied'
        },
        {
          kind: 'move',
          from: `${modsDir}\\bundle_2.zip`,
          to: `${holdingRoot}\\20261124-122000-aa01\\Mods\\bundle_2.zip`,
          bytes: 32_400,
          sha256: SAMPLE_SHA_B,
          state: 'applied'
        },
        {
          kind: 'move',
          from: `${modsDir}\\Downloads\\pack.zip`,
          to: `${holdingRoot}\\20261124-122000-aa01\\Mods\\Downloads\\pack.zip`,
          bytes: 84_100,
          sha256: SAMPLE_SHA_A,
          state: 'applied'
        }
      ],
      status: 'done',
      undo: 'can-undo'
    }),
    sampleJournalEntry({
      id: '20261124-121500-aa02',
      at: '2026-11-24T12:15:00.000Z',
      action: 'turn-mods-on',
      summary: 'Turned mods and script mods back on',
      steps: [
        {
          kind: 'edit',
          path: `${folderPath}\\Options.ini`,
          savedCopy: `${holdingRoot}\\20261124-121500-aa02\\edits\\Options.ini`,
          beforeSha256: SAMPLE_SHA_A,
          afterSha256: SAMPLE_SHA_B,
          state: 'applied'
        }
      ],
      status: 'done',
      undo: 'can-undo'
    }),
    sampleJournalEntry({
      id: '20261124-121000-aa03',
      at: '2026-11-24T12:10:00.000Z',
      action: 'clear-caches',
      summary: 'Cleared 2 temporary cache items',
      steps: [
        { kind: 'remove-cache', path: `${folderPath}\\localthumbcache.package`, state: 'applied' },
        { kind: 'remove-cache', path: `${folderPath}\\cachestr`, state: 'applied' }
      ],
      status: 'done',
      undo: 'cannot-undo'
    }),
    sampleJournalEntry({
      id: '20261124-120500-aa04',
      at: '2026-11-24T12:05:00.000Z',
      action: 'disable-group',
      summary: 'Set aside Wicked Wardrobe',
      origin: { by: 'fifty-fifty', sessionId: 'ff-session-1', round: 2 },
      groupId: 'cf:901234',
      groupLabel: 'Wicked Wardrobe',
      status: 'undone',
      undoneAt: '2026-11-24T12:08:00.000Z'
    }),
    sampleJournalEntry({
      id: '20261124-120200-aa05',
      at: '2026-11-24T12:02:00.000Z',
      action: 'disable-group',
      summary: 'Set aside BuildBuy',
      origin: { by: 'fifty-fifty', sessionId: 'ff-session-1', round: 1 },
      groupId: 'dir:buildbuy',
      groupLabel: 'BuildBuy',
      status: 'undone',
      undoneAt: '2026-11-24T12:08:00.000Z'
    })
  ]
}

test('branch shot: history', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': buildHistoryEntries(),
      'backup:summary': NO_BACKUPS_SUMMARY
    })

    await openScreen(running.page, 'History')
    await expect(running.page.getByText('Set aside 3 zip files from Mods')).toBeVisible()
    await expect(running.page.getByText("Can't be undone")).toBeVisible()
    await expect(running.page.getByText('50/50 test')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'history')
  } finally {
    await running.close()
  }
})

test('branch shot: history-safety-copies', async () => {
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': buildHistoryEntries(),
      'backup:summary': {
        status: {
          state: 'verified',
          backupId: '20261124-122000-bk04',
          at: '2026-11-24T12:20:00.000Z'
        },
        verifiedCount: 4,
        totalBytes: Math.round(128.4 * 1024 * 1024),
        reclaimableBytes: Math.round(45.2 * 1024 * 1024),
        reclaimableBackups: 2,
        canPrune: true
      }
    })

    await openScreen(running.page, 'History')
    await expect(running.page.getByText('Safety copies', { exact: true })).toBeVisible()
    await expect(running.page.getByText('Free 45.2 MB from 2 older safety copies')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Clear old safety copies' })).toBeVisible()
    await expect(running.page.getByText('Set aside 3 zip files from Mods')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'history-safety-copies')
  } finally {
    await running.close()
  }
})

test('branch shot: history-undone', async () => {
  const running = await launchApp()
  try {
    const entries = buildHistoryEntries()
    const target = entries[0]!
    const undoneTarget: JournalEntry = {
      ...target,
      status: 'undone',
      undoneAt: '2026-11-24T12:25:00.000Z'
    }

    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': [target, entries[2]!],
      'journal:undo': { status: 'done', entry: undoneTarget },
      'backup:summary': NO_BACKUPS_SUMMARY
    })

    await openScreen(running.page, 'History')
    await expect(running.page.getByText('Set aside 3 zip files from Mods')).toBeVisible()

    await running.page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(running.page.getByText('Undone', { exact: true }).first()).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'history-undone')
  } finally {
    await running.close()
  }
})

test('History can undo another change through the Undone toast', async () => {
  const running = await launchApp()
  try {
    const { page } = running
    const entries = buildHistoryEntries().slice(0, 2)
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': entries,
      'journal:undo': inOrder(
        entries.map((entry) => ({ status: 'done', entry: { ...entry, status: 'undone' } }) as const)
      ),
      'backup:summary': NO_BACKUPS_SUMMARY
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 960, height: 700 })
    await openScreen(page, 'History')
    const history = page.locator('main')
    const undo = history.getByRole('button', { name: 'Undo', exact: true })
    await undo.first().click()
    await expect(undo).toHaveCount(1)
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: entries[0]!.summary })
    await expect(toast).toHaveCSS('opacity', '1')
    await expect(toast).toHaveCSS('pointer-events', 'none')

    // Reproduce a short window with the next Undo button directly under the notification.
    const button = (await undo.boundingBox())!
    const x = button.x + button.width / 2
    const y = button.y + button.height / 2
    await page.setViewportSize({ width: 960, height: Math.round(y + 64) })
    const box = (await toast.boundingBox())!
    expect(x).toBeGreaterThan(box.x)
    expect(x).toBeLessThan(box.x + box.width)
    expect(y).toBeGreaterThan(box.y)
    expect(y).toBeLessThan(box.y + box.height)

    // A single physical click can't retry after the toast times out.
    await page.mouse.click(x, y)
    await expect(history.getByText('Undone', { exact: true })).toHaveCount(2)
    await expect(toast).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

// Put the target in the vertical band occupied by the toast, then click just once.
// A locator click could retry until the notification disappears.
async function clickAlongsideToast(target: Locator, toast: Locator) {
  const page = target.page()
  await expect(toast).toHaveCSS('opacity', '1')
  await expect.poll(() => toast.evaluate((el) => el.getAnimations().length)).toBe(0)
  const band = (await toast.boundingBox())!
  const before = (await target.boundingBox())!
  const delta = before.y + before.height / 2 - (band.y + band.height / 2)
  await page.evaluate((dy) => {
    const win = globalThis as unknown as { scrollBy(x: number, y: number): void }
    win.scrollBy(0, dy)
  }, delta)
  const box = (await target.boundingBox())!
  const y = box.y + box.height / 2
  expect(y).toBeGreaterThan(band.y)
  expect(y).toBeLessThan(band.y + band.height)
  await expect(toast).toHaveAttribute('data-removed', 'false')
  await page.mouse.click(box.x + box.width / 2, y)
  expect(box.x).toBeGreaterThanOrEqual(band.x + band.width)
}

for (const target of ['individual change', 'guided fix', 'guided fix step']) {
  test(`History keeps Undo reachable with mixed notifications at 500×520 — ${target}`, async () => {
    const entries = buildHistoryEntries()
    const single = entries[0]!
    const fix = entries[1]!
    const origin = { by: 'auto-fix', runId: 'run-compact', issue: 'crashing' } as const
    const step = sampleJournalEntry({
      origin,
      summary: 'Set aside a duplicate copy of WinterClothingCollectionWithAnExceptionallyLongPackageName.package'
    })
    const restored = { ...(target === 'individual change' ? fix : step), status: 'undone' } as const
    const { running } = await openCheckUp({
      'fix:apply': { status: 'done', entry: fix },
      'journal:list': [single, fix, step],
      'journal:undo': inOrder([
        { status: 'done', entry: { ...single, status: 'undone' } },
        { status: 'done', entry: restored }
      ] as const),
      'autofix:undo-run': { status: 'done', entries: [restored] },
      'backup:summary': NO_BACKUPS_SUMMARY
    })
    try {
      const { page } = running
      await page.setViewportSize({ width: 500, height: 520 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.getByRole('button', { name: 'Turn mods back on' }).click()
      const toasts = page.locator('[data-sonner-toast]')
      const action = toasts.getByRole('button', { name: 'Undo' })
      await expect(action).toBeVisible()
      await openScreen(page, 'History')
      const history = page.locator('main')
      const card = history.locator('[data-slot="card"]').filter({
        hasText: target === 'individual change' ? fix.summary : 'Guided auto-fix'
      })
      if (target === 'guided fix step') {
        await card.getByRole('button', { name: 'Show details' }).click()
        const summary = card.getByText(step.summary)
        await expect(summary).toBeVisible()
        expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      await history.getByRole('button', { name: 'Undo', exact: true }).first().click()
      const confirmation = toasts.filter({ hasText: single.summary })
      await expect(confirmation).toHaveCSS('opacity', '1')
      await expect(action).toBeVisible()
      const name = target === 'guided fix' ? 'Undo this fix' : 'Undo'
      const undo = card.getByRole('button', { name, exact: true })
      await clickAlongsideToast(undo, confirmation)
      await expect(undo).toHaveCount(0)
      await expect(card.getByText('Undone', { exact: true }).first()).toBeVisible()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
}

test('History keeps the next Undo reachable with a fix toast behind the confirmation', async () => {
  const entries = buildHistoryEntries().slice(0, 2)
  const { running } = await openCheckUp({
    'fix:apply': { status: 'done', entry: entries[1]! },
    'journal:list': entries,
    'journal:undo': inOrder(
      entries.map((entry) => ({ status: 'done', entry: { ...entry, status: 'undone' } }) as const)
    ),
    'backup:summary': NO_BACKUPS_SUMMARY
  })
  try {
    const { page } = running
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 960, height: 700 })
    await page.getByRole('button', { name: 'Turn mods back on' }).click()
    const toasts = page.locator('[data-sonner-toast]')
    const action = toasts.getByRole('button', { name: 'Undo' })
    await expect(action).toBeVisible()
    await openScreen(page, 'History')
    const history = page.locator('main')
    const undo = history.getByRole('button', { name: 'Undo', exact: true })
    await expect(undo).toHaveCount(2)
    await undo.first().click()
    await expect(undo).toHaveCount(1)
    const confirmation = toasts.filter({ hasText: entries[0]!.summary })
    await expect(confirmation).toHaveCSS('opacity', '1')
    const button = (await undo.boundingBox())!
    const x = button.x + button.width / 2
    const y = button.y + button.height / 2
    await page.setViewportSize({ width: 960, height: Math.round(y + 64) })

    // Click just once while the earlier fix still has an Undo in the stack.
    await expect(action).toBeVisible()
    await expect(confirmation).toHaveAttribute('data-removed', 'false')
    await page.mouse.click(x, y)
    await expect(history.getByText('Undone', { exact: true })).toHaveCount(2)
    await expect(confirmation).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('hovering a fix toast keeps its Undo button available', async () => {
  const entry = buildHistoryEntries()[1]!
  const { running } = await openCheckUp({
    'fix:apply': { status: 'done', entry },
    'journal:undo': { status: 'done', entry: { ...entry, status: 'undone' } }
  })
  try {
    const { page } = running
    await page.clock.install()
    await page.getByRole('button', { name: 'Turn mods back on' }).click()
    const toast = page.locator('[data-sonner-toast]')
    await toast.getByText(entry.summary).hover()
    await expect(toast).toHaveAttribute('data-expanded', 'true')
    await page.clock.fastForward(8000) // Past the seven-second dismissal timer.
    await expect(toast).toHaveAttribute('data-removed', 'false')
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('main').getByText('Undone. Put back the way it was.')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

async function openModChanges(undoNewestFirst: boolean) {
  const hair = sampleJournalEntry({
    action: 'disable-group',
    groupId: 'dir:hair',
    groupLabel: 'Hair',
    summary: 'Set aside Hair'
  })
  const wardrobe = sampleJournalEntry({
    id: '20261124-120600-d1',
    action: 'disable-group',
    groupId: 'cf:901234',
    groupLabel: 'Wicked Wardrobe',
    summary: 'Set aside Wicked Wardrobe'
  })
  const undos = undoNewestFirst ? [wardrobe, hair] : [hair]
  const { running } = await openCheckUp({
    'fix:apply': inOrder([hair, wardrobe].map((entry) => ({ status: 'done', entry }) as const)),
    'journal:undo': inOrder(
      undos.map((entry) => ({ status: 'done', entry: { ...entry, status: 'undone' } }) as const)
    )
  })
  return { running, hair, wardrobe }
}

for (const [width, height] of [[960, 700], [500, 520]] as const) {
  test(`Mods keeps the next switch clickable and the older Undo reachable by keyboard at ${width}×${height}`, async () => {
    const { running, hair } = await openModChanges(false)
    try {
      const { page } = running
      await page.setViewportSize({ width, height })
      await openScreen(page, 'Your mods')
      await page.getByRole('switch', { name: 'Set Hair aside' }).click()
      const older = page.locator('[data-sonner-toast]').filter({ hasText: hair.summary })
      await expect(older).toHaveCSS('opacity', '1')

      const next = page.getByRole('switch', { name: 'Set Wicked Wardrobe aside' })
      await clickAlongsideToast(next, older)
      await expect(page.getByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).not.toBeChecked()
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(2)

      await page.keyboard.press('Alt+t')
      await expect(older).toHaveAttribute('data-expanded', 'true')
      const action = older.getByRole('button', { name: 'Undo' })
      // Each notification and its button are separate Tab stops, newest first.
      for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
      await expect(action).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('switch', { name: 'Set Hair aside' })).toBeChecked()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
}

for (const front of ['Undo', 'read-only', 'edge']) {
  const title = front === 'edge'
    ? 'Mods keeps the older Undo reachable across the right edge of the gap'
    : `Mods can undo the older change by moving the mouse from the front ${front} toast`
  test(title, async () => {
    const { running, hair, wardrobe } = await openModChanges(front === 'read-only')
    try {
      const { page } = running
      await openScreen(page, 'Your mods')
      const toasts = page.locator('[data-sonner-toast]')
      const older = toasts.filter({ hasText: hair.summary })
      const newer = toasts.filter({ hasText: wardrobe.summary })
      await page.getByRole('switch', { name: 'Set Hair aside' }).click()
      await expect(older).toBeVisible()
      await page.getByRole('switch', { name: 'Set Wicked Wardrobe aside' }).click()
      await expect(newer).toHaveCSS('opacity', '1')

      let start = newer.getByRole('button', { name: 'Undo' })
      if (front === 'read-only') {
        // Undoing the newest change leaves its confirmation in front of the older Undo.
        await start.click()
        await page.mouse.move(0, 0)
        await expect(newer).toHaveCount(0)
        start = toasts.filter({ hasText: 'Put Wicked Wardrobe back in Mods' })
        await expect(start.getByRole('button')).toHaveCount(0)
      }
      await page.bringToFront()
      await expect(older).toHaveAttribute('data-expanded', 'false')
      await expect(start).toHaveCSS('opacity', '1')
      // The card can still be sliding into place after its button has reached full opacity.
      const frontToast = front === 'read-only' ? start : newer
      await expect.poll(() => frontToast.evaluate((toast) => toast.getAnimations().length)).toBe(0)
      const from = (await start.boundingBox())!
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await expect(older).toHaveAttribute('data-expanded', 'true')
      await expect(older.getByRole('button', { name: 'Undo' })).toHaveCSS('opacity', '1')
      await expect.poll(() => older.evaluate((toast) => toast.getAnimations().length)).toBe(0)

      // Cross the gap in steps. A locator click can jump directly to the other button or retry.
      const to = (await older.getByRole('button', { name: 'Undo' }).boundingBox())!
      const x = to.x + to.width / 2
      const y = to.y + to.height / 2
      if (front === 'edge') {
        const lower = (await newer.boundingBox())!
        const upper = (await older.boundingBox())!
        const edge = lower.x + lower.width - 0.5
        await page.mouse.move(edge, from.y + from.height / 2, { steps: 6 })
        await page.mouse.move(edge, (lower.y + upper.y + upper.height) / 2, { steps: 6 })
        await expect(older).toHaveAttribute('data-expanded', 'true')
      }
      await page.mouse.move(x, y, { steps: 12 })
      await expect(older).toHaveAttribute('data-expanded', 'true')
      await expect(older.locator('button:hover')).toHaveCount(1)
      await page.mouse.click(x, y)
      await expect(page.getByRole('switch', { name: 'Set Hair aside' })).toBeChecked()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
}

test('branch shot: recovery-notice', async () => {
  const running = await launchApp()
  try {
    const interrupted = sampleJournalEntry({
      id: '20261124-120100-rec1',
      action: 'disable-group',
      summary: 'Set aside Wicked Wardrobe',
      groupId: 'cf:901234',
      groupLabel: 'Wicked Wardrobe',
      hasScript: true,
      status: 'needs-attention'
    })

    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': [interrupted]
    })

    await expect(running.page.getByText('A change was cut off before it finished')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'recovery-notice')
  } finally {
    await running.close()
  }
})

test('branch shot: recovery-put-back', async () => {
  const running = await launchApp()
  try {
    const putBack = sampleJournalEntry({
      id: '20261124-120100-rec2',
      action: 'disable-group',
      summary: 'Set aside Wicked Wardrobe',
      groupId: 'cf:901234',
      groupLabel: 'Wicked Wardrobe',
      status: 'undone',
      undo: 'can-undo',
      undoneAt: '2026-11-24T12:20:00.000Z'
    })

    await stubIpc(running.app, {
      'journal:recovery': { status: 'finished', touched: [putBack] },
      'journal:list': [putBack]
    })

    await expect(running.page.getByText('A change was cut off, so we put things back as they were.')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'recovery-put-back')
  } finally {
    await running.close()
  }
})

test('branch shot: recovery-failed', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'journal:recovery': { status: 'failed' },
      'journal:list': []
    })

    await expect(running.page.getByText('We could not check for a cut-off change')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'recovery-failed')
  } finally {
    await running.close()
  }
})

test('branch shot: mods-no-check-up', async () => {
  const running = await launchApp()
  try {
    const disabled: DisabledGroup[] = [
      {
        groupId: 'cf:901234',
        label: 'Wicked Wardrobe',
        entryId: '20261124-120500-d1',
        at: '2026-11-24T12:05:00.000Z',
        origin: 'fix'
      },
      {
        groupId: 'dir:buildbuy',
        label: 'BuildBuy',
        entryId: '20261124-114000-d2',
        at: '2026-11-24T11:40:00.000Z',
        origin: 'fifty-fifty'
      }
    ]

    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'journal:list': [],
      'groups:disabled': disabled
    })

    await openScreen(running.page, 'Your mods')
    await expect(running.page.getByText('Run a check-up to see all your mods')).toBeVisible()
    await expect(running.page.getByText('Wicked Wardrobe')).toBeVisible()
    await expect(running.page.getByText('BuildBuy')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'mods-no-check-up')
  } finally {
    await running.close()
  }
})

test('after-main shot: finding-with-fix', async () => {
  const { running } = await openCheckUp()
  try {
    await expect(running.page.getByRole('button', { name: 'Turn mods back on' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Move it up a folder' })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'finding-with-fix')
  } finally {
    await running.close()
  }
})

test('after-main shot: fix-backing-up', async () => {
  const { running } = await openCheckUp()
  try {
    await running.app.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('fix:apply')
      ipcMain.handle('fix:apply', () => {
        setTimeout(() => {
          const win = BrowserWindow.getAllWindows()[0]
          if (win && !win.isDestroyed()) {
            win.webContents.send('progress', {
              task: 'backup',
              stage: 'copying',
              done: 1240,
              total: 5300
            })
          }
        }, 50)
        return new Promise(() => {
          // Held open so the screenshot captures the backup progress state
        })
      })
    })

    await running.page.getByRole('button', { name: 'Turn mods back on' }).click()
    await expect(running.page.getByText('Making a safety copy first…')).toBeVisible()
    await expect(running.page.getByText('Copying 1,240 of 5,300 files')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'fix-backing-up')
  } finally {
    await running.close()
  }
})

test('after-main shot: fix-done', async () => {
  const doneEntry = sampleJournalEntry({
    id: '20261124-121500-fx01',
    at: '2026-11-24T12:15:00.000Z',
    action: 'turn-mods-on',
    summary: 'Turned mods and script mods back on',
    status: 'done',
    undo: 'can-undo'
  })

  const { running } = await openCheckUp({
    'fix:apply': { status: 'done', entry: doneEntry }
  })
  try {
    await running.page.getByRole('button', { name: 'Turn mods back on' }).click()
    await expect(
      running.page.locator('main').getByText('Turned mods and script mods back on', { exact: true })
    ).toBeVisible()
    await expect(running.page.locator('main').getByRole('button', { name: 'Undo', exact: true })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'fix-done')
  } finally {
    await running.close()
  }
})

test('after-main shot: fix-game-running', async () => {
  const { running } = await openCheckUp({
    'fix:apply': { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }
  })
  try {
    await running.page.getByRole('button', { name: 'Turn mods back on' }).click()
    await expect(
      running.page.getByText('The Sims 4 is still open. Save and close the game, then try again.')
    ).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Try again' })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'fix-game-running')
  } finally {
    await running.close()
  }
})

test('after-main shot: mods-list', async () => {
  const disabled: DisabledGroup[] = [
    {
      groupId: 'dir:buildbuy',
      label: 'BuildBuy',
      entryId: '20261124-114000-d2',
      at: '2026-11-24T11:40:00.000Z',
      origin: 'fix'
    }
  ]

  const { running } = await openCheckUp({
    'groups:disabled': disabled,
    'journal:list': [
      sampleJournalEntry({
        id: '20261124-114000-d2',
        at: '2026-11-24T11:40:00.000Z',
        action: 'disable-group',
        summary: 'Set aside BuildBuy',
        groupId: 'dir:buildbuy',
        groupLabel: 'BuildBuy',
        hasScript: false,
        status: 'done',
        undo: 'can-undo'
      })
    ]
  })
  try {
    await openScreen(running.page, 'Your mods')
    await expect(running.page.getByRole('searchbox', { name: 'Search your mods' })).toBeVisible()
    await expect(running.page.getByText('Wicked Wardrobe')).toBeVisible()
    await expect(running.page.getByText('Hair')).toBeVisible()
    await expect(running.page.getByText('BuildBuy')).toBeVisible()
    await expect(running.page.getByText('2 active')).toBeVisible()
    await expect(running.page.getByText('1 set aside')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'mods-list')
  } finally {
    await running.close()
  }
})
