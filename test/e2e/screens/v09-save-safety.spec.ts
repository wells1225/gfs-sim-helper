import { expect, test } from '@playwright/test'
import { SAVE_SAFETY_READY, type SaveSafetySettings } from '../../../src/shared/corebundle.ts'
import type { GameVersionWatch, SaveCopy, StartupRecovery } from '../../../src/shared/model.ts'
import { launchApp, shoot, stubIpc } from '../support/app.ts'

const PR_SLUG = 'v09-save-safety'
const READY_NOTE =
  'Save-safety UI stays hidden until Tyler completes the live-PC §9 checklist (SAVE_SAFETY_READY is false)'

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }
const NO_GAME_UPDATE: GameVersionWatch = { current: null, lastSeen: null, changed: false, seenAt: null }
const WELCOME = { welcome: 'not-seen', folderPath: null } as const
const HASH = 'a'.repeat(64)

const BEFORE_PLAY_COPY: SaveCopy = {
  id: '20261205-120000-0001',
  at: '2026-12-05T12:00:00.000Z',
  reason: 'before-play',
  gameVersion: '1.130.60.1030',
  saves: [{ name: 'Slot_00000002.save', bytes: 4_200_000, sha256: HASH, savedAt: '2026-12-05T11:30:00.000Z' }],
  trayFiles: 12,
  bytes: 8_400_000,
  status: 'checked'
}

const SETTINGS: SaveSafetySettings = {
  beforePlayCopy: 'on',
  last: {
    at: new Date('2026-12-05T12:00:00.000Z'),
    outcome: { kind: 'made', copyId: BEFORE_PLAY_COPY.id }
  }
}

test('SaveSafetyControls stays hidden on Save copies while SAVE_SAFETY_READY is false', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'settings:get': WELCOME,
      'journal:recovery': NOTHING_RECOVERED,
      'patchguard:watch': NO_GAME_UPDATE,
      'savecopies:list': [BEFORE_PLAY_COPY],
      'savesafety:settings': SETTINGS
    })
    await running.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Save copies' }).click()
    await expect(running.page.getByTestId('save-safety-controls')).toHaveCount(SAVE_SAFETY_READY ? 1 : 0)
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})

test.describe('shots', () => {
  test.skip(!SAVE_SAFETY_READY, READY_NOTE)

  test('shot: save-safety-controls', async () => {
    const running = await launchApp()
    try {
      await stubIpc(running.app, {
        'settings:get': WELCOME,
        'journal:recovery': NOTHING_RECOVERED,
        'patchguard:watch': NO_GAME_UPDATE,
        'savecopies:list': [BEFORE_PLAY_COPY],
        'savesafety:settings': SETTINGS
      })
      await running.page
        .getByRole('navigation', { name: 'Primary' })
        .getByRole('button', { name: 'Save copies' })
        .click()
      await expect(running.page.getByTestId('save-safety-controls')).toBeVisible()
      await shoot(running.page, PR_SLUG, 'save-safety-controls')
      expect(running.consoleErrors).toEqual([])
    } finally {
      await running.close()
    }
  })
})
