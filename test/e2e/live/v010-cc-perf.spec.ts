// L-P7 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §9): filter, sort and Set aside -> Undo for the CC performance
// check in the app, on a scratch copy of the v010-cc-perf fixture. Runs on Windows CI since the v0.10.0 Release PR
// set CC_PERF_READY to true.
import { createHash } from 'node:crypto'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { CC_PERF_READY } from '../../../src/shared/ccv2.ts'
import { launchApp } from '../support/app.ts'

interface FileSnapshot {
  relPath: string
  bytes: number
  sha256: string
}

interface TreeSnapshot {
  dirs: string[]
  files: FileSnapshot[]
}

async function snapshotTree(rootDir: string): Promise<TreeSnapshot> {
  const dirs: string[] = []
  const files: FileSnapshot[] = []

  async function walk(current: string, relPrefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = join(current, entry.name)
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        dirs.push(rel)
        await walk(full, rel)
      } else if (entry.isFile()) {
        const data = await readFile(full)
        files.push({
          relPath: rel,
          bytes: data.length,
          sha256: createHash('sha256').update(data).digest('hex')
        })
      }
    }
  }

  await walk(rootDir, '')
  dirs.sort()
  files.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return { dirs, files }
}

async function findSimsFolder(fixtureRoot: string): Promise<string> {
  const eaDir = join(fixtureRoot, 'Users', 'Player', 'Documents', 'Electronic Arts')
  const entries = await readdir(eaDir, { withFileTypes: true })
  const folder = entries.find((entry) => entry.isDirectory())
  if (!folder) {
    throw new Error(`No Sims 4 folder found under ${eaDir}`)
  }
  return join(eaDir, folder.name)
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function runCheckUp(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Welcome to Sims Helper' })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: "Let's take a look" }).click()
  await expect(page.getByRole('heading', { name: 'What happened?' })).toBeVisible()
  await page.getByRole('button', { name: /just check everything/i }).click()
  const finished = page.locator('main section').first().or(page.getByRole('button', { name: 'Check again' }))
  await expect(finished.first()).toBeVisible({ timeout: 25_000 })
}

async function undoAllInHistory(page: Page, expectedCount: number): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible()

  const mainUndoButtons = page.locator('main').getByRole('button', { name: 'Undo' })
  await expect(mainUndoButtons).toHaveCount(expectedCount, { timeout: 15_000 })

  for (let remaining = expectedCount; remaining > 0; remaining -= 1) {
    await mainUndoButtons.first().click()
    await expect(mainUndoButtons).toHaveCount(remaining - 1, { timeout: 30_000 })
  }

  await expect(page.locator('main').getByText('Undone', { exact: true })).toHaveCount(expectedCount)
}

/** Item tiles on the Custom content list, in screen order. (That screen has no <main> element.) */
function itemTiles(page: Page): Locator {
  return page.locator('button[data-thumb-key^="item:"]')
}

function itemTile(page: Page, name: string): Locator {
  return itemTiles(page).filter({ hasText: name })
}

/** The PerfDetail box on the open item card: badge, summary sentence and number lines. */
function perfDetail(page: Page): Locator {
  return page.getByText(/^This file is (?:very )?heavy\./).locator('xpath=../..')
}

// Copied from src/renderer/ccinspector/perf/index.test.tsx (§6 copy rules); that list is not exported.
const BANNED_PATTERNS: Array<[RegExp, string]> = [
  [/\bgeom\b/i, 'GEOM'],
  [/\bmlod\b/i, 'MLOD'],
  [/\bmodl\b/i, 'MODL'],
  [/\blrle\b/i, 'LRLE'],
  [/\brle2\b/i, 'RLE2'],
  [/\brles\b/i, 'RLES'],
  [/\bdst\b/i, 'DST'],
  [/\bdbpf\b/i, 'DBPF'],
  [/\bcasp\b/i, 'CASP'],
  [/polygon\s+buffer/i, 'polygon buffer'],
  [/\bvert(?:ex|ices)\b/i, 'vertex'],
  [/\blod\b/i, 'LOD'],
  [/\bindex\b/i, 'index'],
  [/\bflag\b/i, 'flag'],
  [/\bbit\b/i, 'bit'],
  [/\bhash\b/i, 'hash'],
  [/\bjournal\b/i, 'journal'],
  [/\bstaging\b/i, 'staging'],
  [/\b(?:broken|bad|crash(?:es|ing)?|corrupt(?:ed)?|fault)\b/i, 'broken/bad/crash'],
  [/[\\/]/, 'path separator']
]

function expectNoBannedWords(text: string): void {
  for (const [rx, label] of BANNED_PATTERNS) {
    expect(rx.test(text), `"${text}" matched banned pattern ${label}`).toBe(false)
  }
}

