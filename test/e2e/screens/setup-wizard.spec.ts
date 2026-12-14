import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { GameVersionWatch, StartupRecovery, Studio3dAddonStatus } from '../../../src/shared/model.ts'
import { sampleStudio3dPcCheck } from '../../../src/renderer/testing/fake-api.ts'
import { inOrder, launchApp, setColorScheme, stubIpc } from '../support/app.ts'

const SHOT_DIR = process.env['SETUP_WIZARD_SHOT_DIR']
  ? resolve(process.env['SETUP_WIZARD_SHOT_DIR'])
  : resolve(process.cwd(), 'test-results', 'screens', 'setup-wizard')

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }
const NO_GAME_UPDATE: GameVersionWatch = { current: null, lastSeen: null, changed: false, seenAt: null }
const SIMS_FOLDER = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'

const TIGHT_LOCAL_ADDON: Studio3dAddonStatus = {
  ready: true,
  tier: 'tight-local',
  components: [
    { id: 'blender', name: 'Portable Blender', version: '5.2.5', installedVersion: null, state: 'not-installed', downloadBytes: 405_726_688, detail: null },
    { id: 'autoremesher', name: 'Mesh Smoother', version: '1.2.0', installedVersion: null, state: 'not-installed', downloadBytes: 21_529_937, detail: null },
    { id: 'python', name: '3D Helper Runtime', version: '3.11.9', installedVersion: null, state: 'not-installed', downloadBytes: 2_849_251_853, detail: null },
    { id: 'triposr', name: 'Lightweight 3D Builder', version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 1_677_334_336, detail: null },
    { id: 'sd-turbo', name: 'Local Picture Maker', version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 5_247_226_934, detail: null }
  ],
  totalDownloadBytes: 4_953_842_814,
  freeDiskBytes: 120_000_000_000,
  enoughDisk: true,
  interrupted: false,
  busy: false
}

async function saveShot(page: Page, name: string): Promise<void> {
  await mkdir(SHOT_DIR, { recursive: true })
  await page.waitForTimeout(260)
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), fullPage: true, animations: 'disabled' })
}

test('captures first-run wizard across all steps in light, dark, narrow, and reduced-motion states', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'patchguard:watch': NO_GAME_UPDATE,
      'settings:get': { welcome: 'not-seen', folderPath: null },
      'settings:update': { welcome: 'seen', folderPath: SIMS_FOLDER },
      'locate:run': {
        folders: [{ path: SIMS_FOLDER, inOneDrive: false, newestFileAt: new Date('2026-12-01T00:00:00.000Z') }],
        game: { path: 'C:\\Program Files\\EA Games\\The Sims 4', version: '1.129.39.1030', packs: ['EP01', 'EP02', 'GP02'] },
        gameRunning: 'not-running'
      },
      'studio3d:pc-check': sampleStudio3dPcCheck({ tier: 'tight-local', freeDiskGB: 120 }),
      'studio3d:addon-status': TIGHT_LOCAL_ADDON,
      'assist:status': inOrder([
        { key: 'not-set', offer: 'hide', plan: 'disconnected' },
        { key: 'not-set', offer: 'hide', plan: 'disconnected' }
      ]),
      'assist:plan': inOrder(['permission', 'ready'])
    })

    await setColorScheme(running.page, 'light')
    await running.page.setViewportSize({ width: 960, height: 820 })

    // Step 1: Welcome (light)
    await expect(running.page.getByTestId('wizard-step-welcome')).toBeVisible()
    await saveShot(running.page, '01-welcome-light')

    // Step 2: User-triggered PC & Sims check (light)
    await running.page.getByRole('button', { name: 'Start guided setup' }).click()
    await expect(running.page.getByTestId('wizard-step-pc')).toBeVisible()
    // Keyboard focus lands on the step heading after transition
    const focusedText = await running.page.evaluate(() => {
      const g = globalThis as unknown as { document: { activeElement: { textContent: string | null } | null } }
      return g.document.activeElement?.textContent ?? ''
    })
    expect(focusedText).toContain('Check your Sims 4 folder')

    await running.page.getByRole('button', { name: /check my sims folder & pc/i }).click()
    await expect(running.page.getByTestId('wizard-pc-results')).toBeVisible()
    await expect(running.page.getByText('5.0 GB download')).toBeVisible()
    await saveShot(running.page, '02-pc-detected-light')

    // Dark mode check on Step 2
    await setColorScheme(running.page, 'dark')
    await saveShot(running.page, '05-pc-detected-dark')

    // Narrow viewport check on Step 2 (must not overflow horizontally)
    await setColorScheme(running.page, 'light')
    await running.page.setViewportSize({ width: 430, height: 860 })
    const overflow = await running.page.evaluate(() => {
      const g = globalThis as unknown as {
        document: { documentElement: { scrollWidth: number; clientWidth: number } }
      }
      return g.document.documentElement.scrollWidth - g.document.documentElement.clientWidth
    })
    expect(overflow).toBeLessThanOrEqual(1)
    await saveShot(running.page, '07-narrow-pc-light')

    // Restore desktop width for Step 3: Optional AI helpers (light + dark + consent)
    await running.page.setViewportSize({ width: 960, height: 820 })
    await running.page.getByRole('button', { name: 'Next: AI helpers' }).click()
    await expect(running.page.getByTestId('wizard-step-ai')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
    await saveShot(running.page, '03-ai-consent-light')

    await setColorScheme(running.page, 'dark')
    await saveShot(running.page, '06-ai-consent-dark')

    // Pause mid-wizard, navigate to About, confirm Resume card & screenshot
    await setColorScheme(running.page, 'light')
    await running.page.getByRole('button', { name: 'About', exact: true }).click()
    await expect(running.page.getByTestId('setup-guide-card')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Resume setup guide' })).toBeVisible()
    await saveShot(running.page, '08-about-resume-light')

    // Resume from About (lands back on Step 3) and test reduced motion on Step 4
    await running.page.emulateMedia({ reducedMotion: 'reduce' })
    await running.page.getByRole('button', { name: 'Resume setup guide' }).click()
    await expect(running.page.getByTestId('wizard-step-ai')).toBeVisible()
    await running.page.getByRole('button', { name: /continue without signing in/i }).click()
    await expect(running.page.getByTestId('wizard-step-first-object')).toBeVisible()
    await saveShot(running.page, '04-first-object-light')

    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('does not interrupt upgraded users who already saw Welcome', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'journal:recovery': NOTHING_RECOVERED,
      'patchguard:watch': NO_GAME_UPDATE,
      'settings:get': { welcome: 'seen', folderPath: SIMS_FOLDER }
    })
    await expect(running.page.getByRole('heading', { name: /what happened/i })).toBeVisible()
    await expect(running.page.getByTestId('setup-wizard')).toHaveCount(0)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})
