import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../shared/model.ts'
import { ApiProvider } from '../api.tsx'
import { fakeApi, sampleStudio3dPcCheck, type FakeApiAnswers } from '../testing/fake-api.ts'
import { Studio3dScreen } from './Studio3dScreen.tsx'

vi.mock('./picture/reencode.ts', () => ({
  LONGEST_SIDE: 1024,
  reencodeToPng: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('not a picture')
    return { png: new Uint8Array([137, 80, 78, 71]), width: 4, height: 2, thumbnail: 'data:image/png;base64,AAAA' }
  })
}))

const drawn: Studio3dPreviewMesh[] = []
vi.mock('./viewer/scene.ts', () => ({
  createPreviewScene: (_canvas: HTMLCanvasElement, mesh: Studio3dPreviewMesh) => {
    drawn.push(mesh)
    return { resetView: () => {}, resize: () => {}, dispose: () => {} }
  }
}))

afterEach(() => {
  cleanup()
  drawn.length = 0
})

const FORBIDDEN_HER_JARGON =
  /\b(?:DBPF|FNV|IPC|JSON|SHA-256|hash|mesh|LOD|UV|texture|package|donor|archetype|placeholder|EXIF|WebGL|three)\b/i

function project(overrides: Partial<Studio3dProject> = {}): Studio3dProject {
  return {
    id: 's3-20261129-120000-abcd',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    title: 'Sunny Rug',
    mode: 'picture',
    archetype: 'rug',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#cc9944' }],
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null,
    ...overrides
  } as Studio3dProject
}

const MESH: Studio3dPreviewMesh = {
  projectId: 's3-20261129-120000-abcd',
  lod: 0,
  positions: new Float32Array(9),
  normals: new Float32Array(9),
  uvs: new Float32Array(6),
  indices: new Uint32Array([0, 1, 2]),
  texture: { width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]) },
  bounds: { min: [-1, 0, -1], max: [1, 0.01, 1] }
}

function renderScreen(answers: FakeApiAnswers) {
  const api = fakeApi(answers)
  render(
    <ApiProvider value={api}>
      <Studio3dScreen />
    </ApiProvider>
  )
  return api
}

function expectPlainWords() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(text).not.toMatch(/[—–]/)
}

