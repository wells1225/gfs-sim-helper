import { expect, test } from '@playwright/test'
import type { Studio3dAddonStatus, Studio3dCreatePreview } from '../../../src/shared/model.ts'
import { encodePng } from '../../../src/main/studio3d/package/png.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'studio3d-photo'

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

// A 48 by 64 "vase": a blue rounded shape on a plain light background, so the renderer's real re-encode runs on it.
function vasePhoto(): number[] {
  const width = 48
  const height = 64
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = (x - width / 2) / (10 + 8 * Math.sin((y / height) * Math.PI))
      const inside = y > 8 && y < 60 && dx * dx < 1
      const o = (y * width + x) * 4
      rgba.set(inside ? [52, 96, 190, 255] : [236, 232, 224, 255], o)
    }
  }
  return Array.from(encodePng({ width, height, rgba }))
}

function preview(eligibility: Studio3dCreatePreview['eligibility']): Studio3dCreatePreview {
  return { id: 's3p-shot', projectId: '', text: 'Your photo stays on this PC. Nothing is sent anywhere.', sendsToClaude: false, eligibility, estimatedMaxCents: 0 }
}

/** Opens Make furniture with a photo ready to pick. Typed arrays are built inside main, since stubs cross as plain data. */
async function openWithPhoto(stubs: Parameters<typeof stubIpc>[1]): Promise<LaunchedApp> {
  const running = await launchApp()
  try {
    // Registered before stubIpc's reload, so the page it reloads into has no transitions.
    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, { 'studio3d:projects': [], 'studio3d:addon-status': CHECK_PC_FIRST, ...stubs })
    await running.app.evaluate(({ ipcMain }, bytes) => {
      ipcMain.removeHandler('studio3d:pick-image')
      ipcMain.handle('studio3d:pick-image', () => ({ status: 'picked', name: 'blue vase', bytes: Uint8Array.from(bytes) }))
    }, vasePhoto())
    await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
    await expect(running.page.getByRole('heading', { name: 'Make furniture', exact: true })).toBeVisible()
    return running
  } catch (err) {
    await running.close()
    throw err
  }
}

async function pickAndChoose(running: LaunchedApp): Promise<void> {
  const card = running.page.getByTestId('studio3d-photo')
  await card.getByRole('button', { name: 'Choose a photo' }).click()
  await expect(card.getByRole('img', { name: 'Your photo: blue vase' })).toBeVisible()
  await card.getByRole('radio', { name: 'Decor' }).click()
}

/** Scrolls the photo card's top ('start') or its bottom, where messages and progress show ('end'), into view. */
async function show(running: LaunchedApp, block: 'start' | 'end' = 'start'): Promise<void> {
  await running.page.getByTestId('studio3d-photo').evaluate((el, at) => el.scrollIntoView({ block: at }), block)
}

test('shot: photo-mode-picked', async () => {
  const running = await openWithPhoto({})
  try {
    const card = running.page.getByTestId('studio3d-photo')
    await expect(card.getByRole('heading', { name: 'Make something from a photo' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Make it in 3D' })).toBeDisabled()
    await pickAndChoose(running)
    await card.getByRole('button', { name: 'Warmer' }).click()
    await expect(card.getByRole('button', { name: 'Warmer' })).toHaveAttribute('aria-pressed', 'true')
    await expect(card.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled()
    await show(running)
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'photo-mode-picked')
  } finally {
    await running.close()
  }
})

test('shot: photo-needs-setup', async () => {
  const running = await openWithPhoto({ 'studio3d:create-preview': preview({ kind: 'needs-addon', components: ['blender', 'trellis2-q8'] }) })
  try {
    const card = running.page.getByTestId('studio3d-photo')
    await pickAndChoose(running)
    // A touch-up other than As it is runs the real canvas redraw before anything is sent.
    await card.getByRole('button', { name: 'Richer colors' }).click()
    await card.getByRole('button', { name: 'Make it in 3D' }).click()
    await expect(card.getByText(/Photo to 3D needs the 3D tools first/)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Go to setup' })).toBeVisible()
    await show(running, 'end')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'photo-needs-setup')
  } finally {
    await running.close()
  }
})

test('shot: photo-game-open', async () => {
  const running = await openWithPhoto({ 'studio3d:create-preview': preview({ kind: 'game-running' }) })
  try {
    const card = running.page.getByTestId('studio3d-photo')
    await pickAndChoose(running)
    await card.getByRole('button', { name: 'Make it in 3D' }).click()
    await expect(card.getByText('Save and close The Sims 4 first so your graphics card has room to build this.')).toBeVisible()
    await show(running, 'end')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'photo-game-open')
  } finally {
    await running.close()
  }
})

test('shot: photo-making', async () => {
  const running = await openWithPhoto({ 'studio3d:create-preview': preview({ kind: 'ok' }) })
  try {
    await running.app.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('studio3d:create')
      ipcMain.handle('studio3d:create', () => {
        setTimeout(() => {
          const win = BrowserWindow.getAllWindows()[0]
          if (win && !win.isDestroyed()) win.webContents.send('progress', { task: 'studio3d-job', stage: 'building', done: 1, total: 3 })
        }, 50)
        return new Promise(() => {
          // Held open so the screenshot captures step 2 of 3.
        })
      })
    })
    const card = running.page.getByTestId('studio3d-photo')
    await pickAndChoose(running)
    await card.getByRole('button', { name: 'Make it in 3D' }).click()
    await expect(card.getByText('Step 2 of 3: Tidying it up for the game')).toBeVisible()
    await expect(card.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await show(running, 'end')
    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'photo-making')
  } finally {
    await running.close()
  }
})
