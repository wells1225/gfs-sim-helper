import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { encodePng } from '../../../src/main/studio3d/package/png.ts'
import type {
  GameVersionWatch,
  StartupRecovery,
  Studio3dAddonStatus,
  Studio3dPreviewMesh,
  Studio3dProject
} from '../../../src/shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../../src/shared/testing/sample.ts'
import { launchApp, setColorScheme, stubIpc, type LaunchedApp } from '../support/app.ts'

const SHOT_DIR = process.env['PLAYER_MOTION_SHOT_DIR']
  ? resolve(process.env['PLAYER_MOTION_SHOT_DIR'])
  : resolve(process.cwd(), 'test-results', 'screens', 'player-motion')

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }
const NO_GAME_UPDATE: GameVersionWatch = { current: null, lastSeen: null, changed: false, seenAt: null }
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

function vasePictureBytes(): number[] {
  const width = 48
  const height = 64
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = (x - width / 2) / (10 + 8 * Math.sin((y / height) * Math.PI))
      const inside = y > 8 && y < 60 && dx * dx < 1
      const o = (y * width + x) * 4
      rgba.set(inside ? [66, 134, 118, 255] : [244, 240, 232, 255], o)
    }
  }
  return Array.from(encodePng({ width, height, rgba }))
}

function sampleProject(): Studio3dProject {
  return {
    id: 's3-20261213-120000-vase',
    createdAt: '2026-12-13T12:00:00.000Z',
    updatedAt: '2026-12-13T12:00:00.000Z',
    title: 'Sage Ceramic Vase',
    mode: 'picture',
    archetype: 'wall-painting',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#428676' }],
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null
  }
}

function sampleMesh(): Studio3dPreviewMesh {
  return {
    projectId: 's3-20261213-120000-vase',
    lod: 0,
    positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]),
    indices: new Uint32Array([0, 1, 2]),
    texture: null,
    bounds: { min: [-0.5, 0, -0.05], max: [0.5, 1, 0.05] }
  }
}

interface BrowserStorageLike {
  clear(): void
  getItem(key: string): string | null
  length: number
  key(index: number): string | null
}

async function clearStorage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as unknown as { localStorage: BrowserStorageLike }
    g.localStorage.clear()
  })
}

async function readStorageItem(page: Page, key: string): Promise<string | null> {
  return page.evaluate((k) => {
    const g = globalThis as unknown as { localStorage: BrowserStorageLike }
    return g.localStorage.getItem(k)
  }, key)
}

async function dumpStorage(page: Page): Promise<{ favorites: string | null; celebrated: string | null; keys: string[] }> {
  return page.evaluate(() => {
    const g = globalThis as unknown as { localStorage: BrowserStorageLike }
    const keys: string[] = []
    for (let i = 0; i < g.localStorage.length; i += 1) {
      const k = g.localStorage.key(i)
      if (k !== null) keys.push(k)
    }
    return {
      favorites: g.localStorage.getItem('sims-helper.favorite-creations'),
      celebrated: g.localStorage.getItem('sims-helper.first-creation-celebrated'),
      keys
    }
  })
}

async function capture(
  page: Page,
  name: string,
  options: { width?: number; height?: number; colorScheme: 'light' | 'dark'; reducedMotion: 'no-preference' | 'reduce' }
): Promise<void> {
  await mkdir(SHOT_DIR, { recursive: true })
  await page.setViewportSize({ width: options.width ?? 960, height: options.height ?? 700 })
  await page.emulateMedia({ reducedMotion: options.reducedMotion })
  await setColorScheme(page, options.colorScheme)
  if (options.reducedMotion === 'no-preference') {
    await page.waitForTimeout(260)
  }
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) })
}

