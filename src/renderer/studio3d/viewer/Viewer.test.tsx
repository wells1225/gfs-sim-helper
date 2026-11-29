import { cleanup, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'
import { Viewer } from './Viewer.tsx'

const made: { canvas: HTMLCanvasElement; disposed: boolean }[] = []
vi.mock('./scene.ts', () => ({
  createPreviewScene: (canvas: HTMLCanvasElement) => {
    const record = { canvas, disposed: false }
    made.push(record)
    return { resetView: () => {}, resize: () => {}, dispose: () => (record.disposed = true) }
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
  // A scene that is let go loses its drawing context for good, so a new model always gets a fresh canvas.
  it('draws each new model on a fresh canvas and lets go of the old scene', () => {
    const { rerender, unmount } = render(<Viewer mesh={mesh('a')} label="Rug" />)
    rerender(<Viewer mesh={mesh('b')} label="Rug" />)
    expect(made).toHaveLength(2)
    expect(made[0]!.disposed).toBe(true)
    expect(made[1]!.canvas).not.toBe(made[0]!.canvas)
    expect(screen.getByTestId('studio3d-viewer')).toBe(made[1]!.canvas)
    unmount()
    expect(made[1]!.disposed).toBe(true)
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
