import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'
import { Button } from '../../components/ui/button.tsx'
import { createPreviewScene, type PreviewScene } from './scene.ts'

const CANVAS_CLASS = 'block h-72 w-full cursor-grab touch-none active:cursor-grabbing'
const canvasName = (label: string): string => `3D view of ${label}. Drag to turn it, scroll to zoom.`

/** Her creation in 3D: drag to turn it, scroll to zoom. A PC that cannot draw 3D here gets a plain note instead. */
export function Viewer({ mesh, label }: { mesh: Studio3dPreviewMesh; label: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sceneRef = useRef<PreviewScene | null>(null)
  const [cannotDraw, setCannotDraw] = useState(false)

  // A scene that is let go gives up its drawing context for good, so every setup (a new model, or StrictMode's
  // second run in development) draws on a canvas made for it here, and the cleanup takes that canvas away again.
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const canvas = document.createElement('canvas')
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('data-testid', 'studio3d-viewer')
    canvas.className = CANVAS_CLASS
    canvas.setAttribute('aria-label', canvasName(label))
    host.appendChild(canvas)
    canvasRef.current = canvas
    const scene = createPreviewScene(canvas, mesh)
    sceneRef.current = scene
    setCannotDraw(scene === null)
    const observer =
      scene === null || typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => scene.resize(canvas.clientWidth, canvas.clientHeight))
    observer?.observe(canvas)
    return () => {
      observer?.disconnect()
      scene?.dispose()
      sceneRef.current = null
      canvasRef.current = null
      canvas.remove()
    }
    // label is kept current by the effect below; a new label never needs a new scene
  }, [mesh])

  useEffect(() => {
    canvasRef.current?.setAttribute('aria-label', canvasName(label))
  }, [label])

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-lg border bg-muted">
        <div ref={hostRef} className={cannotDraw ? 'hidden' : undefined} />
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