test.describe('live CC performance check on Windows (L-P7)', () => {
  test.skip(process.platform !== 'win32', 'Live write-gate tests run on Windows')
  test.skip(!CC_PERF_READY, 'CC_PERF_READY is false until release')

  test('live: v010-cc-perf filters, sorts, explains weight, and Set aside -> Undo restores the tree byte for byte', async () => {
    test.setTimeout(120_000)
    const running = await launchApp({ fixture: 'v010-cc-perf' })
    try {
      const { page } = running
      const simsDir = await findSimsFolder(running.fixtureRoot!)
      const sofaPath = join(simsDir, 'Mods', 'Objects', 'HeavySofa.package')
      const before = await snapshotTree(simsDir)
      expect(await exists(sofaPath)).toBe(true)

      await runCheckUp(page)

      await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Custom content', exact: true }).click()
      await page.getByRole('button', { name: 'Look at my custom content', exact: true }).click()

      // Chips count files: heavy includes very heavy (6), very heavy alone (3).
      const heavyChip = page.getByRole('button', { name: 'Heavy files (6)', exact: true })
      const veryHeavyChip = page.getByRole('button', { name: 'Very heavy files (3)', exact: true })
      const heaviestToggle = page.getByRole('button', { name: 'Heaviest first', exact: true })
      await expect(heavyChip).toBeVisible({ timeout: 45_000 })
      await expect(veryHeavyChip).toBeVisible()
      await expect(heaviestToggle).toBeVisible()
      for (const label of [await heavyChip.innerText(), await veryHeavyChip.innerText(), await heaviestToggle.innerText()]) {
        expectNoBannedWords(label)
      }

      // Heavy files: the 6 heavy and very heavy items.
      await heavyChip.click()
      await expect(heavyChip).toHaveAttribute('aria-pressed', 'true')
      await expect(itemTiles(page)).toHaveCount(6)
      await heavyChip.click()
      await expect(heavyChip).toHaveAttribute('aria-pressed', 'false')

      // Very heavy files: exactly the 3 very heavy items.
      await veryHeavyChip.click()
      await expect(veryHeavyChip).toHaveAttribute('aria-pressed', 'true')
      await expect(itemTiles(page)).toHaveCount(3)
      for (const name of ['8K Skin Overlay', 'Detailed Ruffle Gown', 'Grand Crystal Chandelier']) {
        await expect(itemTile(page, name)).toHaveCount(1)
      }
      await veryHeavyChip.click()
      await expect(veryHeavyChip).toHaveAttribute('aria-pressed', 'false')
      await expect(itemTiles(page)).toHaveCount(9)

      // Heaviest first: 3 very heavy, then 3 heavy, then the rest.
      await heaviestToggle.click()
      await expect(heaviestToggle).toHaveAttribute('aria-pressed', 'true')
      const tiles = itemTiles(page)
      await expect(tiles).toHaveCount(9)
      for (let i = 0; i < 3; i += 1) {
        await expect(tiles.nth(i).getByText('Very heavy', { exact: true })).toBeVisible()
      }
      for (let i = 3; i < 6; i += 1) {
        await expect(tiles.nth(i).getByText('Heavy', { exact: true })).toBeVisible()
      }
      for (let i = 6; i < 9; i += 1) {
        await expect(tiles.nth(i).getByText(/^(?:Very heavy|Heavy)$/)).toHaveCount(0)
      }

      // Very heavy readout on the gown.
      await itemTile(page, 'Detailed Ruffle Gown').click()
      const gownDetail = perfDetail(page)
      await expect(gownDetail).toContainText('This file is very heavy.')
      await expect(gownDetail).toContainText('about 62,000 points')
      await expect(gownDetail.getByText('Very heavy', { exact: true })).toBeVisible()
      expectNoBannedWords(await gownDetail.innerText())
      await page.getByRole('button', { name: 'Close', exact: true }).click()

      // Heavy readout on the sofa.
      await itemTile(page, 'Plush Heavy Sofa').click()
      const sofaDetail = perfDetail(page)
      await expect(sofaDetail).toContainText('This file is heavy.')
      await expect(sofaDetail).toContainText("This item's shape: about 72,000 triangles")
      await expect(sofaDetail.getByText('Heavy', { exact: true })).toBeVisible()
      expectNoBannedWords(await sofaDetail.innerText())

      // Set the heavy sofa aside.
      await page.getByRole('button', { name: 'Set this file aside', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Set this file aside?' })).toBeVisible()
      await page.getByRole('button', { name: 'Set file aside', exact: true }).click()
      await expect(page.getByText('Set aside "HeavySofa.package".', { exact: false })).toBeVisible({
        timeout: 30_000
      })
      expect(await exists(sofaPath)).toBe(false)
      expect(await snapshotTree(simsDir)).not.toEqual(before)

      // Undo in History puts it back byte for byte.
      await undoAllInHistory(page, 1)
      expect(await exists(sofaPath)).toBe(true)
      expect(await snapshotTree(simsDir)).toEqual(before)
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
})
