import { expect, test } from '@playwright/test'
import { launchApp } from './support/app.ts'

test('first-run choices fit a compact and a default window without scrolling', async () => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    const { page } = running
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('wizard-step-welcome')).toBeVisible()
    for (const size of [{ width: 500, height: 520 }, { width: 960, height: 700 }]) {
      await page.setViewportSize(size)
      const layout = await page.evaluate(async () => {
        const browser = globalThis as unknown as {
          scrollY: number
          document: { fonts: { ready: Promise<unknown> }; documentElement: { scrollWidth: number } }
        }
        await browser.document.fonts.ready
        return { top: browser.scrollY, width: browser.document.documentElement.scrollWidth }
      })
      expect(layout.top).toBe(0)
      expect(layout.width).toBeLessThanOrEqual(size.width)
      for (const name of ['Start guided setup', "Let's take a look"]) {
        await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      }
    }
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('a family screenshot opens the first picture step from a scrolled narrow Home', async () => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    const { page } = running
    await page.setViewportSize({ width: 500, height: 520 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByRole('button', { name: 'Skip setup for now' }).click()
    const idea = page.getByRole('button', { name: /Frame a family screenshot/ })
    await idea.scrollIntoViewIfNeeded()
    await idea.click()
    await expect(page.getByRole('heading', { name: 'Make furniture' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Choose a picture' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('radio', { name: 'Wall painting' })).toBeChecked()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('first window greets Lila and About shows the dedication and disclaimer', async () => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    await expect(running.page).toHaveTitle('Sims Helper')
    await expect(
      running.page.getByText('Hi Lila! Tyler made this to help you check your mods and understand crashes.')
    ).toBeVisible()

    await running.page.getByRole('button', { name: 'About' }).click()
    await expect(running.page.getByText('Built by Tyler, for Lila.')).toBeVisible()
    await expect(
      running.page.getByText(
        'Independent helper tool for The Sims 4. Not affiliated with or endorsed by Electronic Arts or Maxis.'
      )
    ).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test('first-run setup wizard runs user-triggered detection, guides to first object, and reopens from About', async () => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    await expect(running.page.getByRole('heading', { name: 'Welcome to Sims Helper' })).toBeVisible()

    await running.page.getByRole('button', { name: 'Start guided setup' }).click()
    await expect(running.page.getByTestId('wizard-step-pc')).toBeVisible()
    await expect(running.page.getByTestId('wizard-pc-idle-preview')).toBeVisible()

    await running.page.getByRole('button', { name: /check my sims folder & pc/i }).click()
    const results = running.page.getByTestId('wizard-pc-results')
    await expect(results).toBeVisible({ timeout: 15_000 })
    await expect(results.getByText('Folder found')).toBeVisible()
    await expect(results.getByText('0 MB · Ready now')).toBeVisible()

    await running.page.getByRole('button', { name: 'Next: AI helpers' }).click()
    await expect(running.page.getByTestId('wizard-step-ai')).toBeVisible()
    await running.page.getByRole('button', { name: /continue without signing in/i }).click()

    await expect(running.page.getByTestId('wizard-step-first-object')).toBeVisible()
    await expect(running.page.getByText('No-download route')).toBeVisible()
    await running.page.getByRole('button', { name: 'Open Make furniture' }).click()
    await expect(running.page.getByRole('heading', { name: 'Make furniture' })).toBeVisible()

    await running.page.getByRole('button', { name: 'About', exact: true }).click()
    await running.page.getByRole('button', { name: 'Open setup guide' }).click()
    await expect(running.page.getByTestId('setup-wizard')).toBeVisible()
    await expect(running.page.getByTestId('wizard-step-welcome')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})
