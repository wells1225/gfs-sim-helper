import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreatePreview, Studio3dCreateResult, Studio3dProject } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { adjustPng } from './adjust.ts'
import { PhotoMode } from './PhotoMode.tsx'
import { GAME_OPEN, NEEDS_SETUP, NOT_READY, PHOTO_STEPS, STOPPED, stepOf, toneFilter } from './words.ts'

const REENCODED = new Uint8Array([137, 80, 78, 71, 1])
const ADJUSTED = new Uint8Array([137, 80, 78, 71, 2])

vi.mock('../picture/reencode.ts', () => ({
  LONGEST_SIDE: 1024,
  reencodeToPng: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('not a picture')
    return { png: REENCODED, width: 4, height: 2, thumbnail: 'data:image/png;base64,AAAA' }
  })
}))

vi.mock('./adjust.ts', () => ({
  adjustPng: vi.fn(async (png: Uint8Array, tone: string) => (tone === 'natural' ? png : ADJUSTED))
}))

afterEach(() => {
  cleanup()
  vi.mocked(adjustPng).mockClear()
})

const FORBIDDEN_HER_JARGON =
  /\b(?:DBPF|FNV|IPC|JSON|SHA-256|hash|mesh|LOD|UV|texture|package|donor|archetype|placeholder|EXIF|WebGL|three|GLB|GPU|VRAM|CUDA|trellis|TripoSR|Blender)\b/i

function expectPlainWords() {
  const text = document.body.textContent ?? ''
  expect(text).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(text).not.toMatch(/[—–]/)
}

const PROJECT = { id: 's3-20261129-120000-abcd', title: 'Blue Vase', mode: 'photo', archetype: 'tabletop-decor' } as Studio3dProject

function preview(eligibility: Studio3dCreatePreview['eligibility']): Studio3dCreatePreview {
  return { id: 's3p-7', projectId: '', text: 'Your photo stays on this PC.', sendsToClaude: false, eligibility, estimatedMaxCents: 0 }
}

const PICKED: FakeApiAnswers['studio3d:pick-image'] = { status: 'picked', name: 'blue vase', bytes: new Uint8Array([255, 216, 255]) }

function renderPhoto(answers: FakeApiAnswers) {
  const api = fakeApi({ 'studio3d:pick-image': PICKED, ...answers })
  const onCreated = vi.fn()
  render(
    <ApiProvider value={api}>
      <PhotoMode onCreated={onCreated} />
    </ApiProvider>
  )
  return { api, onCreated }
}

async function pickPhoto(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Choose a photo' }))
  await screen.findByRole('img', { name: 'Your photo: blue vase' })
}

