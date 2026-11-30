import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dProject } from '../../../shared/model.ts'
import { ApiProvider } from '../../api.tsx'
import { fakeApi } from '../../testing/fake-api.ts'
import { Creations } from './Creations.tsx'

vi.mock('../viewer/Viewer.tsx', () => ({ Viewer: () => null }))

afterEach(cleanup)

function project(mode: Studio3dProject['mode']): Studio3dProject {
  return {
    id: 's3-20261129-120000-abcd',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    title: 'Blue Vase',
    mode,
    archetype: mode === 'describe' ? 'tabletop-decor' : 'rug',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#3355aa' }],
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null
  }
}

function show(one: Studio3dProject) {
  render(
    <ApiProvider value={fakeApi({ 'studio3d:preview-mesh': null })}>
      <Creations projects={[one]} openId={one.id} onOpen={() => {}} onChanged={() => {}} />
    </ApiProvider>
  )
}

describe('Creations', () => {
  it('offers colors for a picture creation', () => {
    show(project('picture'))
    expect(screen.getByRole('radiogroup', { name: 'Choose a color to look at' })).toBeInTheDocument()
  })

  it('offers no colors yet for a creation made from her words, since they could not be saved', () => {
    show(project('describe'))
    expect(screen.queryByRole('radiogroup', { name: 'Choose a color to look at' })).toBeNull()
  })

  it('offers to add a creation made from her words once it is ready, never while it is still being made', () => {
    show(project('describe'))
    expect(screen.getByRole('button', { name: 'Add to my game' })).toBeInTheDocument()
    cleanup()
    show({ ...project('describe'), status: 'building' })
    expect(screen.queryByRole('button', { name: 'Add to my game' })).toBeNull()
  })
})
