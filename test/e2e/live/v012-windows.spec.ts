import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, utimes, watch, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { HUBS_READY, PATCH_DAY_READY } from '../../../src/shared/patchday.ts'
import { launchEnv, openScreen, seenSettings } from '../support/app.ts'

interface Profile {
  game: string
  cloud: string
  data: string
  start(): Promise<{ app: ElectronApplication; page: Page; userData: string }>
}

async function closeApp(app: ElectronApplication) {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Installed app did not close within 15 seconds')), 15_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Prepare the folders before discovery. The same Electron profile and journal must survive a forced exit.
async function withProfile(fixture: 'clean' | 'onedrive' | 'v011-patch-day', run: (profile: Profile) => Promise<void>) {
  test.setTimeout(180_000)
  expect(process.platform).toBe('win32')
  expect(HUBS_READY).toBe(true)
  expect(PATCH_DAY_READY).toBe(true)
  const exe = process.env['SIMS_HELPER_EXE']
  if (!exe || !isAbsolute(exe)) throw new Error('SIMS_HELPER_EXE must point to the installed Windows app')
  expect(basename(exe)).toBe('Sims Helper.exe')
  const executablePath = await realpath(exe)
  const version = JSON.parse(await readFile('package.json', 'utf8')).version
  const temp = await mkdtemp(join(tmpdir(), 'sh-live-'))
  let app: ElectronApplication | undefined
  const web: string[] = []
  try {
    await promisify(execFile)(process.execPath, ['scripts/fixtures/make-fixture.ts', '--out', temp, fixture], {
      timeout: 60_000
    })
    // The gate correctly rejects app data under any OneDrive ancestor. Only the player's cloud folder belongs there.
    const desktopRoot = join(temp, 'sh-desktop')
    await rename(join(temp, fixture), desktopRoot)
    const root = await realpath(desktopRoot)
    const user = join(root, 'Users', 'Player')
    const local = join(user, 'AppData', 'Local')
    const roaming = join(user, 'AppData', 'Roaming')
    const desktop = join(user, 'Desktop')
    const documents = join(user, 'Documents')
    const oneDrive = join(user, 'OneDrive')
    const userData = join(root, 'UserData')
    const data = join(local, 'SimsHelper')
    for (const dir of [desktop, roaming, userData, join(data, 'state')]) await mkdir(dir, { recursive: true })
    const env = launchEnv(process.env, {
      SIMS_HELPER_DOCUMENTS_DIR: documents,
      SIMS_HELPER_DESKTOP_DIR: desktop,
      LOCALAPPDATA: local,
      APPDATA: roaming,
      USERPROFILE: user,
      HOME: user,
      USERNAME: 'Player',
      OneDrive: oneDrive,
      OneDriveConsumer: undefined,
      OneDriveCommercial: undefined,
      ProgramFiles: join(root, 'Program Files'),
      'ProgramFiles(x86)': join(root, 'Program Files (x86)')
    })
    async function start() {
      const launched = await _electron.launch({ executablePath, args: [`--user-data-dir=${userData}`], env })
      app = launched
      launched.once('close', () => {
        if (app === launched) app = undefined
      })
      app.context().on('request', (request) => {
        if (/^https?:/i.test(request.url())) web.push(new URL(request.url()).hostname)
      })
      const page = await app.firstWindow()
      const facts = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        exe: process.execPath,
        version: app.getVersion(),
        userData: app.getPath('userData'),
        documents: process.env['SIMS_HELPER_DOCUMENTS_DIR'],
        local: process.env['LOCALAPPDATA'],
        oneDrive: process.env['OneDrive']
      }))
      expect(await realpath(facts.exe)).toBe(executablePath)
      expect(await realpath(facts.userData)).toBe(userData)
      expect(facts).toMatchObject({ packaged: true, version, documents, local, oneDrive })
      await page.setViewportSize({ width: 960, height: 700 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      page.setDefaultTimeout(30_000)
      console.log('Installed app and isolated profile verified')
      return { app, page, userData: facts.userData }
    }
    await run({
      game: join(documents, 'Electronic Arts', 'The Sims 4'),
      cloud: join(oneDrive, 'Documents', 'Electronic Arts', 'The Sims 4'),
      data,
      start
    })
    expect(web).toEqual([])
  } finally {
    try {
      if (app) await closeApp(app)
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}

async function hashes(root: string) {
  const files: Record<string, string> = {}
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    expect(entry.isFile()).toBe(true)
    const path = join(entry.parentPath, entry.name)
    const name = relative(root, path).split(sep).join('/')
    files[name] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  return files
}

async function buildLamp(page: Page, title: string) {
  await openScreen(page, 'Make furniture')
  const kit = page.getByTestId('studio3d-builder')
  await kit.getByRole('button', { name: 'Start building' }).click()
  await expect(kit.getByRole('radio', { name: 'Table lamp' })).toBeChecked()
  await kit.getByRole('button', { name: 'Dome', exact: true }).click()
  await kit.getByRole('button', { name: 'Shade: Sage' }).click()
  await kit.getByLabel('4. Give it a name').fill(title)
  await kit.getByRole('button', { name: 'Make my design' }).click()
  const add = page.getByRole('button', { name: 'Add to my game', exact: true })
  await expect(add).toBeEnabled({ timeout: 30_000 })
  return add
}

test('live: adding a lamp waits for a folder choice and a second Add, then History undoes it', async () => {
  await withProfile('onedrive', async ({ game, cloud, data, start }) => {
    // Make local Documents newer than the November OneDrive saves, independent of the runner clock.
    const newer = new Date('2026-12-10T12:00:00Z')
    await utimes(join(game, 'GameVersion.txt'), newer, newer)
    const settings = join(data, 'state', 'settings.json')
    await writeFile(settings, JSON.stringify(seenSettings(null)))
    const before = await hashes(game)
    const older = await hashes(cloud)
    const unchanged = async (choice: string | null) => {
      expect(JSON.parse(await readFile(settings, 'utf8')).folderPath).toBe(choice)
      expect(await hashes(game)).toEqual(before)
      expect(await hashes(cloud)).toEqual(older)
    }
    const { page } = await start()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await expect(page.getByRole('heading', { name: 'Which Sims 4 folder do you play in?' })).toBeVisible({ timeout: 30_000 })
    const title = 'Sage Cottage Lamp'
    const add = await buildLamp(page, title)
    await unchanged(null)
    await add.click()
    const choose = button('Choose your game folder')
    await expect(choose).toBeEnabled({ timeout: 30_000 })
    await unchanged(null)
    await choose.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Choose your game folder' })
    await expect(dialog.getByRole('button', { name: /Use this folder/ })).toHaveCount(2, { timeout: 30_000 })
    await unchanged(null)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(choose).toBeFocused()
    await unchanged(null)
    console.log('First Add held and Escape left both folders unchanged')

    await choose.press('Enter')
    const card = (path: string) =>
      dialog.locator('[data-slot="card"]').filter({ has: page.getByText(path, { exact: true }) })
    await expect(card(game)).toContainText('Most recently used', { timeout: 30_000 })
    await expect(card(cloud)).toContainText('Other Sims 4 folder')
    await card(cloud).getByRole('button', { name: /Use this folder/ }).press('Enter')
    await expect(dialog).toBeHidden()
    await expect(page.getByText('Folder saved', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(add).toBeEnabled()
    await unchanged(cloud)
    console.log('Choosing older OneDrive saved the preference without installing')

    await add.click()
    await expect(page.getByText(`${title} is in your game`, { exact: true })).toBeVisible({ timeout: 30_000 })
    expect(await hashes(game)).toEqual(before)
    const installed = await hashes(cloud)
    const added = Object.keys(installed).filter((name) => !Object.hasOwn(older, name))
    expect(added).toHaveLength(1)
    const file = added[0]!
    expect(file).toMatch(/^Mods\/.+\.package$/i)
    expect(installed).toEqual({ ...older, [file]: installed[file] })
    expect((await readFile(join(cloud, file))).subarray(0, 4).toString()).toBe('DBPF')
    console.log('Second Add wrote one DBPF package to OneDrive only')
    await openScreen(page, 'History')
    await button('Undo').click()
    await expect(page.locator('main').getByText('Undone', { exact: true })).toBeVisible({ timeout: 30_000 })
    await unchanged(cloud)
    console.log(`Undo matched all SHA-256 hashes (local ${Object.keys(before).length}, OneDrive ${Object.keys(older).length})`)
  })
})

test('live: a missing saved folder never redirects Add to the only remaining folder', async () => {
  await withProfile('clean', async ({ game, cloud, data, start }) => {
    const settings = join(data, 'state', 'settings.json')
    await writeFile(settings, JSON.stringify(seenSettings(cloud)))
    const before = await hashes(game)
    const { page } = await start()
    await expect(page.getByRole('button', { name: 'Check my game', exact: true })).toBeVisible({ timeout: 30_000 })
    const add = await buildLamp(page, 'Willow Reading Lamp')
    await add.click()
    await page.getByRole('button', { name: 'Choose your game folder' }).click()
    const dialog = page.getByRole('dialog', { name: 'Choose your game folder' })
    await expect(dialog.getByRole('button', { name: /Use this folder/ })).toHaveCount(1, { timeout: 30_000 })
    await expect(dialog.getByText(game, { exact: true })).toBeVisible()
    expect(JSON.parse(await readFile(settings, 'utf8')).folderPath).toBe(cloud)
    expect(existsSync(cloud)).toBe(false)
    expect(await hashes(game)).toEqual(before)
    console.log(`Missing saved folder held Add, all ${Object.keys(before).length} local SHA-256 hashes matched`)
  })
})

async function interruptFirstMove(
  app: ElectronApplication, userData: string, confirm: Locator, group: string, names: string[]
) {
  // Playwright uses shell:true on Windows. app.process() is cmd.exe, so have the verified Electron
  // main process stop itself. Never select another process by name or by a PID from the test host.
  const closed = app.waitForEvent('close', { timeout: 60_000 })
  const controller = new AbortController()
  let requested = false
  async function stopOnRemoval() {
    for await (const event of watch(group, { signal: controller.signal })) {
      if (event.eventType !== 'rename') continue
      // Read the directory itself. Windows may omit the event name or report a different spelling.
      const remaining = new Set(readdirSync(group))
      if (!names.some((name) => !remaining.has(name))) continue
      requested = true
      console.log('Observed a missing original. Interrupting the isolated Electron process')
      await app.evaluate(({ app }, expected) => {
        if (!app.isPackaged || app.getPath('userData') !== expected) throw new Error('Unexpected Electron profile')
        process.kill(process.pid, 'SIGKILL')
      }, userData).catch((error) => {
        // Terminating main disconnects the inspector before it can reply.
        if (!/closed|disconnected/i.test(error.message)) throw error
      })
      return
    }
  }
  try {
    await Promise.all([
      closed,
      Promise.race([stopOnRemoval(), closed]),
      confirm.click({ timeout: 15_000 }).catch((error) => {
        // The process may exit before Playwright receives the click acknowledgement.
        if (!requested || !/closed|disconnected/i.test(error.message)) throw error
      })
    ])
    expect(requested).toBe(true)
    console.log('Interrupted app closed')
  } finally {
    controller.abort()
  }
}

test('live: reopening after an interrupted Patch Day move restores the whole group', async () => {
  await withProfile('v011-patch-day', async ({ game, data, start }) => {
    const group = join(game, 'Mods', 'MysteryCreator')
    // Give the watcher a wide window between the first move and completion of the group.
    for (let i = 0; i < 128; i++) {
      await copyFile(join(game, 'Mods', 'CAS', 'cozy_sweater.package'), join(group, `extra-${i}.package`))
    }
    const names = await readdir(group)
    const before = await hashes(game)
    expect(names).toHaveLength(129)
    const { app, page, userData } = await start()
    await page.getByRole('button', { name: "Let's take a look" }).click()
    await page.getByRole('button', { name: 'Switch Sims 4 folder' }).click()
    const folder = page.locator('main [data-slot="card"]').filter({ has: page.getByText(game, { exact: true }) })
    await folder.getByRole('button', { name: /Use this folder/ }).click()
    await page.getByRole('button', { name: /just check everything/i }).click()
    await expect(page.getByRole('button', { name: 'Check again', exact: true })).toBeVisible({ timeout: 30_000 })
    console.log('Check-up complete for the scratch folder')
    await openScreen(page, 'Save copies')
    await page.getByRole('button', { name: 'Save a copy now' }).click()
    await expect(page.getByText('Copy made and checked', { exact: true })).toBeVisible({ timeout: 30_000 })
    await openScreen(page, 'Patch Day')
    await expect(page.getByTestId('patch-day-rail-saves-copied')).toContainText('Done', { timeout: 30_000 })
    console.log('Patch Day verified the save copy')
    const aside = page.getByTestId('patch-day-step-set-aside')
    await aside.getByRole('checkbox', { name: 'Set aside MysteryCreator', exact: true }).check()
    await aside.getByRole('button', { name: 'Set aside 1 mod', exact: true }).click()
    const confirm = page
      .getByRole('dialog', { name: 'Set aside 1 mod?' })
      .getByRole('button', { name: 'Set aside', exact: true })
    await expect(confirm).toBeEnabled()
    expect(await hashes(game)).toEqual(before)
    console.log('Original hashes matched before confirming the 129-file move')
    await interruptFirstMove(app, userData, confirm, group, names)

    const interrupted = await hashes(game)
    const moved = Object.keys(before).filter((path) => !Object.hasOwn(interrupted, path))
    console.log(`Interrupted Patch Day after moving ${moved.length} of ${names.length} files`)
    expect(moved.length).toBeGreaterThan(0)
    expect(moved.length).toBeLessThan(names.length)
    const journal = join(data, 'journal')
    const entries = (await readdir(journal)).filter((name) => name.endsWith('.json'))
    expect(entries).toHaveLength(1)
    const readEntry = async () => JSON.parse(await readFile(join(journal, entries[0]!), 'utf8'))
    const entry = await readEntry()
    expect(entry).toMatchObject({
      status: 'in-progress',
      action: 'disable-group',
      groupLabel: 'MysteryCreator',
      origin: { by: 'auto-fix', issue: 'after-update' }
    })
    expect(entry.steps).toHaveLength(names.length)
    const held = await hashes(join(data, 'holding'))
    const remaining = { ...before }
    for (const path of moved) {
      expect(path).toMatch(/^Mods\/MysteryCreator\//)
      expect(held[`${entry.id}/${path}`]).toBe(before[path])
      delete remaining[path]
    }
    expect(interrupted).toEqual(remaining)

    console.log('In-progress journal and held hashes verified. Reopening the same profile')
    const { page: restarted } = await start()
    const notice = restarted.getByRole('alert').filter({ hasText: 'A change was interrupted. We put back 1 mod group.' })
    await expect(notice).toContainText('History shows no other steps to undo for this fix.', { timeout: 60_000 })
    expect(await readEntry()).toMatchObject({ id: entry.id, status: 'undone' })
    expect(await hashes(game)).toEqual(before)
    await expect(restarted.getByRole('button', { name: 'Check my game', exact: true })).toBeVisible()
    await openScreen(restarted, 'Patch Day')
    await expect(restarted.getByTestId('patch-day-phase-line')).toContainText('Follow these steps before you play.', {
      timeout: 30_000
    })
    await expect(restarted.getByTestId('patch-day-rail-set-aside')).toContainText('To do')
    await expect(restarted.getByTestId('waiting-on-item')).toHaveCount(0)
    console.log(`Recovery notice shown, journal undone and all ${Object.keys(before).length} SHA-256 hashes matched`)
  })
})
