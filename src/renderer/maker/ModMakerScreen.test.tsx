import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Finding, FixOutcome, MakerBuildFailure, MakerBuildResult, MakerFixPreview, MakerProject } from '../../shared/model.ts'
import { sampleFinding, sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider, useNav, type Route } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import {
  fakeApi,
  sampleMakerBudget,
  sampleMakerBuildPreview,
  sampleMakerFixPreview,
  sampleMakerProject,
  sampleMakerStatus,
  type FakeApiAnswers
} from '../testing/fake-api.ts'
import { buildMakerFixUserPrompt, buildMakerUserPrompt } from '../../main/maker/prompt.ts'
import { BuildModCard } from './BuildModCard.tsx'
import { FixModPanel } from './FixModPanel.tsx'
import { ModMakerScreen, type ModMakerScreenProps } from './ModMakerScreen.tsx'
import { MAX_REQUEST_CHARS } from '../requests/words.ts'
import { countChars, matchFindingToMakerProject, repairRequestText } from './words.ts'

afterEach(() => {
  cleanup()
})

const FORBIDDEN_JARGON = /\b(?:DBPF|FNV|IPC|JSON|SHA-256|traceback)\b/i

function RouteSpy() {
  const { route } = useNav()
  const { scan } = useSession()
  return (
    <>
      <output data-testid="route">{JSON.stringify(route)}</output>
      <output data-testid="scan-id">{scan?.id ?? 'none'}</output>
    </>
  )
}

