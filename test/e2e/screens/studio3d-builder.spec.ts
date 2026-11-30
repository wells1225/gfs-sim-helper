import { expect, test } from '@playwright/test'
import type { Studio3dAddonStatus, Studio3dCreatePreview } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'studio3d-builder'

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

const CHECK_PC_FIRST: Studio3dAddonStatus = {
  ready: false,
  tier: null,
  components: [],
  totalDownloadBytes: 0,
  freeDiskBytes: 142e9,
  enoughDisk: true,
  interrupted: false,
  busy: false
}

function preview(eligibility: Studio3dCreatePreview['eligibility']): Studio3dCreatePreview {
  return { id: 's3m-shot', projectId: '', text: 'Your design stays on this PC. Nothing is sent anywhere.', sendsToClaude: false, eligibility, estimatedMaxCents: 0 }
}

/** Opens Make furniture and the builder, whose 3D view is drawn by the real renderer from the kit. */
async function openBuilder(stubs: Parameters<typeof stubIpc>[1]): Promise<LaunchedApp> {
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, { 'studio3d:projects': [], 'studio3d:addon-status': CHECK_PC_FIRST, ...stubs })
    await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
    await expect(running.page.getByRole('heading', { name: 'Make furniture', exact: true })).toBeVisible()
    const card = running.page.getByTestId('studio3d-builder')
    await card.getByRole('button', { name: 'Start building' }).click()
    await expect(card.getByTestId('studio3d-viewer')).toBeVisible()
    return running
  } catch (err) {
    await running.close()
    throw err
  }
}

async function show(running: LaunchedApp, block: 'start' | 'end' = 'start'): Promise<void> {
  await running.page.getByTestId('studio3d-builder').evaluate((el, at) => el.scrollIntoView({ block: at }), block)
}

test('shot: builder-lamp', async () => {
  const running = await openBuilder({})
  try {
    const card = running.page.getByTestId('studio3d-builder')
    await expect(card.getByRole('radio', { name: 'Table lamp' })).toBeChecked()
    await card.getByRole('button', { name: 'Dome' }).click()
    await card.getByRole('button', { name: 'Shade: Sage' }).click()
    await expect(card.getByRole('button', { name: 'Shade: Sage' })).toHaveAttribute('aria-pressed', 'true')
    await show(running)
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'builder-lamp')
  } finally {
    await running.close()
  }
})

test('shot: builder-armchair', async () => {
  const running = await openBuilder({ 'studio3d:create-preview': preview({ kind: 'not-ready' }) })
  try {
    const card = running.page.getByTestId('studio3d-builder')
    await card.getByRole('radio', { name: 'Armchair' }).click()
    await card.getByRole('button', { name: 'Padded' }).click()
    await card.getByRole('button', { name: 'Seat: Terracotta' }).click()
    await card.getByLabel('4. Give it a name').fill('Reading Chair')
    await card.getByRole('button', { name: 'Make my design' }).click()
    await expect(card.getByText('This part of Sims Helper is not ready yet.')).toBeVisible()
    await show(running, 'end')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'builder-armchair')
  } finally {
    await running.close()
  }
})
