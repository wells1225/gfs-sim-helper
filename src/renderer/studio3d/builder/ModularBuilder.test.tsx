import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreatePreview, Studio3dProject } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { designFromParts, MODULAR_KIT_ID } from './kit.ts'
import { ModularBuilder, previewOf } from './ModularBuilder.tsx'
import { BUILDER_NOT_READY } from './words.ts'

const shown: { label: string; triangles: number }[] = []
vi.mock('../viewer/Viewer.tsx', () => ({
  Viewer: ({ mesh, label }: { mesh: { indices: Uint32Array }; label: string }) => {
    shown.push({ label, triangles: mesh.indices.length / 3 })
    return null
  }
}))

afterEach(() => {
  cleanup()
  shown.length = 0
})

const FORBIDDEN_HER_JARGON = /\b(?:IPC|JSON|mesh|LOD|UV|texture|package|donor|archetype|placeholder|WebGL|GLB|GPU|Blender|kit)\b/i

const PROJECT = { id: 's3-20261129-120000-abcd', title: 'Reading Chair', mode: 'modular', archetype: 'armchair' } as Studio3dProject

function preview(eligibility: Studio3dCreatePreview['eligibility']): Studio3dCreatePreview {
  return { id: 's3m-7', projectId: '', text: 'Your design stays on this PC.', sendsToClaude: false, eligibility, estimatedMaxCents: 0 }
}

function renderBuilder(answers: FakeApiAnswers = {}) {
  const api = fakeApi(answers)
  const onCreated = vi.fn()
  render(
    <ApiProvider value={api}>
      <ModularBuilder onCreated={onCreated} />
    </ApiProvider>
  )
  return { api, onCreated }
}

describe('ModularBuilder', () => {
  it('opens on her click and shows a lamp first, built on this PC, with no call to main until she makes it', async () => {
    const { api } = renderBuilder()
    expect(shown).toEqual([])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start building' }))
    expect(screen.getByRole('radio', { name: 'Table lamp' })).toBeChecked()
    expect(shown.at(-1)?.triangles).toBeGreaterThan(0)
    expect(api.calls).toEqual([])
    expect(document.body.textContent).not.toMatch(FORBIDDEN_HER_JARGON)
    expect(document.body.textContent).not.toMatch(/[—–]/)
  })

  it('sends the parts she picked, which main reads back as the same design, and opens what was made', async () => {
    const user = userEvent.setup()
    const { api, onCreated } = renderBuilder({ 'studio3d:create-preview': preview({ kind: 'ok' }), 'studio3d:create': { status: 'ready', project: PROJECT } })
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('radio', { name: 'Armchair' }))
    await user.click(screen.getByRole('button', { name: 'Padded' }))
    await user.click(screen.getByRole('button', { name: 'Seat: Sage' }))
    await user.click(screen.getByRole('radio', { name: 'Small' }))
    await user.type(screen.getByLabelText('4. Give it a name'), 'Reading Chair')
    expect(shown.at(-1)?.label).toBe('Reading Chair')
    await user.click(screen.getByRole('button', { name: 'Make my design' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(PROJECT))
    const sent = api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req as {
      mode: string
      archetype: string
      title: string
      modular: { kitId: string; parts: unknown }
    }
    expect(sent).toMatchObject({ mode: 'modular', archetype: 'armchair', title: 'Reading Chair' })
    const design = designFromParts(sent.archetype, sent.modular.kitId, sent.modular.parts)
    expect(sent.modular.kitId).toBe(MODULAR_KIT_ID)
    expect(design).toMatchObject({ archetype: 'armchair', size: 0.9, styles: { arms: 'padded' }, materials: { seat: 'sage' } })
    expect(api.calls.find((c) => c.channel === 'studio3d:create')!.req).toEqual({ previewId: 's3m-7' })
    expect(shown.at(-1)?.triangles).toBe(previewOf(design!).indices.length / 3)
  })

  it('says so plainly when main is not ready, and makes nothing', async () => {
    const user = userEvent.setup()
    const { api, onCreated } = renderBuilder({ 'studio3d:create-preview': preview({ kind: 'not-ready' }) })
    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('button', { name: 'Make my design' }))
    expect(await screen.findByText(BUILDER_NOT_READY)).toBeInTheDocument()
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('does not start studio3d:create if unmounted while awaiting preview', async () => {
    const user = userEvent.setup()
    let resolvePreview!: (v: Studio3dCreatePreview) => void
    const api = fakeApi({
      'studio3d:create-preview': () =>
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
      'studio3d:create': { status: 'ready', project: PROJECT }
    })
    const onCreated = vi.fn()
    const { unmount } = render(
      <ApiProvider value={api}>
        <ModularBuilder onCreated={onCreated} />
      </ApiProvider>
    )

    await user.click(screen.getByRole('button', { name: 'Start building' }))
    await user.click(screen.getByRole('button', { name: 'Make my design' }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'studio3d:create-preview')).toBe(true))

    unmount()
    resolvePreview(preview({ kind: 'ok' }))
    await new Promise((r) => setTimeout(r, 15))
    expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(false)
    expect(onCreated).not.toHaveBeenCalled()
  })
})
