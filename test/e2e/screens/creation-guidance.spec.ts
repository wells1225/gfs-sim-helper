import { expect, test, type Page } from '@playwright/test'
import { buildModularMesh, defaultDesign, modularTexture } from '../../../src/renderer/studio3d/builder/kit.ts'
import type { Studio3dProject } from '../../../src/shared/model.ts'
import { sampleJournalEntry } from '../../../src/shared/testing/sample.ts'
import { inOrder, launchApp, openScreen, stubIpc } from '../support/app.ts'

const lamp: Studio3dProject = {
  id: 's3-20261201-120000-abcd',
  title: 'Sage lamp',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  mode: 'modular',
  archetype: 'lamp',
  status: 'ready',
  swatchCount: 1,
  swatches: [{ index: 0, name: 'Original', colorHex: '#889977' }],
  triangles: null,
  spentCents: 0,
  installedFolder: null,
  installedGroupId: null,
  lastEntryId: null,
  lastError: null
}
const earlier = { ...lamp, id: 's3-20261201-110000-abcd', title: 'Amber lamp' }

async function expectFits(page: Page) {
  const overflow = await page.locator('html').evaluate((root) => root.scrollWidth - root.clientWidth)
  expect(overflow).toBe(0)
}

for (const scheme of ['light', 'dark'] as const) {
  test(`creation shortcuts and a new lamp on a narrow screen (${scheme})`, async ({}, testInfo) => {
    const running = await launchApp({ fixture: 'clean' })
    try {
      const { page } = running
      const installed: Studio3dProject = { ...lamp, status: 'installed', installedFolder: 'Sims Helper 3D - Sage lamp' }
      const succeeds = scheme === 'light'
      await stubIpc(running.app, {
        'studio3d:projects': inOrder([[earlier], [lamp, earlier], [succeeds ? installed : lamp, earlier]]),
        'studio3d:install': succeeds
          ? { status: 'done', entry: sampleJournalEntry() }
          : { status: 'refused', refusal: { why: 'not-started' } },
        'studio3d:create-preview': {
          id: 'preview', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
        },
        'studio3d:create': { status: 'ready', project: lamp },
        'studio3d:preview-mesh': {
          projectId: lamp.id, lod: 0, ...buildModularMesh(defaultDesign('lamp')), texture: modularTexture()
        }
      })
      await page.setViewportSize({ width: 500, height: 520 })
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: scheme === 'light' ? 'reduce' : 'no-preference' })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const press = (key: string) => page.keyboard.press(key)
      await button('Skip setup for now').click()
      await page.getByRole('button', { name: /Frame a family screenshot/ }).click()
      await expect(page.getByRole('heading', { name: 'Make furniture' })).toBeInViewport({ ratio: 1 })
      await expect(button('Choose a picture')).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('radio', { name: 'Wall painting' })).toBeChecked()
      const builder = button('Build your own')
      await expect(builder).toBeInViewport({ ratio: 1 })
      await expectFits(page)
      await page.screenshot({ path: testInfo.outputPath('shortcuts.png'), animations: 'disabled' })

      await builder.focus()
      await press('Tab')
      await expect(button('Your creations')).toBeFocused()
      await press('Tab')
      await expect(button('Make a picture from words on this PC')).toBeFocused()
      await press('Enter')
      await expect(page.getByRole('textbox', { name: 'Describe one object' })).toBeFocused()

      await builder.focus()
      await press('Enter')
      await expect(button('Start building')).toBeInViewport({ ratio: 1 })
      await expectFits(page)
      await page.screenshot({ path: testInfo.outputPath('builder.png'), animations: 'disabled' })
      await press('Tab')
      await expect(button('Start building')).toBeFocused()
      await press('Enter')
      const draft = page.getByTestId('studio3d-builder').getByRole('textbox')
      await draft.fill('Sage lamp')
      await button('Your creations').press('Enter')
      const heading = page.getByRole('heading', { name: 'Your creations' })
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport({ ratio: 1 })
      await builder.press('Enter')
      await expect(draft).toHaveValue('Sage lamp')
      await expect(page.getByRole('radio', { name: 'Table lamp' })).toBeInViewport({ ratio: 1 })

      await button('Your creations').press('Enter')
      await press('Tab')
      const favorites = page.getByRole('checkbox', { name: /Favorites only/ })
      await expect(favorites).toBeFocused()
      await press('Space')
      await expect(favorites).toBeChecked()
      await press('Tab')
      await press('Enter')
      await page.getByRole('menuitemradio', { name: 'Name (A to Z)' }).press('Enter')

      await draft.focus()
      await press('Tab')
      await expect(button('Reset view')).toBeFocused()
      await press('Tab')
      await expect(button('Make my design')).toBeFocused()
      await press('Enter')
      const result = page.getByRole('heading', { name: 'Sage lamp' })
      await expect(result).toBeFocused()
      await expect(result).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('img', { name: /3D view of Sage lamp/ })).toBeInViewport()
      await expect(button('Sort creations: Name (A to Z)')).toBeVisible()
      await expect(page.getByRole('region', { name: 'Your creations' }).getByRole('heading', { level: 3 }).first()).toHaveText('Amber lamp')
      await expect(favorites).not.toBeChecked()
      if (scheme === 'light') await expect(page.getByTestId('first-creation-confetti')).toHaveCount(0)
      await expectFits(page)
      await page.screenshot({ path: testInfo.outputPath('created.png'), animations: 'disabled' })
      await press('Tab')
      await expect(button('Save Sage lamp to favorites')).toBeFocused()
      await favorites.press('Space')
      await expect(result).toHaveCount(0)
      await press('Space')
      await expect(result).toBeVisible()
      await expect(favorites).toBeFocused()
      await expectFits(page)

      const card = page.getByTestId(`creation-card-${lamp.id}`)
      const add = card.getByRole('button', { name: 'Add to my game' })
      await add.press('Enter')
      const outcome = card.getByRole('alert')
      await expect(outcome).toBeFocused()
      await expect(outcome).toHaveAccessibleName(succeeds ? 'Sage lamp is in your game' : "That didn't go through")
      await expect(outcome).toBeInViewport({ ratio: 1 })
      if (succeeds) await expect(add).toHaveCount(0)
      else await expect(add).toBeEnabled()
      await press('Tab')
      await expect(card.getByRole('button', { name: 'Hide 3D view' })).toBeFocused()
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
}

