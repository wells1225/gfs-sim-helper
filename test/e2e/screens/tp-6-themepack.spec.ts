import { expect, test } from '@playwright/test'
import { THEMEPACK_READY, type MakerBudgetSummary, type ThemePackPreview, type ThemePackStatus, type ThemePackView } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'tp-6-themepack'

// Theme Packs stay out of the nav until Gate 3 passes in the live game (plan §1), and the built app has no other way
// to open a screen. So the shots run only once THEMEPACK_READY is true; until then the nav check below proves the
// screen stays hidden. The screen itself is covered by src/renderer/themepack/ThemePackScreen.test.tsx.
const GATE_3_NOTE = 'Theme Packs stay hidden until Gate 3 passes in the live game (THEMEPACK_READY is false)'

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

const BUDGET: MakerBudgetSummary = {
  monthKey: '2026-11',
  monthlyCapCents: 10_000,
  monthlySpentCents: 360,
  monthlyRemainingCents: 9_640,
  perModCapCents: 400,
  monthlyCapReached: false,
  damaged: false
}
const STATUS: ThemePackStatus = { ready: true, hasKey: true, budget: BUDGET }

const IDEA = 'Cozy reading nook: a warm table lamp, a reading chair, a Bookworm Cozy trait, and a Relaxed Reading moodlet'

const PREVIEW: ThemePackPreview = {
  id: 'tpp-1',
  packId: 'tp-20261130-120000-abcd',
  text: IDEA,
  eligibility: { kind: 'ok' },
  firstStepMaxCents: 35,
  packCapCents: 400,
  packSpentCents: 0,
  monthlyRemainingCents: 9_640
}

function pack(overrides: Partial<ThemePackView> & Pick<ThemePackView, 'packId' | 'title'>): ThemePackView {
  return {
    status: 'ready',
    objectCount: 0,
    tuningCount: 2,
    hasScript: false,
    installedFolder: null,
    lastEntryId: null,
    updatedAt: '2026-11-30T12:00:00.000Z',
    items: [
      { kind: 'gameplay', tuningType: 'trait' },
      { kind: 'gameplay', tuningType: 'buff' }
    ],
    ...overrides
  }
}

const PACKS: ThemePackView[] = [
  pack({ packId: 'tp-20261130-120000-rdng', title: 'Reading Nook' }),
  pack({
    packId: 'tp-20261129-090000-gdn1',
    title: 'Garden Party',
    status: 'installed',
    installedFolder: 'Sims Helper - Garden Party',
    lastEntryId: 'entry-1',
    updatedAt: '2026-11-29T09:00:00.000Z'
  }),
  pack({
    packId: 'tp-20261128-080000-cbn1',
    title: 'Cozy Cabin',
    status: 'draft',
    objectCount: 2,
    tuningCount: 1,
    updatedAt: '2026-11-28T08:00:00.000Z',
    items: [
      { kind: 'object', template: 'armchair', isLamp: false },
      { kind: 'object', template: 'lamp', isLamp: true },
      { kind: 'gameplay', tuningType: 'trait' }
    ]
  })
]

async function openThemePacks(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Theme Packs', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Theme Packs', exact: true })).toBeVisible()
}

test('Theme Packs are in the nav only once THEMEPACK_READY', async () => {
  const running = await launchApp()
  try {
    await expect(running.page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Theme Packs', exact: true })).toHaveCount(THEMEPACK_READY ? 1 : 0)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!THEMEPACK_READY, GATE_3_NOTE)

  test('shot: themepack-start', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, { 'themepack:status': STATUS, 'themepack:list': [] })
      await openThemePacks(running)
      await expect(running.page.getByLabel('Your pack idea')).toBeVisible()
      await expect(running.page.getByText(/No theme packs yet/)).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'themepack-start')
    } finally {
      await running.close()
    }
  })

  test('shot: themepack-confirm', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, { 'themepack:status': STATUS, 'themepack:list': [], 'themepack:preview': PREVIEW })
      await openThemePacks(running)
      await running.page.getByRole('button', { name: 'Cozy reading nook' }).click()
      await running.page.getByRole('button', { name: 'Check my idea' }).click()
      await expect(running.page.getByRole('button', { name: 'Plan my pack' })).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'themepack-confirm')
    } finally {
      await running.close()
    }
  })

  test('shot: themepack-your-packs', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, { 'themepack:status': STATUS, 'themepack:list': PACKS })
      await openThemePacks(running)
      const heading = running.page.getByRole('heading', { name: 'Your theme packs', exact: true })
      await expect(heading).toBeVisible()
      await expect(running.page.getByRole('button', { name: 'Add to my game' })).toHaveCount(1)
      await expect(running.page.getByText('In your game', { exact: true })).toBeVisible()
      await expect(running.page.getByText('Plan saved', { exact: true })).toBeVisible()
      await heading.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'themepack-your-packs')
    } finally {
      await running.close()
    }
  })
})
