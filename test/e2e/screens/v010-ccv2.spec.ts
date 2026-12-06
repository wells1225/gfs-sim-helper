import { expect, test } from '@playwright/test'
import type { CcItem, CcPackage, CcSnapshotSummary } from '../../../src/shared/ccinspector.ts'
import { TOWNIE_FIXER_READY, type TownieOutcome, type TowniePreview } from '../../../src/shared/ccv2.ts'
import { TOWNIE_COPY } from '../../../src/shared/copy/towniefixer.ts'
import { CC_INSPECTOR_READY } from '../../../src/shared/model.ts'
import { sampleJournalEntry } from '../../../src/shared/testing/sample.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'v010-ccv2'
const READY_NOTE = 'Townie fixer card stays hidden until Tyler completes the live-PC §9 checklist (TOWNIE_FIXER_READY is false)'

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const SUMMARY: CcSnapshotSummary = {
  snapshotId: '20261206-120000-cc01',
  scanId: 'scan-1',
  builtAt: '2026-12-06T12:00:00.000Z',
  packages: 4,
  items: 3,
  trayItems: 0,
  skipped: 0,
  truncated: false,
  health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
  meshCheck: { state: 'on' },
  notInTray: { state: 'on' },
  notInTrayPackages: 1,
  perf: { state: 'off', why: 'not-ready' },
  heavyPackages: 0,
  veryHeavyPackages: 0
}

const PKG: CcPackage = {
  id: 'p0',
  relPath: 'CAS/Hair/UncompressedHair.package',
  groupId: 'dir:cas',
  groupLabel: 'CAS',
  groupFileCount: 4,
  bytes: 3 * 1024 * 1024,
  read: 'ok',
  itemCount: 2,
  health: [],
  trayUse: 'not-used',
  setAside: false,
  perf: null
}

const ITEM: CcItem = {
  id: 'i0',
  kind: 'cas',
  name: 'Uncompressed Wavy Hair',
  instance: '0x2000000100000001',
  packageId: 'p0',
  health: [],
  trayUse: 'not-used',
  hasThumb: false,
  perf: null
}

const PREVIEW: TowniePreview = {
  previewId: '20261206-120001-pv01',
  snapshotId: SUMMARY.snapshotId,
  files: [
    { packageId: 'p0', relPath: 'CAS/Hair/UncompressedHair.package', bytes: 3 * 1024 * 1024, items: 2 },
    { packageId: 'p1', relPath: 'CAS/Tops/ZlibSweater.package', bytes: 2 * 1024 * 1024, items: 1 }
  ],
  leftAlone: [
    { packageId: 'p2', relPath: 'Overrides/DefaultEyes.package', why: 'replaces-game-item' },
    { packageId: 'p3', relPath: 'From Tyler - Gift/TylerHat.package', why: 'helper-folder' }
  ],
  more: false,
  bytes: 5 * 1024 * 1024
}

const DONE_OUTCOME: TownieOutcome = {
  ok: true,
  status: 'done',
  entry: sampleJournalEntry({
    id: '20261206-120002-tf01',
    action: 'townie-fix',
    summary: 'Kept 3 items in 2 files off townies'
  }),
  files: 2,
  items: 3,
  leftAlone: []
}

async function openCcInspector(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Custom content', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Custom content & Library', exact: true })).toBeVisible()
}

test('Custom content screen hides the townie fixer card while TOWNIE_FIXER_READY is false', async () => {
  test.skip(!CC_INSPECTOR_READY, 'CC Inspector screen is hidden')
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'ccinspector:status': { status: 'ok', building: false, snapshot: SUMMARY },
      'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM], packages: [PKG] },
      'ccinspector:tray': { status: 'ok', trayItems: [] },
      'ccinspector:thumbnail': { status: 'none' }
    })
    await openCcInspector(running)
    await expect(running.page.getByText('Uncompressed Wavy Hair')).toBeVisible()
    await expect(running.page.getByText(TOWNIE_COPY.title)).toHaveCount(TOWNIE_FIXER_READY ? 1 : 0)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!CC_INSPECTOR_READY || !TOWNIE_FIXER_READY, READY_NOTE)

  test('shot: townie-fixer-preview', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'ccinspector:status': { status: 'ok', building: false, snapshot: SUMMARY },
        'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM], packages: [PKG] },
        'ccinspector:tray': { status: 'ok', trayItems: [] },
        'ccinspector:thumbnail': { status: 'none' },
        'towniefix:state': { ready: true, busy: false, lastEntryId: null },
        'towniefix:preview': { ok: true, value: PREVIEW }
      })
      await openCcInspector(running)
      await expect(running.page.getByText(TOWNIE_COPY.title)).toBeVisible()
      await running.page.getByRole('button', { name: TOWNIE_COPY.previewButton }).click()
      await expect(running.page.getByText('UncompressedHair.package')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'townie-fixer-preview')
    } finally {
      await running.close()
    }
  })

  test('shot: townie-fixer-done', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'ccinspector:status': { status: 'ok', building: false, snapshot: SUMMARY },
        'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM], packages: [PKG] },
        'ccinspector:tray': { status: 'ok', trayItems: [] },
        'ccinspector:thumbnail': { status: 'none' },
        'towniefix:state': { ready: true, busy: false, lastEntryId: null },
        'towniefix:preview': { ok: true, value: PREVIEW },
        'towniefix:apply': DONE_OUTCOME
      })
      await openCcInspector(running)
      await running.page.getByRole('button', { name: TOWNIE_COPY.previewButton }).click()
      await running.page.getByRole('button', { name: 'Change 2 files' }).click()
      await expect(running.page.getByText(/Done\. 3 items in 2 files/)).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'townie-fixer-done')
    } finally {
      await running.close()
    }
  })
})
