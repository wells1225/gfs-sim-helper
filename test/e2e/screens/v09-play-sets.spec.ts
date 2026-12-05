import { expect, test } from '@playwright/test'
import { PLAY_SETS_READY, type PlaySetPlan, type PlaySetsState } from '../../../src/shared/corebundle.ts'
import { launchApp, shoot, stubIpc, type LaunchedApp } from '../support/app.ts'

const PR_SLUG = 'v09-play-sets'
const READY_NOTE = 'Play sets screen stays hidden until Tyler completes the live-PC §9 checklist (PLAY_SETS_READY is false)'

const NO_TRANSITIONS = `(() => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { transition: none !important; }';
  const attach = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
})();`

const SAMPLE_STATE: PlaySetsState = {
  ready: true,
  folderPath: 'C:/Users/Player/Documents/Electronic Arts/The Sims 4',
  sets: [
    {
      id: 'set-cozy',
      name: 'Cozy Build',
      createdAt: new Date('2026-12-01T12:00:00.000Z'),
      updatedAt: new Date('2026-12-04T12:00:00.000Z'),
      on: [{ groupId: 'dir:cozyfurniture', label: 'CozyFurniture' }],
      off: [{ groupId: 'dir:storygameplay', label: 'StoryGameplay' }]
    }
  ],
  activeSetId: 'set-cozy',
  matchesActive: true,
  modsOff: null,
  interrupted: null,
  heldByPlaySets: 1
}

const SAMPLE_PLAN: PlaySetPlan = {
  setId: 'set-cozy',
  toSetAside: [{ groupId: 'dir:storygameplay', label: 'StoryGameplay' }],
  toPutBack: [{ groupId: 'dir:cozyfurniture', label: 'CozyFurniture' }],
  leftAlone: [{ groupId: 'dir:brokenhair', label: 'BrokenHair' }],
  missing: [],
  newSince: [{ groupId: 'dir:hairpack', label: 'HairPack' }],
  reinstalled: []
}

async function openPlaySets(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await running.page.getByRole('button', { name: 'Play sets', exact: true }).click()
  await expect(running.page.getByRole('heading', { name: 'Play sets', exact: true })).toBeVisible()
}

test('Play sets screen is in the nav only once PLAY_SETS_READY', async () => {
  const running = await launchApp()
  try {
    await expect(running.page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Play sets', exact: true })).toHaveCount(
      PLAY_SETS_READY ? 1 : 0
    )
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!PLAY_SETS_READY, READY_NOTE)

  test('shot: play-sets-main', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'playsets:state': SAMPLE_STATE,
        'playsets:preview': { ok: true, value: SAMPLE_PLAN }
      })
      await openPlaySets(running)
      await expect(running.page.getByText('Cozy Build')).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'play-sets-main')
    } finally {
      await running.close()
    }
  })

  test('shot: play-sets-mods-off', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'playsets:state': {
          ...SAMPLE_STATE,
          modsOff: { at: new Date('2026-12-05T10:00:00.000Z'), entryId: 'entry-mods-off' }
        }
      })
      await openPlaySets(running)
      await expect(running.page.getByRole('heading', { name: 'Mods are switched off.' })).toBeVisible()
      expect(running.consoleErrors).toEqual([])
      await shoot(running.page, PR_SLUG, 'play-sets-mods-off')
    } finally {
      await running.close()
    }
  })
})
