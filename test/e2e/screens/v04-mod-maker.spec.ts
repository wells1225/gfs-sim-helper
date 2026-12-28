import { expect, test } from '@playwright/test'
import type {
  MakerBuildPreview,
  MakerFixPreview,
  MakerProject,
  MakerStatus
} from '../../../src/shared/model.ts'
import { sampleFinding, sampleScan } from '../../../src/shared/testing/sample.ts'
import { currentEntry, launchApp, type LaunchedApp, openScreen, shoot, stubIpc } from '../support/app.ts'

const PR_SLUG = 'v04-mod-maker'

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

const READY_STATUS: MakerStatus = {
  keyStatus: 'set',
  budget: {
    monthKey: '2026-11',
    monthlyCapCents: 10_000,
    monthlySpentCents: 1_240,
    monthlyRemainingCents: 8_760,
    perModCapCents: 400,
    monthlyCapReached: false,
    damaged: false
  },
  canBuild: true
}

const BUILT_PROJECT: MakerProject = {
  id: 'm-20261128-140000-hw01',
  createdAt: '2026-11-28T14:00:00.000Z',
  updatedAt: '2026-11-28T14:05:00.000Z',
  title: 'Fast Homework',
  prompt: 'Make teen and child Sims finish their school homework twice as fast without losing fun.',
  summary: 'Cuts school homework time in half for teens and children while keeping fun steady.',
  kind: 'script',
  version: 1,
  status: 'ready',
  hasScript: true,
  spentCents: 34,
  perModCapReached: false,
  installedFolder: null,
  installedGroupId: null,
  lastEntryId: null,
  files: [
    {
      name: 'sims_helper_fast_homework.ts4script',
      kind: 'ts4script',
      bytes: 4_820,
      sha256: 'a'.repeat(64)
    }
  ],
  lastError: null
}

const INSTALLED_PROJECT: MakerProject = {
  id: 'm-20261127-190000-tea2',
  createdAt: '2026-11-27T19:00:00.000Z',
  updatedAt: '2026-11-27T19:12:00.000Z',
  title: 'Cozy Tea Moodlet',
  prompt: 'Give Sims a cozy +2 Happy moodlet for 4 hours whenever they drink tea.',
  summary: 'Adds a warm +2 Happy moodlet for 4 hours whenever a Sim finishes a cup of tea.',
  kind: 'tuning',
  version: 2,
  status: 'installed',
  hasScript: false,
  spentCents: 68,
  perModCapReached: false,
  installedFolder: 'Sims Helper - Cozy Tea Moodlet',
  installedGroupId: 'maker:m-20261127-190000-tea2',
  lastEntryId: '20261127-191200-a1b2',
  files: [
    {
      name: 'sims_helper_cozy_tea_moodlet.package',
      kind: 'package',
      bytes: 18_400,
      sha256: 'b'.repeat(64)
    }
  ],
  lastError: null
}

const NEEDS_FIX_PROJECT: MakerProject = {
  id: 'm-20261126-110000-bk03',
  createdAt: '2026-11-26T11:00:00.000Z',
  updatedAt: '2026-11-26T11:20:00.000Z',
  title: 'Bookworm Reading Boost',
  prompt: 'Give Bookworm Sims extra fun and faster skill gain when reading.',
  summary: 'Boosts fun and skill speed when Sims with the Bookworm trait read books.',
  kind: 'script',
  version: 1,
  status: 'needs-fix',
  hasScript: true,
  spentCents: 42,
  perModCapReached: false,
  installedFolder: 'Sims Helper - Bookworm Reading Boost',
  installedGroupId: 'maker:m-20261126-110000-bk03',
  lastEntryId: '20261126-112000-c3d4',
  files: [
    {
      name: 'sims_helper_bookworm_boost.ts4script',
      kind: 'ts4script',
      bytes: 5_120,
      sha256: 'c'.repeat(64)
    }
  ],
  lastError: null
}

const FAILED_PROJECT: MakerProject = {
  id: 'm-20261125-160000-fl04',
  createdAt: '2026-11-25T16:00:00.000Z',
  updatedAt: '2026-11-25T16:02:00.000Z',
  title: 'Faster gardening across every lot',
  prompt: 'Make every garden plant evolve automatically every morning.',
  summary: '',
  kind: 'script',
  version: 0,
  status: 'failed',
  hasScript: false,
  spentCents: 18,
  perModCapReached: false,
  installedFolder: null,
  installedGroupId: null,
  lastEntryId: null,
  files: [],
  lastError: 'Build stopped.'
}