describe('Studio3dScreen picture mode', () => {
  it('walks her from a picture to a new rug, sends only the re-encoded PNG, and opens it in 3D', async () => {
    const user = userEvent.setup()
    let made: Studio3dProject[] = []
    const api = renderScreen({
      'studio3d:projects': () => made,
      'studio3d:pick-image': { status: 'picked', name: 'beach', bytes: new Uint8Array([255, 216, 255]) },
      'studio3d:create-preview': {
        id: 's3p-1',
        projectId: '',
        text: 'Your picture stays on this PC. Nothing is sent anywhere.',
        sendsToClaude: false,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 0
      },
      'studio3d:create': () => {
        made = [project()]
        return { status: 'ready', project: made[0]! }
      },
      'studio3d:preview-mesh': MESH
    })
    expect(await screen.findByText(/Nothing here yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make it' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /Choose a picture/ }))
    expect(await screen.findByRole('img', { name: 'Your picture: beach' })).toBeInTheDocument()
    expect(screen.getByLabelText('3. Give it a name')).toHaveValue('beach')
    await user.click(screen.getByRole('radio', { name: 'Rug' }))
    await user.clear(screen.getByLabelText('3. Give it a name'))
    await user.type(screen.getByLabelText('3. Give it a name'), 'Sunny Rug')
    await user.click(screen.getByRole('button', { name: 'Make it' }))

    const sent = api.calls.find((call) => call.channel === 'studio3d:create-preview')?.req as { archetype: string; title: string; imagePng: Uint8Array }
    expect(sent.archetype).toBe('rug')
    expect(sent.title).toBe('Sunny Rug')
    expect(Array.from(sent.imagePng)).toEqual([137, 80, 78, 71])

    expect(await screen.findByTestId('studio3d-viewer')).toBeInTheDocument()
    expect(drawn).toHaveLength(1)
    expect(screen.getByText('Ready to add')).toBeInTheDocument()
    expectPlainWords()
  })

  it('tells her plainly when a picture cannot be opened, and makes nothing', async () => {
    const user = userEvent.setup()
    const api = renderScreen({ 'studio3d:pick-image': { status: 'picked', name: 'broken', bytes: new Uint8Array([0]) } })
    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    expect(await screen.findByText(/couldn’t open that picture/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make it' })).toBeDisabled()
    expect(api.calls.some((call) => call.channel === 'studio3d:create-preview')).toBe(false)
  })

  it('says so plainly when this part is not switched on', async () => {
    const user = userEvent.setup()
    const api = renderScreen({ 'studio3d:pick-image': { status: 'picked', name: 'beach', bytes: new Uint8Array([255]) } })
    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    await user.click(await screen.findByRole('button', { name: 'Make it' }))
    expect(await screen.findByText('This part of Sims Helper is not ready yet.')).toBeInTheDocument()
    expect(api.calls.some((call) => call.channel === 'studio3d:create')).toBe(false)
  })

  it('explains a picture that is too big', async () => {
    const user = userEvent.setup()
    renderScreen({ 'studio3d:pick-image': { status: 'refused', why: 'too-big' } })
    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    expect(await screen.findByText(/too big/)).toBeInTheDocument()
  })

  it('shows why a creation cannot go into the game yet, with no Add button', async () => {
    renderScreen({
      'studio3d:projects': [project({ lastError: 'Rugs can’t go into your game just yet. Tyler is checking them first, and then you’ll be able to add them.' })]
    })
    const card = (await screen.findByText('Sunny Rug')).closest('[data-slot="card"], div')!
    expect(await screen.findByText(/Rugs can’t go into your game just yet/)).toBeInTheDocument()
    expect(screen.getByText('Saved on this PC')).toBeInTheDocument()
    expect(screen.queryByText('Ready to add')).not.toBeInTheDocument()
    expect(within(card as HTMLElement).queryByRole('button', { name: /Add to my game/ })).not.toBeInTheDocument()
    expectPlainWords()
  })

  it('adds a creation to her game and points her to Undo in History', async () => {
    const user = userEvent.setup()
    let installed = false
    const api = renderScreen({
      'studio3d:projects': () => [installed ? project({ status: 'installed', installedFolder: 'Sims Helper 3D - Sunny Rug' }) : project()],
      'studio3d:install': () => {
        installed = true
        return { status: 'done', entryId: 'e1', undo: { state: 'available' } } as never
      }
    })
    await user.click(await screen.findByRole('button', { name: /Add to my game/ }))
    expect(await screen.findByText('Sunny Rug is in your game')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('In your game')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add to my game/ })).not.toBeInTheDocument()
    expect(api.calls.filter((call) => call.channel === 'studio3d:install')).toHaveLength(1)
    expectPlainWords()
  })

  it('a quick double click on Add to my game asks only once', async () => {
    let answer: (value: never) => void = () => {}
    const api = renderScreen({
      'studio3d:projects': [project()],
      'studio3d:install': () => new Promise<never>((resolve) => (answer = resolve))
    })
    const button = await screen.findByRole('button', { name: /Add to my game/ })
    act(() => {
      button.click()
      button.click()
    })
    expect(api.calls.filter((call) => call.channel === 'studio3d:install')).toHaveLength(1)
    await act(async () => answer({ status: 'refused', refusal: { why: 'not-started' } } as never))
  })

  it('a quick double click on Make it makes only one creation', async () => {
    const user = userEvent.setup()
    const api = renderScreen({
      'studio3d:pick-image': { status: 'picked', name: 'beach', bytes: new Uint8Array([255]) },
      'studio3d:create-preview': () => new Promise<never>(() => {})
    })
    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    const make = await screen.findByRole('button', { name: 'Make it' })
    act(() => {
      make.click()
      make.click()
    })
    expect(api.calls.filter((call) => call.channel === 'studio3d:create-preview')).toHaveLength(1)
  })

  it('lets go of the 3D model when she hides the 3D view', async () => {
    const user = userEvent.setup()
    const api = renderScreen({ 'studio3d:projects': [project()], 'studio3d:preview-mesh': MESH })
    await user.click(await screen.findByRole('button', { name: 'See it in 3D' }))
    expect(await screen.findByTestId('studio3d-viewer')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide 3D view' }))
    await user.click(screen.getByRole('button', { name: 'See it in 3D' }))
    expect(await screen.findByTestId('studio3d-viewer')).toBeInTheDocument()
    expect(api.calls.filter((call) => call.channel === 'studio3d:preview-mesh')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Hide 3D view' }))
    expect(screen.queryByText('Getting the 3D view ready…')).not.toBeInTheDocument()
  })

  it('asks before deleting, and deleting removes it from the list', async () => {
    const user = userEvent.setup()
    let gone = false
    renderScreen({
      'studio3d:projects': () => (gone ? [] : [project()]),
      'studio3d:delete-project': () => {
        gone = true
        return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
      }
    })
    await user.click(await screen.findByRole('button', { name: /Delete/ }))
    await user.click(screen.getByRole('button', { name: 'Yes, delete Sunny Rug' }))
    expect(await screen.findByText(/Nothing here yet/)).toBeInTheDocument()
    expect(screen.queryByText(/didn’t go through/)).not.toBeInTheDocument()
  })

  it('shows low-memory player guidance when the PC check picked tight-local and hides it on larger profiles', async () => {
    renderScreen({ 'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'tight-local' }) } })
    expect(await screen.findByTestId('studio3d-low-memory-note')).toHaveTextContent(/Memory-friendly mode/)
    expectPlainWords()
    cleanup()

    renderScreen({ 'studio3d:pc-status': { lastCheck: sampleStudio3dPcCheck({ tier: 'mid-local' }) } })
    expect(await screen.findByText(/Nothing here yet/)).toBeInTheDocument()
    expect(screen.queryByTestId('studio3d-low-memory-note')).toBeNull()
  })
})