function renderMaker(
  answers: FakeApiAnswers = {},
  props: ModMakerScreenProps = {},
  initial: Route = { screen: 'mod-maker' },
  initialScan: ReturnType<typeof sampleScan> | null = null
) {
  const api = fakeApi({
    'maker:status': sampleMakerStatus(),
    'maker:list': [],
    ...answers
  })
  const utils = render(
    <ApiProvider value={api}>
      <SessionProvider initialScan={initialScan}>
        <NavProvider initial={initial}>
          <ModMakerScreen {...props} />
          <RouteSpy />
          <Toaster />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
  return { api, ...utils }
}

describe('ModMakerScreen', () => {
  it('shows the monthly budget bar and per-mod cap in plain language with no jargon or em/en dashes', async () => {
    renderMaker({
      'maker:status': sampleMakerStatus({
        budget: sampleMakerBudget({ monthlySpentCents: 1_250, monthlyRemainingCents: 8_750 })
      })
    })

    expect(await screen.findByText('$87.50 of $100.00 left this month')).toBeInTheDocument()
    expect(screen.getByText('Up to $4.00 per mod')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Monthly budget used' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('offers a collapsed slide-down guide showing what mods can and cannot be made here', async () => {
    const user = userEvent.setup()
    renderMaker()

    const trigger = await screen.findByRole('button', { name: 'What kinds of mods can I make here?' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Great to make here')).toBeNull()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Great to make here')).toBeVisible()
    expect(screen.getByText('Better to Ask Tyler instead')).toBeVisible()
    expect(screen.getByText(/Speed and balance tweaks/i)).toBeVisible()
    expect(screen.getByText(/Clothes, hair, and makeup/i)).toBeVisible()
    expect(screen.getByText(/chairs, tables, lamps and decor, try Build your own in Make furniture/i)).toBeVisible()
    const examples = screen.getAllByRole('listitem').map((item) => item.textContent).join(' ')
    expect(examples).toMatch(/wallpaper.*flooring.*recolors of existing custom content/i)
    expect(examples).not.toMatch(/furniture|new build\/buy items/i)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('handles not-set, encryption-unavailable, monthlyCapReached, and damaged budget header states', async () => {
    const user = userEvent.setup()

    const first = renderMaker({ 'maker:status': sampleMakerStatus({ keyStatus: 'not-set' }) })
    expect(await screen.findByText('No Claude API key on this PC')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open Key Setup' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"key-setup"')
    first.unmount()

    const second = renderMaker({ 'maker:status': sampleMakerStatus({ keyStatus: 'encryption-unavailable' }) })
    expect(await screen.findByText('This PC cannot keep the Mod Maker key safe right now')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ask Tyler instead' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ask-tyler"')
    second.unmount()

    const third = renderMaker({
      'maker:status': sampleMakerStatus({
        budget: sampleMakerBudget({ monthlySpentCents: 10_000, monthlyRemainingCents: 0, monthlyCapReached: true })
      })
    })
    expect(await screen.findByText("This month's mod budget is used up")).toBeInTheDocument()
    third.unmount()

    renderMaker({
      'maker:status': sampleMakerStatus({
        budget: sampleMakerBudget({ damaged: true, monthlyRemainingCents: 0 })
      })
    })
    expect(await screen.findByText('Budget check paused for safety')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview what gets sent' })).toBeDisabled()
  })

  it('opens Make furniture with her exact idea without a key, a preview or a paid call', async () => {
    const user = userEvent.setup()
    const { api } = renderMaker({ 'maker:status': sampleMakerStatus({ keyStatus: 'not-set' }) })
    const box = await screen.findByLabelText('Describe the mod you want')
    expect(document.body).toHaveTextContent(/separate Claude API key.*can cost money/i)
    const idea = '  A blue lamp 🌿  '
    await user.type(box, idea)
    expect(screen.queryByRole('button', { name: 'Optional PC setup' })).toBeNull()
    expect(document.body).toHaveTextContent(/Describe it.*nothing is sent or charged/i)
    const open = screen.getByRole('button', { name: 'Open Make furniture' })
    expect(open).toHaveAccessibleDescription(/Build your own.*free.*Describe it.*Claude.*can cost money/i)
    expect(open).toHaveAccessibleDescription(/nothing is sent or charged when you open it/i)
    await user.click(open)
    expect(JSON.parse(screen.getByTestId('route').textContent!)).toEqual({ screen: 'studio3d', initialPrompt: idea })
    expect(api.calls.map((call) => call.channel)).toEqual([
      'maker:status',
      'maker:list',
      'studio3d:pc-status',
      'studio3d:addon-status'
    ])
  })

  it('offers optional PC setup separately without starting a check or download', async () => {
    const user = userEvent.setup()
    const { api } = renderMaker({ 'maker:status': sampleMakerStatus({ keyStatus: 'not-set' }) })
    await user.click(await screen.findByRole('button', { name: 'Optional PC setup' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"setup-wizard"')
    expect(api.calls.map((call) => call.channel)).toEqual([
      'maker:status',
      'maker:list',
      'studio3d:pc-status',
      'studio3d:addon-status'
    ])
  })

  it('keeps both destinations disabled if the desktop bridge is unavailable', () => {
    render(
      <SessionProvider>
        <NavProvider initial={{ screen: 'mod-maker' }}>
          <ModMakerScreen />
        </NavProvider>
      </SessionProvider>
    )
    expect(screen.getByRole('button', { name: 'Open Make furniture' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Optional PC setup' })).toBeDisabled()
  })

  it('keeps a long draft intact until the whole idea fits in Describe it', async () => {
    const user = userEvent.setup()
    renderMaker()
    const box = await screen.findByLabelText('Describe the mod you want')
    const idea = 'a'.repeat(1499) + '🌿'
    fireEvent.change(box, { target: { value: idea } })
    const open = screen.getByRole('button', { name: 'Open Make furniture' })
    expect(open).toBeDisabled()
    expect(open).toHaveAccessibleDescription(/1,500/)
    await user.click(open)
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"mod-maker"')
    expect(box).toHaveValue(idea)
    fireEvent.change(box, { target: { value: idea.slice(1) } })
    expect(open).toBeEnabled()
  })

  it('disables the shortcut during preview and hands off a furniture suggestion once with her words', async () => {
    const user = userEvent.setup()
    let finish!: (result: ReturnType<typeof sampleMakerBuildPreview>) => void
    const { api } = renderMaker({ 'maker:preview': () => new Promise((resolve) => { finish = resolve }) })
    const idea = 'A blue vase'
    await user.type(await screen.findByLabelText('Describe the mod you want'), idea)
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(screen.getByRole('button', { name: 'Open Make furniture' })).toBeDisabled()
    await act(async () => finish(sampleMakerBuildPreview({
      eligibility: { kind: 'ask-tyler', why: 'use-3d-creator', message: 'Try the 3D Creator.' }
    })))
    expect(screen.queryByRole('button', { name: 'Build my mod' })).toBeNull()
    expect(screen.queryByText('Here is exactly what will be sent')).toBeNull()
    expect(screen.getByText(/nothing has been sent or charged/i)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Edit idea' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Open Make furniture' }))
    expect(JSON.parse(screen.getByTestId('route').textContent!)).toEqual({ screen: 'studio3d', initialPrompt: idea })
    expect(api.calls.some((call) => call.channel === 'maker:build')).toBe(false)
  })

  it('walks through Describe -> Preview -> Build -> Install -> Undo cleanly', async () => {
    const user = userEvent.setup()
    const builtProject = sampleMakerProject({
      id: 'm-20261128-140000-hw01',
      title: 'Fast Homework',
      summary: 'Makes teen and child Sims finish homework twice as fast.',
      hasScript: true,
      status: 'ready',
      version: 1
    })
    const installedProject: MakerProject = {
      ...builtProject,
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-140000-hw01',
      lastEntryId: 'entry-install-1'
    }

    let phase: 'empty' | 'built' | 'installed' | 'undone' = 'empty'

    const { api } = renderMaker({
      'maker:list': () => {
        if (phase === 'empty') return []
        if (phase === 'built' || phase === 'undone') return [builtProject]
        return [installedProject]
      },
      'maker:preview': () => sampleMakerBuildPreview({ id: 'prev-1', projectId: builtProject.id, estimatedMaxCents: 27 }),
      'maker:build': () => {
        phase = 'built'
        return {
          status: 'ready',
          project: builtProject,
          budget: sampleMakerBudget({ monthlySpentCents: 387, monthlyRemainingCents: 9_613 })
        }
      },
      'maker:install': () => {
        phase = 'installed'
        return {
          status: 'done',
          entry: sampleJournalEntry({
            id: 'entry-install-1',
            action: 'install-mod',
            summary: 'Installed Fast Homework',
            groupId: `maker:${builtProject.id}`,
            groupLabel: 'Fast Homework',
            hasScript: true,
            undo: 'can-undo'
          })
        }
      },
      'journal:undo': () => {
        phase = 'undone'
        return {
          status: 'done',
          entry: sampleJournalEntry({
            id: 'entry-install-1',
            action: 'install-mod',
            summary: 'Installed Fast Homework',
            status: 'undone'
          })
        }
      }
    })

    const box = await screen.findByLabelText('Describe the mod you want')
    await user.click(screen.getByRole('button', { name: 'Faster homework' }))
    expect(box).toHaveValue('Make teen and child Sims finish their school homework twice as fast without losing fun.')

    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    expect(screen.getByText('Up to $0.27')).toBeInTheDocument()
    expect(screen.getByText('1.129.39.1030')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'View exact message being sent' }))
    expect(screen.getByTestId('maker-build-preview')).toHaveTextContent('Game version: 1.129.39.1030')

    await user.click(screen.getByRole('button', { name: 'Build my mod' }))
    expect(await screen.findByText('Your mod is ready: Fast Homework')).toBeInTheDocument()
    expect(screen.getAllByText(/Script Mods are turned on/i).length).toBeGreaterThan(0)
    expect(screen.getByText('$96.13 of $100.00 left this month')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'Install into Sims 4' })[0]!)
    expect(await screen.findByRole('heading', { name: 'Installed Fast Homework' })).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'maker:install')).toBe(true)

    await user.click(screen.getAllByRole('button', { name: 'Undo' })[0]!)
    expect(await screen.findByText('Undone: removed Fast Homework')).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'journal:undo' && (c.req as { entryId: string }).entryId === 'entry-install-1')).toBe(true)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
  })

  it('shows Ask Tyler instead for 3D/CAS ideas and Key Setup link for no-key preview eligibility', async () => {
    const user = userEvent.setup()

    const first = renderMaker({
      'maker:preview': sampleMakerBuildPreview({
        eligibility: {
          kind: 'ask-tyler',
          why: 'needs-3d-or-cas',
          message: 'This idea needs visual 3D tools for clothes and hair. You can send this idea to Tyler instead.'
        }
      })
    })

    const box = await screen.findByLabelText('Describe the mod you want')
    await user.type(box, 'Add a pastel knitted cardigan sweater for CAS')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))

    expect(await screen.findByText(/needs visual 3D tools/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Build my mod' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Ask Tyler instead' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ask-tyler"')
    first.unmount()

    renderMaker({
      'maker:status': sampleMakerStatus({ keyStatus: 'not-set' }),
      'maker:preview': sampleMakerBuildPreview({
        eligibility: {
          kind: 'ask-tyler',
          why: 'no-key',
          message: 'Tyler has not set up mod making on this PC yet. You can send this idea to Tyler instead.'
        }
      })
    })
    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster homework')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText(/not set up mod making on this PC yet/i)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Open Key Setup' }).length).toBeGreaterThanOrEqual(1)
  })

  it('preserves projectId on retry after a failed build and handles all failure branches cleanly', async () => {
    const user = userEvent.setup()
    const draftId = 'm-20261128-150000-rt01'

    const { api } = renderMaker({
      'maker:preview': (req) =>
        sampleMakerBuildPreview({
          id: req.projectId ? 'prev-retry' : 'prev-initial',
          projectId: req.projectId ?? draftId
        }),
      'maker:build': {
        status: 'failed',
        projectId: draftId,
        why: 'cut-off',
        detail: 'The mod was too big to finish in one go.',
        budget: sampleMakerBudget({ monthlySpentCents: 410, monthlyRemainingCents: 9_590 })
      }
    })

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Huge multi-feature overhaul')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))

    expect(await screen.findByText('That idea was too big for one step')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => {
      const previews = api.calls.filter((c) => c.channel === 'maker:preview')
      expect(previews).toHaveLength(2)
      expect(previews[0]!.req).toEqual({ prompt: 'Huge multi-feature overhaul' })
      expect(previews[1]!.req).toEqual({ prompt: 'Huge multi-feature overhaul', projectId: draftId })
    })
  })

  it.each<MakerBuildFailure>([
    'safety-blocked',
    'invalid-output',
    'cut-off',
    'key-rejected',
    'declined',
    'offline',
    'limit-reached',
    'budget-damaged',
    'error'
  ])('renders plain-language failure copy with no jargon for failure reason "%s"', async (why) => {
    const user = userEvent.setup()
    renderMaker({
      'maker:build': {
        status: 'failed',
        projectId: 'm-20261128-150000-fail',
        why,
        detail: 'raw JSON DBPF FNV SHA-256 traceback detail should stay hidden',
        budget: sampleMakerBudget()
      }
    })

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Make homework faster')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_JARGON)
    expect(document.body.textContent).not.toMatch(/[\u2014\u2013]/)
  })

  it('handles ask-tyler build result (e.g. Anthropic limit-reached mapped to monthly-cap-reached)', async () => {
    const user = userEvent.setup()
    renderMaker({
      'maker:build': {
        status: 'ask-tyler',
        projectId: 'm-20261128-150000-cap1',
        why: 'monthly-cap-reached',
        message: "This month's mod-making budget is used up. You can send this idea to Tyler instead.",
        budget: sampleMakerBudget({ monthlySpentCents: 10_000, monthlyRemainingCents: 0, monthlyCapReached: true })
      }
    })

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster painting skill')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))

    expect(await screen.findByText('Send this idea to Tyler instead')).toBeInTheDocument()
    expect(screen.getByText("This month's mod-making budget is used up. You can send this idea to Tyler instead.")).toBeInTheDocument()
  })

  it('saves an older game folder in place, even after a failed save, without retrying the install', async () => {
    const user = userEvent.setup()
    const older = 'C:/OneDrive/Documents/Electronic Arts/The Sims 4'
    let attempts = 0
    const { api } = renderMaker({
      'maker:list': [sampleMakerProject()],
      'maker:install': { status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } },
      'locate:run': {
        game: null, gameRunning: 'not-running',
        folders: [
          { path: older, inOneDrive: true, newestFileAt: new Date('2026-09-01') },
          { path: 'C:/Documents/Electronic Arts/The Sims 4', inOneDrive: false, newestFileAt: new Date('2026-11-01') }
        ]
      },
      'settings:update': () => {
        if (++attempts === 1) throw new Error('unavailable')
        return { welcome: 'seen', folderPath: older }
      }
    }, {}, { screen: 'mod-maker' }, sampleScan())
    const install = await screen.findByRole('button', { name: 'Install into Sims 4' })
    await user.click(install)
    await user.click(await screen.findByRole('button', { name: 'Choose your game folder' }))
    const chooseOlder = await screen.findByRole('button', { name: /Use this folder.*2 of 2/ })
    await user.click(chooseOlder)
    expect((await screen.findByText(/couldn't pick that folder/i)).closest('[role="alert"]')).toHaveFocus()
    expect(screen.getByTestId('scan-id')).not.toHaveTextContent('none')
    await user.click(chooseOlder)
    expect(await screen.findByText('Folder saved')).toBeInTheDocument()
    expect(api.calls.filter(c => c.channel === 'settings:update').map(c => c.req)).toEqual([{ folderPath: older }, { folderPath: older }])
    expect(screen.getByTestId('scan-id')).toHaveTextContent('none')
    expect(install).toBeEnabled()
    expect(api.calls.filter(c => c.channel === 'maker:install')).toHaveLength(1)
  })

  it('handles install refusal (reusing fixes/words.ts) and stopped-part-way outcome', async () => {
    const user = userEvent.setup()
    const readyMod = sampleMakerProject({ status: 'ready', version: 2 })

    const first = renderMaker({
      'maker:list': [readyMod],
      'maker:install': { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }
    })

    await user.click(await screen.findByRole('button', { name: 'Install update (v2)' }))
    expect(await screen.findByText('The Sims 4 is still open')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    first.unmount()

    renderMaker({
      'maker:list': [readyMod],
      'maker:install': {
        status: 'stopped-part-way',
        entry: sampleJournalEntry({ id: 'e-part', undo: 'can-undo' }),
        detail: 'Copying stopped after 1 file.'
      }
    })

    await user.click(await screen.findByRole('button', { name: 'Install update (v2)' }))
    expect(await screen.findByText('Change stopped partway through')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go to History' })).toBeInTheDocument()
  })

  it('auto-opens Fix this mod preview when arriving with fixProjectId and handles Send to fix -> v2 install', async () => {
    const user = userEvent.setup()
    const installedMod = sampleMakerProject({
      id: 'm-20261128-140000-hw01',
      title: 'Fast Homework',
      status: 'installed',
      version: 1,
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-140000-hw01'
    })
    const patchedMod: MakerProject = {
      ...installedMod,
      status: 'ready',
      version: 2,
      summary: 'Fixed the missing homework check so teen Sims never trigger an error.'
    }

    const { api } = renderMaker(
      {
        'maker:list': [installedMod],
        'maker:fix-preview': sampleMakerFixPreview({
          id: 'fix-prev-1',
          projectId: installedMod.id,
          logFile: 'lastException_63887259912.txt',
          estimatedMaxCents: 32
        }),
        'maker:fix': {
          status: 'ready',
          project: patchedMod,
          budget: sampleMakerBudget({ monthlySpentCents: 392, monthlyRemainingCents: 9_608 })
        }
      },
      { fixProjectId: installedMod.id }
    )

    expect(await screen.findByText('Fix Fast Homework')).toBeInTheDocument()
    expect(await screen.findByText('lastException_63887259912.txt')).toBeInTheDocument()
    expect(screen.getByText('Up to $0.32')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'View exact message being sent' }))
    expect(screen.getByTestId('maker-fix-preview')).toHaveTextContent('sims_helper_fast_homework/main.py:24')

    await user.click(screen.getByRole('button', { name: 'Send to fix' }))
    expect(await screen.findByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install update (v2)' })).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'maker:fix' && (c.req as { previewId: string }).previewId === 'fix-prev-1')).toBe(true)
  })

  it('explains plainly when maker:fix-preview returns null or maker:fix returns Preview expired', async () => {
    const user = userEvent.setup()
    const installedMod = sampleMakerProject({
      id: 'm-20261128-140000-hw01',
      title: 'Fast Homework',
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-140000-hw01'
    })

    const first = renderMaker({
      'maker:list': [installedMod],
      'maker:fix-preview': null
    })
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    expect(await screen.findByText('No recent error log was found for this mod')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run a Check-up' })).toBeInTheDocument()
    first.unmount()

    renderMaker({
      'maker:list': [installedMod],
      'maker:fix-preview': sampleMakerFixPreview({ projectId: installedMod.id }),
      'maker:fix': {
        status: 'failed',
        projectId: installedMod.id,
        why: 'error',
        detail: 'Preview expired. Preview your mod idea again before building.',
        budget: sampleMakerBudget()
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))
    expect(await screen.findByText('That fix preview is out of date')).toBeInTheDocument()
    expect(screen.getByText(/nothing was spent/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview fix again' })).toBeInTheDocument()
  })

  it('shows Ask Tyler fallback on a project card when perModCapReached is true', async () => {
    const cappedMod = sampleMakerProject({
      id: 'm-20261128-140000-cap1',
      title: 'Capped Mod',
      status: 'installed',
      spentCents: 400,
      perModCapReached: true,
      installedFolder: 'Sims Helper - Capped Mod',
      installedGroupId: 'maker:m-20261128-140000-cap1'
    })

    renderMaker({ 'maker:list': [cappedMod] })
    expect(await screen.findByText(/reached its \$4\.00 limit/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask Tyler instead' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Fix this mod' })).toBeNull()
  })

  it('preserves preview.projectId when build returns ask-tyler or throws, and carries idea into Ask Tyler', async () => {
    const user = userEvent.setup()
    const draftId = 'm-20261128-160000-ak01'

    // Case 1: build returns ask-tyler (e.g. billed limit-reached); Edit idea + re-preview keeps draftId
    const first = renderMaker({
      'maker:preview': (req) => sampleMakerBuildPreview({ id: 'p-1', projectId: req.projectId ?? draftId }),
      'maker:build': {
        status: 'ask-tyler',
        projectId: draftId,
        why: 'monthly-cap-reached',
        message: "This month's mod-making budget is used up. You can send this idea to Tyler instead.",
        budget: sampleMakerBudget({ monthlySpentCents: 10_000, monthlyRemainingCents: 0, monthlyCapReached: true })
      }
    })
    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster chess skill')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))
    expect(await screen.findByText('Send this idea to Tyler instead')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit idea' }))
    await user.type(screen.getByLabelText('Describe the mod you want'), ' for teens')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await waitFor(() => {
      const previews = first.api.calls.filter((c) => c.channel === 'maker:preview')
      expect(previews).toHaveLength(2)
      expect(previews[1]!.req).toEqual({ prompt: 'Faster chess skill for teens', projectId: draftId })
    })
    // Clicking Ask Tyler instead carries the idea text
    await user.click(screen.getByRole('button', { name: 'Ask Tyler instead' }))
    expect(screen.getByTestId('route')).toHaveTextContent('"screen":"ask-tyler"')
    expect(screen.getByTestId('route')).toHaveTextContent('Faster chess skill for teens')
    first.unmount()

    // Case 2: build IPC throws on first try -> Try again keeps preview.projectId
    const throwDraftId = 'm-20261128-160100-th02'
    const second = renderMaker({
      'maker:preview': (req) => sampleMakerBuildPreview({ id: 'p-throw', projectId: req.projectId ?? throwDraftId }),
      'maker:build': () => Promise.reject(new Error('ipc dropped'))
    })
    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster violin skill')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      const previews = second.api.calls.filter((c) => c.channel === 'maker:preview')
      expect(previews).toHaveLength(2)
      expect(previews[1]!.req).toEqual({ prompt: 'Faster violin skill', projectId: throwDraftId })
    })
  })

  it('prevents double Undo, updates v2 Undo wording, and invalidates Check-up scan', async () => {
    const user = userEvent.setup()
    const v2Mod = sampleMakerProject({ id: 'm-20261128-161000-v201', title: 'Fast Homework', version: 2, status: 'ready' })
    let resolveUndo!: (outcome: FixOutcome) => void

    const { api } = renderMaker(
      {
        'maker:list': [v2Mod],
        'maker:install': {
          status: 'done',
          entry: sampleJournalEntry({ id: 'e-v2-install', action: 'install-mod', undo: 'can-undo' })
        },
        'journal:undo': () =>
          new Promise<FixOutcome>((resolve) => {
            resolveUndo = resolve
          })
      },
      {},
      { screen: 'mod-maker' },
      sampleScan()
    )

    expect(await screen.findByTestId('scan-id')).not.toHaveTextContent('none')
    await user.click(await screen.findByRole('button', { name: 'Install update (v2)' }))
    expect(await screen.findByRole('heading', { name: 'Installed Fast Homework' })).toBeInTheDocument()
    // Scan was invalidated on install
    expect(screen.getByTestId('scan-id')).toHaveTextContent('none')

    // Click all visible Undo buttons (banner + toast) while first Undo is still pending
    const undoButtons = screen.getAllByRole('button', { name: 'Undo' })
    for (const btn of undoButtons) {
      await user.click(btn)
    }
    expect(api.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(1)

    await act(async () => {
      resolveUndo({
        status: 'done',
        entry: sampleJournalEntry({ id: 'e-v2-install', status: 'undone' })
      })
    })
    expect(await screen.findByText('Undone: put the earlier version of Fast Homework back')).toBeInTheDocument()
  })

  it('upserts v3 immediately when fix finishes and drops out-of-order maker:list responses', async () => {
    const user = userEvent.setup()
    const v2Ready = sampleMakerProject({
      id: 'm-20261128-162000-up01',
      title: 'Fast Homework',
      version: 2,
      status: 'ready',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-162000-up01'
    })
    const v3Ready: MakerProject = { ...v2Ready, version: 3, updatedAt: '2026-11-28T16:25:00.000Z' }

    let listCall = 0
    let resolveSlowRefresh!: (projects: MakerProject[]) => void

    renderMaker({
      'maker:list': () => {
        listCall += 1
        if (listCall === 1) return [v2Ready]
        return new Promise<MakerProject[]>((resolve) => {
          resolveSlowRefresh = resolve
        })
      },
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fp-v3', projectId: v2Ready.id }),
      'maker:fix': {
        status: 'ready',
        project: v3Ready,
        budget: sampleMakerBudget()
      }
    })

    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))

    // Even before maker:list resolves, the list button is already v3 (not stale v2!)
    expect(await screen.findByText('Updated version ready (v3): Fast Homework')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Install update (v3)' }).length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByRole('button', { name: 'Install update (v2)' })).toBeNull()

    // Even if a stale list response tries to resolve later after another refresh, resolve cleanly
    await act(async () => {
      resolveSlowRefresh([v3Ready])
    })
  })

  it('prevents overlapping Build and Fix submissions while one paid call is in flight', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-163000-ov01',
      title: 'Fast Homework',
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-163000-ov01'
    })

    let resolveBuild!: (result: MakerBuildResult) => void
    renderMaker({
      'maker:list': [installed],
      'maker:preview': sampleMakerBuildPreview({ id: 'prev-ov' }),
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fix-ov', projectId: installed.id }),
      'maker:build': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveBuild = resolve
        })
    })

    // Open both Fix preview and Build preview
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    expect(await screen.findByRole('button', { name: 'Send to fix' })).toBeEnabled()

    await user.type(screen.getByLabelText('Describe the mod you want'), 'Faster cooking skill')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    const buildBtn = await screen.findByRole('button', { name: 'Build my mod' })

    // Start Build -> Send to fix must immediately disable
    await user.click(buildBtn)
    expect(screen.getByRole('button', { name: 'Send to fix' })).toBeDisabled()

    await act(async () => {
      resolveBuild({ status: 'ready', project: sampleMakerProject({ id: 'm-20261128-163001-new1' }), budget: sampleMakerBudget() })
    })
  })

  it('explains a finished draft on "Unknown or completed mod draft" and waits for Start a new idea, drops late fix preview on close, and handles fix no-key eligibility', async () => {
    const user = userEvent.setup()
    const failedDraft = sampleMakerProject({
      id: 'm-20261128-164000-dr01',
      title: 'Old draft',
      prompt: 'Faster gardening',
      status: 'failed',
      version: 0,
      files: []
    })

    // 1. Unknown or completed draft fallback retries preview without projectId
    const first = renderMaker({
      'maker:list': [failedDraft],
      'maker:preview': (req) => {
        if (req.projectId) return Promise.reject(new Error('Unknown or completed mod draft'))
        return sampleMakerBuildPreview({ id: 'fresh-prev', projectId: 'm-20261128-164001-fr01' })
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    // She is told plainly, and nothing is resubmitted without the draft id behind her back.
    expect(await screen.findByText(/already finished or no longer active/i)).toBeInTheDocument()
    expect(first.api.calls.filter((c) => c.channel === 'maker:preview')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Preview what gets sent' })).toBeDisabled()
    expect(screen.getByLabelText('Describe the mod you want')).toHaveValue('Faster gardening')
    await user.click(screen.getByRole('button', { name: 'Start a new idea' }))
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    const previewCalls = first.api.calls.filter((c) => c.channel === 'maker:preview')
    expect(previewCalls).toHaveLength(2)
    expect(previewCalls[0]!.req).toEqual({ prompt: 'Faster gardening', projectId: failedDraft.id })
    expect(previewCalls[1]!.req).toEqual({ prompt: 'Faster gardening' })
    first.unmount()

    // 2. Closing fix panel while loading drops the late response
    const installed = sampleMakerProject({
      id: 'm-20261128-164100-in01',
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework'
    })
    let resolveFixPreview!: (p: MakerFixPreview | null) => void
    const second = renderMaker({
      'maker:list': [installed],
      'maker:fix-preview': () =>
        new Promise<MakerFixPreview | null>((resolve) => {
          resolveFixPreview = resolve
        })
    })
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Close fix panel' }))
    await act(async () => {
      resolveFixPreview(sampleMakerFixPreview({ projectId: installed.id }))
    })
    expect(screen.queryByTestId('maker-fix-preview')).toBeNull()
    second.unmount()

    // 3. Fix preview with no-key eligibility hides Send to fix and shows Open Key Setup
    renderMaker({
      'maker:list': [installed],
      'maker:fix-preview': sampleMakerFixPreview({
        projectId: installed.id,
        eligibility: {
          kind: 'ask-tyler',
          why: 'no-key',
          message: 'Tyler has not set up mod making on this PC yet.'
        }
      })
    })
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    expect(await screen.findByText('Tyler has not set up mod making on this PC yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Key Setup' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull()
  })
})

describe('ModMakerScreen review fixes', () => {
  it('keeps the preview projectId across Edit idea until she clicks Start a new idea', async () => {
    const user = userEvent.setup()
    const resumedId = 'm-20261127-090000-rs01'
    const { api } = renderMaker({
      'maker:preview': (req) => sampleMakerBuildPreview({ id: 'p-resume', projectId: req.projectId ?? resumedId })
    })

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster gardening')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit idea' }))
    await user.type(screen.getByLabelText('Describe the mod you want'), ' for teens')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()

    let previews = api.calls.filter((c) => c.channel === 'maker:preview')
    expect(previews).toHaveLength(2)
    expect(previews[0]!.req).toEqual({ prompt: 'Faster gardening' })
    expect(previews[1]!.req).toEqual({ prompt: 'Faster gardening for teens', projectId: resumedId })

    await user.click(screen.getByRole('button', { name: 'Edit idea' }))
    await user.click(screen.getByRole('button', { name: 'Start a new idea' }))
    await user.type(screen.getByLabelText('Describe the mod you want'), 'Cozy tea moodlet')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    previews = api.calls.filter((c) => c.channel === 'maker:preview')
    expect(previews).toHaveLength(3)
    expect(previews[2]!.req).toEqual({ prompt: 'Cozy tea moodlet' })
  })

  it('keeps a paid build running across leaving Make a mod and coming back, then shows the result', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-120000-ct01',
      title: 'Cozy Tea',
      status: 'installed',
      installedFolder: 'Sims Helper - Cozy Tea',
      installedGroupId: 'maker:m-20261128-120000-ct01'
    })
    const built = sampleMakerProject({
      id: 'm-20261128-170000-bg01',
      title: 'Fast Homework',
      status: 'ready',
      version: 1,
      updatedAt: '2026-11-28T17:01:00.000Z'
    })
    let buildDone = false
    let resolveBuild!: (result: MakerBuildResult) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': () => (buildDone ? [built, installed] : [installed]),
      'maker:preview': sampleMakerBuildPreview({ id: 'prev-bg', projectId: built.id }),
      'maker:build': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveBuild = resolve
        })
    })
    const tree = (child: ReactNode) => (
      <ApiProvider value={api}>
        <SessionProvider initialScan={null}>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            {child}
            <RouteSpy />
            <Toaster />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
    const { rerender } = render(tree(<ModMakerScreen />))

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster homework')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))

    rerender(tree(<p>Somewhere else</p>))
    rerender(tree(<ModMakerScreen />))

    expect(await screen.findByText('Building your mod…')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Fix this mod' })).toBeDisabled()
    expect(screen.getByLabelText('Describe the mod you want')).toBeDisabled()

    await act(async () => {
      buildDone = true
      resolveBuild({
        status: 'ready',
        project: built,
        budget: sampleMakerBudget({ monthlySpentCents: 500, monthlyRemainingCents: 9_500 })
      })
    })

    expect(await screen.findByText('Your mod is ready: Fast Homework')).toBeInTheDocument()
    expect(screen.getByText('$95.00 of $100.00 left this month')).toBeInTheDocument()
    expect(screen.queryByText('Building your mod…')).toBeNull()
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Install into Sims 4' }).length).toBeGreaterThanOrEqual(2)
    })
    expect(screen.getByRole('button', { name: 'Fix this mod' })).toBeEnabled()
    expect(api.calls.filter((c) => c.channel === 'maker:build')).toHaveLength(1)
  })

  it('clears Refresh loading and keeps the newer list when an install finishes during Refresh', async () => {
    const user = userEvent.setup()
    const ready = sampleMakerProject({ id: 'm-20261128-171000-rf01', title: 'Fast Homework', status: 'ready', version: 1 })
    const installedNow: MakerProject = {
      ...ready,
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-171000-rf01'
    }
    let listCall = 0
    let resolveStale!: (projects: MakerProject[]) => void
    renderMaker({
      'maker:list': () => {
        listCall += 1
        if (listCall === 1) return [ready]
        if (listCall === 2) {
          return new Promise<MakerProject[]>((resolve) => {
            resolveStale = resolve
          })
        }
        return [installedNow]
      },
      'maker:install': {
        status: 'done',
        entry: sampleJournalEntry({ id: 'e-rf', action: 'install-mod', undo: 'can-undo' })
      }
    })

    const refresh = await screen.findByRole('button', { name: 'Refresh' })
    await screen.findByRole('button', { name: 'Install into Sims 4' })
    await user.click(refresh)
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Install into Sims 4' }))
    expect(await screen.findByRole('heading', { name: 'Installed Fast Homework' })).toBeInTheDocument()
    await waitFor(() => expect(listCall).toBe(3))
    expect(await screen.findByText('Installed')).toBeInTheDocument()

    await act(async () => {
      resolveStale([ready])
    })

    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    expect(screen.getByText('Installed')).toBeInTheDocument()
    expect(screen.queryByText('Ready to install')).toBeNull()
  })

  it('sends a clear repair request to Ask Tyler from the Fix panel and from a capped built mod', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-172000-rp01',
      title: 'Fast Homework',
      prompt: 'Make homework faster',
      version: 1,
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-172000-rp01'
    })
    const routeNow = () => JSON.parse(screen.getByTestId('route').textContent ?? '{}') as Route & { initialText?: string }

    const first = renderMaker({ 'maker:list': [installed], 'maker:fix-preview': null })
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    expect(await screen.findByText('No recent error log was found for this mod')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ask Tyler instead' }))
    expect(routeNow().screen).toBe('ask-tyler')
    expect(routeNow().initialText).toBe('Please help fix my mod "Fast Homework" (v1). Original idea: Make homework faster')
    first.unmount()

    renderMaker({ 'maker:list': [{ ...installed, version: 2, perModCapReached: true, spentCents: 400 }] })
    await user.click(await screen.findByRole('button', { name: 'Ask Tyler instead' }))
    expect(routeNow().initialText).toBe('Please help fix my mod "Fast Homework" (v2). Original idea: Make homework faster')
  })
})