const OK_PREVIEW: MakerBuildPreview = {
  id: 'preview-ok-1',
  projectId: BUILT_PROJECT.id,
  text: [
    'Game version: 1.129.39.1030',
    'Packs she has: Seasons, High School Years, Cottage Living',
    '',
    'Mod idea:',
    'Make teen and child Sims finish their school homework twice as fast without losing fun.'
  ].join('\n'),
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 27
}

const CAS_3D_PREVIEW: MakerBuildPreview = {
  id: 'preview-cas-1',
  projectId: 'm-20261128-141000-cas1',
  text: [
    'Game version: 1.129.39.1030',
    'Packs she has: Seasons, Cottage Living',
    '',
    'Mod idea:',
    'Create a soft pastel cable-knit cardigan sweater with 10 swatches for Everyday outfits.'
  ].join('\n'),
  eligibility: {
    kind: 'ask-tyler',
    why: 'needs-3d-or-cas',
    message:
      'This idea needs visual 3D tools for things like clothes, hair, furniture, meshes, textures, or animations, which the in-app mod maker cannot build. You can send this idea to Tyler instead.'
  },
  estimatedMaxCents: 25
}

const FIX_PREVIEW: MakerFixPreview = {
  id: 'fix-preview-1',
  projectId: NEEDS_FIX_PROJECT.id,
  logFile: 'lastException_63887259912.txt',
  text: [
    'Game version: 1.129.39.1030',
    'Mod: Bookworm Reading Boost (v1)',
    'Error log: lastException_63887259912.txt',
    '',
    'AttributeError: NoneType object has no attribute trait_tracker',
    '  at sims_helper_bookworm_boost/reading.py:31'
  ].join('\n'),
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 31
}

async function openModMaker(running: LaunchedApp): Promise<void> {
  await running.page.addInitScript({ content: NO_TRANSITIONS })
  await openScreen(running.page, 'Make a mod')
  await expect(await currentEntry(running.page, 'Make a mod')).toHaveAttribute(
    'aria-current',
    'page'
  )
}

test('shot: compose-ready', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'maker:status': READY_STATUS,
      'maker:list': []
    })
    await openModMaker(running)
    await expect(running.page.getByText('$87.60 of $100.00 left this month')).toBeVisible()
    await expect(running.page.getByLabel('Describe the mod you want')).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'compose-ready')

    const guideTrigger = running.page.getByRole('button', { name: 'What kinds of mods can I make here?' })
    await guideTrigger.click()
    await expect(running.page.getByText('Great to make here')).toBeVisible()
    await expect(running.page.getByText('Better to Ask Tyler instead')).toBeVisible()
    await guideTrigger.scrollIntoViewIfNeeded()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'compose-guide-open')
  } finally {
    await running.close()
  }
})

test('shot: preview-before-send', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'maker:status': READY_STATUS,
      'maker:list': [],
      'maker:preview': OK_PREVIEW
    })
    await openModMaker(running)
    await running.page.getByRole('button', { name: 'Faster homework' }).click()
    await running.page.getByRole('button', { name: 'Preview what gets sent' }).click()
    await expect(running.page.getByText('Here is exactly what will be sent')).toBeVisible()
    await expect(running.page.getByText('Up to $0.27')).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Build my mod' })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'preview-before-send')
  } finally {
    await running.close()
  }
})

test('shot: ask-tyler-3d', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'maker:status': READY_STATUS,
      'maker:list': [],
      'maker:preview': CAS_3D_PREVIEW
    })
    await openModMaker(running)
    await running.page
      .getByLabel('Describe the mod you want')
      .fill('Create a soft pastel cable-knit cardigan sweater with 10 swatches for Everyday outfits.')
    await running.page.getByRole('button', { name: 'Preview what gets sent' }).click()
    await expect(running.page.getByText('Ask Tyler for this one')).toBeVisible()
    const askBtn = running.page.getByRole('button', { name: 'Ask Tyler instead' })
    await expect(askBtn).toBeVisible()
    await askBtn.scrollIntoViewIfNeeded()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'ask-tyler-3d')
  } finally {
    await running.close()
  }
})

test('shot: mod-list-installed', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'maker:status': READY_STATUS,
      'maker:list': [BUILT_PROJECT, INSTALLED_PROJECT, NEEDS_FIX_PROJECT, FAILED_PROJECT]
    })
    await openModMaker(running)
    const heading = running.page.getByRole('heading', { name: 'Your made mods', exact: true })
    await expect(heading).toBeVisible()
    await heading.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await expect(running.page.getByText('Fast Homework', { exact: true })).toBeVisible()
    await expect(running.page.getByText('Cozy Tea Moodlet', { exact: true })).toBeVisible()
    await expect(running.page.getByText('Bookworm Reading Boost', { exact: true })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'mod-list-installed')
  } finally {
    await running.close()
  }
})

