import { expect, test } from '@playwright/test'
import { CULPRIT_READY, type CulpritReport } from '../../../src/shared/corebundle.ts'
import { CULPRIT_FIX_BUTTON, culpritPackageWords } from '../../../src/shared/copy/culprit.ts'
import type { Finding, Scan } from '../../../src/shared/model.ts'
import { sampleScan } from '../../../src/shared/testing/sample.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'v09-culprit'
const READY_NOTE = 'Culprit cards stay hidden until the live checks in plan §9 (L1–L3) pass (CULPRIT_READY is false)'
const HAIR = 'Hair/cozy_braids.package'

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const REPORT: CulpritReport = {
  status: 'done',
  hits: [
    {
      relPath: HAIR,
      groupId: 'dir:hair',
      match: 'named-in-log',
      clues: [{ kind: 'file-name', text: 'cozy_braids.package', logFile: 'BE-ExceptionReport.html', logKind: 'betterExceptions' }],
      logFileModifiedAt: new Date('2026-11-20T20:00:00.000Z')
    }
  ],
  ambiguous: 0,
  cluesSeen: 1,
  lookup: 'not-needed',
  packagesRead: 0,
  packagesSkipped: 0,
  tookMs: 12
}

/** The finding the culprit-package rule makes for REPORT's hit (built from the same copy). */
function culpritFinding(): Finding {
  const words = culpritPackageWords({ fileName: 'cozy_braids.package', mod: { label: 'Hair', source: 'folder' }, match: 'named-in-log' })
  return {
    id: `culprit-package:${HAIR}`,
    rule: 'culprit-package',
    severity: 'warn',
    certainty: 'likely',
    title: words.title,
    detail: words.detail,
    evidence: ['BE-ExceptionReport.html: cozy_braids.package (names the file)'],
    files: [HAIR],
    groupIds: ['dir:hair'],
    fixes: [{ fix: 'set-aside-files', files: [HAIR] }],
    next: 'none'
  }
}

async function openCheckUp(running: LaunchedApp, scan: Scan): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await stubIpc(running.app, {
    'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
    'scan:run': { status: 'done', scan }
  })
  await expect(running.page.getByRole('heading', { name: 'What happened?' })).toBeVisible()
  await running.page.getByRole('button', { name: /closes by itself/i }).click()
}

test('the culprit note is shown only once CULPRIT_READY', async () => {
  const running = await launchApp()
  try {
    // A real scan only carries culprit findings once the flag is on, so the stub mirrors that.
    const scan = sampleScan({ culprit: REPORT, findings: CULPRIT_READY ? [culpritFinding()] : [] })
    await openCheckUp(running, scan)
    await expect(
      CULPRIT_READY
        ? running.page.getByRole('heading', { name: 'Worth fixing', exact: true })
        : running.page.getByText(/mods folder looks healthy/i)
    ).toBeVisible()
    await expect(running.page.getByTestId('culprit-slot')).toHaveCount(CULPRIT_READY ? 1 : 0)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!CULPRIT_READY, READY_NOTE)

  test('shot: culprit-card', async () => {
    const running = await launchApp()
    try {
      await openCheckUp(running, sampleScan({ culprit: REPORT, findings: [culpritFinding()] }))
      await expect(running.page.getByTestId('culprit-slot')).toBeVisible()
      await expect(running.page.getByText(culpritFinding().title)).toBeVisible()
      // The card's button comes from the shared finding card; CULPRIT_FIX_BUTTON is the wording the plan asks for.
      await expect(running.page.getByRole('button', { name: new RegExp(`^(${CULPRIT_FIX_BUTTON}|Set aside)$`) })).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'culprit-card')
    } finally {
      await running.close()
    }
  })
})
