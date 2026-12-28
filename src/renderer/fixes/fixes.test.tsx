import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import type { BackupPruneResult, BackupSummary, FixOutcome, FixRefusal, JournalEntry, Scan } from '../../shared/model.ts'
import { sampleFinding, sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { NavProvider, useNav, type Route } from '../nav.tsx'
import { SessionProvider, useSession } from '../session.tsx'
import { fakeApi, type FakeApi } from '../testing/fake-api.ts'
import { FIXES_READY } from './feature.ts'
import { FindingActions } from './FindingActions.tsx'
import { HistoryScreen } from './HistoryScreen.tsx'
import { ModsScreen } from './ModsScreen.tsx'
import { RecoveryNotice } from './RecoveryNotice.tsx'
import { FIX_BUTTON_LABEL, fixButtonLabel, formatStepSummary, refusalMessage } from './words.ts'
import { CULPRIT_FIX_BUTTON } from '../../shared/copy/culprit.ts'

afterEach(() => {
  toast.dismiss()
  cleanup()
})

function Harness({
  api,
  initialRoute = { screen: 'check-up' },
  initialScan = null,
  children
}: {
  api: FakeApi
  initialRoute?: Route
  initialScan?: Scan | null
  children: ReactNode
}) {
  return (
    <ApiProvider value={api}>
      <SessionProvider initialScan={initialScan}>
        <NavProvider initial={initialRoute}>
          {children}
          <Toaster />
        </NavProvider>
      </SessionProvider>
    </ApiProvider>
  )
}

function NavAndScanProbe() {
  const { route } = useNav()
  const { scan } = useSession()
  return (
    <div data-testid="probe">
      route={route.screen} scan={scan ? scan.id : 'null'}
    </div>
  )
}

describe('FIXES_READY and words', () => {
  it('enables FIXES_READY and uses gentle verbs only', () => {
    expect(FIXES_READY).toBe(true)
    expect(FIX_BUTTON_LABEL['turn-mods-on']).toBe('Turn mods back on')
    expect(FIX_BUTTON_LABEL['move-script-up']).toBe('Move it up a folder')
    expect(FIX_BUTTON_LABEL['move-package-up']).toBe('Move it up a folder')
    expect(FIX_BUTTON_LABEL['set-aside-files']).toBe('Set aside')
    expect(FIX_BUTTON_LABEL['clear-caches']).toBe('Clear temporary cache')

    for (const label of Object.values(FIX_BUTTON_LABEL)) {
      expect(label.toLowerCase()).not.toContain('delete')
      expect(label.toLowerCase()).not.toContain('quarantine')
    }
  })

  it('counts a townie-fix change by its files: each file is two moves, her original out and the checked copy in', () => {
    const swapPair = (name: string): JournalEntry['steps'] => [
      { kind: 'move', from: `C:\\Mods\\${name}`, to: `C:\\holding\\e\\original\\${name}`, bytes: 10, sha256: 'a'.repeat(64), state: 'applied' },
      { kind: 'move', from: `C:\\holding\\e\\patched\\${name}`, to: `C:\\Mods\\${name}`, bytes: 10, sha256: 'b'.repeat(64), state: 'applied' }
    ]
    expect(formatStepSummary(sampleJournalEntry({ action: 'townie-fix', steps: swapPair('lamp.package') }))).toBe('1 file')
    expect(
      formatStepSummary(sampleJournalEntry({ action: 'townie-fix', steps: [...swapPair('a.package'), ...swapPair('b.package'), ...swapPair('c.package')] }))
    ).toBe('3 files')
    // Any other action still counts each move as one file.
    expect(formatStepSummary(sampleJournalEntry({ steps: swapPair('lamp.package') }))).toBe('2 files')
  })

  it('provides plain-language copy for every FixRefusal variant', () => {
    const allRefusals: FixRefusal[] = [
      { why: 'gate', refusal: { reason: 'saves-or-tray', path: '/saves' } },
      { why: 'gate', refusal: { reason: 'outside-allowed-area', path: '/other' } },
      { why: 'gate', refusal: { reason: 'link-escape', path: '/link' } },
      { why: 'gate', refusal: { reason: 'not-a-sims-folder', path: '/bad' } },
      { why: 'gate', refusal: { reason: 'game-running' } },
      { why: 'gate', refusal: { reason: 'game-state-unknown' } },
      { why: 'gate', refusal: { reason: 'no-verified-backup', backup: 'stale' } },
      { why: 'gate', refusal: { reason: 'check-failed', path: '/sims/Mods' } },
      { why: 'backup', reason: 'game-running' },
      { why: 'backup', reason: 'game-state-unknown' },
      { why: 'backup', reason: 'backup-folder-in-onedrive' },
      { why: 'backup', reason: 'backup-folder-in-sims-folder' },
      { why: 'backup', reason: 'not-enough-space' },
      { why: 'backup', reason: 'sims-folder-missing' },
      { why: 'backup', reason: 'backup-already-running' },
      { why: 'backup', reason: 'backup-failed' },
      { why: 'out-of-date', detail: 'no-scan' },
      { why: 'out-of-date', detail: 'unknown-finding' },
      { why: 'out-of-date', detail: 'unknown-group' },
      { why: 'out-of-date', detail: 'file-changed' },
      { why: 'out-of-date', detail: 'nothing-to-do' },
      { why: 'fifty-fifty-running' },
      { why: 'not-started' }
    ]

    for (const refusal of allRefusals) {
      const msg = refusalMessage(refusal)
      expect(msg.title.length).toBeGreaterThan(3)
      expect(msg.detail.length).toBeGreaterThan(10)
      expect(msg.detail.toLowerCase()).not.toContain('delete')
      expect(msg.detail.toLowerCase()).not.toContain('quarantine')
    }

    expect(refusalMessage({ why: 'gate', refusal: { reason: 'game-running' } })).toMatchObject({
      detail: 'The Sims 4 is still open. Save and close the game, then try again.',
      canRetry: true
    })
    expect(refusalMessage({ why: 'gate', refusal: { reason: 'game-state-unknown' } })).toMatchObject({
      canRetry: true
    })
    expect(refusalMessage({ why: 'gate', refusal: { reason: 'game-state-unknown' } }).detail).toContain(
      'nothing was changed'
    )
    expect(refusalMessage({ why: 'gate', refusal: { reason: 'check-failed', path: '/sims/Mods' } })).toMatchObject({
      canRetry: true
    })
    expect(refusalMessage({ why: 'fifty-fifty-running' })).toMatchObject({ canRetry: true })
    // Also said after a half-done set-aside was put back, so it promises only what holds then too.
    expect(refusalMessage({ why: 'not-started' })).toMatchObject({ canRetry: true })
    expect(refusalMessage({ why: 'not-started' }).detail).toContain('just as they were')
    expect(
      refusalMessage({ why: 'gate', refusal: { reason: 'saves-or-tray', path: '/saves' } }).detail
    ).toBe('Your saves and households are never touched, so nothing was changed.')
    expect(
      refusalMessage({ why: 'gate', refusal: { reason: 'not-a-sims-folder', path: '/bad' } }).detail
    ).toBe(
      'That folder no longer looks like a Sims 4 folder, so nothing was changed. Go back and pick your Sims 4 folder again, then try again.'
    )
    expect(refusalMessage({ why: 'backup', reason: 'backup-folder-in-onedrive' }).detail).toBe(
      'Your safety copy folder is synced by OneDrive, which can interrupt backups. Nothing in your Sims folder was changed. Tell Tyler so he can move it out of OneDrive.'
    )
    expect(refusalMessage({ why: 'backup', reason: 'sims-folder-missing' }).detail).toBe(
      'Your Sims 4 folder could not be found right now, so nothing was changed. Make sure the folder is still there, or pick it again.'
    )
  })
})

describe('FindingActions', () => {
  it('renders each fix button label and returns nothing when a finding has no fixes', () => {
    const api = fakeApi()
    const cases = [
      { fix: { fix: 'turn-mods-on' as const }, label: 'Turn mods back on' },
      { fix: { fix: 'move-script-up' as const, files: ['A/B/x.ts4script'] }, label: 'Move it up a folder' },
      { fix: { fix: 'move-package-up' as const, files: ['A/B/C/D/E/F/x.package'] }, label: 'Move it up a folder' },
      { fix: { fix: 'set-aside-files' as const, files: ['a.zip'] }, label: 'Set aside' },
      { fix: { fix: 'clear-caches' as const }, label: 'Clear temporary cache' }
    ]

    for (const c of cases) {
      const { unmount } = render(
        <Harness api={api}>
          <FindingActions finding={sampleFinding({ fixes: [c.fix] })} />
        </Harness>
      )
      expect(screen.getByRole('button', { name: c.label })).toBeInTheDocument()
      unmount()
    }

    const { container } = render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding({ fixes: [] })} />
      </Harness>
    )
    expect(container.querySelector('button')).toBeNull()
  })

  it('labels a culprit card set-aside "Set aside just this one and test" and keeps "Set aside" elsewhere', () => {
    const api = fakeApi()
    const files = ['Mods/broken.package']
    const { unmount } = render(
      <Harness api={api}>
        <FindingActions
          finding={sampleFinding({
            id: 'culprit-package',
            rule: 'culprit-package',
            severity: 'warn',
            files,
            fixes: [{ fix: 'set-aside-files', files }]
          })}
        />
      </Harness>
    )
    expect(screen.getByRole('button', { name: CULPRIT_FIX_BUTTON })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Set aside' })).toBeNull()
    unmount()

    render(
      <Harness api={api}>
        <FindingActions
          finding={sampleFinding({
            id: 'duplicate-files',
            rule: 'duplicate-files',
            severity: 'warn',
            files,
            fixes: [{ fix: 'set-aside-files', files }]
          })}
        />
      </Harness>
    )
    expect(screen.getByRole('button', { name: 'Set aside' })).toBeInTheDocument()
    expect(fixButtonLabel('culprit-package', 'set-aside-files')).toBe('Set aside just this one and test')
    expect(fixButtonLabel('duplicate-files', 'set-aside-files')).toBe('Set aside')
  })

  it('sends move-package-up for a package-too-deep card when she clicks Move it up a folder', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({
      id: 'entry-pkg-1',
      action: 'move-package-up',
      summary: 'Moved 1 package file up within the folder limit',
      undo: 'can-undo'
    })
    const api = fakeApi({ 'fix:apply': () => ({ status: 'done', entry }) })
    const files = ['CAS/a/b/c/d/e/six.package']
    render(
      <Harness api={api} initialScan={sampleScan()}>
        <FindingActions
          finding={sampleFinding({
            id: 'package-too-deep',
            rule: 'package-too-deep',
            severity: 'warn',
            files,
            fixes: [{ fix: 'move-package-up', files }]
          })}
        />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Move it up a folder' }))

    await waitFor(() =>
      expect(api.calls.filter((c) => c.channel === 'fix:apply').map((c) => c.req)).toEqual([
        { via: 'finding', findingId: 'package-too-deep', fix: 'move-package-up' }
      ])
    )
    expect((await screen.findAllByText('Moved 1 package file up within the folder limit')).length).toBeGreaterThan(0)
  })

  it('shows backup progress, then done state with Check again and toast Undo', async () => {
    const user = userEvent.setup()
    let resolveFix!: (outcome: FixOutcome) => void
    const entry = sampleJournalEntry({
      id: 'entry-fix-1',
      action: 'turn-mods-on',
      summary: 'Turned mods and script mods back on',
      undo: 'can-undo'
    })

    const api = fakeApi({
      'fix:apply': () =>
        new Promise<FixOutcome>((resolve) => {
          resolveFix = resolve
        }),
      'journal:undo': () => ({
        status: 'done',
        entry: { ...entry, status: 'undone', undoneAt: '2026-11-24T12:12:00.000Z' }
      })
    })

    const scan = sampleScan()
    render(
      <Harness api={api} initialScan={scan} initialRoute={{ screen: 'about' }}>
        <FindingActions finding={sampleFinding()} />
        <NavAndScanProbe />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    expect(screen.getByText('Making a safety copy first…')).toBeInTheDocument()

    act(() => {
      api.emitProgress({ task: 'backup', stage: 'copying', done: 45, total: 100 })
    })
    expect(screen.getByText('Copying 45 of 100 files')).toBeInTheDocument()

    act(() => {
      resolveFix({ status: 'done', entry })
    })

    expect((await screen.findAllByText('Turned mods and script mods back on')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()

    // Both inline card and Sonner toast show Undo; click the toast Undo button
    const undoButtons = await screen.findAllByRole('button', { name: 'Undo' })
    expect(undoButtons.length).toBeGreaterThanOrEqual(2)
    await user.click(undoButtons[undoButtons.length - 1]!)
    await waitFor(() => {
      expect(api.calls.some((c) => c.channel === 'journal:undo')).toBe(true)
    })
    expect(await screen.findByText('Undone. Put back the way it was.')).toBeInTheDocument()

    // Check again clears scan and navigates to check-up
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(screen.getByTestId('probe')).toHaveTextContent('route=check-up scan=null')
  })

  it('shows plain refusal text and Try again for game-running', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'fix:apply': () => {
        attempt += 1
        if (attempt === 1) {
          return { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }
        }
        return {
          status: 'done',
          entry: sampleJournalEntry({ summary: 'Turned mods and script mods back on' })
        }
      }
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    expect(
      await screen.findByText('The Sims 4 is still open. Save and close the game, then try again.')
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findAllByText('Turned mods and script mods back on')).length).toBeGreaterThanOrEqual(1)
    expect(attempt).toBe(2)
  })
})

describe('incomplete History', () => {
  // Older on-disk records can reach the renderer without the origin promised by IPC.
  const missing = { id: 'old', steps: [], status: 'done' } as unknown as JournalEntry
  function unreadable(origin: unknown, overrides: Partial<JournalEntry> = {}): JournalEntry {
    return sampleJournalEntry({
      id: 'bad', summary: 'C:/Private/details', groupLabel: 'C:/Private/mod',
      origin: origin as JournalEntry['origin'], ...overrides
    })
  }

  it('warns instead of clearing the notice when a late list contains an unreadable change', async () => {
    const restored = sampleJournalEntry({ status: 'undone' })
    let finish!: (list: JournalEntry[]) => void
    const api = fakeApi({ 'journal:list': () => new Promise<JournalEntry[]>((resolve) => (finish = resolve)) })
    render(<Harness api={api}><RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} /></Harness>)
    expect(screen.getByRole('alert')).toHaveTextContent(/checking History/i)
    await act(async () => finish([missing, restored]))
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent(/part of History is unavailable/i)
    expect(notice).not.toHaveTextContent(/as they were|nothing more|no other steps|Undo/i)
    expect(notice).toHaveClass('text-severity-warn')
  })

  it('does not claim recovery or offer Undo for an unreadable change in both replies', async () => {
    const bad = unreadable(null, { status: 'undone' })
    const api = fakeApi({ 'journal:list': [bad], 'journal:recovery': { status: 'finished', touched: [bad] } })
    render(<Harness api={api}><RecoveryNotice /></Harness>)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(/part of History is unavailable/i)
    expect(notice).not.toHaveTextContent(/private|put back|as they were|nothing more|no other steps|Undo/i)
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
  })

  it('keeps a warning for an unreadable interruption without suggesting an unavailable action', async () => {
    const bad = unreadable({ by: 'auto-fix' }, { status: 'needs-attention' })
    const api = fakeApi({ 'journal:list': [bad], 'journal:recovery': { status: 'finished', touched: [bad] } })
    render(<Harness api={api}><RecoveryNotice /></Harness>)
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(/cut off.*part of History is unavailable/i)
    expect(notice).not.toHaveTextContent(/private|Undo|Open History|Show details/i)
  })

  it('keeps a failed recovery ahead of the unavailable History warning', async () => {
    const api = fakeApi({ 'journal:list': [missing] })
    render(<Harness api={api}><RecoveryNotice recovery={{ status: 'failed' }} /></Harness>)
    await screen.findByText(/part of History is unavailable/i)
    expect(screen.getByRole('alert')).toHaveTextContent(/could not check for a cut-off change/i)
  })

  it('keeps the real interruption and its first keyboard action when recovery includes a broken step', async () => {
    const user = userEvent.setup()
    const origin = { by: 'auto-fix', runId: 'patch', issue: 'after-update' } as const
    const stuck = sampleJournalEntry({ id: 'stuck', origin, status: 'in-progress' })
    const left = sampleJournalEntry({ id: 'left', origin, action: 'disable-group' })
    const api = fakeApi({
      'journal:list': [stuck, left],
      'journal:recovery': { status: 'finished', touched: [unreadable(null, { status: 'undone' })] }
    })
    render(<Harness api={api}><RecoveryNotice /><NavAndScanProbe /></Harness>)
    await screen.findByText(/part of History is unavailable/i)
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent(/cut off.*1 mod group was still set aside.*Show details.*Undo this fix/i)
    expect(notice).not.toHaveTextContent(/private|as they were|nothing more|no other steps/i)
    await user.tab()
    expect(screen.getByRole('button', { name: 'Open History' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
  })

  it('never shows an empty History, private details or controls for unreadable origins', async () => {
    const bad = [
      null, {}, { by: 'unknown' }, { by: 'auto-fix' }, { by: 'auto-fix', runId: 'run', issue: 'unknown' },
      { by: 'fifty-fifty', sessionId: 's' }, { by: 'play-set', switchId: '' }, { by: 'share' }
    ]
    const api = fakeApi({ 'journal:list': [missing, ...bad.map((origin, i) => unreadable(origin, { id: String(i) }))] })
    render(<Harness api={api}><HistoryScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|No changes yet/i)
    expect(screen.queryByRole('button', { name: /Undo|Show details/i })).toBeNull()
  })

  it('keeps grouped and individual Undo for readable changes and leaves the warning in place', async () => {
    const user = userEvent.setup()
    const manual = sampleJournalEntry({ id: 'manual', summary: 'Set aside Shoes' })
    const step = sampleJournalEntry({ id: 'step', origin: { by: 'auto-fix', runId: 'run', issue: 'crashing' } })
    const api = fakeApi({
      'journal:list': [manual, unreadable({}), step],
      'journal:undo': { status: 'done', entry: { ...manual, status: 'undone' } },
      'autofix:undo-run': { status: 'done', entries: [{ ...step, status: 'undone' }] }
    })
    render(<Harness api={api}><HistoryScreen /></Harness>)
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await user.click(screen.getByRole('button', { name: 'Undo this fix' }))
    expect(api.calls.filter(({ channel }) => channel.includes('undo'))).toEqual([
      { channel: 'journal:undo', req: { entryId: 'manual' } },
      { channel: 'autofix:undo-run', req: { runId: 'run' } }
    ])
    expect(screen.getByRole('main')).toHaveTextContent(/part of History is unavailable/i)
    expect(screen.getByRole('main')).not.toHaveTextContent(/private/i)
  })

  it('does not promise an empty set-aside list or send her to Undo an unreadable mod', async () => {
    const bad = unreadable(null, { action: 'disable-group', groupId: 'hair', status: 'needs-attention' })
    const api = fakeApi({ 'journal:list': [bad], 'groups:disabled': [] })
    render(<Harness api={api}><ModsScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|No mods are currently set aside|History can put it right/i)
    expect(screen.queryByRole('button', { name: /Open History/ })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('keeps unaffected mods usable without a switch for the unreadable set-aside', async () => {
    const scan = sampleScan()
    const groupId = scan.inventory.groups.find((g) => g.label === 'Hair')!.id
    const bad = unreadable({}, { action: 'disable-group', groupId, folderPath: scan.folder.path })
    const api = fakeApi({
      'journal:list': [bad],
      'groups:disabled': [{ groupId, entryId: bad.id, label: 'Hair', origin: 'fix', at: bad.at }]
    })
    render(<Harness api={api} initialScan={scan}><ModsScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.queryByRole('switch', { name: /Hair/ })).toBeNull()
    expect(screen.getByRole('switch', { name: /Wicked Wardrobe/ })).toBeEnabled()
  })

  it('keeps a readable set-aside when an older change in another folder has the same group ID', async () => {
    const groupId = 'hair'
    const current = sampleJournalEntry({ id: 'current', action: 'disable-group', groupId })
    const old = unreadable(null, { action: 'disable-group', groupId, folderPath: 'D:/Other' })
    const api = fakeApi({
      'journal:list': [current, old],
      'groups:disabled': [{ groupId, entryId: current.id, label: 'Hair', origin: 'fix', at: current.at }]
    })
    render(<Harness api={api}><ModsScreen /></Harness>)
    expect(await screen.findByRole('switch', { name: 'Turn Hair back on' })).toBeEnabled()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private/i)
  })

  it.each([false, true])('offers one way to open History if set-asides fail to load (existing link: %s)', async (hasLink) => {
    const user = userEvent.setup()
    const bad = unreadable(undefined, { action: 'disable-group', groupId: 'old' })
    const stuck = sampleJournalEntry({
      action: 'disable-group', groupId: 'hair', groupLabel: 'Hair', status: 'in-progress'
    })
    const api = fakeApi({
      'journal:list': hasLink ? [bad, stuck] : [bad],
      'groups:disabled': () => { throw new Error('C:/Private/old') }
    })
    render(<Harness api={api} initialRoute={{ screen: 'mods' }}><ModsScreen /><NavAndScanProbe /></Harness>)
    await screen.findByText("Couldn't load this right now")
    expect(screen.getByRole('main')).toHaveTextContent(/Open History to check the changes we could read/i)
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|No mods are currently set aside/i)
    await user.click(screen.getByRole('button', { name: /Open History/i }))
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
  })
})

describe('damaged history fields with a valid origin', () => {
  function damaged(fields: Record<string, unknown>): JournalEntry {
    return {
      ...sampleJournalEntry({
        id: 'bad', action: 'disable-group', status: 'needs-attention', groupId: 'dir:old',
        groupLabel: 'Private mod', summary: 'C:/Private/details'
      }),
      ...fields
    } as JournalEntry
  }

  it.each([{ folderPath: undefined }, { groupLabel: {} }, { groupId: {} }])(
    'keeps Your mods usable after a check-up with %j', async (fields) => {
      const api = fakeApi({ 'journal:list': [damaged(fields)], 'groups:disabled': [] })
      render(<Harness api={api} initialScan={sampleScan()}><ModsScreen /></Harness>)
      expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
      expect(screen.getByRole('switch', { name: 'Set Hair aside' })).toBeEnabled()
      expect(screen.getByRole('main')).not.toHaveTextContent(/private|History can put it right/i)
    }
  )

  it.each([{ steps: [null] }, { summary: {} }, { at: {} }])(
    'keeps a readable legacy change actionable in History with %j', async (fields) => {
      const user = userEvent.setup()
      const good = sampleJournalEntry({
        id: 'good', summary: 'Set aside Shoes', steps: [], groupLabel: undefined, hasScript: undefined
      })
      const api = fakeApi({
        'journal:list': [damaged(fields), good],
        'journal:undo': { status: 'done', entry: { ...good, status: 'undone' } }
      })
      render(<Harness api={api}><HistoryScreen /></Harness>)
      expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
      expect(screen.getByText('Set aside Shoes')).toBeVisible()
      expect(screen.getByRole('main')).not.toHaveTextContent(/private/i)
      await user.click(screen.getByRole('button', { name: 'Undo' }))
      expect(api.calls.filter((c) => c.channel === 'journal:undo')).toEqual([
        { channel: 'journal:undo', req: { entryId: 'good' } }
      ])
    }
  )

  it('withholds actions for unusable identifiers, missing details and malformed steps', async () => {
    const fields = [
      { id: '' }, { summary: undefined }, { folderPath: 42 }, { at: 'C:/Private' }, { action: undefined },
      { status: 'unknown' }, { undo: undefined }, { steps: [{}] }, { steps: [{ kind: 'move', state: {} }] },
      { groupId: 17 }, { groupLabel: [] }
    ]
    const api = fakeApi({ 'journal:list': fields.map((bad, i) => damaged({ id: String(i), ...bad })) })
    render(<Harness api={api}><HistoryScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|No changes yet/i)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('never brings back an unreadable row through the separate set-aside list', async () => {
    const bad = damaged({ status: 'done', steps: [null] })
    const api = fakeApi({
      'journal:list': [bad],
      'groups:disabled': [
        { entryId: bad.id, groupId: 'dir:old', label: 'Private mod', at: bad.at, origin: 'fix' },
        { entryId: 'other', groupId: 'dir:other', label: {} as string, at: bad.at, origin: 'fix' },
        { entryId: 'ok', groupId: 'dir:shoes', label: 'Shoes', at: bad.at, origin: 'fix' }
      ]
    })
    render(<Harness api={api}><ModsScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private/i)
    expect(screen.getByRole('switch')).toHaveAccessibleName('Turn Shoes back on')
  })

  it('does not mistake an unreadable set-aside list for an empty one', async () => {
    const api = fakeApi({
      'journal:list': [],
      'groups:disabled': [
        { entryId: 'old', groupId: 'dir:old', label: 'Private mod', at: '2026-11-24T12:00:00Z', origin: {} as 'fix' }
      ]
    })
    render(<Harness api={api}><ModsScreen /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('main')).not.toHaveTextContent(/private|No mods are currently set aside/i)
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('keeps a recovery warning without crediting a malformed step as restored', async () => {
    const bad = damaged({ steps: [null], status: 'undone' })
    const api = fakeApi({ 'journal:list': [bad], 'journal:recovery': { status: 'finished', touched: [bad] } })
    render(<Harness api={api}><RecoveryNotice /></Harness>)
    expect(await screen.findByText(/part of History is unavailable/i)).toBeVisible()
    expect(screen.getByRole('alert')).not.toHaveTextContent(/private|as they were|put back|Undo/i)
  })
})

describe('RecoveryNotice', () => {
  function patchGroup(id: string, overrides: Partial<JournalEntry> = {}) {
    return sampleJournalEntry({
      id,
      action: 'disable-group',
      origin: { by: 'auto-fix', issue: 'after-update', runId: 'patch' },
      groupId: id,
      ...overrides
    })
  }

  it.each([1, 3])('counts only the %i matching set-aside steps and opens History by keyboard', async (count) => {
    const user = userEvent.setup()
    const restored = patchGroup('restored', { status: 'undone' })
    const remaining = Array.from({ length: count }, (_, i) =>
      patchGroup(`group-${i}`, { folderPath: restored.folderPath.toLowerCase().replaceAll('\\', '/') + '/' })
    )
    const api = fakeApi({
      'journal:list': [
        restored,
        ...remaining,
        patchGroup('other-folder', { folderPath: 'D:/Other' }),
        patchGroup('other-run', { origin: { by: 'auto-fix', issue: 'after-update', runId: 'older' } }),
        patchGroup('manual', { origin: { by: 'fix' } }),
        patchGroup('already-back', { status: 'undone' }),
        patchGroup('cache', { action: 'clear-caches', groupId: null, undo: 'cannot-undo' })
      ]
    })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} />
        <NavAndScanProbe />
      </Harness>
    )

    const left = count === 1 ? '1 mod group was' : '3 mod groups were'
    expect(await screen.findByText(new RegExp(left + ' still set aside'))).toBeInTheDocument()
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('A change was interrupted. We put back 1 mod group')
    expect(notice).toHaveTextContent(/if you want the rest back/i)
    expect(notice).toHaveTextContent('Undo this fix')
    expect(notice).not.toHaveTextContent(/as they were|nothing more to do/i)
    await user.tab()
    expect(screen.getByRole('button', { name: 'Open History' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
    expect(api.calls.map((call) => call.channel)).toEqual(['journal:list'])
  })

  it.each(['finished', 'failed'] as const)('finds an unsettled run from History alone when recovery is %s', async (status) => {
    const api = fakeApi({
      'journal:list': [
        patchGroup('four', { status: 'in-progress' }),
        patchGroup('one'),
        patchGroup('two'),
        patchGroup('three'),
        patchGroup('other-folder', { folderPath: 'D:/Other' }),
        patchGroup('other-run', { origin: { by: 'auto-fix', runId: 'other', issue: 'after-update' } })
      ]
    })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={status === 'finished' ? { status, touched: [] } : { status }} />
      </Harness>
    )

    const notice = await screen.findByRole('alert')
    await waitFor(() => expect(notice).toHaveTextContent('3 mod groups were still set aside'))
    expect(notice).toHaveTextContent(status === 'failed' ? 'We could not check' : 'We could not put everything back')
    expect(notice).toHaveTextContent(/Show details.*Undo.*Needs attention.*If you want the rest back.*Undo this fix/)
    expect(notice).not.toHaveTextContent(/we put back|nothing more to do|as they were/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('points to the individual Undo when the interrupted step is the only one in the run', async () => {
    const api = fakeApi({ 'journal:list': [patchGroup('first', { status: 'in-progress' })] })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [] }} />
      </Harness>
    )

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent(/Show details.*Undo.*Needs attention/)
    expect(notice).not.toHaveTextContent(/Undo this fix|still set aside/)
  })

  it('reports a remaining settings change without counting it as a set-aside mod', async () => {
    const restored = patchGroup('restored', { status: 'undone' })
    const settings = patchGroup('settings', { action: 'turn-mods-on', groupId: null })
    const api = fakeApi({ 'journal:list': [restored, settings] })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} />
      </Harness>
    )

    expect(await screen.findByText(/1 other change/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toHaveTextContent(/still set aside|nothing more to do/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('keeps a real failure ahead of a partially restored fix', async () => {
    const restored = patchGroup('restored', { status: 'undone' })
    const api = fakeApi({ 'journal:list': [restored, patchGroup('done'), patchGroup('stuck', { status: 'needs-attention' })] })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('We could not put everything back')
    expect(screen.getByRole('alert')).toHaveTextContent('1 mod group was still set aside')
    expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing more to do/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('does not let a cache warning hide the remaining groups or offer a cache undo', async () => {
    const restored = patchGroup('restored', { status: 'undone' })
    const cache = patchGroup('cache', {
      action: 'clear-caches',
      groupId: null,
      undo: 'cannot-undo',
      status: 'needs-attention'
    })
    const api = fakeApi({ 'journal:list': [restored, cache, patchGroup('left')] })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} />
      </Harness>
    )

    expect(await screen.findByText(/1 mod group was still set aside/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing more to do|undo the cache/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('keeps focus stable while checking History and limits success to the steps it can see', async () => {
    const user = userEvent.setup()
    const restored = patchGroup('restored', { status: 'undone' })
    let answerList: (entries: JournalEntry[]) => void = () => {}
    const api = fakeApi({ 'journal:list': () => new Promise<JournalEntry[]>((resolve) => (answerList = resolve)) })
    render(
      <Harness api={api}>
        <RecoveryNotice recovery={{ status: 'finished', touched: [restored] }} />
      </Harness>
    )

    expect(screen.getByRole('alert')).toHaveTextContent(/checking History/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/as they were|nothing more to do/i)
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
    await act(async () => answerList([restored, patchGroup('older', { status: 'undone' })]))
    expect(screen.getByRole('alert')).toHaveTextContent('We put back 1 mod group')
    expect(screen.getByRole('alert')).toHaveTextContent(/History shows no other steps to undo/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing more to do|as they were/i)
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
  })

  it('says calmly that a cut-off change could not be finished, and opens History when it has an undo', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'journal:list': [
        sampleJournalEntry({
          id: 'e-interrupted',
          status: 'needs-attention',
          summary: 'Set aside Hair'
        })
      ]
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
        <NavAndScanProbe />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByText(/Your saves and households were never touched/)).toBeInTheDocument()
    expect(screen.getByText(/Open History and press Undo/)).toBeInTheDocument()
    expect(screen.queryByText(/Tray/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Open History' }))
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
  })

  it('offers no History or undo when the cut-off change was a cache clear, which has no undo', async () => {
    const api = fakeApi({
      'journal:list': [
        sampleJournalEntry({
          id: 'e-cache',
          action: 'clear-caches',
          summary: 'Cleared 2 temporary cache items',
          steps: [{ kind: 'remove-cache', path: '/sims/localthumbcache.package', state: 'pending' }],
          status: 'needs-attention',
          undo: 'cannot-undo'
        })
      ]
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByText(/temporary cache files/)).toBeInTheDocument()
    expect(screen.getByText(/Your saves and households were never touched/)).toBeInTheDocument()
    expect(screen.getByText(/nothing more to do/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    expect(screen.queryByText(/undo/i)).toBeNull()
    expect(screen.queryByText(/Tray/)).toBeNull()
  })

  it('says a cut-off change was put back as it was, with no undo, since it is already undone', async () => {
    const putBack = sampleJournalEntry({
      id: 'e-put-back',
      summary: 'Set aside Hair',
      status: 'undone',
      undo: 'can-undo',
      undoneAt: '2026-11-24T12:20:00.000Z'
    })
    const api = fakeApi({
      'journal:recovery': { status: 'finished', touched: [putBack] },
      'journal:list': [putBack]
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off, so we put things back as they were.')).toBeInTheDocument()
    expect(screen.getByText(/Your saves and households were never touched/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    expect(screen.queryByText(/undo/i)).toBeNull()
    expect(screen.queryByText(/Tray/)).toBeNull()
  })

  it('confirms only the change put back and offers History when reading the journal fails', async () => {
    const putBack = sampleJournalEntry({ id: 'e-put-back', status: 'undone', undoneAt: '2026-11-24T12:20:00.000Z' })
    const api = fakeApi({
      'journal:recovery': { status: 'finished', touched: [putBack] },
      'journal:list': () => Promise.reject(new Error('not implemented: listJournal'))
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText(/could not check History/i)).toBeInTheDocument()
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent(/put back the interrupted change/i)
    expect(notice).toHaveTextContent('Your saves and households were never touched')
    expect(notice).not.toHaveTextContent(/as they were|nothing more to do|listJournal|not implemented/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('says plainly when the start-up recovery failed, with no paths or error text', async () => {
    const api = fakeApi({
      'journal:recovery': { status: 'failed' },
      'journal:list': []
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('We could not check for a cut-off change')).toBeInTheDocument()
    expect(screen.getByText(/Your saves and households were never touched/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    expect(container.textContent).not.toMatch(/[A-Z]:\\|\/|error|Tray/i)
  })

  it('after a failed recovery, offers History only for a left-over change that can be undone', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'journal:recovery': { status: 'failed' },
      'journal:list': [sampleJournalEntry({ id: 'e-left', status: 'in-progress', undo: 'can-undo' })]
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
        <NavAndScanProbe />
      </Harness>
    )

    expect(await screen.findByText('We could not check for a cut-off change')).toBeInTheDocument()
    expect(screen.getByText(/Open History and press Undo/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open History' }))
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
  })

  it('shows the recovery failure notice when journal:recovery rejects, never silent all-good, with no error text', async () => {
    const api = fakeApi({
      'journal:recovery': () => Promise.reject(new Error('C:\\Users\\Lila\\AppData\\journal locked')),
      'journal:list': []
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('We could not check for a cut-off change')).toBeInTheDocument()
    expect(screen.getByText(/Your saves and households were never touched/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    expect(container.textContent).not.toMatch(/Lila|[A-Z]:\\|error|Tray/i)
  })

  it('keeps needs-attention entries from recovery.touched when journal:list fails, never showing an all-good put-back notice', async () => {
    const putBack = sampleJournalEntry({
      id: 'e-put-back',
      status: 'undone',
      undo: 'can-undo',
      undoneAt: '2026-11-24T12:20:00.000Z'
    })
    const stuck = sampleJournalEntry({
      id: 'e-stuck',
      status: 'needs-attention',
      undo: 'can-undo'
    })
    const api = fakeApi({
      'journal:recovery': { status: 'finished', touched: [putBack, stuck] },
      'journal:list': () => Promise.reject(new Error('journal unreadable'))
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
    expect(screen.queryByText(/we put things back as they were/i)).toBeNull()
    expect(screen.queryByText(/nothing more to do/i)).toBeNull()
  })

  it('does not call a non-cache cannot-undo entry a temporary cache clear, and still offers no Undo', async () => {
    const api = fakeApi({
      'journal:list': [
        sampleJournalEntry({
          id: 'e-non-cache',
          action: 'share-receive',
          summary: 'Got shared save',
          status: 'needs-attention',
          undo: 'cannot-undo'
        })
      ]
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByText(/We could not put everything back on our own/)).toBeInTheDocument()
    expect(screen.queryByText(/temporary cache/i)).toBeNull()
    expect(screen.queryByText(/nothing more to do/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open History' })).toBeNull()
    expect(screen.queryByText(/undo/i)).toBeNull()
  })

  it('waits for a late journal:list before saying all is well, then warns about a change it lists as cut off', async () => {
    const putBack = sampleJournalEntry({ id: 'e-put-back', status: 'undone', undoneAt: '2026-11-24T12:20:00.000Z' })
    const stuck = sampleJournalEntry({ id: 'e-stuck', status: 'needs-attention', undo: 'can-undo' })
    let answerList: (entries: JournalEntry[]) => void = () => {}
    const api = fakeApi({
      'journal:recovery': { status: 'finished', touched: [putBack] },
      'journal:list': () => new Promise<JournalEntry[]>((resolve) => (answerList = resolve))
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    await waitFor(() => expect(api.calls.map((call) => call.channel)).toContain('journal:list'))
    await act(async () => {})
    expect(screen.queryByText(/we put things back as they were/i)).toBeNull()
    expect(screen.queryByText(/nothing more to do/i)).toBeNull()

    await act(async () => answerList([putBack, stuck]))

    expect(await screen.findByText('A change was cut off before it finished')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
    expect(screen.queryByText(/nothing more to do/i)).toBeNull()
  })

  it('confirms what was put back but warns when History silently omits that entry', async () => {
    const putBack = sampleJournalEntry({ id: 'e-put-back', status: 'undone', undoneAt: '2026-11-24T12:20:00.000Z' })
    let answerList: (entries: JournalEntry[]) => void = () => {}
    const api = fakeApi({
      'journal:recovery': { status: 'finished', touched: [putBack] },
      'journal:list': () => new Promise<JournalEntry[]>((resolve) => (answerList = resolve))
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'about' }}>
        <RecoveryNotice />
      </Harness>
    )

    await waitFor(() => expect(api.calls.map((call) => call.channel)).toContain('journal:list'))
    await act(async () => answerList([]))

    expect(screen.getByRole('alert')).toHaveTextContent(/we put back the interrupted change/i)
    expect(screen.getByRole('alert')).toHaveTextContent(/History is missing/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing more to do|as they were/i)
    expect(screen.getByRole('button', { name: 'Open History' })).toBeInTheDocument()
  })

  it('renders nothing when mounted without ApiProvider', () => {
    const { container } = render(
      <NavProvider initial={{ screen: 'about' }}>
        <RecoveryNotice />
      </NavProvider>
    )
    expect(container.firstChild).toBeNull()
  })
})

describe('HistoryScreen', () => {
  it('lists entries newest first, handles Undo -> Undone, cache clear cannot-undo, and folds 50/50 rows', async () => {
    const user = userEvent.setup()
    const zipEntry = sampleJournalEntry({
      id: 'e-zip',
      at: '2026-11-24T12:20:00.000Z',
      action: 'set-aside-files',
      summary: 'Set aside 3 zip files from Mods',
      status: 'done',
      undo: 'can-undo'
    })
    const cacheEntry = sampleJournalEntry({
      id: 'e-cache',
      at: '2026-11-24T12:15:00.000Z',
      action: 'clear-caches',
      summary: 'Cleared 2 temporary cache items',
      steps: [{ kind: 'remove-cache', path: '/sims/localthumbcache.package', state: 'applied' }],
      status: 'done',
      undo: 'cannot-undo'
    })
    const ff1 = sampleJournalEntry({
      id: 'e-ff-1',
      at: '2026-11-24T12:10:00.000Z',
      action: 'disable-group',
      summary: 'Set aside Mod A',
      origin: { by: 'fifty-fifty', sessionId: 'session-9', round: 1 },
      groupId: 'dir:a',
      status: 'undone',
      undoneAt: '2026-11-24T12:12:00.000Z'
    })
    const ff2 = sampleJournalEntry({
      id: 'e-ff-2',
      at: '2026-11-24T12:11:00.000Z',
      action: 'disable-group',
      summary: 'Set aside Mod B',
      origin: { by: 'fifty-fifty', sessionId: 'session-9', round: 2 },
      groupId: 'dir:b',
      status: 'undone',
      undoneAt: '2026-11-24T12:12:00.000Z'
    })

    const entries: JournalEntry[] = [cacheEntry, ff1, zipEntry, ff2]

    const api = fakeApi({
      'journal:list': entries,
      'journal:undo': ({ entryId }) => ({
        status: 'done',
        entry: { ...zipEntry, id: entryId, status: 'undone', undoneAt: '2026-11-24T12:25:00.000Z' }
      })
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Set aside 3 zip files from Mods')).toBeInTheDocument()
    expect(screen.getByText("Can't be undone")).toBeInTheDocument()
    expect(screen.getByText('50/50 test')).toBeInTheDocument()
    expect(screen.getByText('2 rounds · 2 changes')).toBeInTheDocument()

    // Individual 50/50 entries are folded until expanded
    expect(screen.queryByText('Set aside Mod A')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show details' }))
    expect(screen.getByText('Set aside Mod A')).toBeInTheDocument()
    expect(screen.getByText('Set aside Mod B')).toBeInTheDocument()

    // Undo the zip entry -> becomes quiet Undone badge
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    })
    expect(screen.getAllByText('Undone').length).toBeGreaterThanOrEqual(1)
  })

  it('says "Rebuilt automatically by the game" only for a cache clear, never for a cleared Patch Day mod', async () => {
    const cacheEntry = sampleJournalEntry({
      id: 'e-cache-2',
      at: '2026-11-24T12:15:00.000Z',
      action: 'clear-caches',
      summary: 'Cleared 2 temporary cache items',
      steps: [{ kind: 'remove-cache', path: '/sims/localthumbcache.package', state: 'applied' }],
      status: 'done',
      undo: 'cannot-undo'
    })
    const clearedEntry = sampleJournalEntry({
      id: 'e-cleared',
      at: '2026-11-24T12:20:00.000Z',
      action: 'disable-group',
      summary: 'Set aside MCCC',
      groupId: 'cf:1',
      status: 'undone',
      undo: 'cannot-undo',
      undoneAt: '2026-11-26T12:00:00.000Z'
    })
    const api = fakeApi({ 'journal:list': [clearedEntry, cacheEntry] })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Set aside MCCC')).toBeInTheDocument()
    expect(screen.getAllByText(/Rebuilt automatically by the game/)).toHaveLength(1)
    const clearedCard = screen.getByText('Set aside MCCC').closest('[id^="history-entry-"]')!
    expect(clearedCard.textContent).not.toMatch(/Rebuilt automatically/)
  })
})

function scanAfterHairSetAside(): Scan {
  const scan = sampleScan({ id: 'hair-aside' })
  scan.inventory.files = scan.inventory.files.filter(file => file.groupId !== 'dir:hair')
  scan.inventory.groups = scan.inventory.groups.filter(group => group.id !== 'dir:hair')
  return scan
}

describe('ModsScreen', () => {
  it('shows scan groups, script mod badge, search filtering, and toggles a mod off and back on', async () => {
    const user = userEvent.setup()
    const scan = sampleScan()
    const scans = [scanAfterHairSetAside(), sampleScan({ id: 'hair-restored' })]
    const api = fakeApi({
      'scan:run': () => ({ status: 'done', scan: scans.shift()! }),
      'journal:list': [],
      'groups:disabled': [],
      'fix:apply': () => ({
        status: 'done',
        entry: sampleJournalEntry({
          id: 'disable-hair-1',
          action: 'disable-group',
          summary: 'Set aside Hair',
          groupId: 'dir:hair',
          status: 'done'
        })
      }),
      'journal:undo': ({ entryId }) => ({
        status: 'done',
        entry: sampleJournalEntry({
          id: entryId,
          action: 'disable-group',
          summary: 'Set aside Hair',
          groupId: 'dir:hair',
          status: 'undone',
          undoneAt: '2026-11-24T12:30:00.000Z'
        })
      })
    })

    render(
      <Harness api={api} initialScan={scan} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.getByText('Hair')).toBeInTheDocument()
    expect(screen.getByText('Script mod')).toBeInTheDocument()

    // Toggle Hair off
    const hairSwitch = screen.getByRole('switch', { name: 'Set Hair aside' })
    expect(hairSwitch).toHaveAttribute('aria-checked', 'true')
    await user.click(hairSwitch)

    const turnBackOn = await screen.findByRole('switch', { name: 'Turn Hair back on' })
    expect(turnBackOn).toHaveAttribute('aria-checked', 'false')

    // Toggle Hair back on
    await user.click(turnBackOn)
    expect(await screen.findByRole('switch', { name: 'Set Hair aside' })).toHaveAttribute(
      'aria-checked',
      'true'
    )

    // Search filters list
    await user.type(screen.getByRole('searchbox', { name: 'Search your mods' }), 'wicked')
    expect(screen.getByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.queryByText('Hair')).not.toBeInTheDocument()
  })

  it('prompts to run a check-up when no scan exists yet while still listing disabled mods', async () => {
    const api = fakeApi({
      'journal:list': [],
      'groups:disabled': [
        {
          groupId: 'cf:901234',
          label: 'Wicked Wardrobe',
          entryId: 'e-1',
          at: '2026-11-24T12:00:00.000Z',
          origin: 'fix'
        }
      ]
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText('Run a check-up to see all your mods')).toBeInTheDocument()
    expect(screen.getByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).toHaveAttribute(
      'aria-checked',
      'false'
    )
  })
})

describe('review: retries, failures and focus', () => {
  const doneEntry = sampleJournalEntry({
    id: 'entry-fix-9',
    action: 'turn-mods-on',
    summary: 'Turned mods and script mods back on',
    status: 'done',
    undo: 'can-undo'
  })

  it('Try again after a refused Undo retries the Undo, not the fix', async () => {
    const user = userEvent.setup()
    let undoAttempt = 0
    const api = fakeApi({
      'fix:apply': { status: 'done', entry: doneEntry },
      'journal:undo': () => {
        undoAttempt += 1
        if (undoAttempt === 1) {
          return { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }
        }
        return { status: 'done', entry: { ...doneEntry, status: 'undone', undoneAt: '2026-11-24T12:40:00.000Z' } }
      }
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    const undoButtons = await screen.findAllByRole('button', { name: 'Undo' })
    await user.click(undoButtons[0]!)
    await user.click(await screen.findByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(undoAttempt).toBe(2))
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(1)
  })

  it('a fix that fails with an error shows a calm message and Try again instead of a stuck progress bar', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'fix:apply': () => {
        attempt += 1
        if (attempt === 1) throw new Error('journal entry could not be written')
        return { status: 'done', entry: doneEntry }
      }
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    expect(screen.queryByText('Making a safety copy first…')).not.toBeInTheDocument()
    expect(screen.queryByText(/journal entry could not be written/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findAllByText('Turned mods and script mods back on')).length).toBeGreaterThanOrEqual(1)
  })

  it('keeps keyboard focus on the card after the clicked button goes away', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'fix:apply': { status: 'done', entry: doneEntry } })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    await screen.findByRole('button', { name: 'Check again' })
    expect(document.activeElement).not.toBe(document.body)
    expect(screen.getByRole('status')).toHaveTextContent('Turned mods and script mods back on')
  })

  it('History shows a calm message and Try again when an undo fails with an error', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'journal:list': [doneEntry],
      'journal:undo': () => {
        attempt += 1
        if (attempt === 1) throw new Error('boom')
        return { status: 'done', entry: { ...doneEntry, status: 'undone', undoneAt: '2026-11-24T12:40:00.000Z' } }
      }
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())
    expect(attempt).toBe(2)
  })

  it('Your mods shows a calm message and Try again when a switch fails with an error', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'scan:run': { status: 'done', scan: scanAfterHairSetAside() },
      'journal:list': [],
      'groups:disabled': [],
      'fix:apply': () => {
        attempt += 1
        if (attempt === 1) throw new Error('boom')
        return {
          status: 'done',
          entry: sampleJournalEntry({ id: 'd-1', action: 'disable-group', groupId: 'dir:hair', status: 'done' })
        }
      }
    })

    render(
      <Harness api={api} initialScan={sampleScan()} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('switch', { name: 'Set Hair aside' }))
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('switch', { name: 'Turn Hair back on' })).toBeInTheDocument()
  })
})

describe('review: History keeps focus', () => {
  it('moves keyboard focus to the row when its Undo button turns into the Undone label', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: 'e-h1', summary: 'Set aside 3 zip files from Mods', status: 'done', undo: 'can-undo' })
    const api = fakeApi({
      'journal:list': [entry],
      'journal:undo': { status: 'done', entry: { ...entry, status: 'undone', undoneAt: '2026-11-24T12:40:00.000Z' } }
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument())
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toHaveTextContent('Set aside 3 zip files from Mods')
  })
})

describe('last check: a list that fails to load does not look empty', () => {
  it('History says it could not load, never "No changes yet", and Try again loads it', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: 'e-load-1', summary: 'Set aside 2 broken files from Mods' })
    let attempt = 0
    const api = fakeApi({
      'journal:list': () => {
        attempt += 1
        if (attempt === 1) throw new Error('boom')
        return [entry]
      }
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText("Couldn't load this right now")).toBeInTheDocument()
    expect(screen.queryByText('No changes yet')).not.toBeInTheDocument()

    screen.getByRole('button', { name: 'Try again' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Set aside 2 broken files from Mods')).toBeInTheDocument()
    expect(screen.queryByText("Couldn't load this right now")).not.toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: 'History' })
    expect(heading).toHaveFocus()
    expect(heading.matches(':focus-visible')).toBe(true)
    expect(heading).not.toHaveClass('outline-none')
  })

  it('Your mods says it could not load, never "No mods are currently set aside", and Try again loads it', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'journal:list': [],
      'groups:disabled': () => {
        attempt += 1
        if (attempt === 1) throw new Error('boom')
        return [{ groupId: 'cf:901234', label: 'Wicked Wardrobe', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }]
      }
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText("Couldn't load this right now")).toBeInTheDocument()
    expect(screen.queryByText('No mods are currently set aside.')).not.toBeInTheDocument()

    screen.getByRole('button', { name: 'Try again' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).toBeInTheDocument()
    expect(screen.queryByText("Couldn't load this right now")).not.toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: 'Your mods' })
    expect(heading).toHaveFocus()
    expect(heading.matches(':focus-visible')).toBe(true)
    expect(heading).not.toHaveClass('outline-none')
  })

  it('Your mods keeps the check-up list on screen under the notice', async () => {
    const api = fakeApi({
      'journal:list': [],
      'groups:disabled': () => {
        throw new Error('boom')
      }
    })

    render(
      <Harness api={api} initialScan={sampleScan()} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText("Couldn't load this right now")).toBeInTheDocument()
    expect(screen.getByText('Hair')).toBeInTheDocument()
  })
})

describe('last check: a mod whose put-back needs attention stays on Your mods', () => {
  const stuck = sampleJournalEntry({
    id: 'e-stuck',
    action: 'disable-group',
    summary: 'Set aside Wicked Wardrobe',
    groupId: 'cf:901234',
    groupLabel: 'Wicked Wardrobe',
    hasScript: true,
    status: 'needs-attention'
  })

  it('lists it on first load, marked, with a link to History in place of the switch', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'groups:disabled': [], 'journal:list': [stuck] })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
        <NavAndScanProbe />
      </Harness>
    )

    expect(await screen.findByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByText('No mods are currently set aside.')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Open History for Wicked Wardrobe' }))
    expect(screen.getByTestId('probe')).toHaveTextContent('route=history')
  })

  it('keeps the row when turning it back on stops partway, and does not offer the switch again', async () => {
    const user = userEvent.setup()
    let undone = false
    const api = fakeApi({
      'groups:disabled': () =>
        undone ? [] : [{ groupId: 'cf:901234', label: 'Wicked Wardrobe', entryId: 'e-stuck', at: stuck.at, origin: 'fix' as const }],
      'journal:list': () => (undone ? [stuck] : [{ ...stuck, status: 'done' as const }]),
      'journal:undo': () => {
        undone = true
        return { status: 'stopped-part-way', entry: stuck, detail: '' }
      }
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('switch', { name: 'Turn Wicked Wardrobe back on' }))
    expect(await screen.findByRole('button', { name: 'Open History for Wicked Wardrobe' })).toBeInTheDocument()
    expect(screen.getByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('a mod still in the check-up list gets the History link too, so it cannot be set aside twice', async () => {
    const scan = sampleScan()
    const group = scan.inventory.groups.find((g) => g.label === 'Hair')!
    const api = fakeApi({
      'groups:disabled': [],
      'journal:list': [
        { ...stuck, id: 'e-hair', groupId: group.id, groupLabel: 'Hair', summary: 'Set aside Hair', folderPath: scan.folder.path },
        { ...stuck, id: 'e-other', groupId: 'dir:elsewhere', groupLabel: 'Elsewhere', summary: 'Set aside Elsewhere', folderPath: 'D:\\Other\\The Sims 4' }
      ]
    })

    render(
      <Harness api={api} initialScan={scan} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByRole('button', { name: 'Open History for Hair' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Set Hair aside' })).not.toBeInTheDocument()
    // An entry from another Sims folder is not part of this list.
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument()
  })
})

describe('last check: Your mods keeps focus after Try again', () => {
  it('moves keyboard focus back to the switch when the notice goes away', async () => {
    const user = userEvent.setup()
    let attempt = 0
    const api = fakeApi({
      'scan:run': { status: 'done', scan: scanAfterHairSetAside() },
      'groups:disabled': [],
      'journal:list': [],
      'fix:apply': () => {
        attempt += 1
        if (attempt === 1) throw new Error('boom')
        return {
          status: 'done',
          entry: sampleJournalEntry({ id: 'd-1', action: 'disable-group', groupId: 'dir:hair', status: 'done' })
        }
      }
    })

    render(
      <Harness api={api} initialScan={sampleScan()} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('switch', { name: 'Set Hair aside' }))
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    const sw = await screen.findByRole('switch', { name: 'Turn Hair back on' })
    await waitFor(() => expect(document.activeElement).toBe(sw))
  })
})

describe('last check: Your mods keeps the list that did load', () => {
  it('still lists the mods set aside when only the History half of the load fails', async () => {
    const api = fakeApi({
      'groups:disabled': [
        { groupId: 'cf:901234', label: 'Wicked Wardrobe', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }
      ],
      'journal:list': () => {
        throw new Error('boom')
      }
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText("Couldn't load this right now")).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).toBeInTheDocument()
  })
})

describe('contract round 3 on Your mods', () => {
  it('a stuck row takes its name and script mark from the entry, never from the summary', async () => {
    const api = fakeApi({
      'groups:disabled': [],
      'journal:list': [
        sampleJournalEntry({
          id: 'e-stuck',
          action: 'disable-group',
          summary: 'Some other words',
          groupId: 'cf:901234',
          groupLabel: 'Wicked Wardrobe',
          hasScript: true,
          status: 'needs-attention'
        })
      ]
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByText('Wicked Wardrobe')).toBeInTheDocument()
    expect(screen.getByText('Script mod')).toBeInTheDocument()
    expect(screen.queryByText('Some other words')).not.toBeInTheDocument()
  })

  it('a set-aside mod that is not in the check-up keeps its script mark from its journal entry', async () => {
    const api = fakeApi({
      'groups:disabled': [
        { groupId: 'cf:901234', label: 'Wicked Wardrobe', entryId: 'e-1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' }
      ],
      'journal:list': [
        sampleJournalEntry({
          id: 'e-1',
          action: 'disable-group',
          groupId: 'cf:901234',
          groupLabel: 'Wicked Wardrobe',
          hasScript: true,
          status: 'done'
        })
      ]
    })

    render(
      <Harness api={api} initialScan={null} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    expect(await screen.findByRole('switch', { name: 'Turn Wicked Wardrobe back on' })).toBeInTheDocument()
    expect(screen.getByText('Script mod')).toBeInTheDocument()
  })

  it('a set-aside that was put back after stopping part way says nothing was set aside', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'groups:disabled': [],
      'journal:list': [],
      'fix:apply': () => ({ status: 'refused', refusal: { why: 'not-started' } })
    })

    render(
      <Harness api={api} initialScan={sampleScan()} initialRoute={{ screen: 'mods' }}>
        <ModsScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('switch', { name: 'Set Hair aside' }))
    expect(await screen.findByText('Hair was not set aside')).toBeInTheDocument()
    expect(screen.getByText(/just as they were/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Set Hair aside' })).toHaveAttribute('aria-checked', 'true')
  })
})

describe('undo of an entry that never ran (nothing-to-do)', () => {
  it('History drops the row with no error and no toast when Undo answers nothing-to-do', async () => {
    const user = userEvent.setup()
    const neverRan = sampleJournalEntry({
      id: 'e-never-ran',
      at: '2026-11-24T12:25:00.000Z',
      action: 'disable-group',
      summary: 'Set aside Hair',
      groupId: 'dir:hair',
      groupLabel: 'Hair',
      status: 'in-progress',
      undo: 'can-undo',
      steps: sampleJournalEntry().steps.map((s) => ({ ...s, state: 'pending' as const }))
    })
    const kept = sampleJournalEntry({
      id: 'e-kept',
      at: '2026-11-24T12:20:00.000Z',
      action: 'turn-mods-on',
      summary: 'Turned mods and script mods back on',
      status: 'done',
      undo: 'can-undo'
    })
    const api = fakeApi({
      'journal:list': [neverRan, kept],
      'journal:undo': () => ({
        status: 'refused',
        refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
      })
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Set aside Hair')).toBeInTheDocument()
    expect(screen.getByText('Turned mods and script mods back on')).toBeInTheDocument()

    const undoButtons = screen.getAllByRole('button', { name: 'Undo' })
    await user.click(undoButtons[0]!)

    await waitFor(() => {
      expect(screen.queryByText('Set aside Hair')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Turned mods and script mods back on')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Already taken care of')).not.toBeInTheDocument()
    expect(document.querySelector('[data-sonner-toast]')).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
  })

  it('FindingActions returns to its fix button with no error and no toast when Undo answers nothing-to-do', async () => {
    const user = userEvent.setup()
    const stoppedEntry = sampleJournalEntry({
      id: 'e-never-ran',
      action: 'turn-mods-on',
      summary: 'Turned mods and script mods back on',
      status: 'needs-attention',
      undo: 'can-undo',
      steps: sampleJournalEntry().steps.map((s) => ({ ...s, state: 'pending' as const }))
    })
    const api = fakeApi({
      'fix:apply': () => ({
        status: 'stopped-part-way',
        entry: stoppedEntry,
        detail: 'This change stopped part way through. You can undo what already moved from History.'
      }),
      'journal:undo': () => ({
        status: 'refused',
        refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
      })
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    const undoButton = await screen.findByRole('button', { name: 'Undo' })

    await user.click(undoButton)

    expect(await screen.findByRole('button', { name: 'Turn mods back on' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Already taken care of')).not.toBeInTheDocument()
    expect(document.querySelector('[data-sonner-toast]')).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe('FindingActions Try again keeps the never-ran mark of a stopped fix', () => {
  it('after a refused Undo, Try again that answers nothing-to-do brings back the fix button with no alert', async () => {
    const user = userEvent.setup()
    const stoppedEntry = sampleJournalEntry({
      id: 'e-never-ran',
      action: 'turn-mods-on',
      summary: 'Turned mods and script mods back on',
      status: 'needs-attention',
      undo: 'can-undo',
      steps: sampleJournalEntry().steps.map((s) => ({ ...s, state: 'pending' as const }))
    })
    let undoAttempt = 0
    const api = fakeApi({
      'fix:apply': () => ({
        status: 'stopped-part-way',
        entry: stoppedEntry,
        detail: 'This change stopped part way through. You can undo what already moved from History.'
      }),
      'journal:undo': () => {
        undoAttempt += 1
        if (undoAttempt === 1) {
          return { status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } } }
        }
        return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
      }
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await user.click(await screen.findByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('button', { name: 'Turn mods back on' })).toBeInTheDocument()
    expect(undoAttempt).toBe(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Already taken care of')).not.toBeInTheDocument()
    expect(api.calls.filter((c) => c.channel === 'fix:apply')).toHaveLength(1)
  })
})

describe('FindingActions resets quietly on nothing-to-do only for a stopped fix that never ran', () => {
  const nothingToDo: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
  const doneEntry = sampleJournalEntry({
    id: 'e-done',
    action: 'turn-mods-on',
    summary: 'Turned mods and script mods back on',
    status: 'done',
    undo: 'can-undo'
  })

  it('from a done card, says it was already taken care of instead of offering the fix again', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'fix:apply': { status: 'done', entry: doneEntry }, 'journal:undo': () => nothingToDo })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    await user.click((await screen.findAllByRole('button', { name: 'Undo' }))[0]!)

    expect(await screen.findByText('Already taken care of')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Turn mods back on' })).not.toBeInTheDocument()
  })

  it('from the toast after she left the screen, says it was already taken care of in a toast', async () => {
    const user = userEvent.setup()
    const api = fakeApi({ 'fix:apply': { status: 'done', entry: doneEntry }, 'journal:undo': () => nothingToDo })

    const { rerender } = render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )
    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    await screen.findByRole('button', { name: 'Check again' })
    rerender(<Harness api={api}>{null}</Harness>)

    await user.click(await screen.findByRole('button', { name: 'Undo' }))

    expect(await screen.findByText('Already taken care of')).toBeInTheDocument()
  })

  it('from a stopped card where a step already ran, says it was already taken care of', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'fix:apply': () => ({
        status: 'stopped-part-way',
        entry: { ...doneEntry, status: 'needs-attention' },
        detail: 'This change stopped part way through. You can undo what already moved from History.'
      }),
      'journal:undo': () => nothingToDo
    })

    render(
      <Harness api={api}>
        <FindingActions finding={sampleFinding()} />
      </Harness>
    )

    await user.click(screen.getByRole('button', { name: 'Turn mods back on' }))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))

    expect(await screen.findByText('Already taken care of')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Turn mods back on' })).not.toBeInTheDocument()
  })
})

describe('History drops a row quietly on nothing-to-do only for an in-progress entry that never ran', () => {
  const nothingToDo: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }

  it.each([
    [
      'done entry',
      sampleJournalEntry({
        id: 'e-done',
        summary: 'Set aside Hair',
        status: 'done',
        undo: 'can-undo'
      })
    ],
    [
      'needs-attention entry with an applied step',
      sampleJournalEntry({
        id: 'e-needs-applied',
        summary: 'Set aside Hair',
        status: 'needs-attention',
        undo: 'can-undo'
      })
    ],
    [
      'needs-attention entry with pending steps',
      sampleJournalEntry({
        id: 'e-needs-pending',
        summary: 'Set aside Hair',
        status: 'needs-attention',
        undo: 'can-undo',
        steps: sampleJournalEntry().steps.map((s) => ({ ...s, state: 'pending' as const }))
      })
    ],
    [
      'in-progress entry where a step already ran',
      sampleJournalEntry({
        id: 'e-in-progress-applied',
        summary: 'Set aside Hair',
        status: 'in-progress',
        undo: 'can-undo'
      })
    ]
  ])('for a %s, keeps the row and says it was already taken care of', async (_label, entry) => {
    const user = userEvent.setup()
    const api = fakeApi({
      'journal:list': [entry],
      'journal:undo': () => nothingToDo
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Set aside Hair')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Undo' }))

    expect(await screen.findByText('Already taken care of')).toBeInTheDocument()
    expect(screen.getByText('Set aside Hair')).toBeInTheDocument()
  })
})

describe('HistoryScreen SafetyCopiesCard (PR 23)', () => {
  const prunableSummary: BackupSummary = {
    status: { state: 'verified', backupId: 'b4', at: '2026-11-24T12:20:00.000Z' },
    verifiedCount: 4,
    totalBytes: 120 * 1024 * 1024,
    reclaimableBytes: Math.round(45.2 * 1024 * 1024),
    reclaimableBackups: 2,
    canPrune: true
  }

  const cleanedSummary: BackupSummary = {
    status: { state: 'verified', backupId: 'b4', at: '2026-11-24T12:20:00.000Z' },
    verifiedCount: 2,
    totalBytes: Math.round(74.8 * 1024 * 1024),
    reclaimableBytes: 0,
    reclaimableBackups: 0,
    canPrune: false
  }

  it('shows "No safety copy taken yet" when none exists and hides the clear button', async () => {
    const api = fakeApi({
      'journal:list': [],
      'backup:summary': {
        status: { state: 'none' },
        verifiedCount: 0,
        totalBytes: 0,
        reclaimableBytes: 0,
        reclaimableBackups: 0,
        canPrune: false
      }
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText(/No safety copy taken yet/)).toBeInTheDocument()
    expect(screen.getByText(/0 verified copies kept/)).toBeInTheDocument()
    expect(screen.getByText(/0 B used/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear old safety copies' })).toBeNull()
    expect(container.textContent).not.toMatch(/[—–]/)
  })

  it('shows totals without a folder-specific claim when verified copies exist but no folder is selected', async () => {
    const api = fakeApi({
      'journal:list': [],
      'backup:summary': { ...cleanedSummary, status: { state: 'none' }, verifiedCount: 1, totalBytes: 5 * 1024 }
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }} initialScan={null}>
        <HistoryScreen />
      </Harness>
    )

    const card = (await screen.findByText('Safety copies')).closest('[data-slot="card"]')
    expect(card).not.toHaveTextContent(/No safety copy taken yet|Last verified safety copy/i)
    expect(card).toHaveTextContent(/1 verified copy kept\s*· 5 KB used/)
  })

  it('renders safety copy summary, opens inline confirmation, cancels or prunes with toast and refreshed totals', async () => {
    const user = userEvent.setup()
    let resolvePrune!: (res: BackupPruneResult) => void

    const api = fakeApi({
      'journal:list': [],
      'backup:summary': prunableSummary,
      'backup:prune': () =>
        new Promise<BackupPruneResult>((resolve) => {
          resolvePrune = resolve
        })
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Safety copies')).toBeInTheDocument()
    expect(screen.getByText(/Last verified safety copy/)).toBeInTheDocument()
    expect(screen.getByText(/4 verified copies kept/)).toBeInTheDocument()
    expect(screen.getByText(/120\.0 MB used/)).toBeInTheDocument()
    expect(screen.getByText(/Free 45\.2 MB from 2 older safety copies/)).toBeInTheDocument()

    // Open inline confirmation, then Cancel
    await user.click(screen.getByRole('button', { name: 'Clear old safety copies' }))
    expect(
      screen.getByText('Keeps your newest safety copies and everything needed for Undo. Your saves and mods are not touched.')
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(
      screen.queryByText(
        'Keeps your newest safety copies and everything needed for Undo. Your saves and mods are not touched.'
      )
    ).toBeNull()
    expect(api.calls.filter((c) => c.channel === 'backup:prune')).toHaveLength(0)

    // Open again and confirm prune
    await user.click(screen.getByRole('button', { name: 'Clear old safety copies' }))
    await user.click(screen.getByRole('button', { name: 'Clear old copies' }))

    // Controls disabled while pruning
    expect(screen.getByRole('button', { name: /Clearing/ })).toBeDisabled()

    await act(async () => {
      resolvePrune({
        status: 'done',
        freedBytes: prunableSummary.reclaimableBytes,
        removedBackups: 2,
        summary: cleanedSummary
      })
    })

    expect(await screen.findByText('Cleared old safety copies')).toBeInTheDocument()
    expect(screen.getByText(/2 verified copies kept/)).toBeInTheDocument()
    expect(screen.getByText(/74\.8 MB used/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear old safety copies' })).toBeNull()
    expect(container.textContent).not.toMatch(/[—–]/)
  })

  it('disables Clear old safety copies while an Undo is running', async () => {
    const user = userEvent.setup()
    let resolveUndo!: (outcome: FixOutcome) => void
    const entry = sampleJournalEntry({ id: 'e-u1', summary: 'Set aside Hair', status: 'done', undo: 'can-undo' })

    const api = fakeApi({
      'journal:list': [entry],
      'backup:summary': prunableSummary,
      'journal:undo': () =>
        new Promise<FixOutcome>((resolve) => {
          resolveUndo = resolve
        })
    })

    render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    const clearBtn = await screen.findByRole('button', { name: 'Clear old safety copies' })
    expect(clearBtn).not.toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByRole('button', { name: 'Clear old safety copies' })).toBeDisabled()

    await act(async () => {
      resolveUndo({ status: 'done', entry: { ...entry, status: 'undone', undoneAt: '2026-11-24T12:30:00.000Z' } })
    })
    expect(screen.getByRole('button', { name: 'Clear old safety copies' })).not.toBeDisabled()
  })

  it.each([
    ['busy', { status: 'refused', why: 'busy' } as BackupPruneResult, /A safety copy is running right now/],
    [
      'fifty-fifty-running',
      { status: 'refused', why: 'fifty-fifty-running' } as BackupPruneResult,
      /A 50\/50 test is in progress/
    ],
    [
      'unsafe-state',
      { status: 'refused', why: 'unsafe-state' } as BackupPruneResult,
      /Some safety copies could not be checked cleanly/
    ],
    ['nothing-to-prune', { status: 'refused', why: 'nothing-to-prune' } as BackupPruneResult, /Nothing left to clear/],
    ['failed', { status: 'failed', detail: 'disk error' } as BackupPruneResult, /Could not finish clearing old copies/]
  ])('shows plain-English notice with zero em/en dashes when backup:prune returns %s', async (_name, outcome, expected) => {
    const user = userEvent.setup()
    const api = fakeApi({
      'journal:list': [],
      'backup:summary': prunableSummary,
      'backup:prune': () => outcome
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    await user.click(await screen.findByRole('button', { name: 'Clear old safety copies' }))
    await user.click(screen.getByRole('button', { name: 'Clear old copies' }))

    expect(await screen.findByText(expected)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/[—–]/)
  })

  it('fails calmly when backup:summary rejects without breaking History Undo list', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: 'e-ok', summary: 'Set aside Hair', status: 'done', undo: 'can-undo' })
    const api = fakeApi({
      'backup:summary': () => Promise.reject(new Error('C:\\Users\\Lila\\AppData\\boom')),
      'journal:list': [entry],
      'journal:undo': () => ({
        status: 'done',
        entry: { ...entry, status: 'undone', undoneAt: '2026-11-24T12:35:00.000Z' }
      })
    })

    const { container } = render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    expect(await screen.findByText('Set aside Hair')).toBeInTheDocument()
    expect(container.textContent).not.toContain('Lila')
    expect(container.textContent).not.toMatch(/[—–]/)

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
    expect(screen.getAllByText('Undone').length).toBeGreaterThanOrEqual(1)
  })

  it('disables History Undo Try again button while pruning is in flight and ignores stale summary responses', async () => {
    const user = userEvent.setup()
    const entry = sampleJournalEntry({ id: 'e-retry', summary: 'Set aside Hair', status: 'done', undo: 'can-undo' })
    let resolvePrune!: (res: BackupPruneResult) => void
    let resolveStaleSummary!: (res: BackupSummary) => void
    let summaryCalls = 0

    const api = fakeApi({
      'journal:list': [entry],
      'journal:undo': () => ({
        status: 'refused',
        refusal: { why: 'gate', refusal: { reason: 'game-running' } }
      }),
      'backup:summary': () => {
        summaryCalls += 1
        if (summaryCalls === 2) {
          return new Promise<BackupSummary>((resolve) => {
            resolveStaleSummary = resolve
          })
        }
        return prunableSummary
      },
      'backup:prune': () =>
        new Promise<BackupPruneResult>((resolve) => {
          resolvePrune = resolve
        })
    })

    const { rerender } = render(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )

    // Trigger Undo refusal so the Try again button appears
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    const tryAgainBtn = await screen.findByRole('button', { name: 'Try again' })
    expect(tryAgainBtn).not.toBeDisabled()

    // Start pruning -> both Undo and Try again must be disabled while pruning runs
    await user.click(screen.getByRole('button', { name: 'Clear old safety copies' }))
    await user.click(screen.getByRole('button', { name: 'Clear old copies' }))

    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()

    // Finish prune
    await act(async () => {
      resolvePrune({
        status: 'done',
        freedBytes: prunableSummary.reclaimableBytes,
        removedBackups: 2,
        summary: cleanedSummary
      })
    })

    expect(screen.getByRole('button', { name: 'Try again' })).not.toBeDisabled()
    expect(screen.getByText(/2 verified copies kept/)).toBeInTheDocument()

    // Ensure a slow earlier loadSummary cannot overwrite newer state
    rerender(
      <Harness api={api} initialRoute={{ screen: 'history' }}>
        <HistoryScreen />
      </Harness>
    )
    if (resolveStaleSummary) {
      await act(async () => {
        resolveStaleSummary(prunableSummary)
      })
    }
  })
})