describe('ModMakerScreen paid calls across navigation', () => {
  function mountable(api: ReturnType<typeof fakeApi>) {
    return (child: ReactNode) => (
      <ApiProvider value={api}>
        <SessionProvider initialScan={null}>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            {child}
            <RouteSpy />
            <Toaster />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
  }

  it('keeps a paid fix running across leaving and coming back, with no draft banner, then shows v2', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-173000-fx01',
      title: 'Fast Homework',
      status: 'installed',
      version: 1,
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-173000-fx01'
    })
    const patched: MakerProject = { ...installed, status: 'ready', version: 2, updatedAt: '2026-11-28T17:35:00.000Z' }
    let resolveFix!: (result: MakerBuildResult) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': [installed],
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fp-nav', projectId: installed.id }),
      'maker:fix': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveFix = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))

    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))
    rerender(tree(<p>Somewhere else</p>))
    rerender(tree(<ModMakerScreen />))

    expect(await screen.findByText('Building an update for Fast Homework…')).toBeInTheDocument()
    expect(screen.queryByText(/Continuing your previous draft/)).toBeNull()
    expect(screen.getByLabelText('Describe the mod you want')).toBeDisabled()

    await act(async () => {
      resolveFix({ status: 'ready', project: patched, budget: sampleMakerBudget() })
    })
    expect(await screen.findByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
    expect(screen.queryByText(/Continuing your previous draft/)).toBeNull()
    expect(screen.getByLabelText('Describe the mod you want')).toBeEnabled()
  })

  it('shows a toast when a paid build finishes while Make a mod is closed', async () => {
    const user = userEvent.setup()
    let resolveBuild!: (result: MakerBuildResult) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': [],
      'maker:preview': sampleMakerBuildPreview({ id: 'prev-toast' }),
      'maker:build': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveBuild = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))
    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster homework')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))
    rerender(tree(<p>Somewhere else</p>))

    await act(async () => {
      resolveBuild({
        status: 'ready',
        project: sampleMakerProject({ title: 'Fast Homework' }),
        budget: sampleMakerBudget()
      })
    })
    expect(await screen.findByText('Your mod is ready: Fast Homework')).toBeInTheDocument()
    expect(screen.getByText('Open Make a mod to install it.')).toBeInTheDocument()
  })

  it('does not let an older status answer overwrite the budget from a paid build that just finished', async () => {
    const user = userEvent.setup()
    const built = sampleMakerProject({ id: 'm-20261128-174000-st01', title: 'Fast Homework', status: 'ready' })
    let statusCall = 0
    let resolveOldStatus!: (status: ReturnType<typeof sampleMakerStatus>) => void
    let resolveBuild!: (result: MakerBuildResult) => void
    const newBudget = sampleMakerBudget({ monthlySpentCents: 500, monthlyRemainingCents: 9_500 })
    const api = fakeApi({
      'maker:status': () => {
        statusCall += 1
        if (statusCall === 2) {
          return new Promise((resolve) => {
            resolveOldStatus = resolve
          })
        }
        return statusCall === 1 ? sampleMakerStatus() : sampleMakerStatus({ budget: newBudget })
      },
      'maker:list': [],
      'maker:preview': sampleMakerBuildPreview({ id: 'prev-st', projectId: built.id }),
      'maker:build': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveBuild = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))
    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster homework')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    await user.click(await screen.findByRole('button', { name: 'Build my mod' }))
    rerender(tree(<p>Somewhere else</p>))
    rerender(tree(<ModMakerScreen />))
    await waitFor(() => expect(statusCall).toBe(2))

    await act(async () => {
      resolveBuild({ status: 'ready', project: built, budget: newBudget })
    })
    await act(async () => {
      resolveOldStatus(sampleMakerStatus())
    })

    expect(await screen.findByText('$95.00 of $100.00 left this month')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  })

  it('keeps the repair note within the Ask Tyler limit for a very long idea', () => {
    const note = repairRequestText(sampleMakerProject({ title: 'Fast Homework', version: 3, prompt: 'a'.repeat(3_000) }))
    expect(countChars(note)).toBeLessThanOrEqual(MAX_REQUEST_CHARS)
    expect(note.startsWith('Please help fix my mod "Fast Homework" (v3). Original idea: ')).toBe(true)
  })
})

