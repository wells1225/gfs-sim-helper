import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModStatusReport } from '../../shared/model.ts'
import { sampleFinding, sampleScan } from '../../shared/testing/sample.ts'
import { ApiProvider } from '../api.tsx'
import { fakeApi } from '../testing/fake-api.ts'
import { ModStatusCard } from './ModStatusCard.tsx'

const report: ModStatusReport = {
  checkedAt: '2026-11-28T12:00:00.000Z',
  gameVersion: null,
  source: 'local-only',
  onlineStatus: 'idle',
  unknownCount: 1,
  updateNote: null,
  catalogCheckedFor: null,
  entries: [
    ...['UI Cheats', 'More Columns'].map((label, i) => ({
      label,
      groupId: 'dir:' + i,
      knownModId: i ? 'more-columns' : 'ui-cheats',
      category: 'ui' as const,
      status: 'update-needed' as const,
      source: 'local-rules' as const,
      note: 'Check again.',
      checkUrl: 'https://www.patreon.com/weerbesu',
      patch: null
    })),
    {
      groupId: 'dir:unknown',
      label: 'Unknown mod',
      knownModId: null,
      category: 'script',
      status: 'unknown',
      source: 'local-rules',
      note: 'Unconfirmed.',
      checkUrl: 'https://scarletsrealm.com/the-mod-list/',
      patch: null
    }
  ]
}

function mount(scan = sampleScan(), status = report) {
  const api = fakeApi({ 'modstatus:check': status, 'modstatus:open-link': 'opened' })
  const view = render(
    <ApiProvider value={api}>
      <ModStatusCard scan={scan} />
    </ApiProvider>
  )
  return { ...view, api }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('Mod update center', () => {
  it('pins a shared creator across reopens and searches within the watchlist without opening pages', async () => {
    const view = mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Watch creator of UI Cheats' }))
    expect(screen.getAllByText('Watching')).toHaveLength(2)
    expect(view.api.calls.map((c) => c.channel)).toEqual(['modstatus:check'])
    view.unmount()
    mount()
    fireEvent.change(await screen.findByLabelText('Show tracked mods'), { target: { value: 'watching' } })
    expect(screen.getByText('More Columns')).toBeVisible()
    expect(screen.queryByText('Unknown mod')).toBeNull()
    fireEvent.change(screen.getByLabelText('Search tracked mods'), { target: { value: 'columns' } })
    expect(screen.queryByText('UI Cheats')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Watch creator of More Columns' }))
    expect(screen.getByText('No tracked mods match this view.')).toBeVisible()
  })

  it('preserves local checks when storage is unavailable', async () => {
    vi.stubGlobal('localStorage', {
      setItem() {
        throw new Error('Storage unavailable')
      }
    })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Watch creator of UI Cheats' }))
    expect(screen.getByRole('alert')).toHaveTextContent('could not save')
    expect(screen.getAllByText('Watching')).toHaveLength(2)
  })

  it('still helps a package-only scan with missing libraries and only opens a catalog link on request', async () => {
    const { api } = mount(
      sampleScan({
        findings: [
          sampleFinding({
            id: 'missing-dependency:xml-injector',
            rule: 'missing-dependency',
            title: 'Check XML Injector'
          })
        ]
      }),
      { ...report, entries: [], unknownCount: 0 }
    )
    fireEvent.click(await screen.findByText(/Dependencies and installation/))
    expect(screen.getByText('Check XML Injector')).toBeVisible()
    expect(screen.queryByText('Looking good')).toBeNull()
    expect(api.calls).toHaveLength(1)
    fireEvent.click(screen.getByText('Open library page'))
    await waitFor(() =>
      expect(api.calls).toContainEqual({
        channel: 'modstatus:open-link',
        req: { url: 'https://scumbumbomods.com/xml-injector' }
      })
    )
    const code = screen.getByLabelText('Check a pack code from the creator')
    fireEvent.change(code, { target: { value: 'ep01' } })
    expect(screen.getByText(/Folder found/)).toBeVisible()
    fireEvent.change(code, { target: { value: 'GP99' } })
    expect(screen.getByText(/Folder not seen/)).toBeVisible()
  })

  it('does not claim a missing pack if the game location was unavailable', async () => {
    mount(sampleScan({ game: null }))
    fireEvent.click(await screen.findByText(/Dependencies and installation/))
    fireEvent.change(screen.getByLabelText('Check a pack code from the creator'), { target: { value: 'ep01' } })
    expect(screen.getByText(/No pack list available/)).toBeVisible()
  })

  it('records CurseForge IDs on request, without local names or paths, and shows older observations', async () => {
    const view = mount()
    fireEvent.click(await screen.findByText('CurseForge file history'))
    fireEvent.click(screen.getByText('Remember file'))
    const saved = localStorage.getItem('sims-helper.mod-updates.v1')!
    expect(saved).toContain('5501122')
    expect(saved).not.toContain('Wicked Wardrobe')
    expect(saved).not.toContain('Gameplay')
    view.unmount()
    const scan = sampleScan()
    scan.inventory.groups[0]!.curseForge!.fileId = 123
    mount(scan)
    fireEvent.click(await screen.findByText('CurseForge file history'))
    expect(screen.getByText(/Wicked Wardrobe · File #123/)).toBeVisible()
    expect(screen.getByText(/File #5501122 seen on/)).toBeVisible()
    fireEvent.click(screen.getByText(/Manage saved update information/))
    fireEvent.click(screen.getByText(/Clear watchlist/))
    expect(screen.queryByText(/File #5501122 seen on/)).toBeNull()
  })
})