test('About persisted Reduce animations setting and OS preference in built Electron', async () => {
  const running: LaunchedApp = await launchApp()
  try {
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': { welcome: 'seen', folderPath: null },
      'patchguard:watch': NO_GAME_UPDATE
    })

    await clearStorage(running.page)
    await running.page.reload({ waitUntil: 'domcontentloaded' })
    await running.page.emulateMedia({ reducedMotion: 'no-preference' })

    await running.page.getByRole('button', { name: 'About', exact: true }).click()
    const toggle = running.page.getByRole('switch', { name: 'Reduce animations' })
    await expect(toggle).toBeVisible()
    await expect(toggle).not.toBeChecked()
    await expect(running.page.locator('html')).not.toHaveAttribute('data-reduce-motion', 'true')

    await capture(running.page, 'about-light-normal', { colorScheme: 'light', reducedMotion: 'no-preference' })
    await capture(running.page, 'about-dark-normal', { colorScheme: 'dark', reducedMotion: 'no-preference' })

    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect(running.page.locator('html')).toHaveAttribute('data-reduce-motion', 'true')
    expect(await readStorageItem(running.page, 'sims-helper.reduce-motion')).toBe('1')

    await capture(running.page, 'about-light-reduced', { colorScheme: 'light', reducedMotion: 'no-preference' })
    await capture(running.page, 'about-dark-reduced', { colorScheme: 'dark', reducedMotion: 'no-preference' })

    // Reloading preserves html[data-reduce-motion="true"] immediately before paint.
    await running.page.reload({ waitUntil: 'domcontentloaded' })
    await expect(running.page.locator('html')).toHaveAttribute('data-reduce-motion', 'true')

    await running.page.getByRole('button', { name: 'About', exact: true }).click()
    await expect(running.page.getByRole('switch', { name: 'Reduce animations' })).toBeChecked()

    // Turning off respects live OS reduced-motion transitions.
    await running.page.getByRole('switch', { name: 'Reduce animations' }).click()
    await expect(running.page.locator('html')).not.toHaveAttribute('data-reduce-motion', 'true')
    await running.page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(running.page.locator('html')).toHaveAttribute('data-reduce-motion', 'true')
    await expect(running.page.getByRole('switch', { name: 'Reduce animations' })).toBeDisabled()

    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('Studio3D favorite persistence, before/after comparison, sort dropdown, and narrow layout', async () => {
  const running: LaunchedApp = await launchApp()
  try {
    const project = sampleProject()
    const mesh = sampleMesh()
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': { welcome: 'seen', folderPath: null },
      'patchguard:watch': NO_GAME_UPDATE,
      'studio3d:addon-status': CHECK_PC_FIRST,
      'studio3d:create-preview': {
        id: 's3p-motion-1',
        projectId: '',
        text: 'Your picture stays on this PC.',
        sendsToClaude: false,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 0
      },
      'studio3d:preview-mesh': mesh
    })

    await running.app.evaluate(
      ({ ipcMain }, { bytes, proj }) => {
        let createCount = 0
        ;(globalThis as unknown as { __motionCreateCount?: () => number }).__motionCreateCount = () => createCount
        ipcMain.removeHandler('studio3d:projects')
        ipcMain.handle('studio3d:projects', () => (createCount > 0 ? [proj] : []))
        ipcMain.removeHandler('studio3d:pick-image')
        ipcMain.handle('studio3d:pick-image', () => ({
          status: 'picked',
          name: 'Sage Ceramic Vase',
          bytes: Uint8Array.from(bytes)
        }))
        ipcMain.removeHandler('studio3d:create')
        ipcMain.handle('studio3d:create', () => {
          createCount += 1
          return { status: 'ready', project: proj }
        })
      },
      { bytes: vasePictureBytes(), proj: project }
    )

    await clearStorage(running.page)
    await running.page.reload({ waitUntil: 'domcontentloaded' })
    await running.page.emulateMedia({ reducedMotion: 'no-preference' })

    await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
    await expect(running.page.getByRole('heading', { name: 'Make furniture', exact: true })).toBeVisible()

    await running.page.getByRole('button', { name: 'Choose a picture' }).click()
    await expect(running.page.getByRole('img', { name: 'Your picture: Sage Ceramic Vase' })).toBeVisible()
    await running.page.getByRole('button', { name: 'Make it', exact: true }).click()

    await expect(running.page.getByRole('heading', { name: 'Sage Ceramic Vase' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Before & after' })).toBeVisible()

    // Toggle favorite heart and verify privacy (only opaque IDs in localStorage, never titles or source images).
    const favBtn = running.page.getByRole('button', { name: 'Save Sage Ceramic Vase to favorites' })
    await favBtn.click()
    await expect(running.page.getByRole('button', { name: 'Remove Sage Ceramic Vase from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    const storageDump = await dumpStorage(running.page)
    expect(storageDump.favorites).toBe(JSON.stringify([project.id]))
    expect(storageDump.celebrated).toBe('1')
    expect(JSON.stringify(storageDump)).not.toContain('Sage Ceramic Vase')
    expect(JSON.stringify(storageDump)).not.toContain('data:image/')

    // Open Before & after comparison and capture light, dark, and narrow screenshots.
    await running.page.getByRole('button', { name: 'Before & after' }).click()
    await expect(running.page.getByTestId('creation-before-panel')).toBeVisible()
    await running.page.getByTestId(`creation-card-${project.id}`).scrollIntoViewIfNeeded()

    await capture(running.page, 'studio3d-compare-light', { colorScheme: 'light', reducedMotion: 'no-preference' })
    await capture(running.page, 'studio3d-compare-dark', { colorScheme: 'dark', reducedMotion: 'no-preference' })
    await capture(running.page, 'studio3d-compare-narrow', {
      width: 500,
      height: 700,
      colorScheme: 'light',
      reducedMotion: 'no-preference'
    })

    // Live OS reduced-motion toggle (reduce -> no-preference) while comparison preview is open:
    // selection, before/after preview, and 3D viewer survive without repeating creation.
    await running.page.setViewportSize({ width: 960, height: 700 })
    await running.page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(running.page.locator('html')).toHaveAttribute('data-reduce-motion', 'true')
    await expect(running.page.getByTestId('creation-before-panel')).toBeVisible()
    await expect(running.page.getByTestId('studio3d-viewer')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Before & after' })).toHaveAttribute('aria-pressed', 'true')
    await expect(running.page.getByRole('button', { name: 'Remove Sage Ceramic Vase from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    await running.page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(running.page.locator('html')).not.toHaveAttribute('data-reduce-motion', 'true')
    await expect(running.page.getByTestId('creation-before-panel')).toBeVisible()
    await expect(running.page.getByTestId('studio3d-viewer')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Before & after' })).toHaveAttribute('aria-pressed', 'true')
    const createCount = await running.app.evaluate(() =>
      (globalThis as unknown as { __motionCreateCount?: () => number }).__motionCreateCount?.() ?? -1
    )
    expect(createCount).toBe(1)

    // Exercise animated sort dropdown menu.
    await running.page.getByRole('button', { name: /Sort creations/ }).click()
    await expect(running.page.getByRole('menuitemradio', { name: 'Favorites first' })).toBeVisible()
    await running.page.getByRole('menuitemradio', { name: 'Favorites first' }).click()

    // Reload simulates app restart: favorite persists, session-only Before & after hides gracefully.
    await running.page.reload({ waitUntil: 'domcontentloaded' })
    await running.page.getByRole('button', { name: 'Make furniture', exact: true }).click()
    await expect(running.page.getByRole('button', { name: 'Remove Sage Ceramic Vase from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await running.page.getByRole('button', { name: 'See it in 3D' }).click()
    await expect(running.page.getByRole('button', { name: 'Before & after' })).toHaveCount(0)

    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('Mods screen undo toast positioning and expandable file list in built Electron', async () => {
  const running: LaunchedApp = await launchApp()
  try {
    const scan = sampleScan()
    const entry = sampleJournalEntry({
      id: 'e-motion-1',
      action: 'disable-group',
      groupId: 'dir:hair',
      groupLabel: 'Hair',
      summary: 'Set aside Hair',
      status: 'done',
      undo: 'can-undo'
    })
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
      'patchguard:watch': NO_GAME_UPDATE,
      'scan:run': { status: 'done', scan },
      'groups:disabled': [],
      'journal:list': [],
      'fix:apply': { status: 'done', entry },
      'journal:undo': { status: 'done', entry: { ...entry, status: 'undone' } }
    })

    await running.page.emulateMedia({ reducedMotion: 'no-preference' })
    await running.page.getByRole('button', { name: 'Check-up', exact: true }).click()
    await expect(running.page.getByRole('button', { name: 'Check again' })).toBeVisible()

    await running.page.getByRole('button', { name: 'Your mods', exact: true }).click()
    await expect(running.page.getByRole('heading', { name: 'Your mods' })).toBeVisible()

    // Expandable file list works smoothly.
    const filesToggle = running.page.getByRole('button', { name: 'Files (1) in Hair' })
    await filesToggle.click()
    await expect(filesToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(running.page.getByText('Hair/cozy_braids.package')).toBeVisible()

    // Toggle mod off -> Sonner undo toast appears cleanly positioned inside viewport and Undo works.
    await running.page.getByRole('switch', { name: 'Set Hair aside' }).click()
    const undoButton = running.page.getByRole('button', { name: 'Undo' })
    await expect(undoButton).toBeVisible()

    const toastBox = await undoButton.boundingBox()
    expect(toastBox).not.toBeNull()
    expect(toastBox!.x).toBeGreaterThan(400)
    expect(toastBox!.y).toBeGreaterThan(300)
    expect(toastBox!.x + toastBox!.width).toBeLessThanOrEqual(960)
    expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(700)

    await capture(running.page, 'mods-toast-light', { colorScheme: 'light', reducedMotion: 'no-preference' })
    await capture(running.page, 'mods-toast-dark', { colorScheme: 'dark', reducedMotion: 'no-preference' })

    await undoButton.click()
    await expect(running.page.getByText('Put Hair back in Mods')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})
