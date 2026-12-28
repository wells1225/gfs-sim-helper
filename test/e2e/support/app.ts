import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { IpcInvoke } from '../../../src/shared/ipc.ts'
import type { Settings } from '../../../src/shared/model.ts'
import { HUBS_READY } from '../../../src/shared/patchday.ts'

const execFileAsync = promisify(execFile)
const MAKE_FIXTURE_SCRIPT = resolve(process.cwd(), 'scripts/fixtures/make-fixture.ts')

export interface InOrder<T> {
  readonly __simsHelperInOrder: true
  readonly values: readonly T[]
}

export function inOrder<T>(values: readonly T[]): InOrder<T> {
  return { __simsHelperInOrder: true, values }
}

export type StubIpcMap = {
  [K in keyof IpcInvoke]?: IpcInvoke[K]['res'] | InOrder<IpcInvoke[K]['res']>
}

export interface LaunchAppOptions {
  fixture?: string
  env?: Record<string, string | undefined>
  shareDir?: string // PR 14: a local folder that stands in for Google Drive, as SIMS_HELPER_SHARE_DIR
}

export interface LaunchedApp {
  app: ElectronApplication
  page: Page
  tempDir: string | null
  fixtureRoot: string | null
  desktopDir: string | null
  localAppData: string | null
  consoleErrors: string[]
  close(): Promise<void>
}

function deleteCaseInsensitive(map: Record<string, string>, key: string): void {
  const lower = key.toLowerCase()
  for (const existing of Object.keys(map)) {
    if (existing.toLowerCase() === lower) {
      delete map[existing]
    }
  }
}

function cleanEnv(base: NodeJS.ProcessEnv, overrides: Record<string, string | undefined>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === 'string') result[k] = v
  }
  deleteCaseInsensitive(result, 'ELECTRON_RUN_AS_NODE')
  for (const [k, v] of Object.entries(overrides)) {
    deleteCaseInsensitive(result, k)
    if (v !== undefined) {
      result[k] = v
    }
  }
  return result
}

/** The environment for a launched app: updates are off and no host share dir leaks unless the caller says otherwise. */
export function launchEnv(base: NodeJS.ProcessEnv, overrides: Record<string, string | undefined>): Record<string, string> {
  const effective: Record<string, string | undefined> = {
    SIMS_HELPER_UPDATES: 'off',
    SIMS_HELPER_SHARE_DIR: undefined,
    ...overrides
  }
  const hasExplicitW6432 = Object.keys(overrides).some((k) => k.toLowerCase() === 'programw6432')
  const programFilesEntry = Object.entries(overrides).find(([k]) => k.toLowerCase() === 'programfiles')
  if (programFilesEntry && !hasExplicitW6432) {
    effective['ProgramW6432'] = programFilesEntry[1]
  }
  return cleanEnv(base, effective)
}

