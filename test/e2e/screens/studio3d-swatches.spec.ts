import { expect, test } from '@playwright/test'
import type { Studio3dAddonStatus, Studio3dPreviewMesh, Studio3dProject } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'studio3d-swatches'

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

function project(overrides: Partial<Studio3dProject> & Pick<Studio3dProject, 'id' | 'title' | 'archetype'>): Studio3dProject {
  return {
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    mode: 'picture',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#c88a4a' }],
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null,
    ...overrides
  }
}

const RUG = project({
  id: 's3-20261129-120000-rug1',
  title: 'Sunny Rug',
  archetype: 'rug',
  swatchCount: 3,
  swatches: [
    { index: 0, name: 'Original', colorHex: '#c88a4a' },
    { index: 1, name: 'Sage', colorHex: '#a3b18a' },
    { index: 2, name: 'Sky', colorHex: '#9cc3e0' }
  ]
})

// A flat 2 m by 1.2 m rug, top face only, with a striped 8 by 8 picture. Plain arrays: the viewer turns them into
// typed arrays, since the stub crosses into the app as plain data.
function rugMesh(): Studio3dPreviewMesh {
  const size = 8
  const rgba: number[] = []
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const warm = (x + y) % 4 < 2
      rgba.push(warm ? 214 : 70, warm ? 140 : 120, warm ? 72 : 170, 255)
    }
  }
  const plain = {
    projectId: RUG.id,
    lod: 0,
    positions: [-1, 0.01, -0.6, 1, 0.01, -0.6, 1, 0.01, 0.6, -1, 0.01, 0.6],
    normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 2, 1, 0, 3, 2],
    texture: { width: size, height: size, rgba },
    bounds: { min: [-1, 0, -0.6], max: [1, 0.01, 0.6] }
  }
  return plain as unknown as Studio3dPreviewMesh
}

async function openStudio(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Make furniture', exact: true })).toBeVisible()
}

async function openColors(running: LaunchedApp): Promise<void> {
  await stubIpc(running.app, {
    'studio3d:projects': [RUG],
    'studio3d:preview-mesh': rugMesh(),
    'studio3d:addon-status': CHECK_PC_FIRST
  })
  await openStudio(running)
  await running.page.getByRole('button', { name: 'See it in 3D' }).click()
  await expect(running.page.getByTestId('studio3d-viewer')).toBeAttached()
  await expect(running.page.getByRole('radiogroup', { name: 'Choose a color to look at' })).toBeVisible()
}

test('shot: swatch-picker', async () => {
  const running = await launchApp()
  try {
    await openColors(running)
    await running.page.getByRole('radio', { name: 'Sage' }).click()
    await expect(running.page.getByRole('radio', { name: 'Sage' })).toHaveAttribute('aria-checked', 'true')
    // v0.6.0: every color goes into her game, so the "puts in the original" note is gone.
    await expect(running.page.getByText(/puts in the original|Tyler is checking colors/)).toHaveCount(0)
    await running.page.getByTestId('studio3d-swatches').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'swatch-picker')
  } finally {
    await running.close()
  }
})

test('shot: swatch-add-a-color', async () => {
  const running = await launchApp()
  try {
    await openColors(running)
    await running.page.getByRole('button', { name: 'Add a color' }).click()
    await expect(running.page.getByRole('button', { name: 'Add Blush' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Sage (you have it)' })).toBeDisabled()
    await expect(running.page.getByLabel('Pick your own color')).toBeVisible()
    await running.page.getByTestId('studio3d-swatches').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'swatch-add-a-color')
  } finally {
    await running.close()
  }
})