describe('PhotoMode', () => {
  it('keeps a local render separate until she explicitly chooses Photo to 3D', async () => {
    const user = userEvent.setup()
    const { api, onCreated } = renderPhoto({
      'studio3d:local-picture': { status: 'ready', png: REENCODED },
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': { status: 'ready', project: PROJECT }
    })
    await user.type(screen.getByLabelText('Describe one object'), 'blue vase')
    await user.click(screen.getByRole('button', { name: 'Make picture on this PC' }))
    await screen.findByRole('img', { name: 'blue vase' })
    expect(api.calls.map(c => c.channel)).toEqual(['studio3d:local-picture'])
    await user.click(screen.getByRole('button', { name: 'Use in Photo to 3D' }))
    expect(screen.getByRole('img', { name: 'Your photo: blue vase' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(PROJECT))
    expect(api.calls.find(c => c.channel === 'studio3d:create-preview')?.req).toEqual({
      mode: 'photo', archetype: 'tabletop-decor', title: 'blue vase', imagePng: REENCODED
    })
  })

  it('sends only the re-encoded photo with her kind and name, then hands the new creation on', async () => {
    const user = userEvent.setup()
    const { api, onCreated } = renderPhoto({
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': { status: 'ready', project: PROJECT }
    })
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeDisabled()
    await pickPhoto(user)
    expect(screen.getByRole('textbox', { name: /Name your creation/ })).toHaveValue('blue vase')
    await user.click(screen.getByRole('radio', { name: 'Lamp' }))
    await user.clear(screen.getByRole('textbox', { name: /Name your creation/ }))
    await user.type(screen.getByRole('textbox', { name: /Name your creation/ }), 'Blue Vase')
    expectPlainWords()
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(PROJECT))
    const sent = api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req as Record<string, unknown>
    expect(sent).toEqual({ mode: 'photo', archetype: 'lamp', title: 'Blue Vase', imagePng: REENCODED })
    // Only the re-encoded PNG crosses: never her original bytes.
    expect(sent.imagePng).not.toEqual(PICKED.status === 'picked' ? PICKED.bytes : null)
    expect(api.calls.find((c) => c.channel === 'studio3d:create')!.req).toEqual({ previewId: 's3p-7' })
    // The form is cleared for the next one.
    expect(screen.queryByRole('img', { name: /Your photo/ })).toBeNull()
  })

  it('draws her color touch-up into the photo it sends, and previews it on the thumbnail', async () => {
    const user = userEvent.setup()
    const { api } = renderPhoto({ 'studio3d:create-preview': preview({ kind: 'ok' }), 'studio3d:create': { status: 'ready', project: PROJECT } })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Warmer' }))
    expect(screen.getByRole('button', { name: 'Warmer' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('img', { name: 'Your photo: blue vase' }).style.filter).toBe(toneFilter('warmer'))
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(true))
    expect(adjustPng).toHaveBeenCalledWith(REENCODED, 'warmer')
    expect((api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req as { imagePng: Uint8Array }).imagePng).toBe(ADJUSTED)
  })

  it('points her to the one-click setup when the 3D tools are not installed', async () => {
    const user = userEvent.setup()
    const { api } = renderPhoto({ 'studio3d:create-preview': preview({ kind: 'needs-addon', components: ['blender', 'trellis2-q8'] }) })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(NEEDS_SETUP)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go to setup' })).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
    expectPlainWords()
  })

  it('asks her to save and close the game first, and starts nothing', async () => {
    const user = userEvent.setup()
    const { api } = renderPhoto({ 'studio3d:create-preview': preview({ kind: 'game-running' }) })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(GAME_OPEN)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Go to setup' })).toBeNull()
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
  })

  it('says so plainly when Photo to 3D is not ready on this PC', async () => {
    const user = userEvent.setup()
    renderPhoto({ 'studio3d:create-preview': preview({ kind: 'not-ready' }) })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(NOT_READY)).toBeInTheDocument()
  })

  it('shows each step as it runs, cancels the job by its preview id, and keeps her photo to try again', async () => {
    const user = userEvent.setup()
    let finish: (result: Studio3dCreateResult) => void = () => {}
    const { api } = renderPhoto({
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': () => new Promise<Studio3dCreateResult>((resolve) => (finish = resolve)),
      'studio3d:job-cancel': { status: 'cancelled' }
    })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(`Step 1 of 3: ${PHOTO_STEPS[0]}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Make it in 3D' })).toBeNull()
    act(() => api.emitProgress({ task: 'studio3d-job', stage: 'building', done: 1, total: 3 }))
    expect(screen.getByText(`Step 2 of 3: ${PHOTO_STEPS[1]}`)).toBeInTheDocument()
    // Another task's progress never moves this bar.
    act(() => api.emitProgress({ task: 'studio3d-addon', stage: 'downloading', done: 9, total: 10 }))
    expect(screen.getByText(`Step 2 of 3: ${PHOTO_STEPS[1]}`)).toBeInTheDocument()
    act(() => api.emitProgress({ task: 'studio3d-job', stage: 'packing', done: 2, total: 3 }))
    expect(screen.getByText(`Step 3 of 3: ${PHOTO_STEPS[2]}`)).toBeInTheDocument()
    expectPlainWords()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.calls.find((c) => c.channel === 'studio3d:job-cancel')!.req).toEqual({ jobId: 's3p-7' })
    expect(screen.getByText('Stopping…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    act(() => finish({ status: 'failed', projectId: null, why: 'cancelled', message: 'x' }))
    expect(await screen.findByText(STOPPED)).toBeInTheDocument()
    expect(screen.queryByTestId('studio3d-photo-progress')).toBeNull()
    expect(screen.getByRole('img', { name: 'Your photo: blue vase' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled()
  })

  it('reads a game that opened mid-way with the same friendly line, and other failures in main’s words', async () => {
    const user = userEvent.setup()
    const results: Studio3dCreateResult[] = [
      { status: 'failed', projectId: null, why: 'game-running', message: 'Close The Sims 4 first, then try again.' },
      { status: 'failed', projectId: null, why: 'does-not-fit', message: 'This doesn’t fit as a lamp. Try Decor instead.' }
    ]
    renderPhoto({ 'studio3d:create-preview': preview({ kind: 'ok' }), 'studio3d:create': () => results.shift()! })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(GAME_OPEN)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText('This doesn’t fit as a lamp. Try Decor instead.')).toBeInTheDocument()
  })

  it('recovers when a call throws or the photo cannot be read', async () => {
    const user = userEvent.setup()
    renderPhoto({
      'studio3d:pick-image': { status: 'picked', name: 'broken', bytes: new Uint8Array([0]) }
    })
    await user.click(screen.getByRole('button', { name: 'Choose a photo' }))
    expect(await screen.findByText('Sims Helper couldn’t open that picture. Try another one.')).toBeInTheDocument()
    cleanup()

    renderPhoto({
      'studio3d:create-preview': () => {
        throw new Error('ipc down')
      }
    })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText('That didn’t go through. Try again in a moment.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled()
  })

  it('never starts a job after she left the screen while it was getting ready', async () => {
    const user = userEvent.setup()
    let answer: (preview: Studio3dCreatePreview) => void = () => {}
    const { api } = renderPhoto({
      'studio3d:create-preview': () => new Promise<Studio3dCreatePreview>((resolve) => (answer = resolve)),
      'studio3d:create': { status: 'ready', project: PROJECT }
    })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    cleanup()
    await act(async () => answer(preview({ kind: 'ok' })))
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
  })

  it('asks main once for a double click on Make it in 3D', async () => {
    const user = userEvent.setup()
    // The first answer is still on its way when the second click lands.
    const { api } = renderPhoto({ 'studio3d:create-preview': () => new Promise<Studio3dCreatePreview>(() => {}) })
    await pickPhoto(user)
    await user.dblClick(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(api.calls.filter((c) => c.channel === 'studio3d:create-preview')).toHaveLength(1)
  })

  it('lets her press Cancel again when the first cancel did not go through', async () => {
    const user = userEvent.setup()
    let tries = 0
    const { api } = renderPhoto({
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': () => new Promise<Studio3dCreateResult>(() => {}),
      'studio3d:job-cancel': () => {
        tries += 1
        if (tries === 1) throw new Error('ipc down')
        return { status: 'cancelled' as const }
      }
    })
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.calls.filter((c) => c.channel === 'studio3d:job-cancel')).toHaveLength(2)
    expect(screen.getByText('Stopping…')).toBeInTheDocument()
  })

  it('shows main’s refusal when the picked file is too big', async () => {
    const user = userEvent.setup()
    renderPhoto({ 'studio3d:pick-image': { status: 'refused', why: 'too-big' } })
    await user.click(screen.getByRole('button', { name: 'Choose a photo' }))
    expect(await screen.findByText('That picture is too big. Pick one under 25 MB.')).toBeInTheDocument()
  })
})

describe('stepOf', () => {
  it('moves through the three steps and fills the bar at the end', () => {
    expect(stepOf(null)).toEqual({ step: 0, percent: 5 })
    expect(stepOf({ task: 'studio3d-job', stage: 'building', done: 0, total: 3 })).toEqual({ step: 0, percent: 17 })
    expect(stepOf({ task: 'studio3d-job', stage: 'building', done: 1, total: 3 })).toEqual({ step: 1, percent: 50 })
    expect(stepOf({ task: 'studio3d-job', stage: 'packing', done: 2, total: 3 })).toEqual({ step: 2, percent: 83 })
    expect(stepOf({ task: 'studio3d-job', stage: 'packing', done: 3, total: 3 })).toEqual({ step: 2, percent: 100 })
    expect(stepOf({ task: 'studio3d-job', stage: 'building', done: 0, total: null })).toEqual({ step: 0, percent: 5 })
  })
})