export async function launchApp(options: LaunchAppOptions = {}): Promise<LaunchedApp> {
  let tempDir: string | null = null
  let userDataDir: string | null = null
  let fixtureRoot: string | null = null
  let desktopDir: string | null = null
  let localAppData: string | null = null
  let envOverrides: Record<string, string | undefined> = {}
  let app: ElectronApplication | null = null

  const cleanupDirs = async (): Promise<void> => {
    const dirs = [userDataDir, tempDir].filter((d): d is string => d !== null)
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  try {
    if (options.fixture) {
      tempDir = await mkdtemp(join(tmpdir(), `sims-helper-e2e-${options.fixture}-`))
      await execFileAsync(process.execPath, [MAKE_FIXTURE_SCRIPT, '--out', tempDir, options.fixture], {
        cwd: process.cwd(),
        timeout: 60_000
      })
      fixtureRoot = join(tempDir, options.fixture)

      const userRoot = join(fixtureRoot, 'Users', 'Player')
      const documentsDir = join(userRoot, 'Documents')
      desktopDir = join(userRoot, 'Desktop')
      localAppData = join(userRoot, 'AppData', 'Local')
      const appData = join(userRoot, 'AppData', 'Roaming')

      await Promise.all([
        mkdir(documentsDir, { recursive: true }),
        mkdir(desktopDir, { recursive: true }),
        mkdir(localAppData, { recursive: true }),
        mkdir(appData, { recursive: true })
      ])

      envOverrides = {
        SIMS_HELPER_DOCUMENTS_DIR: documentsDir,
        SIMS_HELPER_DESKTOP_DIR: desktopDir,
        LOCALAPPDATA: localAppData,
        APPDATA: appData,
        USERNAME: 'Player',
        USERPROFILE: userRoot,
        OneDrive: join(userRoot, 'OneDrive'),
        OneDriveConsumer: undefined,
        OneDriveCommercial: undefined,
        ProgramFiles: join(fixtureRoot, 'Program Files'),
        'ProgramFiles(x86)': join(fixtureRoot, 'Program Files (x86)')
      }
    }

    const shareDir = options.shareDir?.trim()
    if (shareDir) {
      envOverrides = { ...envOverrides, SIMS_HELPER_SHARE_DIR: shareDir }
    }

    if (options.env) {
      envOverrides = { ...envOverrides, ...options.env }
    }

    const installedExe = process.env['SIMS_HELPER_EXE']
    if (installedExe && !existsSync(installedExe)) {
      throw new Error(`Installed executable not found at: ${installedExe}`)
    }

    // Isolate Electron's userData per launch so tests never leak caches/settings into each other or host state.
    userDataDir = await mkdtemp(join(tmpdir(), 'sims-helper-e2e-userdata-'))
    const userDataArg = `--user-data-dir=${userDataDir}`

    const env = launchEnv(process.env, envOverrides)
    const launchOptions = installedExe
      ? { executablePath: installedExe, args: [userDataArg], env }
      : { args: [userDataArg, resolve(process.cwd(), 'out/main/index.js')], env }

    app = await electron.launch(launchOptions)
    const launchedApp = app
    const consoleErrors: string[] = []

    const page = await launchedApp.firstWindow()
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    page.on('pageerror', (err) => {
      consoleErrors.push(err.message)
    })
    await page.waitForLoadState('domcontentloaded')

    return {
      app: launchedApp,
      page,
      tempDir,
      fixtureRoot,
      desktopDir,
      localAppData,
      consoleErrors,
      async close(): Promise<void> {
        try {
          await launchedApp.close()
        } finally {
          await cleanupDirs()
        }
      }
    }
  } catch (err) {
    if (app) {
      await app.close().catch(() => {})
    }
    await cleanupDirs()
    throw err
  }
}

export async function stubIpc(app: ElectronApplication, stubs: StubIpcMap): Promise<void> {
  await app.evaluate(({ ipcMain }, entries) => {
    for (const [channel, value] of entries) {
      ipcMain.removeHandler(channel)
      if (
        value &&
        typeof value === 'object' &&
        '__simsHelperInOrder' in value &&
        (value as { __simsHelperInOrder?: unknown }).__simsHelperInOrder === true
      ) {
        const list = (value as { readonly values: readonly unknown[] }).values
        let index = 0
        ipcMain.handle(channel, async () => {
          const item = list[Math.min(index, list.length - 1)]
          index += 1
          return item
        })
      } else {
        ipcMain.handle(channel, async () => value)
      }
    }
  }, Object.entries(stubs))

  const page = await app.firstWindow()
  await page.reload({ waitUntil: 'domcontentloaded' })
}

export async function shoot(page: Page, prSlug: string, name: string): Promise<void> {
  const outDir = resolve(process.cwd(), 'test-results', 'screens', prSlug)
  await mkdir(outDir, { recursive: true })
  await page.setViewportSize({ width: 960, height: 700 })
  await page.emulateMedia({ reducedMotion: 'reduce' })

  await setColorScheme(page, 'light')
  await page.screenshot({ path: join(outDir, `${name}-light.png`) })

  await setColorScheme(page, 'dark')
  await page.screenshot({ path: join(outDir, `${name}-dark.png`) })

  await page.emulateMedia({ colorScheme: 'light' })
}

export async function setColorScheme(page: Page, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme })
  await nextFrame(page)
}

async function nextFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const g = globalThis as unknown as { requestAnimationFrame(cb: () => void): number }
        g.requestAnimationFrame(() => g.requestAnimationFrame(() => done()))
      })
  )
}

// ── Navigation helpers (v0.11.0 Contract PR). Specs name the old destination labels; these helpers find them
// in the hub and Section rows, or the flat Primary nav when hubs are off.

