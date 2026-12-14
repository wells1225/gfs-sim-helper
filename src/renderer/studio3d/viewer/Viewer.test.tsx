import { cleanup, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'
import { Viewer } from './Viewer.tsx'

const made: { canvas: HTMLCanvasElement; disposed: boolean; swapped: Studio3dPreviewMesh[] }[] = []
vi.mock('./scene.ts', () => ({
  createPreviewScene: (canvas: HTMLCanvasElement) => {
    const record = { canvas, disposed: false, swapped: [] as Studio3dPreviewMesh[] }
    made.push(record)
    return {
      setMesh: (next: Studio3dPreviewMesh) => record.swapped.push(next),
      resetView: () => {},
      resize: () => {},
      dispose: () => (record.disposed = true)
    }
  }
}))

afterEach(() => {
  cleanup()
  made.length = 0
})

function mesh(projectId: string): Studio3dPreviewMesh {
  return {
    projectId,
    lod: 0,
    positions: new Float32Array(9),
    normals: new Float32Array(9),
    uvs: new Float32Array(6),
    indices: new Uint32Array([0, 1, 2]),
    texture: null,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] }
  }
}

describe('Viewer', () => {
  // Reuse the WebGL context across mesh updates (swapping geometry/texture in place) and dispose on unmount.
  it('reuses the WebGL scene and swaps geometry in place when mesh changes, then disposes on unmount', () => {
    const first = mesh('a')
    const second = mesh('b')
    const { rerender, unmount } = render(<Viewer mesh={first} label="Rug" />)
    rerender(<Viewer mesh={second} label="Rug" />)
    expect(made).toHaveLength(1)
    expect(made[0]!.disposed).toBe(false)
    expect(made[0]!.swapped).toEqual([second])
    expect(screen.getByTestId('studio3d-viewer')).toBe(made[0]!.canvas)
    unmount()
    expect(made[0]!.disposed).toBe(true)
  })

  // The app runs in StrictMode, which sets the view up, lets it go and sets it up again in development.
  it('sets up again on a fresh canvas when StrictMode runs the setup twice', () => {
    render(
      <StrictMode>
        <Viewer mesh={mesh('a')} label="Rug" />
      </StrictMode>
    )
    expect(made.length).toBeGreaterThanOrEqual(2)
    const last = made[made.length - 1]!
    expect(made.slice(0, -1).every((record) => record.disposed && record.canvas !== last.canvas)).toBe(true)
    expect(last.disposed).toBe(false)
    expect(screen.getByTestId('studio3d-viewer')).toBe(last.canvas)
    expect(screen.getAllByTestId('studio3d-viewer')).toHaveLength(1)
    expect(last.canvas).toHaveAccessibleName('3D view of Rug. Drag to turn it, scroll to zoom.')
  })
})