describe('matchFindingToMakerProject', () => {
  const project = sampleMakerProject({
    id: 'm-20261128-140000-hw01',
    status: 'installed',
    installedFolder: 'Sims Helper - Fast Homework',
    installedGroupId: 'maker:m-20261128-140000-hw01'
  })

  it('matches a log-names-mod finding by top folder segment (case-insensitive, forward or back slashes)', () => {
    const forwardFinding: Finding = sampleFinding({
      id: 'log-names-mod:folder:sims helper - fast homework',
      rule: 'log-names-mod',
      files: ['Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'],
      groupIds: ['folder:sims helper - fast homework']
    })
    expect(matchFindingToMakerProject(forwardFinding, [project])?.id).toBe(project.id)

    const windowsFinding: Finding = sampleFinding({
      id: 'log-names-mod:dir:sims helper - fast homework',
      rule: 'log-names-mod',
      files: ['sims helper - fast homework\\sims_helper_fast_homework.ts4script'],
      groupIds: ['dir:sims helper - fast homework']
    })
    expect(matchFindingToMakerProject(windowsFinding, [project])?.id).toBe(project.id)
  })

  it('matches by installedGroupId and ignores non-log-names-mod findings', () => {
    const byGroup: Finding = sampleFinding({
      id: 'log-names-mod:maker:m-20261128-140000-hw01',
      rule: 'log-names-mod',
      files: [],
      groupIds: ['maker:m-20261128-140000-hw01']
    })
    expect(matchFindingToMakerProject(byGroup, [project])?.id).toBe(project.id)

    const nonLogFinding: Finding = sampleFinding({
      id: 'script-too-deep',
      rule: 'script-too-deep',
      files: ['Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'],
      groupIds: ['folder:sims helper - fast homework']
    })
    expect(matchFindingToMakerProject(nonLogFinding, [project])).toBeNull()
  })
})