export const HUB = {
  home: 'Home',
  patchDay: 'Patch Day',
  modsCc: 'Mods & CC',
  saves: 'Saves',
  create: 'Create',
  history: 'History'
} as const
export type HubLabel = (typeof HUB)[keyof typeof HUB]

export const primaryNav = (page: Page): Locator => page.getByRole('navigation', { name: 'Primary' })
export const sectionNav = (page: Page): Locator => page.getByRole('navigation', { name: 'Section' })

/** Old destination label → where it lives in the hub shell. Kept in step with src/renderer/shell/hubs.ts. */
const PLACE = {
  'What happened?': { hub: HUB.home, tab: 'What happened?' },
  'Check-up': { hub: HUB.home, tab: 'Check-up' },
  'Your mods': { hub: HUB.modsCc, tab: 'Your mods' },
  'Custom content': { hub: HUB.modsCc, tab: 'Custom content' },
  'Play sets': { hub: HUB.modsCc, tab: 'Play sets' },
  'Save copies': { hub: HUB.saves, tab: 'Save copies' },
  'Make a mod': { hub: HUB.create, tab: 'Make a mod' },
  'Make furniture': { hub: HUB.create, tab: 'Make furniture' },
  'Theme Packs': { hub: HUB.create, tab: 'Theme Packs' },
  'Ask Tyler for a mod': { hub: HUB.create, tab: 'Ask Tyler for a mod' },
  History: { hub: HUB.history },
  'Patch Day': { hub: HUB.patchDay }
} as const satisfies Record<string, { hub: HubLabel; tab?: string }>
export type NavLabel = keyof typeof PLACE

function placeOf(label: NavLabel): { hub: HubLabel; tab?: string } {
  return PLACE[label]
}

/** Go to a destination by its old nav label. Always exact, so `Create` never matches `Create it`. */
export async function openScreen(page: Page, label: NavLabel): Promise<void> {
  if (!HUBS_READY) {
    await primaryNav(page).getByRole('button', { name: label, exact: true }).click()
    return
  }
  const { hub, tab } = placeOf(label)
  await primaryNav(page).getByRole('button', { name: hub, exact: true }).click()
  if (tab) {
    const entry = sectionNav(page).getByRole('button', { name: tab, exact: true })
    if ((await entry.getAttribute('aria-current')) !== 'page') await entry.click()
  }
}

/** The button that offers a destination, for "is it offered?" counts. Opens the hub first once hubs are on. */
export async function navEntry(page: Page, label: NavLabel): Promise<Locator> {
  if (!HUBS_READY) return primaryNav(page).getByRole('button', { name: label, exact: true })
  const { hub, tab } = placeOf(label)
  const hubButton = primaryNav(page).getByRole('button', { name: hub, exact: true })
  if (!tab) return hubButton
  if ((await hubButton.count()) === 1) await hubButton.click()
  return sectionNav(page).getByRole('button', { name: tab, exact: true })
}

/** The button that shows a destination is the current one (`aria-current="page"`). */
export async function currentEntry(page: Page, label: NavLabel): Promise<Locator> {
  if (!HUBS_READY) return primaryNav(page).getByRole('button', { name: label, exact: true })
  const { hub, tab } = placeOf(label)
  if (!tab) return primaryNav(page).getByRole('button', { name: hub, exact: true })
  return sectionNav(page).getByRole('button', { name: tab, exact: true })
}

/** About sits in the header before and after the flip. */
export async function openAbout(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'About', exact: true }).click()
}

export async function openAiHelpers(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'AI helpers', exact: true }).click()
}

/** A `settings:get` stub for a player who has seen the welcome screen. */
export function seenSettings(folderPath: string | null): Settings {
  return { welcome: 'seen', folderPath }
}

/**
 * Start a check-up from the first screen: Welcome's "Let's take a look" when it shows, then the symptom. The landing
 * move (wave B) changes only this helper.
 */
export async function startCheckUp(page: Page, symptom: RegExp): Promise<void> {
  const start = page.getByRole('button', { name: "Let's take a look", exact: true })
  if ((await start.count()) > 0) await start.click()
  await page.getByRole('button', { name: symptom }).click()
}
