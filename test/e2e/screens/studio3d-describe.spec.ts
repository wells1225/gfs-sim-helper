import { expect, test } from '@playwright/test'
import type { Studio3dAddonStatus, Studio3dCreatePreview } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'studio3d-describe'

// Kills CSS transitions so shoot()'s instant light-to-dark switch never lands mid-fade.
const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const READY_TOOLS: Studio3dAddonStatus = {
  ready: true,
  tier: null,
  components: [],
  totalDownloadBytes: 0,
  freeDiskBytes: 142e9,
  enoughDisk: true,
  interrupted: false,
  busy: false
}

const WORDS = 'A tall blue ceramic vase with a thin neck and a gold rim'

function preview(overrides: Partial<Studio3dCreatePreview> = {}): Studio3dCreatePreview {
  return {
    id: 's3d-20261129-120000-aaaa',
    projectId: 's3-20261129-120000-aaaa',
    text: WORDS,
    sendsToClaude: true,
    eligibility: { kind: 'ok' },
    estimatedMaxCents: 142,
    ...overrides
  }
}

async function openDescribe(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Describe it', exact: true })).toBeVisible()
  await running.page.getByLabel('2. Describe it').fill(WORDS)
  await running.page.getByRole('button', { name: 'See what will be sent' }).click()
}

test('shot: describe-what-is-sent', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, { 'studio3d:projects': [], 'studio3d:addon-status': READY_TOOLS, 'studio3d:create-preview': preview() })
    await openDescribe(running)
    const box = running.page.getByTestId('describe-preview')
    await expect(box).toContainText('$1.42')
    await expect(running.page.getByRole('button', { name: 'Create it' })).toBeVisible()
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'describe-what-is-sent')
  } finally {
    await running.close()
  }
})

test('shot: describe-safety-box-off', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'studio3d:projects': [],
      'studio3d:addon-status': READY_TOOLS,
      'studio3d:create-preview': preview({ eligibility: { kind: 'sandbox-off' } })
    })
    await openDescribe(running)
    const note = running.page.getByText(/safety box/)
    await expect(note).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Create it' })).toHaveCount(0)
    await note.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'describe-safety-box-off')
  } finally {
    await running.close()
  }
})