test('shot: fix-this-mod-preview', async () => {
  const running = await launchApp()
  try {
    await stubIpc(running.app, {
      'maker:status': READY_STATUS,
      'maker:list': [NEEDS_FIX_PROJECT, INSTALLED_PROJECT],
      'maker:fix-preview': FIX_PREVIEW
    })
    await openModMaker(running)
    await running.page.getByRole('button', { name: 'Fix this mod' }).first().click()
    const fixHeading = running.page.getByRole('heading', { name: 'Fix Bookworm Reading Boost' })
    await expect(fixHeading).toBeVisible()
    await fixHeading.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await expect(running.page.getByText('Error log file', { exact: true })).toBeVisible()
    const exactToggle = running.page.getByRole('button', { name: 'View exact message being sent' })
    await expect(exactToggle).toBeVisible()
    await expect(running.page.getByTestId('maker-fix-preview')).toHaveCount(0)
    await expect(running.page.getByRole('button', { name: 'Send to fix' })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'fix-this-mod-preview')

    await exactToggle.click()
    await expect(running.page.getByTestId('maker-fix-preview')).toBeVisible()
  } finally {
    await running.close()
  }
})

test('shot: checkup-fix-this-mod', async () => {
  const running = await launchApp()
  try {
    const installedFastHomework: MakerProject = {
      ...BUILT_PROJECT,
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: `maker:${BUILT_PROJECT.id}`,
      lastEntryId: '20261128-141000-e1f2'
    }
    const scan = sampleScan({
      findings: [
        sampleFinding({
          id: 'log-names-mod:dir:sims helper - fast homework',
          rule: 'log-names-mod',
          severity: 'warn',
          certainty: 'worth-testing', // what rules.ts gives log-names-mod since #61
          title: 'Your last exception mentions Sims Helper - Fast Homework',
          detail:
            'Your newest error log points to a script inside Sims Helper - Fast Homework. You can ask Mod Maker to fix it, or set it aside for now.',
          evidence: [
            'lastException_63887259912.txt: mod frame sims_helper_fast_homework/main.py matches Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'
          ],
          files: ['Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'],
          groupIds: ['dir:sims helper - fast homework'],
          fixes: [{ fix: 'disable-group', groupId: 'dir:sims helper - fast homework' }]
        })
      ]
    })

    await running.page.addInitScript({ content: NO_TRANSITIONS })
    await stubIpc(running.app, {
      'settings:get': { welcome: 'seen', folderPath: scan.folder.path },
      'scan:run': { status: 'done', scan },
      'maker:list': [installedFastHomework]
    })

    await running.page.getByRole('button', { name: /closes by itself/i }).click()
    await expect(running.page.getByRole('heading', { name: 'Worth fixing', exact: true })).toBeVisible()
    await expect(running.page.getByRole('button', { name: 'Fix this mod', exact: true })).toBeVisible()

    expect(running.consoleErrors).toEqual([])
    await shoot(running.page, PR_SLUG, 'checkup-fix-this-mod')
  } finally {
    await running.close()
  }
})

test('opens the free furniture builder by keyboard with no account in a compact window', async () => {
  const running = await launchApp({ fixture: 'clean' })
  try {
    const { page } = running
    await page.setViewportSize({ width: 500, height: 520 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openScreen(page, 'Make a mod')
    await expect(page.getByRole('button', { name: 'Open Key Setup' })).toBeVisible()
    const open = page.getByRole('button', { name: 'Open Make furniture' })
    await expect(open).toBeInViewport({ ratio: 1 })
    await page.getByRole('button', { name: 'Optional PC setup' }).click()
    await expect(page.getByTestId('setup-wizard')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start guided setup' })).toBeEnabled()
    await openScreen(page, 'Make a mod')
    const idea = 'A tall blue vase with a gold rim'
    const prompt = page.getByLabel('Describe the mod you want')
    await prompt.fill(idea)
    await page.getByRole('button', { name: 'Preview what gets sent' }).click()
    await expect(page.getByText(/Nothing has been sent or charged/)).toBeVisible()
    await page.getByRole('button', { name: 'Edit idea' }).click()
    await expect(prompt).toHaveValue(idea)
    await open.focus()
    await page.keyboard.press('Enter')
    await expect(await currentEntry(page, 'Make furniture')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByLabel('2. Describe it')).toHaveValue(idea)
    await expect(page.getByTestId('studio3d-addon-setup')).toHaveCount(1)
    const builder = page.getByTestId('studio3d-builder')
    await builder.getByRole('button', { name: 'Start building' }).click()
    await expect(builder.getByText('1. What should it be?')).toBeVisible()
    expect(running.consoleErrors).toEqual([])
  } finally {
    await running.close()
  }
})