test('choosing a game folder keeps the lamp open and waits for another Add', async ({}, testInfo) => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    const { app, page } = running
    const local = 'C:/Users/Player/Documents/Electronic Arts/The Sims 4'
    const cloud = `C:/Users/Player/OneDrive - ${'LongName'.repeat(22)}/Documents/Electronic Arts/The Sims 4`
    await stubIpc(app, {
      'settings:get': { welcome: 'seen', folderPath: null },
      'locate:run': {
        folders: [
          { path: local, inOneDrive: false, newestFileAt: new Date('2026-11-01') },
          { path: cloud, inOneDrive: true, newestFileAt: new Date('2026-10-01') }
        ],
        game: null,
        gameRunning: 'not-running'
      },
      'settings:update': { welcome: 'seen', folderPath: cloud },
      'studio3d:projects': [lamp],
      'studio3d:preview-mesh': null,
      'studio3d:install': inOrder([
        { status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } },
        { status: 'done', entry: sampleJournalEntry() }
      ])
    })
    await page.setViewportSize({ width: 483, height: 520 })
    await expect(page.getByRole('heading', { name: 'Which Sims 4 folder do you play in?' })).toBeVisible()
    await openScreen(page, 'Make furniture')
    const card = page.getByTestId(`creation-card-${lamp.id}`)
    await card.getByRole('button', { name: 'See it in 3D' }).click()
    const add = card.getByRole('button', { name: 'Add to my game' })
    await add.press('Enter')
    await expect(card.getByRole('alert')).toBeFocused()
    await page.keyboard.press('Tab')
    const choose = card.getByRole('button', { name: 'Choose your game folder' })
    await expect(choose).toBeFocused()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Choose your game folder' })
    await expect(dialog.getByText(cloud)).toBeVisible()
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.keyboard.press('Escape')
    await expect(choose).toBeFocused()
    await choose.press('Enter')
    const older = dialog.getByRole('button', { name: /Use this folder.*2 of 2/ })
    await older.focus()
    await expect(older).toHaveAccessibleDescription(cloud)
    await expect(older).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('older-folder.png'), animations: 'disabled' })
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(card.getByText('Folder saved')).toBeVisible()
    await expect(card.getByRole('button', { name: 'Hide 3D view' })).toBeVisible()
    await expect(add).toBeEnabled()
    await expect(add).toBeInViewport({ ratio: 1 })
    await expectFits(page)
    await add.press('Enter')
    await expect(card.getByText('Sage lamp is in your game')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('finishing Describe leaves a new draft and its scroll position alone', () => checkDraftPosition(500))

// A 17px Windows scrollbar leaves this much of the 500px window for content.
test('the creation shortcut stays stable with a scrollbar-width reduction', () => checkDraftPosition(483))

async function checkDraftPosition(width: number) {
  const running = await launchApp({ fixture: 'clean' })
  try {
    const { app, page } = running
    const vase: Studio3dProject = { ...lamp, mode: 'describe', archetype: 'tabletop-decor', title: 'Blue vase' }
    await stubIpc(app, {
      'studio3d:projects': inOrder([[], [vase]]),
      'studio3d:create-preview': {
        id: 'preview', projectId: vase.id, text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
      },
      'studio3d:preview-mesh': null
    })
    // Complete the synthetic job only after she has started typing elsewhere.
    const finish = await app.evaluateHandle(({ ipcMain }, project) => {
      let complete!: () => void
      const ready = new Promise<void>((resolve) => { complete = resolve })
      ipcMain.removeHandler('studio3d:create')
      ipcMain.handle('studio3d:create', async () => {
        await ready
        return { status: 'ready', project }
      })
      return complete
    }, vase)
    await page.setViewportSize({ width, height: 520 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('Skip setup for now').click()
    await page.getByRole('button', { name: /Frame a family screenshot/ }).click()
    await page.getByLabel('2. Describe it').fill('Blue vase')
    await button('See what will be sent').click()
    await button('Create it').click()
    await expect(button('Stop')).toBeVisible()
    await button('Start building').click()
    const draft = page.getByTestId('studio3d-builder').getByRole('textbox')
    await draft.fill('Desk')
    const scroll = () => page.locator('html').evaluate((root) => root.scrollTop)
    const before = await scroll()
    const shortcutWidth = await button('Your creations').evaluate((el) => el.clientWidth)
    await finish.evaluate((complete) => complete())
    await expect(page.getByRole('heading', { name: vase.title })).toBeAttached()
    await expect(draft).toBeFocused()
    expect(await scroll()).toBe(before)
    expect(await button('View new creation').evaluate((el) => el.clientWidth)).toBe(shortcutWidth)
    await page.keyboard.type(' lamp')
    await expect(draft).toHaveValue('Desk lamp')
    await expectFits(page)
    await button('View new creation').press('Enter')
    const title = page.getByRole('heading', { name: vase.title })
    await expect(title).toBeFocused()
    await expect(title).toBeInViewport({ ratio: 1 })
    await expect(draft).toHaveValue('Desk lamp')
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
}
