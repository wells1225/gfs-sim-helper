import { expect, test } from '@playwright/test'
import type { Studio3dAddonStatus, Studio3dPreviewMesh, Studio3dProject } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'studio3d-picture'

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

const RUG = project({ id: 's3-20261129-120000-rug1', title: 'Sunny Rug', archetype: 'rug' })
const PAINTING = project({
  id: 's3-20261129-110000-pnt1',
  title: 'Beach Day',
  archetype: 'wall-painting',
  lastError: 'Wall paintings can’t go into your game just yet. Tyler is checking them first, and then you’ll be able to add them.'
})
const INSTALLED = project({
  id: 's3-20261128-090000-rug0',
  title: 'Garden Rug',
  archetype: 'rug',
  status: 'installed',
  installedFolder: 'Sims Helper 3D - Garden Rug',
  installedGroupId: 'studio3d:s3-20261128-090000-rug0',
  lastEntryId: 'entry-1'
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

test('shot: picture-mode-start', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, { 'studio3d:projects': [], 'studio3d:addon-status': CHECK_PC_FIRST })
    await openStudio(running)
    await expect(running.page.getByRole('button', { name: 'Choose a picture' })).toBeVisible()
    await expect(running.page.getByText('Nothing here yet. Things you make show up here.')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'picture-mode-start')
  } finally {
    await running.close()
  }
})

test('shot: creations-with-3d-view', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'studio3d:projects': [RUG, PAINTING, INSTALLED],
      'studio3d:preview-mesh': rugMesh(),
      'studio3d:addon-status': CHECK_PC_FIRST
    })
    await openStudio(running)
    const heading = running.page.getByRole('heading', { name: 'Your creations', exact: true })
    await expect(heading).toBeVisible()
    await running.page.getByRole('button', { name: 'See it in 3D' }).first().click()
    await expect(running.page.getByTestId('studio3d-viewer')).toBeAttached()
    await expect(running.page.getByText(/can’t go into your game just yet/)).toBeVisible()
    await expect(running.page.getByText('In your game', { exact: true })).toBeVisible()
    await heading.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'creations-with-3d-view')
  } finally {
    await running.close()
  }
})
