import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreatePreview, Studio3dCreateResult, Studio3dPreviewMesh, Studio3dProject } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { DescribeMode } from './DescribeMode.tsx'

const sheet = vi.hoisted(() => ({ png: new Uint8Array([137, 80, 78, 71]) as Uint8Array | null, sizes: [] as [number, number][] }))
vi.mock('../viewer/scene.ts', () => ({
  renderContactSheet: async (_mesh: unknown, width: number, height: number) => {
    sheet.sizes.push([width, height])
    return sheet.png
  }
}))

afterEach(() => {
  cleanup()
  sheet.png = new Uint8Array([137, 80, 78, 71])
  sheet.sizes.length = 0
})

const FORBIDDEN_HER_JARGON = /\b(?:bpy|Blender|script|IPC|JSON|hash|mesh|LOD|UV|texture|package|archetype|sandbox|token|WebGL)\b/i

const PROJECT_ID = 's3-20261129-120000-abcd'

function preview(overrides: Partial<Studio3dCreatePreview> = {}): Studio3dCreatePreview {
  return { id: 's3d-1', projectId: PROJECT_ID, text: 'A tall blue vase', sendsToClaude: true, eligibility: { kind: 'ok' }, estimatedMaxCents: 137, ...overrides }
}

function project(): Studio3dProject {
  return {
    id: PROJECT_ID,
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    title: 'Blue Vase',
    mode: 'describe',
    archetype: 'tabletop-decor',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#3355aa' }],
    triangles: 900,
    spentCents: 80,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null
  }
}

const MESH: Studio3dPreviewMesh = {
  projectId: PROJECT_ID,
  lod: 0,
  positions: new Float32Array(9),
  normals: new Float32Array(9),
  uvs: new Float32Array(6),
  indices: new Uint32Array([0, 1, 2]),
  texture: null,
  bounds: { min: [0, 0, 0], max: [0.2, 0.4, 0.2] }
}

function renderMode(answers: FakeApiAnswers, initialPrompt?: string) {
  const api = fakeApi(answers)
  const created: string[] = []
  render(
    <ApiProvider value={api}>
      <DescribeMode initialPrompt={initialPrompt} onCreated={(id) => created.push(id)} />
    </ApiProvider>
  )
  return { api, created }
}