const RAW_BITS = ['<request>', '</request>', '<traceback>', '<current_mod>', 'pythonFiles', 'import sims4', 'def run', 'AttributeError', '{']
const noop = () => {}

function expectPlainDefaultView(): void {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(FORBIDDEN_JARGON)
  expect(text).not.toMatch(/[—–]/)
  for (const bit of RAW_BITS) expect(text).not.toContain(bit)
}

describe('plain-language preview of what gets sent', () => {
  it('summarizes the real build prompt and keeps the exact text one click away', async () => {
    const user = userEvent.setup()
    const text = buildMakerUserPrompt({
      redactedPrompt: 'Make teen Sims finish homework twice as fast',
      gameVersion: '1.129.39.1030',
      packs: ['Seasons', 'High School Years']
    })
    render(
      <BuildModCard
        buildStep={{ phase: 'preview', preview: sampleMakerBuildPreview({ text }), building: false }}
        prompt="Make teen Sims finish homework twice as fast"
        retryProjectId={null}
        previewError={null}
        isActionBusy={false}
        budgetDamaged={false}
        installingId={null}
        onPromptChange={noop}
        onPickExample={noop}
        onResetIdea={noop}
        onPreviewSubmit={noop}
        onBuild={noop}
        onRetryPreview={noop}
        onEditIdea={noop}
        onMakeAnother={noop}
        onInstall={noop}
        onOpenKeySetup={noop}
        onAskTyler={noop}
      />
    )

    expect(screen.getByText('Make teen Sims finish homework twice as fast')).toBeInTheDocument()
    expect(screen.getByText('1.129.39.1030')).toBeInTheDocument()
    expect(screen.getByText('Seasons, High School Years')).toBeInTheDocument()
    expect(screen.queryByTestId('maker-build-preview')).toBeNull()
    expectPlainDefaultView()

    await user.click(screen.getByRole('button', { name: 'View exact message being sent' }))
    expect(screen.getByTestId('maker-build-preview').textContent).toBe(text)
  })

  it('summarizes the real fix prompt without code or the error details, and keeps the exact text one click away', async () => {
    const user = userEvent.setup()
    const project = sampleMakerProject({ title: 'Fast Homework', version: 1, status: 'installed', prompt: 'Make homework faster' })
    const text = buildMakerFixUserPrompt({
      payload: {
        title: 'Fast Homework',
        summary: 'Makes homework faster.',
        kind: 'script',
        slug: 'fast_homework',
        pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: 'import sims4.commands\ndef run():\n    return 1\n' }],
        tuningFiles: [],
        stblStrings: []
      },
      redactedTraceback:
        'Traceback (most recent call last):\n  File "Mods/Sims Helper - Fast Homework/main.py", line 24, in run\nAttributeError: homework_speed',
      logFile: 'lastException_63887259912.txt',
      gameVersion: '1.129.39.1030',
      redactedPrompt: 'Make homework faster'
    })
    render(
      <FixModPanel
        state={{
          phase: 'preview',
          project,
          preview: sampleMakerFixPreview({ text, logFile: 'lastException_63887259912.txt' }),
          sending: false
        }}
        budgetDamaged={false}
        isActionBusy={false}
        installingId={null}
        onSendFix={noop}
        onRetryPreview={noop}
        onInstall={noop}
        onRunCheckUp={noop}
        onOpenKeySetup={noop}
        onAskTyler={noop}
        onClose={noop}
      />
    )

    expect(screen.getByText('Make homework faster')).toBeInTheDocument()
    expect(screen.getByText('1.129.39.1030')).toBeInTheDocument()
    expect(screen.getAllByText('lastException_63887259912.txt').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('maker-fix-preview')).toBeNull()
    expectPlainDefaultView()

    await user.click(screen.getByRole('button', { name: 'View exact message being sent' }))
    expect(screen.getByTestId('maker-fix-preview').textContent).toBe(text)
  })
})

