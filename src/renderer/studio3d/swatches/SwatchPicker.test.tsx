import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dCreateRequest, Studio3dPreviewMesh, Studio3dProject, Studio3dSwatch } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi, type FakeApiAnswers } from '../../testing/fake-api.ts'
import { Creations } from '../creations/Creations.tsx'
import { COLORS_IN_GAME_YET, COZY_PALETTE, SWATCHES_AT_MOST } from './palette.ts'
import { READD_FOR_NEW_COLOR, SwatchPicker } from './SwatchPicker.tsx'

vi.mock('../viewer/scene.ts', () => ({
  createPreviewScene: () => ({ resetView: () => {}, resize: () => {}, dispose: () => {} })
}))

afterEach(cleanup)

const FORBIDDEN_HER_JARGON =
  /\b(?:DBPF|FNV|IPC|JSON|hash|mesh|LOD|texture|package|swatchIndex|MTST|MATD|OBJD|COBJ|variant|hex|RGB)\b/i

const ORIGINAL: Studio3dSwatch = { index: 0, name: 'Original', colorHex: '#c88a4a' }

function project(swatches: Studio3dSwatch[] = [ORIGINAL], updatedAt = '2026-11-29T12:00:00.000Z'): Studio3dProject {
  return {
    id: 's3-20261129-120000-rug1',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt,
    title: 'Sunny Rug',
    mode: 'picture',
    archetype: 'rug',
    status: 'ready',
    swatchCount: swatches.length,
    swatches,
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null
  }
}

/** Main's answer: her original plus the asked-for colors, reindexed, the way planSwatches builds it. */
function savedFrom(req: Studio3dCreateRequest, at: string): Studio3dProject {
  const extras = (req.swatches ?? []).map((s, i) => ({ index: i + 1, name: s.name || `Color ${i + 1}`, colorHex: s.colorHex.toLowerCase() }))
  return project([ORIGINAL, ...extras], at)
}

