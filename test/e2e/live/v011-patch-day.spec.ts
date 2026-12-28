import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { HUBS_READY, PATCH_DAY_READY, type PatchDayStepId } from '../../../src/shared/patchday.ts'
import { launchApp, openScreen } from '../support/app.ts'

async function hashes(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    const path = join(entry.parentPath, entry.name)
    expect(entry.isFile(), path).toBe(true)
    const name = relative(root, path).split(sep).join('/')
    files[name] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  return files
}

async function snapshot(sims: string) {
  return {
    mods: await hashes(join(sims, 'Mods')),
    saves: await hashes(join(sims, 'saves')),
    tray: await hashes(join(sims, 'Tray'))
  }
}

async function openPatchDay(page: Page) {
  if (HUBS_READY) await openScreen(page, 'Patch Day')
  else await page.getByRole('button', { name: 'Get ready', exact: true }).click()
  await expect(page.getByTestId('patch-day-phase-line')).toContainText('1.131.15.1020', { timeout: 30_000 })
}

test('live: complete Patch Day and restore both selected mod groups with one Undo', async () => {
  expect(process.platform, 'Run the installed live suite on Windows').toBe('win32')
  expect(HUBS_READY).toBe(true)
  expect(PATCH_DAY_READY).toBe(true)
  test.setTimeout(180_000)
  expect(process.env['SIMS_HELPER_EXE'], 'Run against the installed app').toBeTruthy()
  const running = await launchApp({ fixture: 'v011-patch-day' })
  try {
    const { page } = running
    await page.setViewportSize({ width: 960, height: 700 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const sims = await realpath(
      join(running.fixtureRoot!, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    )
    const before = await snapshot(sims)
    const rail = (id: PatchDayStepId) => page.getByTestId(`patch-day-rail-${id}`)
    const done = (id: PatchDayStepId) =>
      expect(rail(id).getByText('Done', { exact: true })).toBeVisible({ timeout: 30_000 })
    const expectOptionalReview = async () => {
      const review = rail('set-aside')
      await expect(review.getByText('Optional', { exact: true })).toBeVisible()
      await expect(review).not.toContainText(/Next|To do/)
      await expect(page.getByRole('button', { name: /^Jump to step 2\b/ })).toHaveCount(0)
    }

    // Undo invalidates the scan. Save the fixture folder choice so the next read still knows where to look.
    await page.getByRole('button', { name: "Let's take a look" }).click()
    await page.getByRole('button', { name: 'Switch Sims 4 folder' }).click()
    const folder = page.locator('main [data-slot="card"]').filter({ has: page.getByText(sims, { exact: true }) })
    await folder.getByRole('button', { name: /Use this folder/ }).click()
    await page.getByRole('button', { name: /just check everything/i }).click()
    await expect(page.getByRole('button', { name: 'Check again', exact: true })).toBeVisible({ timeout: 30_000 })

    // Make an explicit copy before opening Patch Day, which can otherwise start one automatically.
    await openScreen(page, 'Save copies')
    await page.getByRole('button', { name: 'Save a copy now' }).click()
    await expect(page.getByText('Copy made and checked', { exact: true })).toBeVisible({ timeout: 30_000 })
    const copies = join(running.localAppData!, 'SimsHelper', 'save-copies')
    const ids = await readdir(copies)
    expect(ids).toHaveLength(1)
    const copy = join(copies, ids[0]!)
    expect(await hashes(join(copy, 'saves'))).toEqual({ 'Slot_00000002.save': before.saves['Slot_00000002.save'] })
    expect(await hashes(join(copy, 'Tray'))).toEqual(before.tray)

    await openPatchDay(page)
    await done('saves-copied')
    const aside = page.getByTestId('patch-day-step-set-aside')
    await expect(aside.getByRole('checkbox')).toHaveCount(5, { timeout: 30_000 })
    await expect(aside.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await expect(aside.getByRole('button', { name: 'Set aside 0 mods' })).toBeDisabled()
    await aside.getByRole('checkbox', { name: 'Set aside UI_Cheats', exact: true }).check()
    await aside.getByRole('checkbox', { name: 'Set aside MysteryCreator', exact: true }).press('Space')
    await aside.getByRole('button', { name: 'Set aside 2 mods', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Set aside 2 mods?' })
      .getByRole('button', { name: 'Set aside', exact: true })
      .click()
    await done('set-aside')
    const waiting = page.getByTestId('patch-day-step-put-back').getByTestId('waiting-on-item')
    await expect(waiting).toHaveCount(2)
    for (const label of ['UI_Cheats', 'MysteryCreator']) {
      await expect(waiting.getByText(label, { exact: true })).toBeVisible()
    }
    const remaining = { ...before.mods }
    for (const file of [
      'UI_Cheats/ui_cheats_extension.package',
      'UI_Cheats/ui_cheats_extension.ts4script',
      'MysteryCreator/odd_mod.ts4script'
    ]) {
      expect(remaining[file]).toBeDefined()
      delete remaining[file]
    }
    expect(await snapshot(sims)).toEqual({ ...before, mods: remaining })

    const caches = ['localthumbcache.package', 'avatarcache.package', 'cachestr', 'onlinethumbnailcache']
    expect(await readdir(sims)).toEqual(expect.arrayContaining(caches))
    await page
      .getByTestId('patch-day-step-caches-cleared')
      .getByRole('button', { name: 'Clear the caches' })
      .click()
    await page
      .getByRole('dialog', { name: "Clear the game's leftover caches?" })
      .getByRole('button', { name: 'Clear the caches' })
      .click()
    await done('caches-cleared')
    const afterClear = await readdir(sims)
    for (const cache of caches) expect(afterClear).not.toContain(cache)
    expect(await snapshot(sims)).toEqual({ ...before, mods: remaining })

    // The game rewrites this file even when the version stays the same. Reopen to read the new timestamp.
    await expect(rail('played')).toContainText('To do')
    const version = join(sims, 'GameVersion.txt')
    await writeFile(version, await readFile(version))
    await openScreen(page, 'History')
    await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible()
    await openPatchDay(page)
    await done('played')
    await expect(rail('put-back')).toContainText('To do')
    await aside.getByRole('button', { name: 'Undo all', exact: true }).click()
    await done('put-back')
    await expect(aside.getByText('Put your mods back', { exact: true })).toBeVisible()
    await expect(waiting).toHaveCount(0)
    await expect(page.getByTestId('patch-day-step-put-back')).toContainText('Nothing is waiting.')
    await expectOptionalReview()
    await expect(aside.getByText('Next', { exact: true })).toHaveCount(0)
    expect(await snapshot(sims)).toEqual(before)

    await page.getByRole('button', { name: "All good, I'm done", exact: true }).click()
    await expect(page.getByTestId('patch-day-phase-line')).toContainText(
      'Patch Day is done for game version 1.131.15.1020',
      { timeout: 30_000 }
    )
    await expectOptionalReview()
    expect(await snapshot(sims)).toEqual(before)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})