describe('ModMakerScreen Astra re-check fixes', () => {
  function mountable(api: ReturnType<typeof fakeApi>) {
    return (child: ReactNode) => (
      <ApiProvider value={api}>
        <SessionProvider initialScan={null}>
          <NavProvider initial={{ screen: 'mod-maker' }}>
            {child}
            <RouteSpy />
            <Toaster />
          </NavProvider>
        </SessionProvider>
      </ApiProvider>
    )
  }

  it('keeps the draft id when she picks an example after Edit idea', async () => {
    const user = userEvent.setup()
    const resumedId = 'm-20261128-180000-ex01'
    const { api } = renderMaker({
      'maker:preview': (req) => sampleMakerBuildPreview({ id: 'p-ex', projectId: req.projectId ?? resumedId })
    })

    await user.type(await screen.findByLabelText('Describe the mod you want'), 'Faster gardening')
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit idea' }))

    await user.click(screen.getByRole('button', { name: 'Faster homework' }))
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()

    const previews = api.calls.filter((c) => c.channel === 'maker:preview')
    expect(previews).toHaveLength(2)
    expect(previews[1]!.req).toEqual({
      prompt: 'Make teen and child Sims finish their school homework twice as fast without losing fun.',
      projectId: resumedId
    })
  })

  it('keeps a finished draft blocked when she picks an example, until she clicks Start a new idea', async () => {
    const user = userEvent.setup()
    const failedDraft = sampleMakerProject({
      id: 'm-20261128-180100-ex02',
      title: 'Old draft',
      prompt: 'Faster gardening',
      status: 'failed',
      version: 0,
      files: []
    })
    const { api } = renderMaker({
      'maker:list': [failedDraft],
      'maker:preview': (req) => {
        if (req.projectId) return Promise.reject(new Error('Unknown or completed mod draft'))
        return sampleMakerBuildPreview({ id: 'fresh-ex', projectId: 'm-20261128-180101-fr02' })
      }
    })
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText(/already finished or no longer active/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Faster homework' }))
    expect(screen.getByText(/already finished or no longer active/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview what gets sent' })).toBeDisabled()
    expect(api.calls.filter((c) => c.channel === 'maker:preview')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Start a new idea' }))
    await user.click(screen.getByRole('button', { name: 'Preview what gets sent' }))
    expect(await screen.findByText('Here is exactly what will be sent')).toBeInTheDocument()
    const previews = api.calls.filter((c) => c.channel === 'maker:preview')
    expect(previews).toHaveLength(2)
    expect(previews[1]!.req).toEqual({
      prompt: 'Make teen and child Sims finish their school homework twice as fast without losing fun.'
    })
  })

  it('keeps a paid fix result that finished before the Check-up route screen loaded', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-181000-fx02',
      title: 'Fast Homework',
      status: 'installed',
      version: 1,
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-181000-fx02'
    })
    const patched: MakerProject = { ...installed, status: 'ready', version: 2, updatedAt: '2026-11-28T18:15:00.000Z' }
    let resolveFix!: (result: MakerBuildResult) => void
    let deferList = false
    let resolveList: ((list: MakerProject[]) => void) | null = null
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': () => {
        if (!deferList) return [installed]
        deferList = false
        return new Promise<MakerProject[]>((resolve) => {
          resolveList = resolve
        })
      },
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fp-route', projectId: installed.id }),
      'maker:fix': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveFix = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))

    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))
    rerender(tree(<p>Check-up</p>))
    deferList = true
    rerender(tree(<ModMakerScreen fixProjectId={installed.id} />))
    await waitFor(() => expect(resolveList).not.toBeNull())

    await act(async () => {
      resolveFix({ status: 'ready', project: patched, budget: sampleMakerBudget() })
    })
    // The screen is still loading (no status yet), so the result shows once the first refresh answers.
    await act(async () => {
      resolveList!([patched])
    })
    expect(await screen.findByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(screen.getByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'maker:fix-preview')).toHaveLength(1)
  })

  it('opens no fix preview over a paid fix for the same mod that is still running when she arrives from Check-up', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-181500-fx03',
      title: 'Fast Homework',
      status: 'installed',
      version: 1,
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-181500-fx03'
    })
    const patched: MakerProject = { ...installed, status: 'ready', version: 2, updatedAt: '2026-11-28T18:20:00.000Z' }
    let resolveFix!: (result: MakerBuildResult) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': [installed],
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fp-running', projectId: installed.id }),
      'maker:fix': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveFix = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))

    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))
    rerender(tree(<p>Check-up</p>))
    rerender(tree(<ModMakerScreen fixProjectId={installed.id} />))

    expect(await screen.findByText('Building an update for Fast Homework…')).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(api.calls.filter((c) => c.channel === 'maker:fix-preview')).toHaveLength(1)
    expect(screen.queryByTestId('maker-fix-preview')).toBeNull()

    await act(async () => {
      resolveFix({ status: 'ready', project: patched, budget: sampleMakerBudget() })
    })
    expect(await screen.findByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'maker:fix-preview')).toHaveLength(1)
  })

  it('keeps a paid fix result that finished after the returning screen rendered but before it listened', async () => {
    const user = userEvent.setup()
    const installed = sampleMakerProject({
      id: 'm-20261128-183000-rc01',
      title: 'Fast Homework',
      status: 'installed',
      version: 1,
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: 'maker:m-20261128-183000-rc01'
    })
    const patched: MakerProject = { ...installed, status: 'ready', version: 2, updatedAt: '2026-11-28T18:35:00.000Z' }
    let resolveFix!: (result: MakerBuildResult) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': [installed],
      'maker:fix-preview': sampleMakerFixPreview({ id: 'fp-race', projectId: installed.id }),
      'maker:fix': () =>
        new Promise<MakerBuildResult>((resolve) => {
          resolveFix = resolve
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))
    await user.click(await screen.findByRole('button', { name: 'Fix this mod' }))
    await user.click(await screen.findByRole('button', { name: 'Send to fix' }))
    rerender(tree(<p>Check-up</p>))

    // Finish the paid call during the commit of the returning screen: after its first render read the running
    // call, before its effects subscribe. Outside act, React runs those effects in a later task, so the finish
    // (a few microtasks) lands in between.
    function FinishDuringCommit() {
      useLayoutEffect(() => {
        resolveFix({ status: 'ready', project: patched, budget: sampleMakerBudget() })
      }, [])
      return null
    }
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const prevAct = g.IS_REACT_ACT_ENVIRONMENT
    g.IS_REACT_ACT_ENVIRONMENT = false
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      root.render(
        tree(
          <>
            <ModMakerScreen fixProjectId={installed.id} />
            <FinishDuringCommit />
          </>
        )
      )
      // Both the no-listener toast and the inline ready panel appear, proving replay ran after the render-to-effect gap.
      expect(await within(host).findByText('Updated version ready: Fast Homework')).toBeInTheDocument()
      expect(await within(host).findByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(within(host).getByText('Updated version ready (v2): Fast Homework')).toBeInTheDocument()
      expect(within(host).queryByTestId('maker-fix-preview')).toBeNull()
      expect(api.calls.filter((c) => c.channel === 'maker:fix-preview')).toHaveLength(1)
    } finally {
      root.unmount()
      host.remove()
      g.IS_REACT_ACT_ENVIRONMENT = prevAct
    }
  })

  it('refreshes the newly opened screen when she clicks Undo on an install toast from before, and locks Install there until Undo ends', async () => {
    const user = userEvent.setup()
    const ready = sampleMakerProject({
      id: 'm-20261128-182000-un01',
      title: 'Cozy Tea',
      status: 'ready',
      version: 1
    })
    const installedProject: MakerProject = {
      ...ready,
      status: 'installed',
      installedFolder: 'Sims Helper - Cozy Tea',
      installedGroupId: 'maker:m-20261128-182000-un01',
      lastEntryId: 'entry-un-1'
    }
    const other = sampleMakerProject({
      id: 'm-20261128-182100-un02',
      title: 'Garden Glow',
      status: 'ready',
      version: 1
    })
    let listNow: MakerProject[] = [ready]
    let resolveUndo!: (outcome: FixOutcome) => void
    const api = fakeApi({
      'maker:status': sampleMakerStatus(),
      'maker:list': () => listNow,
      'maker:install': () => {
        listNow = [installedProject, other]
        return {
          status: 'done',
          entry: sampleJournalEntry({
            id: 'entry-un-1',
            action: 'install-mod',
            summary: 'Installed Cozy Tea',
            groupLabel: 'Cozy Tea',
            undo: 'can-undo'
          })
        }
      },
      'journal:undo': () =>
        new Promise<FixOutcome>((resolve) => {
          resolveUndo = (outcome) => {
            listNow = [ready, other]
            resolve(outcome)
          }
        })
    })
    const tree = mountable(api)
    const { rerender } = render(tree(<ModMakerScreen />))

    await user.click(await screen.findByRole('button', { name: 'Install into Sims 4' }))
    expect(await screen.findByRole('heading', { name: 'Installed Cozy Tea' })).toBeInTheDocument()
    rerender(tree(<p>Somewhere else</p>))
    rerender(tree(<ModMakerScreen />))
    const made = await screen.findByRole('region', { name: 'Your made mods' })
    const card = (title: string) => within(made).getByText(title).closest('[data-slot="card"]') as HTMLElement
    expect(await within(made).findByText('Garden Glow')).toBeInTheDocument()
    expect(within(card('Cozy Tea')).getByText('Installed')).toBeInTheDocument()
    expect(within(card('Cozy Tea')).queryByRole('button', { name: 'Install into Sims 4' })).toBeNull()
    const otherInstall = within(card('Garden Glow')).getByRole('button', { name: 'Install into Sims 4' })
    expect(otherInstall).toBeEnabled()

    // Only the toast from Screen A offers Undo for Cozy Tea now (toasts from earlier tests may linger).
    const toastEl = screen.getByText('Installed Cozy Tea').closest('[data-sonner-toast]')
    expect(toastEl).not.toBeNull()
    const installsBefore = api.calls.filter((c) => c.channel === 'maker:install').length
    await user.click(within(toastEl as HTMLElement).getByRole('button', { name: 'Undo' }))

    // Undo is running from the old toast: this screen must not start an install on top of it.
    await waitFor(() => expect(within(card('Garden Glow')).getByRole('button', { name: 'Install into Sims 4' })).toBeDisabled())
    await user.click(within(card('Garden Glow')).getByRole('button', { name: 'Install into Sims 4' }))
    expect(api.calls.filter((c) => c.channel === 'maker:install')).toHaveLength(installsBefore)

    await act(async () => {
      resolveUndo({
        status: 'done',
        entry: sampleJournalEntry({ id: 'entry-un-1', action: 'install-mod', summary: 'Installed Cozy Tea', status: 'undone' })
      })
    })
    await waitFor(() => expect(within(card('Cozy Tea')).getByText('Ready to install')).toBeInTheDocument())
    expect(within(card('Cozy Tea')).getByRole('button', { name: 'Install into Sims 4' })).toBeEnabled()
    expect(within(card('Garden Glow')).getByRole('button', { name: 'Install into Sims 4' })).toBeEnabled()
    expect(api.calls.filter((c) => c.channel === 'journal:undo')).toHaveLength(1)
    expect(api.calls.filter((c) => c.channel === 'maker:install')).toHaveLength(installsBefore)
  })
})
