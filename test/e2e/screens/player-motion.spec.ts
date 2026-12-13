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

/**
 * Clearly synthetic test artwork (192x240): warm linen mat, oak border, terracotta tabletop,
 * sage ceramic vase, and simple botanical stems, reused identically for both the Before source PNG
 * and the After 3D framed wall-painting texture.
 */
function syntheticVaseArtwork(): { width: number; height: number; rgba: Uint8Array } {
  const width = 192
  const height = 240
  const rgba = new Uint8Array(width * height * 4)

  const setPixel = (x: number, y: number, r: number, g: number, b: number) => {
    const o = (y * width + x) * 4
    rgba[o] = r
    rgba[o + 1] = g
    rgba[o + 2] = b
    rgba[o + 3] = 255
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Warm oak outer frame border
      const border = x < 14 || x >= width - 14 || y < 14 || y >= height - 14
      if (border) {
        const shade = ((x + y) % 12 < 6 ? 1 : -1) * 5
        setPixel(x, y, 166 + shade, 122 + shade, 82 + shade)
        continue
      }
      // Subtle inner frame bevel
      const bevel = x < 17 || x >= width - 17 || y < 17 || y >= height - 17
      if (bevel) {
        setPixel(x, y, 224, 214, 198)
        continue
      }

      // Warm sunlit cream canvas background with soft vertical warmth
      const t = y / height
      let r = Math.round(248 - t * 10)
      let g = Math.round(242 - t * 12)
      let b = Math.round(229 - t * 14)

      // Soft warm terracotta arch behind the vase
      const archDx = (x - width / 2) / 56
      const archDy = (y - 104) / 56
      if ((y >= 104 && y <= 188 && Math.abs(x - width / 2) <= 56) || (y < 104 && archDx * archDx + archDy * archDy <= 1)) {
        r = 236
        g = 216
        b = 195
      }

      // Tabletop shelf
      if (y >= 186) {
        r = 196
        g = 154
        b = 120
      }

      // Simple eucalyptus/leaf sprigs rising from the vase neck
      const stem1X = width / 2 - 14 + (110 - y) * 0.28
      const stem2X = width / 2 + 12 - (110 - y) * 0.22
      const stem3X = width / 2 + (110 - y) * 0.04
      if (y >= 46 && y <= 114) {
        if (Math.abs(x - stem1X) < 1.8 || Math.abs(x - stem2X) < 1.8 || Math.abs(x - stem3X) < 1.8) {
          r = 68
          g = 112
          b = 84
        }
      }
      const leaves: readonly [number, number, number, number][] = [
        [width / 2 - 22, 68, 12, 7],
        [width / 2 - 30, 86, 11, 6],
        [width / 2 + 24, 74, 12, 7],
        [width / 2 + 18, 92, 10, 6],
        [width / 2, 54, 9, 12],
        [width / 2 - 6, 76, 9, 7],
        [width / 2 + 8, 66, 9, 7]
      ]
      for (const [lx, ly, rx, ry] of leaves) {
        const dx = (x - lx) / rx
        const dy = (y - ly) / ry
        if (dx * dx + dy * dy <= 1) {
          r = 86
          g = 138
          b = 104
        }
      }

      // Ceramic vase silhouette (neck + rounded belly + foot)
      if (y >= 108 && y <= 190) {
        const v = (y - 108) / 82
        let halfW: number
        if (v < 0.16) {
          halfW = 15 - v * 20
        } else {
          halfW = 12 + 28 * Math.sin(((v - 0.12) / 0.88) * Math.PI * 0.92)
        }
        const dx = x - width / 2
        if (Math.abs(dx) <= halfW) {
          // Simple directional shading across the rounded ceramic surface
          const shade = (dx / Math.max(1, halfW)) * -22
          r = Math.max(0, Math.min(255, Math.round(68 + shade)))
          g = Math.max(0, Math.min(255, Math.round(134 + shade)))
          b = Math.max(0, Math.min(255, Math.round(118 + shade)))
          // Rim highlight
          if (v < 0.06) {
            r = Math.min(255, r + 24)
            g = Math.min(255, g + 24)
            b = Math.min(255, b + 20)
          }
        }
      }

      setPixel(x, y, r, g, b)
    }
  }

  return { width, height, rgba }
}

function vasePictureBytes(art: { width: number; height: number; rgba: Uint8Array }): number[] {
  return Array.from(encodePng(art))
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

/** Matching 3D framed wall-painting box (front artwork + wooden-edge sides + back) using plain arrays for IPC stubbing. */
function sampleMesh(art: { width: number; height: number; rgba: Uint8Array }): Studio3dPreviewMesh {
  const hw = 0.44
  const hh = 0.55
  const d = 0.045
  // 6 box faces (24 vertices, 12 triangles): front face maps full artwork UV (0..1), sides sample the warm oak border UV (0.02..0.04).
  const positions = [
    // Front (+Z)
    -hw, 0, d, hw, 0, d, hw, hh * 2, d, -hw, hh * 2, d,
    // Back (-Z)
    hw, 0, 0, -hw, 0, 0, -hw, hh * 2, 0, hw, hh * 2, 0,
    // Right (+X)
    hw, 0, d, hw, 0, 0, hw, hh * 2, 0, hw, hh * 2, d,
    // Left (-X)
    -hw, 0, 0, -hw, 0, d, -hw, hh * 2, d, -hw, hh * 2, 0,
    // Top (+Y)
    -hw, hh * 2, d, hw, hh * 2, d, hw, hh * 2, 0, -hw, hh * 2, 0,
    // Bottom (-Y)
    -hw, 0, 0, hw, 0, 0, hw, 0, d, -hw, 0, d
  ]
  const normals = [
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0
  ]
  const uvs = [
    // Front (+Z): row 0 is top of image (v=0 at top, v=1 at bottom)
    0, 1, 1, 1, 1, 0, 0, 0,
    // Back & sides sample oak border pixels
    0.02, 0.04, 0.04, 0.04, 0.04, 0.02, 0.02, 0.02,
    0.02, 0.04, 0.04, 0.04, 0.04, 0.02, 0.02, 0.02,
    0.02, 0.04, 0.04, 0.04, 0.04, 0.02, 0.02, 0.02,
    0.02, 0.04, 0.04, 0.04, 0.04, 0.02, 0.02, 0.02,
    0.02, 0.04, 0.04, 0.04, 0.04, 0.02, 0.02, 0.02
  ]
  const indices: number[] = []
  for (let face = 0; face < 6; face += 1) {
    const b = face * 4
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3)
  }
  const plain = {
    projectId: 's3-20261213-120000-vase',
    lod: 0,
    positions,
    normals,
    uvs,
    indices,
    texture: { width: art.width, height: art.height, rgba: Array.from(art.rgba) },
    bounds: { min: [-hw, 0, 0], max: [hw, hh * 2, d] }
  }
  return plain as unknown as Studio3dPreviewMesh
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
    const artwork = syntheticVaseArtwork()
    const project = sampleProject()
    const mesh = sampleMesh(artwork)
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
      { bytes: vasePictureBytes(artwork), proj: project }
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
    await expect(running.page.getByTestId('creation-after-label')).toHaveText('After: 3D view')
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
