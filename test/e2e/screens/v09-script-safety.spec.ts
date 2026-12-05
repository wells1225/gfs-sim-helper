import { expect, test } from '@playwright/test'
import { SCRIPT_SAFETY_READY, type RiskyScript } from '../../../src/shared/corebundle.ts'
import type { Finding, GameVersionWatch, StartupRecovery } from '../../../src/shared/model.ts'
import { sampleScan } from '../../../src/shared/testing/sample.ts'
import { launchApp, shoot, stubIpc } from '../support/app.ts'

const SLUG = 'v09-script-safety'
const READY_NOTE =
  'Script-mod safety UI stays hidden until Tyler completes the live-PC §9 L4/L5 checks (SCRIPT_SAFETY_READY is false)'

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }

const NO_UPDATE_WATCH: GameVersionWatch = {
  current: '1.130.60.1030',
  lastSeen: '1.130.60.1030',
  changed: false,
  seenAt: '2026-12-05T18:00:00.000Z'
}

const RISKY_ITEM: RiskyScript = {
  relPath: 'SuspiciousMod/loader_sample.ts4script',
  groupId: 'dir:suspiciousmod',
  indicators: ['download-and-run'],
  entry: 'loader_sample/__init__.py'
}

const RISKY_FINDING: Finding = {
  id: 'risky-script:SuspiciousMod/loader_sample.ts4script',
  rule: 'risky-script',
  severity: 'stop',
  certainty: 'likely',
  title: 'Check “loader_sample” before you play',
  detail:
    'This script mod can do things a mod should not need, such as starting other programs. We did not run it. Set it aside, then check with the person who made it. You can undo this anytime in History.',
  evidence: ['SuspiciousMod/loader_sample.ts4script: download-and-run (in loader_sample/__init__.py)'],
  files: ['SuspiciousMod/loader_sample.ts4script'],
  groupIds: ['dir:suspiciousmod'],
  fixes: [{ fix: 'set-aside-files', files: ['SuspiciousMod/loader_sample.ts4script'] }],
  next: 'none'
}

const STRAY_FINDING: Finding = {
  id: 'stray-program:stray_installer.exe',
  rule: 'stray-program',
  severity: 'warn',
  certainty: 'file-problem',
  title: '“stray_installer.exe” is a program, not a mod',
  detail:
    'This is a program, not a mod. The game never uses it. Setting it aside is safe, and you can undo it anytime in History.',
  evidence: ['Program file in Mods: stray_installer.exe'],
  files: ['stray_installer.exe'],
  groupIds: ['file:stray_installer.exe'],
  fixes: [{ fix: 'set-aside-files', files: ['stray_installer.exe'] }],
  next: 'none'
}

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
  const attach = () => { if (!style.isConnected) (document.head || document.documentElement).appendChild(style); };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

test('ScriptRiskStop stays hidden while SCRIPT_SAFETY_READY is false', async () => {
  const running = await launchApp()
  try {
    const scan = sampleScan()
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
      'patchguard:watch': NO_UPDATE_WATCH,
      'patchguard:play': { kind: 'stopped', why: 'risky-script', risky: [RISKY_ITEM] }
    })
    await running.page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(running.page.getByTestId('script-risk-stop-dialog')).toHaveCount(
      SCRIPT_SAFETY_READY ? 1 : 0
    )
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!SCRIPT_SAFETY_READY, READY_NOTE)

  test('shot: risky-script and stray-program findings on Check-up + Play stop dialog', async () => {
    const running = await launchApp()
    try {
      await running.page.addInitScript({ content: NO_TRANSITIONS })
      const base = sampleScan()
      const scan = {
        ...base,
        scriptSafety: {
          status: 'done' as const,
          risky: [RISKY_ITEM],
          watch: [],
          scriptsChecked: 2,
          scriptsSkipped: 0,
          tookMs: 12
        },
        findings: [RISKY_FINDING, STRAY_FINDING]
      }
      await stubIpc(running.app, {
        'journal:recovery': NOTHING_RECOVERED,
        'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
        'patchguard:watch': NO_UPDATE_WATCH,
        'groups:disabled': [],
        'journal:list': [],
        'scan:run': { status: 'done', scan },
        'patchguard:play': { kind: 'stopped', why: 'risky-script', risky: [RISKY_ITEM] }
      })

      await running.page.getByRole('button', { name: /just check everything/i }).click()
      await expect(running.page.getByText('Check “loader_sample” before you play')).toBeVisible()
      await expect(running.page.getByText('“stray_installer.exe” is a program, not a mod')).toBeVisible()
      await shoot(running.page, SLUG, 'checkup-findings')

      await running.page.getByRole('button', { name: 'Play', exact: true }).click()
      await expect(running.page.getByTestId('script-risk-stop-dialog')).toBeVisible()
      await expect(running.page.getByRole('button', { name: 'Set these aside' })).toBeVisible()
      await expect(running.page.getByRole('button', { name: 'Play anyway' })).toBeVisible()
      await shoot(running.page, SLUG, 'play-risk-stop')

      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
})
