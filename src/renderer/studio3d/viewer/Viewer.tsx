import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'
import { Button } from '../../components/ui/button.tsx'
import { createPreviewScene, type PreviewScene } from './scene.ts'

function prefersDark(): boolean {
  if (document.documentElement.classList.contains('dark')) return true
  try {
    return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches === true
  } catch {
    return false
  }
}

const meshKeys = new WeakMap<Studio3dPreviewMesh, number>()
let nextMeshKey = 0
function keyOf(mesh: Studio3dPreviewMesh): number {
  let key = meshKeys.get(mesh)
  if (key === undefined) {
    key = ++nextMeshKey
    meshKeys.set(mesh, key)
  }
  return key
}

/** Her creation in 3D: drag to turn it, scroll to zoom. A PC that cannot draw 3D here gets a plain note instead. */
export function Viewer({ mesh, label }: { mesh: Studio3dPreviewMesh; label: string }) {
  // A scene that is let go gives up its drawing context for good, so each model gets a fresh canvas.
  return <ViewerCanvas key={keyOf(mesh)} mesh={mesh} label={label} />
}

function ViewerCanvas({ mesh, label }: { mesh: Studio3dPreviewMesh; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sceneRef = useRef<PreviewScene | null>(null)
  const [cannotDraw, setCannotDraw] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const scene = createPreviewScene(canvas, mesh, { dark: prefersDark() })
    sceneRef.current = scene
    setCannotDraw(scene === null)
    if (scene === null) return
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => scene.resize(canvas.clientWidth, canvas.clientHeight))
    observer?.observe(canvas)
    return () => {
      observer?.disconnect()
      scene.dispose()
      sceneRef.current = null
    }
  }, [mesh])

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-lg border bg-muted">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`3D view of ${label}. Drag to turn it, scroll to zoom.`}
          data-testid="studio3d-viewer"
          className={cannotDraw ? 'hidden' : 'block h-72 w-full cursor-grab touch-none active:cursor-grabbing'}
        />
        {cannotDraw && (
          <p className="p-6 text-sm text-muted-foreground">
            This PC can’t show the 3D view here. Your creation is still fine, and you can see it in the game.
          </p>
        )}
      </div>
      {!cannotDraw && (
        <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
          <span>Drag to turn it. Scroll to zoom.</span>
          <Button variant="ghost" size="sm" onClick={() => sceneRef.current?.resetView()}>
            <RotateCcw className="size-4" aria-hidden="true" /> Reset view
          </Button>
        </div>
      )}
    </div>
  )
}
