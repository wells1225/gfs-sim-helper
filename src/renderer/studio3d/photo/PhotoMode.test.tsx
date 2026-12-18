import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcInvoke } from '../../../shared/ipc.ts'
import type { Studio3dCreatePreview, Studio3dCreateResult, Studio3dProject } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { reencodeToPng } from '../picture/reencode.ts'
import { adjustPng } from './adjust.ts'
import { PhotoMode } from './PhotoMode.tsx'
import { GAME_OPEN, KEEP_CLOSED, KEEP_CLOSED_LOW_MEMORY, LOW_MEMORY_NOTE, NEEDS_SETUP, NOT_READY, PHOTO_STEPS, STOPPED, stepOf, toneFilter } from './words.ts'

const REENCODED = new Uint8Array([137, 80, 78, 71, 1])
const ADJUSTED = new Uint8Array([137, 80, 78, 71, 2])
// A local option's bytes are [7, n]. The fake re-encoder passes them through so each option stays traceable.
const option = (n: number) => new Uint8Array([7, n])
const thumbOf = (n: number) => 'data:image/png;base64,OPT' + n

vi.mock('../picture/reencode.ts', () => ({
  LONGEST_SIDE: 1024,
  reencodeToPng: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('not a picture')
    if (bytes[0] === 7) return { png: bytes, width: 512, height: 512, thumbnail: 'data:image/png;base64,OPT' + bytes[1] }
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

function renderPhoto(
  answers: FakeApiAnswers,
  options: { lowMemory?: boolean; onBuildUsableChair?: (draft: unknown) => void } = {}
) {
  const api = fakeApi({ 'studio3d:pick-image': PICKED, ...answers })
  const onCreated = vi.fn()
  render(
    <ApiProvider value={api}>
      <PhotoMode onCreated={onCreated} lowMemory={options.lowMemory} onBuildUsableChair={options.onBuildUsableChair} />
    </ApiProvider>
  )
  return { api, onCreated }
}

async function pickPhoto(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Choose a photo' }))
  await screen.findByRole('img', { name: 'Your photo: blue vase' })
}

type LocalPicture = IpcInvoke['studio3d:local-picture']

// Local renders that wait until the test answers them, one by one.
function heldPictures() {
  const held: { req: LocalPicture['req']; answer: (res: LocalPicture['res']) => void }[] = []
  return {
    held,
    render: (req: LocalPicture['req']) => new Promise<LocalPicture['res']>((answer) => held.push({ req, answer }))
  }
}

function countedPictures() {
  let made = 0
  return async (): Promise<LocalPicture['res']> => ({ status: 'ready', png: option(++made) })
}

const localCalls = (api: FakeApi) => api.calls.filter((c) => c.channel === 'studio3d:local-picture')
const sentPng = (api: FakeApi) => (api.calls.find((c) => c.channel === 'studio3d:create-preview')?.req as { imagePng: Uint8Array } | undefined)?.imagePng
const largePreview = () => screen.getByRole('img', { name: 'blue vase' })
const optionButton = (n: number) => screen.getByRole('button', { name: `Option ${n}` })
const MAKE_3D: FakeApiAnswers = { 'studio3d:create-preview': preview({ kind: 'ok' }), 'studio3d:create': { status: 'ready', project: PROJECT } }

async function describeVase(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Describe one object'), 'blue vase')
}

async function useInPhotoTo3d(user: ReturnType<typeof userEvent.setup>, api: FakeApi) {
  await user.click(screen.getByRole('button', { name: 'Use in Photo to 3D' }))
  await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
  await waitFor(() => expect(sentPng(api)).toBeDefined())
  return sentPng(api)
}

describe('PromptPicture options', () => {
  it('makes three options strictly one after another and hands the one she picks to Photo to 3D', async () => {
    const user = userEvent.setup()
    const pictures = heldPictures()
    const { api } = renderPhoto({ 'studio3d:local-picture': pictures.render, ...MAKE_3D })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    for (let n = 1; n <= 3; n++) {
      await waitFor(() => expect(pictures.held).toHaveLength(n))
      expect(screen.getByRole('status')).toHaveTextContent(`Making option ${n} of 3…`)
      await act(async () => {})
      expect(localCalls(api)).toHaveLength(n)
      await act(async () => pictures.held[n - 1]!.answer({ status: 'ready', png: option(n) }))
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Use in Photo to 3D' })).toBeEnabled())
    const jobIds = pictures.held.map((h) => h.req.jobId)
    expect(new Set(jobIds).size).toBe(3)
    for (const jobId of jobIds) expect(jobId).toMatch(/^pic-/)
    expect(pictures.held.map((h) => h.req.prompt)).toEqual(['blue vase', 'blue vase', 'blue vase'])
    expect(reencodeToPng).toHaveBeenCalledWith(option(3), 512)

    const group = screen.getByRole('group', { name: 'Picture options' })
    expect(group.querySelectorAll('button')).toHaveLength(3)
    expect(optionButton(1)).toHaveAttribute('aria-pressed', 'true')
    expect(largePreview()).toHaveAttribute('src', thumbOf(1))
    await user.click(optionButton(2))
    expect(optionButton(2)).toHaveAttribute('aria-pressed', 'true')
    expect(optionButton(1)).toHaveAttribute('aria-pressed', 'false')
    expect(largePreview()).toHaveAttribute('src', thumbOf(2))
    expect(screen.getByText('Selected: Option 2')).toBeInTheDocument()
    expectPlainWords()

    expect(await useInPhotoTo3d(user, api)).toEqual(option(2))
    expect(screen.getByText('Option 2 selected below. Choose what it is and give it a name.')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Picture options' })).toBeInTheDocument()
    expect(localCalls(api)).toHaveLength(3)
  })

  it('keeps only the newest four options and a valid selection', async () => {
    const user = userEvent.setup()
    renderPhoto({ 'studio3d:local-picture': countedPictures() })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    await screen.findByRole('button', { name: 'Option 3' })
    await user.click(screen.getByRole('button', { name: 'Make another option' }))
    await screen.findByRole('button', { name: 'Option 4' })
    await user.click(screen.getByRole('button', { name: 'Make another option' }))
    await screen.findByRole('button', { name: 'Option 5' })
    expect(screen.queryByRole('button', { name: 'Option 1' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Picture options' }).querySelectorAll('button')).toHaveLength(4)
    expect(screen.getAllByRole('button', { pressed: true })).toEqual([optionButton(5)])
    expect(largePreview()).toHaveAttribute('src', thumbOf(5))
  })

  it('adds one more option on Make another option and selects it', async () => {
    const user = userEvent.setup()
    renderPhoto({ 'studio3d:local-picture': countedPictures() })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make picture on this PC' }))
    await screen.findByRole('img', { name: 'blue vase' })
    expect(screen.getByText('Selected picture')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Picture options' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Make another option' }))
    await screen.findByRole('button', { name: 'Option 2' })
    expect(optionButton(1)).toHaveAttribute('aria-pressed', 'false')
    expect(optionButton(2)).toHaveAttribute('aria-pressed', 'true')
    expect(largePreview()).toHaveAttribute('src', thumbOf(2))
    expectPlainWords()
  })

  it('clears every option and the status when she changes the words', async () => {
    const user = userEvent.setup()
    renderPhoto({ 'studio3d:local-picture': countedPictures() })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    await screen.findByRole('button', { name: 'Option 3' })
    await user.type(screen.getByLabelText('Describe one object'), 's')
    expect(screen.queryByRole('group', { name: 'Picture options' })).toBeNull()
    expect(screen.queryByRole('img', { name: /blue vase/ })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: 'Make picture on this PC' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Make picture on this PC' }))
    await user.click(await screen.findByRole('button', { name: 'Make another option' }))
    await screen.findByRole('button', { name: 'Option 2' })
    expect(optionButton(1)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Option 3' })).toBeNull()
  })

  it('stops a batch on Cancel during option 2, never starts option 3, and keeps option 1 usable', async () => {
    const user = userEvent.setup()
    const pictures = heldPictures()
    const { api } = renderPhoto({ 'studio3d:local-picture': pictures.render, 'studio3d:job-cancel': { status: 'cancelled' }, ...MAKE_3D })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    await waitFor(() => expect(pictures.held).toHaveLength(1))
    await act(async () => pictures.held[0]!.answer({ status: 'ready', png: option(1) }))
    await waitFor(() => expect(pictures.held).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.calls.find((c) => c.channel === 'studio3d:job-cancel')?.req).toEqual({ jobId: pictures.held[1]!.req.jobId })
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled()
    await act(async () => pictures.held[1]!.answer({ status: 'failed', message: 'Picture stopped. You can try again.' }))
    expect(await screen.findByText('Stopped after 1 option. You can still use what finished below.')).toBeInTheDocument()
    await act(async () => {})
    expect(localCalls(api)).toHaveLength(2)
    expect(largePreview()).toHaveAttribute('src', thumbOf(1))
    expectPlainWords()
    expect(await useInPhotoTo3d(user, api)).toEqual(option(1))
    expect(localCalls(api)).toHaveLength(2)
  })

  it('lets her press Cancel again when stopping did not go through, and still starts no further option', async () => {
    const user = userEvent.setup()
    const pictures = heldPictures()
    let tries = 0
    const { api } = renderPhoto({
      'studio3d:local-picture': pictures.render,
      'studio3d:job-cancel': () => {
        tries += 1
        if (tries === 1) throw new Error('ipc down')
        return { status: 'cancelled' as const }
      }
    })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    await waitFor(() => expect(pictures.held).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Couldn’t stop yet. Try again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await act(async () => pictures.held[0]!.answer({ status: 'ready', png: option(1) }))
    expect(await screen.findByText('Stopped after 1 option. You can still use what finished below.')).toBeInTheDocument()
    expect(localCalls(api)).toHaveLength(1)
  })

  it('stops the batch when option 2 fails and keeps option 1 usable', async () => {
    const user = userEvent.setup()
    const pictures = heldPictures()
    const gameOpened = 'Save and close The Sims 4, then try again. Keep it closed until the job finishes.'
    const { api } = renderPhoto({ 'studio3d:local-picture': pictures.render, ...MAKE_3D })
    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make 3 options' }))
    await waitFor(() => expect(pictures.held).toHaveLength(1))
    await act(async () => pictures.held[0]!.answer({ status: 'ready', png: option(1) }))
    await waitFor(() => expect(pictures.held).toHaveLength(2))
    await act(async () => pictures.held[1]!.answer({ status: 'failed', message: gameOpened }))
    expect(await screen.findByText(`Made 1 of 3 options before stopping: ${gameOpened}`)).toBeInTheDocument()
    await act(async () => {})
    expect(localCalls(api)).toHaveLength(2)
    expectPlainWords()
    expect(await useInPhotoTo3d(user, api)).toEqual(option(1))
  })
})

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

  it('shows memory-friendly save-and-close guidance in low-memory mode without changing larger profiles', async () => {
    const user = userEvent.setup()
    let finish: (result: Studio3dCreateResult) => void = () => {}
    renderPhoto(
      {
        'studio3d:create-preview': preview({ kind: 'ok' }),
        'studio3d:create': () => new Promise<Studio3dCreateResult>((resolve) => (finish = resolve))
      },
      { lowMemory: true }
    )
    expect(screen.getByTestId('studio3d-low-memory-note')).toHaveTextContent(LOW_MEMORY_NOTE)
    expect(screen.getByText(/Pictures are made one at a time/)).toBeInTheDocument()
    expectPlainWords()

    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(KEEP_CLOSED_LOW_MEMORY)).toBeInTheDocument()
    expectPlainWords()
    act(() => finish({ status: 'ready', project: PROJECT }))
    cleanup()

    renderPhoto({
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': () => new Promise<Studio3dCreateResult>(() => {})
    })
    expect(screen.queryByTestId('studio3d-low-memory-note')).toBeNull()
    await pickPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(KEEP_CLOSED)).toBeInTheDocument()
  })

  it('keeps Photo to 3D controls disabled while a local picture render is running so jobs stay sequential', async () => {
    const user = userEvent.setup()
    const pictures = heldPictures()
    renderPhoto({ 'studio3d:local-picture': pictures.render, ...MAKE_3D }, { lowMemory: true })
    await pickPhoto(user)
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled()

    await describeVase(user)
    await user.click(screen.getByRole('button', { name: 'Make picture on this PC' }))
    await waitFor(() => expect(pictures.held).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Choose a different photo' })).toBeDisabled()

    await act(async () => pictures.held[0]!.answer({ status: 'ready', png: option(1) }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Choose a different photo' })).toBeEnabled()
  })

  it('offers Armchair in plain words and sends archetype armchair on preview', async () => {
    const user = userEvent.setup()
    const armchairProject = { ...PROJECT, archetype: 'armchair' as const, title: 'Reading Chair' }
    const { api, onCreated } = renderPhoto({
      'studio3d:create-preview': preview({ kind: 'ok' }),
      'studio3d:create': { status: 'ready', project: armchairProject }
    })
    await pickPhoto(user)
    await user.click(screen.getByRole('radio', { name: 'Armchair' }))
    expectPlainWords()
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(armchairProject))
    expect(api.calls.find((c) => c.channel === 'studio3d:create-preview')?.req).toEqual({
      mode: 'photo',
      archetype: 'armchair',
      title: 'blue vase',
      imagePng: REENCODED
    })
  })

  it('offers an explicit Build a usable chair action only on chair does-not-fit while keeping photo retry intact', async () => {
    const user = userEvent.setup()
    const onBuildUsableChair = vi.fn()
    const { api } = renderPhoto(
      {
        'studio3d:pick-image': { status: 'picked', name: 'pink velvet armchair with gold legs', bytes: new Uint8Array([255, 216, 255]) },
        'studio3d:create-preview': preview({ kind: 'ok' }),
        'studio3d:create': {
          status: 'failed',
          projectId: null,
          why: 'does-not-fit',
          message: "This doesn't fit as an armchair, try Dining Chair or Decor."
        }
      },
      { onBuildUsableChair }
    )
    await user.click(screen.getByRole('button', { name: 'Choose a photo' }))
    await screen.findByRole('img', { name: 'Your photo: pink velvet armchair with gold legs' })
    await user.click(screen.getByRole('radio', { name: 'Armchair' }))
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))

    expect(await screen.findByText(/doesn't fit as an armchair/)).toBeInTheDocument()
    expect(screen.getByText(/standard chair shape.*similar colors/i)).toBeInTheDocument()
    expect(screen.getByText(/exact shape/i)).toBeInTheDocument()
    expect(onBuildUsableChair).not.toHaveBeenCalled()
    expectPlainWords()

    // Original photo and Make it in 3D retry stay intact.
    expect(screen.getByRole('img', { name: 'Your photo: pink velvet armchair with gold legs' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make it in 3D' })).toBeEnabled()

    const callsBefore = api.calls.length
    await user.click(screen.getByRole('button', { name: 'Build a usable chair' }))
    await waitFor(() => expect(onBuildUsableChair).toHaveBeenCalledTimes(1))
    expect(onBuildUsableChair.mock.calls[0]![0]).toMatchObject({
      title: 'pink velvet armchair with gold legs',
      design: {
        archetype: 'armchair',
        materials: { seat: 'blush', arms: 'blush', back: 'blush', legs: 'brass' }
      }
    })
    // Clicking Build a usable chair never starts preview/create automatically.
    expect(api.calls).toHaveLength(callsBefore)
  })

  it('does not offer Build a usable chair for non-chair does-not-fit or non-fit chair failures', async () => {
    const user = userEvent.setup()
    const onBuildUsableChair = vi.fn()
    renderPhoto(
      {
        'studio3d:create-preview': preview({ kind: 'ok' }),
        'studio3d:create': { status: 'failed', projectId: null, why: 'does-not-fit', message: 'Try Decor.' }
      },
      { onBuildUsableChair }
    )
    await pickPhoto(user)
    await user.click(screen.getByRole('radio', { name: 'Lamp' }))
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText('Try Decor.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Build a usable chair' })).toBeNull()
    cleanup()

    renderPhoto(
      {
        'studio3d:create-preview': preview({ kind: 'ok' }),
        'studio3d:create': { status: 'failed', projectId: null, why: 'game-running', message: 'Close The Sims 4.' }
      },
      { onBuildUsableChair }
    )
    await pickPhoto(user)
    await user.click(screen.getByRole('radio', { name: 'Chair' }))
    await user.click(screen.getByRole('button', { name: 'Make it in 3D' }))
    expect(await screen.findByText(GAME_OPEN)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Build a usable chair' })).toBeNull()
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
