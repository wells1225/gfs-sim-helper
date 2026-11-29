// Pure camera maths for the viewer. It does not load three, so tests can check it directly.
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'

/** The camera spot that frames the whole object, looking at its front from slightly above. */
export function framing(bounds: Studio3dPreviewMesh['bounds']): { target: [number, number, number]; position: [number, number, number] } {
  const [minX, minY, minZ] = bounds.min
  const [maxX, maxY, maxZ] = bounds.max
  const target: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
  const radius = Math.max(0.05, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2)
  const distance = radius / Math.sin((40 / 2) * (Math.PI / 180)) // fits a 40° view
  const flat = maxY - minY < 0.1 // a rug: look down at it
  const position: [number, number, number] = flat
    ? [target[0], target[1] + distance * 0.8, target[2] + distance * 0.6]
    : [target[0] + distance * 0.25, target[1] + distance * 0.15, target[2] + distance * 0.95]
  return { target, position }
}

export type SheetView = { name: 'front' | 'right' | 'back' | 'top'; target: [number, number, number]; position: [number, number, number] }

/** The four views of the visual check's contact sheet (PR 3D-8): front, right side, back three-quarter and top. */
export function contactSheetViews(bounds: Studio3dPreviewMesh['bounds']): SheetView[] {
  const { target } = framing(bounds)
  const [minX, minY, minZ] = bounds.min
  const [maxX, maxY, maxZ] = bounds.max
  const radius = Math.max(0.05, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2)
  const d = (radius / Math.sin((40 / 2) * (Math.PI / 180))) * 1.05
  const [x, y, z] = target
  return [
    { name: 'front', target, position: [x, y + d * 0.12, z + d] },
    { name: 'right', target, position: [x + d, y + d * 0.12, z] },
    { name: 'back', target, position: [x - d * 0.7, y + d * 0.3, z - d * 0.65] },
    // a hair off straight down, so "up" for the camera stays well defined
    { name: 'top', target, position: [x, y + d, z + d * 0.001] }
  ]
}