describe('DescribeMode', () => {
  it('starts with the words handed over from the Mod Maker', () => {
    renderMode({}, 'A blue ceramic vase with tulips')
    expect(screen.getByLabelText('2. Describe it')).toHaveValue('A blue ceramic vase with tulips')
  })

  it('keeps the inputs in sync with a pending preview and returns to editing without sending', async () => {
    const user = userEvent.setup()
    let finish!: (value: Studio3dCreatePreview) => void
    const { api } = renderMode({
      'studio3d:create-preview': () => new Promise((resolve) => { finish = resolve })
    }, 'A tall blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    const words = screen.getByLabelText('2. Describe it')
    expect(words).toBeDisabled()
    expect(screen.getByLabelText('3. Name your creation')).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Floor plant' })).toBeDisabled()
    finish(preview())
    expect(await screen.findByTestId('describe-preview')).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Create it' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Change something' }))
    expect(words).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Create it' })).toBeNull()
    expect(api.calls.map((c) => c.channel)).toEqual(['studio3d:create-preview'])
  })

  it('shows what will be sent and the most it costs before anything starts, then answers both look-overs', async () => {
    const user = userEvent.setup()
    let round = 0
    const { api, created } = renderMode({
      'studio3d:create-preview': preview(),
      'studio3d:create': { status: 'needs-qa', jobId: 's3d-1', projectId: PROJECT_ID, round: 1 },
      'studio3d:preview-mesh': MESH,
      'studio3d:qa-sheet': () => (++round === 1 ? { status: 'needs-qa', jobId: 's3d-1', projectId: PROJECT_ID, round: 2 } : { status: 'ready', project: project() })
    })
    await user.type(screen.getByLabelText('2. Describe it'), 'A tall blue vase')
    await user.type(screen.getByLabelText('3. Name your creation'), 'My blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))

    const box = await screen.findByTestId('describe-preview')
    expect(box).toHaveTextContent('A tall blue vase')
    expect(box).toHaveTextContent('$1.37')
    expect(box).toHaveTextContent(/estimated maximum.*\$1\.37.*checks and fixes/i)
    expect(box).toHaveTextContent('$4 per creation')
    expect(box).toHaveTextContent(/kind of object.*size limits.*building rules/i)
    expect(box).toHaveTextContent(/up to two checks.*four views/i)
    expect(box).toHaveTextContent(/code.*feedback/i)
    expect(box).toHaveTextContent(/nothing from your game folder is sent/i)
    expect(box).not.toHaveTextContent(/only your words/i)
    expect(box).toHaveTextContent(/description.*kind.*building rules/i)
    expect(box).toHaveTextContent(/without another preview/i)
    const create = screen.getByRole('button', { name: 'Create it' })
    expect(create).toHaveAccessibleDescription(/Claude.*pictures.*two checks.*code.*revis/i)
    expect(create).toHaveAccessibleDescription(/Anthropic.*bills.*API.*separately.*ChatGPT.*\$1\.37/i)
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
    expect(document.body.textContent ?? '').not.toMatch(FORBIDDEN_HER_JARGON)

    await user.click(screen.getByRole('button', { name: 'Create it' }))
    await waitFor(() => expect(created).toEqual([PROJECT_ID]))
    expect(screen.getByLabelText('2. Describe it')).toHaveValue('')
    expect(screen.getByLabelText('3. Name your creation')).toHaveValue('')

    const sent = api.calls.filter((c) => c.channel === 'studio3d:qa-sheet').map((c) => c.req as { jobId: string; round: number; png: Uint8Array })
    expect(sent.map((one) => [one.jobId, one.round])).toEqual([
      ['s3d-1', 1],
      ['s3d-1', 2]
    ])
    expect(sheet.sizes).toEqual([
      [1024, 768],
      [1024, 768]
    ])
    const createPreview = api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req
    expect(createPreview).toMatchObject({ mode: 'describe', archetype: 'tabletop-decor', prompt: 'A tall blue vase' })
  })

  it('never offers Create when the safety box is off, and says nothing was sent', async () => {
    const user = userEvent.setup()
    const { api } = renderMode({ 'studio3d:create-preview': preview({ eligibility: { kind: 'sandbox-off' } }) }, 'A vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    expect(await screen.findByText(/safety box/)).toHaveTextContent('Nothing was sent or spent')
    expect(screen.queryByRole('button', { name: 'Create it' })).toBeNull()
    expect(screen.getByTestId('describe-preview')).not.toHaveTextContent(/create it/i)
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled()
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
  })

  it('keeps the creation as it is when this PC cannot draw the look-over picture', async () => {
    const user = userEvent.setup()
    sheet.png = null
    const { api, created } = renderMode(
      {
        'studio3d:create-preview': preview(),
        'studio3d:create': { status: 'needs-qa', jobId: 's3d-1', projectId: PROJECT_ID, round: 1 },
        'studio3d:preview-mesh': MESH,
        'studio3d:job-cancel': { status: 'cancelled' }
      },
      'A vase'
    )
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(await screen.findByRole('button', { name: 'Create it' }))
    await waitFor(() => expect(created).toEqual([PROJECT_ID]))
    expect(api.calls.some((c) => c.channel === 'studio3d:qa-sheet')).toBe(false)
    expect(api.calls.find((c) => c.channel === 'studio3d:job-cancel')!.req).toEqual({ jobId: 's3d-1' })
    expect(screen.getByText(/couldn’t draw the pictures/)).toBeInTheDocument()
  })

  it.each([
    ['answers not-ready', { status: 'not-ready' } as const],
    ['throws', 'throw' as const]
  ])('keeps the creation and ends the look-over in main when the look-over %s', async (_name, answer) => {
    const user = userEvent.setup()
    const { api, created } = renderMode(
      {
        'studio3d:create-preview': preview(),
        'studio3d:create': { status: 'needs-qa', jobId: 's3d-1', projectId: PROJECT_ID, round: 1 },
        'studio3d:preview-mesh': MESH,
        'studio3d:qa-sheet': () => {
          if (answer === 'throw') throw new Error('gone')
          return answer
        },
        'studio3d:job-cancel': { status: 'nothing-running' }
      },
      'A vase'
    )
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(await screen.findByRole('button', { name: 'Create it' }))
    await waitFor(() => expect(created).toEqual([PROJECT_ID]))
    expect(api.calls.find((c) => c.channel === 'studio3d:job-cancel')!.req).toEqual({ jobId: 's3d-1' })
    expect(screen.getByText(/kept as it is/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create it' })).toBeNull()
    expect(screen.queryByText('This part of Sims Helper is not ready yet.')).toBeNull()
  })

  it('says plainly when her words could not be used, with no empty preview or price', async () => {
    const user = userEvent.setup()
    renderMode({ 'studio3d:create-preview': preview({ text: '', sendsToClaude: false, eligibility: { kind: 'not-ready' }, estimatedMaxCents: 0 }) }, 'My name is Lila')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    expect(await screen.findByText(/couldn’t use those words/)).toBeInTheDocument()
    expect(screen.queryByTestId('describe-preview')).toBeNull()
    expect(screen.queryByText('$0.00')).toBeNull()
    expect(screen.getByLabelText('2. Describe it')).toHaveFocus()
  })

  it('returns focus to the description after a failed preview and lets her retry', async () => {
    const user = userEvent.setup()
    let attempts = 0
    const { api } = renderMode({
      'studio3d:create-preview': () => ++attempts === 1 ? Promise.reject(new Error('unavailable')) : preview()
    }, 'A tall blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/didn’t go through/i)
    expect(screen.getByLabelText('2. Describe it')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    expect(await screen.findByTestId('describe-preview')).toHaveFocus()
    expect(api.calls.map((c) => c.channel)).toEqual(['studio3d:create-preview', 'studio3d:create-preview'])
  })

  it.each(['before', 'after'])('preserves an identical new idea when the old job finishes %s returning', async (timing) => {
    const user = userEvent.setup()
    let finish!: (result: Studio3dCreateResult) => void
    let requests = 0
    const api = fakeApi({
      'studio3d:create-preview': () => preview({ id: 'request-' + ++requests }),
      'studio3d:create': () => new Promise((resolve) => { finish = resolve })
    })
    const created = vi.fn()
    const mount = () => render(
      <ApiProvider value={api}>
        <DescribeMode initialPrompt="A tall blue vase" onCreated={created} />
      </ApiProvider>
    )
    const first = mount()
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    const create = screen.getByRole('button', { name: 'Create it' })
    await act(async () => {
      create.click()
      create.click()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('2. Describe it')).toBeDisabled()
    expect(screen.getByLabelText('3. Name your creation')).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Floor plant' })).toBeDisabled()
    first.unmount()

    const complete = () => act(async () => finish({ status: 'ready', project: project() }))
    if (timing === 'before') await complete()
    mount()
    const words = screen.getByLabelText('2. Describe it')
    const title = screen.getByLabelText('3. Name your creation')
    expect(words).toBeEnabled()
    if (timing === 'after') {
      expect(screen.getByRole('status')).toHaveTextContent(/edit your next idea/i)
      expect(screen.queryByRole('button', { name: 'See what will be sent' })).toBeNull()
      await user.type(title, 'Another vase')
      await complete()
      expect(title).toHaveValue('Another vase')
      expect(title).toHaveFocus()
    }
    expect(created).toHaveBeenCalledWith(PROJECT_ID, true)
    expect(words).toHaveValue('A tall blue vase')
    expect(screen.queryByRole('button', { name: 'Create it' })).toBeNull()
    expect(requests).toBe(1)
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    expect(await screen.findByTestId('describe-preview')).toHaveFocus()
    expect(requests).toBe(2)
    expect(api.calls.filter((call) => call.channel === 'studio3d:create').map((call) => call.req))
      .toEqual([{ previewId: 'request-1' }])
    await user.click(screen.getByRole('button', { name: 'Create it' }))
    expect(api.calls.filter((call) => call.channel === 'studio3d:create').map((call) => call.req))
      .toEqual([{ previewId: 'request-1' }, { previewId: 'request-2' }])
    await complete()
  })

  it('shows a previous job failure without moving focus out of the next title', async () => {
    const user = userEvent.setup()
    let reject!: (error: Error) => void
    const api = fakeApi({
      'studio3d:create-preview': preview(),
      'studio3d:create': () => new Promise((_resolve, fail) => { reject = fail })
    })
    const mount = (idea: string) => render(
      <ApiProvider value={api}>
        <DescribeMode initialPrompt={idea} onCreated={() => {}} />
      </ApiProvider>
    )
    const first = mount('A tall blue vase')
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(screen.getByRole('button', { name: 'Create it' }))
    first.unmount()
    mount('A pink bowl')
    const title = screen.getByLabelText('3. Name your creation')
    await user.type(title, 'Petals')
    await act(async () => reject(new Error('unavailable')))
    expect(screen.getByRole('alert')).toHaveTextContent(/didn’t go through/i)
    expect(title).toHaveFocus()
    expect(title).toHaveValue('Petals')
    expect(screen.getByLabelText('2. Describe it')).toHaveValue('A pink bowl')
  })

  it('keeps going when she leaves the screen, and shows progress, Stop and the result when she comes back', async () => {
    const user = userEvent.setup()
    let answer!: (result: Studio3dCreateResult) => void
    const api = fakeApi({
      'studio3d:create-preview': preview(),
      'studio3d:create': () => new Promise<Studio3dCreateResult>((resolve) => (answer = resolve))
    })
    const first = render(
      <ApiProvider value={api}>
        <DescribeMode initialPrompt="A vase" onCreated={() => {}} />
      </ApiProvider>
    )
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(await screen.findByRole('button', { name: 'Create it' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Writing and building')
    first.unmount()

    const created: string[] = []
    render(
      <ApiProvider value={api}>
        <DescribeMode onCreated={(id) => created.push(id)} />
      </ApiProvider>
    )
    expect(screen.getByRole('status')).toHaveTextContent('Writing and building')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    answer({ status: 'ready', project: project() })
    await waitFor(() => expect(created).toEqual([PROJECT_ID]))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('tells her plainly when making it failed', async () => {
    const user = userEvent.setup()
    renderMode(
      {
        'studio3d:create-preview': preview(),
        'studio3d:create': { status: 'failed', projectId: PROJECT_ID, why: 'does-not-fit', message: 'That doesn’t fit as tabletop decor. Try Floor plant.' }
      },
      'A huge tree'
    )
    await user.click(screen.getByRole('button', { name: 'See what will be sent' }))
    await user.click(await screen.findByRole('button', { name: 'Create it' }))
    expect(await screen.findByText(/doesn’t fit as tabletop decor/)).toBeInTheDocument()
  })
})