function colorApi(extra: FakeApiAnswers = {}) {
  let asked: Studio3dCreateRequest | null = null
  let n = 0
  return fakeApi({
    'studio3d:create-preview': (req) => {
      asked = req
      return { id: 's3c-1', projectId: req.projectId ?? '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0 }
    },
    'studio3d:create': () => ({ status: 'ready', project: savedFrom(asked!, `2026-11-29T12:00:0${++n}.000Z`) }),
    ...extra
  })
}

function renderPicker(p: Studio3dProject, api = colorApi(), selected = 0) {
  const onSelect = vi.fn()
  const onSaved = vi.fn()
  render(
    <ApiProvider value={api}>
      <SwatchPicker project={p} selected={selected} onSelect={onSelect} onSaved={onSaved} />
    </ApiProvider>
  )
  return { api, onSelect, onSaved }
}

describe('SwatchPicker', () => {
  it('shows her colors as a choice, with the one in view checked, and picking one asks for it', async () => {
    const p = project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }])
    const { onSelect } = renderPicker(p, colorApi(), 1)
    const group = screen.getByRole('radiogroup', { name: 'Choose a color to look at' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((r) => r.textContent)).toEqual(['Original', 'Sage'])
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    await userEvent.click(radios[0]!)
    expect(onSelect).toHaveBeenCalledWith(0)
    expect(screen.queryByRole('button', { name: 'Take away Original' })).toBeNull()
  })

  it('adds a cozy color in one click, saves it on this PC, and shows it', async () => {
    const { api, onSelect, onSaved } = renderPicker(project())
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add Sage' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const preview = api.calls.find((c) => c.channel === 'studio3d:create-preview')!
    expect(preview.req).toEqual({ mode: 'picture', archetype: 'rug', projectId: 's3-20261129-120000-rug1', swatches: [{ name: 'Sage', colorHex: '#a3b18a' }] })
    expect(api.calls.find((c) => c.channel === 'studio3d:create')!.req).toEqual({ previewId: 's3c-1' })
    expect(onSelect).toHaveBeenLastCalledWith(1)
  })

  it('builds a second quick change on the first, before the list catches up', async () => {
    const { api } = renderPicker(project())
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add Sage' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Sage' })).toBeTruthy())
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add Sky' }))
    await waitFor(() => expect(api.calls.filter((c) => c.channel === 'studio3d:create')).toHaveLength(2))
    const last = api.calls.filter((c) => c.channel === 'studio3d:create-preview').at(-1)!.req as Studio3dCreateRequest
    expect(last.swatches!.map((s) => s.name)).toEqual(['Sage', 'Sky'])
  })

  it('adds her own color with her own name', async () => {
    const { api } = renderPicker(project())
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    const picker = screen.getByLabelText('Pick your own color') as HTMLInputElement
    // A color input takes its value in one go, the way the browser's color dialog sets it.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setValue.call(picker, '#123abc')
    picker.dispatchEvent(new Event('input', { bubbles: true }))
    await userEvent.type(screen.getByLabelText('Name for your color'), 'Ocean')
    await userEvent.click(screen.getByRole('button', { name: 'Add this color' }))
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'studio3d:create')).toBe(true))
    const req = api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req as Studio3dCreateRequest
    expect(req.swatches).toEqual([{ name: 'Ocean', colorHex: '#123abc' }])
  })

  it('takes a color away and keeps the one in view when it was another', async () => {
    const p = project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }, { index: 2, name: 'Sky', colorHex: '#9cc3e0' }])
    const { api, onSelect } = renderPicker(p, colorApi(), 2)
    await userEvent.click(screen.getByRole('button', { name: 'Take away Sage' }))
    await waitFor(() => expect(onSelect).toHaveBeenCalled())
    const req = api.calls.find((c) => c.channel === 'studio3d:create-preview')!.req as Studio3dCreateRequest
    expect(req.swatches).toEqual([{ name: 'Sky', colorHex: '#9cc3e0' }])
    expect(onSelect).toHaveBeenLastCalledWith(1) // Sky moved from 2 to 1
  })

  it('greys out a cozy color she already has and stops at the most colors', async () => {
    const many = Array.from({ length: SWATCHES_AT_MOST }, (_, i) =>
      i === 0 ? ORIGINAL : { index: i, name: COZY_PALETTE[i - 1]!.name, colorHex: COZY_PALETTE[i - 1]!.colorHex }
    )
    renderPicker(project(many))
    expect(screen.queryByRole('button', { name: 'Add a color' })).toBeNull()
    expect(screen.getByText(/the most one creation can have/)).toBeTruthy()
    cleanup()
    renderPicker(project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }]))
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    expect(screen.getByRole('button', { name: 'Sage (you have it)' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Add Sky' })).toHaveProperty('disabled', false)
  })

  it('says plainly when a save did not go through, and changes nothing', async () => {
    const failing = colorApi({ 'studio3d:create': { status: 'failed', projectId: null, why: 'error', message: 'x' } })
    const { onSaved } = renderPicker(project(), failing)
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add Butter' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Sims Helper couldn’t save your colors. Nothing changed. Try again in a moment.')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('clears an old problem when she closes the panel or picks another color', async () => {
    renderPicker(project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }]))
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    const picker = screen.getByLabelText('Pick your own color') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setValue.call(picker, '#a3b18a')
    picker.dispatchEvent(new Event('input', { bubbles: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Add this color' }))
    expect(screen.getByRole('alert').textContent).toBe('You already have that color.')
    setValue.call(picker, '#123456')
    picker.dispatchEvent(new Event('input', { bubbles: true }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Add this color' }))
    cleanup()
    renderPicker(project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }]))
    await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
    const again = screen.getByLabelText('Pick your own color') as HTMLInputElement
    setValue.call(again, '#a3b18a')
    again.dispatchEvent(new Event('input', { bubbles: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Add this color' }))
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('after she adds a color to a creation already in her game, tells her to Undo it and add it again', async () => {
    const answers = (status: Studio3dProject['status']) => {
      let asked: Studio3dCreateRequest | null = null
      return fakeApi({
        'studio3d:create-preview': (req) => {
          asked = req
          return { id: 's3c-1', projectId: req.projectId ?? '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0 }
        },
        'studio3d:create': () => ({ status: 'ready', project: { ...savedFrom(asked!, '2026-11-29T12:00:01.000Z'), status } })
      })
    }
    for (const status of ['installed', 'ready'] as const) {
      renderPicker({ ...project(), status }, answers(status))
      expect(screen.queryByText(READD_FOR_NEW_COLOR)).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
      await userEvent.click(screen.getByRole('button', { name: `Add ${COZY_PALETTE[0]!.name}` }))
      await waitFor(() => expect(screen.getByRole('radiogroup', { name: 'Choose a color to look at' }).textContent).toContain(COZY_PALETTE[0]!.name))
      if (status === 'installed') {
        expect(screen.getByText(READD_FOR_NEW_COLOR)).toBeTruthy()
        expect(READD_FOR_NEW_COLOR).toMatch(/Undo/)
        expect(READD_FOR_NEW_COLOR).toContain('Add to my game')
        expect(READD_FOR_NEW_COLOR).not.toMatch(FORBIDDEN_HER_JARGON)
      } else {
        expect(screen.queryByText(READD_FOR_NEW_COLOR)).toBeNull()
      }
      cleanup()
    }
  })

  it('goes by the list for whether it is in her game, since a color save answers from the stored copy (stale after Undo)', async () => {
    let asked: Studio3dCreateRequest | null = null
    const api = fakeApi({
      'studio3d:create-preview': (req) => {
        asked = req
        return { id: 's3c-1', projectId: req.projectId ?? '', text: '', sendsToClaude: false, eligibility: { kind: 'ok' }, estimatedMaxCents: 0 }
      },
      'studio3d:create': () => ({ status: 'ready', project: { ...savedFrom(asked!, '2026-11-29T12:00:01.000Z'), status: 'installed' } })
    })
    renderPicker({ ...project(), status: 'ready' }, api)
    for (const color of COZY_PALETTE.slice(0, 2)) {
      await userEvent.click(screen.getByRole('button', { name: 'Add a color' }))
      await userEvent.click(screen.getByRole('button', { name: `Add ${color.name}` }))
      await waitFor(() => expect(screen.getByRole('radiogroup', { name: 'Choose a color to look at' }).textContent).toContain(color.name))
    }
    expect(screen.queryByText(READD_FOR_NEW_COLOR)).toBeNull()
  })

  it('says nothing about colors waiting on a check, now that every color goes into her game', () => {
    expect(COLORS_IN_GAME_YET).toBe(true)
    for (const status of ['ready', 'installed'] as const) {
      renderPicker({ ...project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }]), status })
      const text = screen.getByTestId('studio3d-swatches').textContent ?? ''
      expect(text).not.toMatch(/Tyler is checking colors|puts in the original|keeps the original/)
      expect(text).not.toMatch(FORBIDDEN_HER_JARGON)
      cleanup()
    }
  })
})

describe('Creations with colors', () => {
  it('asks main for the color she picks', async () => {
    const mesh = (swatchIndex: number): Studio3dPreviewMesh => ({
      projectId: 's3-20261129-120000-rug1',
      lod: 0,
      positions: new Float32Array(9),
      normals: new Float32Array(9),
      uvs: new Float32Array(6),
      indices: new Uint32Array([0, 1, 2]),
      texture: { width: 1, height: 1, rgba: new Uint8Array([swatchIndex, 0, 0, 255]) },
      bounds: { min: [-1, 0, -1], max: [1, 0.01, 1] }
    })
    const api = fakeApi({ 'studio3d:preview-mesh': (req) => mesh(req.swatchIndex ?? 0) })
    const p = project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }])
    render(
      <ApiProvider value={api}>
        <Creations projects={[p]} openId={p.id} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )
    await waitFor(() => expect(api.calls.some((c) => c.channel === 'studio3d:preview-mesh')).toBe(true))
    await userEvent.click(screen.getByRole('radio', { name: 'Sage' }))
    await waitFor(() =>
      expect(api.calls.filter((c) => c.channel === 'studio3d:preview-mesh').map((c) => (c.req as { swatchIndex: number }).swatchIndex)).toEqual([0, 1])
    )
  })

  it('goes back to the original when the color in view is gone', async () => {
    const api = fakeApi({ 'studio3d:preview-mesh': () => null })
    const three = project([ORIGINAL, { index: 1, name: 'Sage', colorHex: '#a3b18a' }, { index: 2, name: 'Sky', colorHex: '#9cc3e0' }])
    const view = (p: Studio3dProject) => (
      <ApiProvider value={api}>
        <Creations projects={[p]} openId={p.id} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )
    const { rerender } = render(view(three))
    await userEvent.click(screen.getByRole('radio', { name: 'Sky' }))
    rerender(view(project([ORIGINAL], '2026-11-29T12:05:00.000Z')))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Original' }).getAttribute('aria-checked')).toBe('true'))
    const asked = api.calls.filter((c) => c.channel === 'studio3d:preview-mesh').map((c) => (c.req as { swatchIndex: number }).swatchIndex)
    expect(asked.at(-1)).toBe(0)
    expect(asked).not.toContain(3)
  })
})
