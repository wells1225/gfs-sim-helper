import { expect, test } from '@playwright/test'
import type {
  MakerBuildPreview,
  MakerStatus,
  Studio3dAddonStatus,
  Studio3dCreatePreview
} from '../../../src/shared/model.ts'
import { sampleStudio3dPcCheck } from '../../../src/renderer/testing/fake-api.ts'
import { launchApp, openScreen, primaryNav, shoot, stubIpc } from '../support/app.ts'

const PR_SLUG = 'create-smart-routing'

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const MID_LOCAL_ADDON: Studio3dAddonStatus = {
  ready: true,
  tier: 'mid-local',
  components: [
    {
      id: 'blender',
      name: 'Portable Blender',
      version: '5.2.5',
      installedVersion: null,
      state: 'not-installed',
      downloadBytes: 405_726_688,
      detail: null
    },
    {
      id: 'autoremesher',
      name: 'Mesh Smoother',
      version: '1.2.0',
      installedVersion: null,
      state: 'not-installed',
      downloadBytes: 21_529_937,
      detail: null
    },
    {
      id: 'trellis-cpp',
      name: '3D Model Builder',
      version: 'v0.8.1',
      installedVersion: null,
      state: 'not-installed',
      downloadBytes: 715_040_905,
      detail: null
    },
    {
      id: 'trellis2-q4',
      name: 'Model Builder know-how (lighter)',
      version: 'a57397bd',
      installedVersion: null,
      state: 'not-installed',
      downloadBytes: 6_546_263_488,
      detail: null
    }
  ],
  totalDownloadBytes: 7_688_561_018,
  freeDiskBytes: 142_000_000_000,
  enoughDisk: true,
  interrupted: false,
  busy: false
}

const PROCEDURAL_ADDON: Studio3dAddonStatus = {
  ready: true,
  tier: 'procedural-only',
  components: [
    {
      id: 'blender',
      name: 'Portable Blender',
      version: '5.2.5',
      installedVersion: null,
      state: 'not-installed',
      downloadBytes: 405_726_688,
      detail: null
    }
  ],
  totalDownloadBytes: 405_726_688,
  freeDiskBytes: 80_000_000_000,
  enoughDisk: true,
  interrupted: false,
  busy: false
}

const CHATGPT_MAKER_STATUS: MakerStatus = {
  keyStatus: 'not-set',
  planStatus: 'ready',
  defaultProvider: 'chatgpt',
  budget: {
    monthKey: '2026-12',
    monthlyCapCents: 10_000,
    monthlySpentCents: 0,
    monthlyRemainingCents: 10_000,
    perModCapCents: 400,
    monthlyCapReached: false,
    damaged: false
  },
  canBuild: true
}

const CHATGPT_MOD_PREVIEW: MakerBuildPreview = {
  id: 'prev-chatgpt-1',
  projectId: 'm-20261229-120000-cg01',
  text: 'Game version: 1.130.60.1030\n\nMod idea:\nMake teen Sims finish homework twice as fast.',
  provider: 'chatgpt',
  isSubscription: true,
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 0
}

const CHATGPT_DESCRIBE_PREVIEW: Studio3dCreatePreview = {
  id: 's3d-chatgpt-1',
  projectId: 's3-20261229-120000-cg01',
  text: 'A ceramic pastel vase with dried lavender stems',
  sendsToClaude: true,
  provider: 'chatgpt',
  isSubscription: true,
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 0
}

test('shot: local3d-popup and declined alternatives', async () => {
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'maker:status': {
        ...CHATGPT_MAKER_STATUS,
        planStatus: 'disconnected',
        defaultProvider: 'claude',
        canBuild: false
      },
      'maker:list': [],
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }) },
      'studio3d:addon-status': MID_LOCAL_ADDON,
      'studio3d:projects': [],
      'assist:status': { key: 'not-set', plan: 'disconnected', offer: 'hide' }
    })
    await primaryNav(running.page).getByRole('button', { name: 'Create', exact: true }).click()
    const dialog = running.page.getByTestId('create-local3d-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('7.7 GB')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'local3d-popup')

    await dialog.getByRole('button', { name: 'No' }).click()
    await expect(dialog).toContainText('Use an online AI helper instead')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'local3d-declined')

    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog).toHaveCount(0)
    await openScreen(running.page, 'Make furniture')
    await expect(running.page.getByTestId('create-local3d-dialog')).toHaveCount(0)
  } finally {
    await running.close()
  }
})

test('shot: procedural-only routing and describe ChatGPT subscription preview', async () => {
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) },
      'studio3d:addon-status': PROCEDURAL_ADDON,
      'studio3d:projects': [],
      'assist:status': { key: 'not-set', plan: 'ready', offer: 'hide' },
      'studio3d:create-preview': CHATGPT_DESCRIBE_PREVIEW
    })
    await openScreen(running.page, 'Make furniture')
    const routingCard = running.page.getByTestId('create-routing-furniture')
    await expect(routingCard).toBeVisible()
    await expect(running.page.getByTestId('create-local3d-dialog')).toHaveCount(0)
    await routingCard.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'procedural-only-routing')

    await running.page.getByLabel('2. Describe it').fill('A ceramic pastel vase with dried lavender stems')
    await running.page.getByRole('button', { name: 'See what will be sent' }).click()
    const box = running.page.getByTestId('describe-preview')
    await expect(box).toContainText('What ChatGPT can receive')
    await expect(box).not.toContainText('$')
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'describe-chatgpt-subscription')
  } finally {
    await running.close()
  }
})

test('shot: maker ChatGPT subscription without dollar spend bar', async () => {
  const running = await launchApp()
  try {
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'maker:status': CHATGPT_MAKER_STATUS,
      'maker:list': [],
      'maker:preview': CHATGPT_MOD_PREVIEW,
      'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'procedural-only' }) },
      'studio3d:addon-status': PROCEDURAL_ADDON
    })
    await openScreen(running.page, 'Make a mod')
    await expect(running.page.getByTestId('maker-provider-card')).toBeVisible()
    await expect(running.page.getByText(/left this month/)).toHaveCount(0)
    await running.page.getByRole('button', { name: 'Faster homework' }).click()
    await running.page.getByRole('button', { name: 'Preview what gets sent' }).click()
    await expect(running.page.getByText('Here is exactly what will be sent')).toBeVisible()
    await expect(running.page.getByText(/Up to \$/)).toHaveCount(0)
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'maker-chatgpt-subscription')
  } finally {
    await running.close()
  }
})
