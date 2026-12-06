import { expect, test } from '@playwright/test'
import type { CcItem, CcPackage, CcSnapshotSummary, CcTrayItem } from '../../../src/shared/ccinspector.ts'
import { CC_INSPECTOR_READY } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'v08-cc-inspector'
const READY_NOTE = 'Custom content screen stays hidden until Tyler completes the live-PC §9 checklist (CC_INSPECTOR_READY is false)'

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
  snapshotId: '20261203-100000-cc01',
  scanId: 'scan-1',
  builtAt: '2026-12-03T10:00:00.000Z',
  packages: 2,
  items: 2,
  trayItems: 1,
  skipped: 0,
  truncated: false,
  health: { 'broken-package': 0, 'missing-mesh': 1, 'shared-key': 0 },
  meshCheck: { state: 'on' },
  notInTray: { state: 'on' },
  notInTrayPackages: 1,
  perf: { state: 'off', why: 'not-ready' },
  heavyPackages: 0,
  veryHeavyPackages: 0
}

const PKG: CcPackage = {
  id: 'p0',
  relPath: 'Hair/♡_WavyHair.package',
  groupId: 'dir:hair',
  groupLabel: 'Hair',
  groupFileCount: 4,
  bytes: 4096,
  read: 'ok',
  itemCount: 2,
  health: ['missing-mesh'],
  trayUse: 'used',
  setAside: false,
  perf: null
}

const ITEM: CcItem = {
  id: 'i0',
  kind: 'cas',
  name: 'Wavy Heart Hair',
  instance: '0x1000000100000001',
  packageId: 'p0',
  health: ['missing-mesh'],
  trayUse: 'used',
  hasThumb: false,
  perf: null
}

const TRAY: CcTrayItem = {
  id: 't0',
  kind: 'household',
  title: 'Sunny Family',
  creator: 'BuilderA',
  modifiedAt: '2026-12-03T10:00:00.000Z',
  thumbCount: 0,
  ccItemCount: 1,
  read: 'ok'
}

async function openCcInspector(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Custom content', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Custom content & Library', exact: true })).toBeVisible()
}

test('Custom content screen is in the nav only once CC_INSPECTOR_READY', async () => {
  const running = await launchApp()
  try {
    await expect(running.page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Custom content', exact: true })).toHaveCount(
      CC_INSPECTOR_READY ? 1 : 0
    )
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!CC_INSPECTOR_READY, READY_NOTE)

  test('shot: cc-inspector-items', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'ccinspector:status': { status: 'ok', building: false, snapshot: SUMMARY },
        'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM], packages: [PKG] },
        'ccinspector:tray': { status: 'ok', trayItems: [TRAY] },
        'ccinspector:thumbnail': { status: 'none' }
      })
      await openCcInspector(running)
      await expect(running.page.getByText('Wavy Heart Hair')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'cc-inspector-items')
    } finally {
      await running.close()
    }
  })

  test('shot: cc-inspector-library', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'ccinspector:status': { status: 'ok', building: false, snapshot: SUMMARY },
        'ccinspector:items': { status: 'ok', total: 1, page: 0, items: [ITEM], packages: [PKG] },
        'ccinspector:tray': { status: 'ok', trayItems: [TRAY] },
        'ccinspector:thumbnail': { status: 'none' }
      })
      await openCcInspector(running)
      await running.page.getByRole('tab', { name: /My Library/ }).click()
      await expect(running.page.getByText('Sunny Family')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'cc-inspector-library')
    } finally {
      await running.close()
    }
  })
})
