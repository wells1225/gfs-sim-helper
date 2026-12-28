import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../shared/model.ts'
import { ApiProvider } from '../api.tsx'
import { fakeApi, sampleStudio3dPcCheck, type FakeApiAnswers } from '../testing/fake-api.ts'
import { designFromParts, MODULAR_KIT_ID } from './builder/kit.ts'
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

describe('Studio3dScreen Describe handoff', () => {
  const preview = {
    id: 'preview', projectId: 'vase', text: 'Blue vase', sendsToClaude: true, eligibility: { kind: 'ok' }, estimatedMaxCents: 120
  } as const
  const vase = project({ id: 'vase', title: 'First vase', mode: 'describe', archetype: 'tabletop-decor' })

  it.each([
    { timing: 'before', idea: 'Blue vase' },
    { timing: 'after', idea: 'Yellow flowers' }
  ])('keeps the transferred idea when a previous build finishes $timing returning', async ({ timing, idea }) => {
    const user = userEvent.setup()
    let finish!: () => void
    const made: Studio3dProject[] = []
    const api = fakeApi({
      'studio3d:projects': () => [...made],
      'studio3d:create-preview': preview,
      'studio3d:create': () => new Promise((resolve) => {
        finish = () => {
          made.push(vase)
          resolve({ status: 'ready', project: vase })
        }
      })
    })
    const mount = (prompt: string) => render(
      <ApiProvider value={api}>
        <Studio3dScreen initialPrompt={prompt} />
      </ApiProvider>
    )
    const first = mount('Blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(screen.getByRole('button', { name: 'Create it' }))
    first.unmount()

    if (timing === 'before') await act(async () => finish())
    mount(idea)
    const words = screen.getByLabelText('2. Describe it')
    const title = screen.getByPlaceholderText('My vase')
    if (timing === 'after') {
      expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
      await user.type(title, 'Sunshine')
      await user.tab()
      await act(async () => finish())
    }
    expect(words).toHaveValue(idea)
    if (timing === 'after') expect(title).toHaveValue('Sunshine')
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    const view = await screen.findByRole('button', { name: 'View new creation' })
    expect(screen.getByRole('heading', { name: 'First vase' })).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'See what will be sent' })).toBeEnabled()
    await user.click(view)
    expect(screen.getByRole('heading', { name: 'First vase' })).toHaveFocus()
    expect(words).toHaveValue(idea)
    expect(api.calls.filter((call) => call.channel === 'studio3d:create')).toHaveLength(1)
  })

  it('leaves the incomplete check warning and draft in place until she chooses to view the result', async () => {
    const user = userEvent.setup()
    const made: Studio3dProject[] = []
    renderScreen({
      'studio3d:projects': () => [...made],
      'studio3d:create-preview': preview,
      'studio3d:create': () => {
        made.push(vase)
        return { status: 'needs-qa', jobId: preview.id, projectId: vase.id, round: 1 }
      },
      'studio3d:preview-mesh': null,
      'studio3d:job-cancel': { status: 'cancelled' }
    })
    await user.type(screen.getByLabelText('2. Describe it'), 'Blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(screen.getByRole('button', { name: 'Create it' }))
    expect(await screen.findByText(/couldn’t draw the pictures/)).toBeInTheDocument()
    expect(screen.getByLabelText('2. Describe it')).toHaveValue('Blue vase')
    expect(screen.getByRole('heading', { name: 'First vase' })).not.toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'View new creation' }))
    expect(screen.getByRole('heading', { name: 'First vase' })).toHaveFocus()
  })
})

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
    expect(screen.getByRole('heading', { name: 'Sunny Rug' })).toHaveFocus()
    expect(screen.getByText('Ready to add')).toBeInTheDocument()
    expectPlainWords()
  })

  it('announces a retry and returns the keyboard to Your creations when the list recovers', async () => {
    const user = userEvent.setup()
    let fail!: (reason: Error) => void
    const read = vi.fn<() => Promise<Studio3dProject[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockResolvedValue([])
    renderScreen({ 'studio3d:projects': read })
    const retry = await screen.findByRole('button', { name: 'Refresh creations' })
    retry.focus()
    await user.keyboard('{Enter}')
    expect(retry).toHaveAttribute('aria-busy', 'true')
    expect(retry).toHaveAccessibleDescription(/Refreshing/)
    await act(async () => fail(new Error('still offline')))
    expect(retry).toHaveFocus()
    expect(retry).toHaveAccessibleDescription(/still/i)
    await user.keyboard('{Enter}')
    expect(retry).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your creations' })).toHaveFocus()
  })

  it('keeps a new draft intact when Describe finishes, then reveals that result and the next build separately', async () => {
    const user = userEvent.setup()
    const vase = project({ id: 'vase', title: 'Blue vase', mode: 'describe', archetype: 'tabletop-decor' })
    const lamp = project({ id: 'lamp', title: 'Desk lamp', mode: 'modular', archetype: 'lamp' })
    let finish!: () => void
    const made: Studio3dProject[] = [project()]
    const api = renderScreen({
      'studio3d:projects': () => [...made],
      'studio3d:create-preview': {
        id: 'preview', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
      },
      'studio3d:create': () => {
        if (made.length === 1) {
          return new Promise((resolve) => {
            finish = () => {
              made.unshift(vase)
              resolve({ status: 'ready', project: vase })
            }
          })
        }
        made.unshift(lamp)
        return { status: 'ready', project: lamp }
      }
    })
    const filter = await screen.findByRole('checkbox', { name: /Favorites only/ })
    await user.click(filter)
    await user.type(screen.getByLabelText('2. Describe it'), 'Blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(screen.getByRole('button', { name: 'Create it' }))
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    const input = screen.getByLabelText('4. Give it a name')
    await user.type(input, 'Desk')
    await act(async () => finish())
    expect(input).toHaveFocus()
    expect(filter).toBeChecked()
    await user.keyboard(' lamp')
    expect(input).toHaveValue('Desk lamp')
    const view = screen.getByRole('button', { name: 'View new creation' })
    expect(view).toHaveAccessibleDescription(/Blue vase/)
    await user.click(view)
    expect(screen.getByRole('heading', { name: 'Blue vase' })).toHaveFocus()
    expect(filter).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Make my design' }))
    expect(await screen.findByRole('heading', { name: 'Desk lamp' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Your creations' })).toBeInTheDocument()
    expect(api.calls.some((call) => call.channel === 'studio3d:install')).toBe(false)
  })

  it('keeps typing uninterrupted when a build overtakes initial loading and its refresh fails', async () => {
    const user = userEvent.setup()
    let fail!: (error: Error) => void
    const read = vi.fn<() => Promise<Studio3dProject[]>>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockResolvedValue([project()])
    renderScreen({
      'studio3d:projects': read,
      'studio3d:create-preview': {
        id: 'preview', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
      },
      'studio3d:create': { status: 'ready', project: project() }
    })
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('button', { name: 'Make my design' }))
    const words = screen.getByLabelText('2. Describe it')
    await user.type(words, 'Green')
    await act(async () => fail(new Error('offline')))
    expect(words).toHaveFocus()
    const list = within(screen.getByRole('region', { name: 'Your creations' }))
    expect(list.queryByText('Loading…')).toBeNull()
    await user.click(list.getByRole('button', { name: 'Refresh creations' }))
    expect(list.getByRole('heading', { name: 'Sunny Rug' })).toHaveFocus()
    expect(words).toHaveValue('Green')
  })

  it('points to an existing retry after a build and ignores a late list after recovery', async () => {
    const user = userEvent.setup()
    let resolveLate!: (projects: Studio3dProject[]) => void
    const late = new Promise<Studio3dProject[]>((resolve) => { resolveLate = resolve })
    const lamp = project({ title: 'New lamp', mode: 'modular', archetype: 'lamp' })
    const read = vi.fn<() => Promise<Studio3dProject[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockReturnValueOnce(late)
      .mockResolvedValue([lamp])
    renderScreen({
      'studio3d:projects': read,
      'studio3d:create-preview': {
        id: 'preview', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
      },
      'studio3d:create': { status: 'ready', project: lamp }
    })
    const retry = await screen.findByRole('button', { name: 'Refresh creations' })
    expect(retry).not.toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('button', { name: 'Make my design' }))
    expect(screen.getByRole('button', { name: 'Refresh creations' })).toHaveFocus()
    await user.keyboard('{Enter}{Enter}')
    const title = await screen.findByRole('heading', { name: 'New lamp' })
    expect(title).toHaveFocus()
    await user.tab()
    await act(async () => resolveLate([]))
    expect(title).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save New lamp to favorites' })).toHaveFocus()
  })

  it('retries a missing creation without rebuilding, then reveals it once through Favorites only', async () => {
    const user = userEvent.setup()
    const earlier = project({ id: 'earlier', title: 'Beach rug' })
    const lamp = project({ title: 'Sage lamp', mode: 'modular', archetype: 'lamp' })
    let reads = 0
    const api = renderScreen({
      'studio3d:projects': () => {
        reads++
        if (reads === 3) throw new Error('temporarily unavailable')
        return reads < 4 ? [earlier] : [lamp, earlier]
      },
      'studio3d:create-preview': {
        id: 'preview', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0
      },
      'studio3d:create': { status: 'ready', project: lamp }
    })
    const filter = () => screen.getByRole('checkbox', { name: /Favorites only/ })
    await screen.findByText('Beach rug')
    await user.click(filter())
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('button', { name: 'Make my design' }))

    const retry = await screen.findByRole('button', { name: 'Refresh creations' })
    expect(retry).toHaveFocus()
    expect(filter()).toBeChecked()
    expect(screen.queryByText('Sage lamp')).toBeNull()
    await user.keyboard('{Enter}')
    expect(reads).toBe(3)
    expect(screen.getByRole('button', { name: 'Refresh creations' })).toHaveFocus()
    await user.keyboard('{Enter}')

    const title = await screen.findByRole('heading', { name: 'Sage lamp' })
    expect(title).toHaveFocus()
    expect(title).toHaveAccessibleDescription(/Ready to add.*Add to my game/)
    expect(filter()).not.toBeChecked()
    await user.click(filter())
    expect(screen.queryByText('Sage lamp')).toBeNull()
    await user.click(filter())
    expect(screen.getByText('Sage lamp')).toBeInTheDocument()
    expect(filter()).toHaveFocus()
    expect(api.calls.filter((call) => call.channel === 'studio3d:create')).toHaveLength(1)
    expect(api.calls.some((call) => call.channel === 'studio3d:install')).toBe(false)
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

  it('routes PhotoMode seat does-not-fit into pre-filled ModularBuilder only on click and keeps explicit create clicks', async () => {
    const user = userEvent.setup()
    const madeChair = project({
      id: 's3-20261213-120000-ch1r',
      title: 'pink velvet armchair with gold legs',
      mode: 'modular',
      archetype: 'armchair'
    })
    let made: Studio3dProject[] = []
    const api = renderScreen({
      'studio3d:projects': () => made,
      'studio3d:pick-image': { status: 'picked', name: 'pink velvet armchair with gold legs', bytes: new Uint8Array([255, 216, 255]) },
      'studio3d:create-preview': (req) => {
        const mode = (req as { mode?: string }).mode
        return {
          id: mode === 'modular' ? 's3m-chair' : 's3f-chair',
          projectId: '',
          text: 'Stays on this PC.',
          sendsToClaude: false,
          eligibility: { kind: 'ok' },
          estimatedMaxCents: 0
        }
      },
      'studio3d:create': (req) => {
        const id = (req as { previewId?: string }).previewId
        if (id === 's3f-chair') {
          return {
            status: 'failed',
            projectId: null,
            why: 'does-not-fit',
            message: "This doesn't fit as an armchair, try Dining Chair or Decor."
          }
        }
        made = [madeChair]
        return { status: 'ready', project: madeChair }
      },
      'studio3d:preview-mesh': MESH
    })

    const photoCard = screen.getByTestId('studio3d-photo')
    await user.click(within(photoCard).getByRole('button', { name: 'Choose a photo' }))
    await within(photoCard).findByRole('img', { name: 'Your photo: pink velvet armchair with gold legs' })
    await user.click(within(photoCard).getByRole('radio', { name: 'Armchair' }))
    await user.click(within(photoCard).getByRole('button', { name: 'Make it in 3D' }))

    expect(await within(photoCard).findByText(/doesn't fit as an armchair/)).toBeInTheDocument()
    const builderCard = screen.getByTestId('studio3d-builder')
    // Builder stays closed until she explicitly clicks Build a usable chair.
    expect(within(builderCard).getByRole('button', { name: 'Start building' })).toBeInTheDocument()

    const previewCallsBefore = api.calls.filter((c) => c.channel === 'studio3d:create-preview').length
    await user.click(within(photoCard).getByRole('button', { name: 'Build a usable chair' }))

    // Builder opens pre-populated with Armchair, Blush fabric, Brass legs, and the title, with no automatic create call.
    expect(await within(builderCard).findByRole('radio', { name: 'Armchair' })).toBeChecked()
    expect(within(builderCard).getByRole('button', { name: 'Seat: Blush' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(builderCard).getByRole('button', { name: 'Arms: Blush' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(builderCard).getByRole('button', { name: 'Back: Blush' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(builderCard).getByRole('button', { name: 'Legs: Brass' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(builderCard).getByLabelText('4. Give it a name')).toHaveValue('pink velvet armchair with gold legs')
    expect(api.calls.filter((c) => c.channel === 'studio3d:create-preview')).toHaveLength(previewCallsBefore)
    expectPlainWords()

    // Explicit click on Make my design sends the modular design and creates the usable chair.
    await user.click(within(builderCard).getByRole('button', { name: 'Make my design' }))
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'studio3d:create')).toHaveLength(2))
    const modularReq = api.calls.filter((c) => c.channel === 'studio3d:create-preview').at(-1)!.req as {
      mode: string
      archetype: string
      title: string
      modular: { kitId: string; parts: unknown }
    }
    expect(modularReq).toMatchObject({ mode: 'modular', archetype: 'armchair', title: 'pink velvet armchair with gold legs' })
    expect(modularReq.modular.kitId).toBe(MODULAR_KIT_ID)
    expect(designFromParts(modularReq.archetype, modularReq.modular.kitId, modularReq.modular.parts)).toMatchObject({
      archetype: 'armchair',
      materials: { seat: 'blush', arms: 'blush', back: 'blush', legs: 'brass' }
    })
  })
})
