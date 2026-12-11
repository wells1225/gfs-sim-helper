// The 3D preview. One of the two files allowed to load three (gate-lint.test.ts). Main sends typed arrays and
// decoded pixels; this builds a BufferGeometry and a DataTexture from them. No loaders, no blob: URLs, no WASM,
// so the page's content security policy stays as it is.
import {
  AmbientLight,
  Color,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
  WebGLRenderer
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Studio3dPreviewMesh } from '../../../shared/model.ts'
import { contactSheetViews, framing } from './framing.ts'

export interface PreviewScene {
  /** Swaps geometry and texture in place without recreating the WebGL context. */
  setMesh(mesh: Studio3dPreviewMesh): void
  /** Puts the camera back where it started. */
  resetView(): void
  resize(width: number, height: number): void
  dispose(): void
}

/** A typed array even when the answer came through a path that turned it into a plain list. */
function float32(values: ArrayLike<number>): Float32Array {
  return values instanceof Float32Array ? values : Float32Array.from(values)
}

function uint32(values: ArrayLike<number>): Uint32Array {
  return values instanceof Uint32Array ? values : Uint32Array.from(values)
}

function uint8(values: ArrayLike<number>): Uint8Array {
  return values instanceof Uint8Array ? values : Uint8Array.from(values)
}

function buildGeometry(mesh: Studio3dPreviewMesh): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(float32(mesh.positions), 3))
  geometry.setAttribute('normal', new BufferAttribute(float32(mesh.normals), 3))
  geometry.setAttribute('uv', new BufferAttribute(float32(mesh.uvs), 2))
  geometry.setIndex(new BufferAttribute(uint32(mesh.indices), 1))
  return geometry
}

function buildTexture(mesh: Studio3dPreviewMesh): DataTexture | null {
  if (mesh.texture === null) return null
  // Row 0 is the top of her picture and UV (0, 0) is its top-left corner, so the rows go in as they are.
  const texture = new DataTexture(uint8(mesh.texture.rgba), mesh.texture.width, mesh.texture.height, RGBAFormat, UnsignedByteType)
  texture.colorSpace = SRGBColorSpace
  texture.flipY = false
  texture.needsUpdate = true
  return texture
}

function sameBounds(a: Studio3dPreviewMesh['bounds'], b: Studio3dPreviewMesh['bounds']): boolean {
  return (
    a.min[0] === b.min[0] &&
    a.min[1] === b.min[1] &&
    a.min[2] === b.min[2] &&
    a.max[0] === b.max[0] &&
    a.max[1] === b.max[1] &&
    a.max[2] === b.max[2]
  )
}

/** Frees the GPU memory and gives the drawing context back now, rather than whenever the page tidies up. */
function letGo(renderer: WebGLRenderer): void {
  renderer.dispose()
  renderer.forceContextLoss()
}

/** Draws `mesh` into `canvas`, or answers null when this PC cannot draw 3D here. Renders only when the view changes. */
export function createPreviewScene(canvas: HTMLCanvasElement, mesh: Studio3dPreviewMesh): PreviewScene | null {
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
  } catch {
    return null
  }
  const made: { dispose(): void }[] = [] // what setup has made so far, let go if it fails part way
  try {
    renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1))
    renderer.outputColorSpace = SRGBColorSpace

    const scene = new Scene()
    // No background: the canvas is see-through, so the page's own light or dark panel shows behind the model.
    scene.add(new AmbientLight(0xffffff, 1.2))
    const sun = new DirectionalLight(0xffffff, 1.6)
    sun.position.set(1.5, 3, 2.5)
    scene.add(sun)

    let geometry = buildGeometry(mesh)
    made.push(geometry)

    let texture = buildTexture(mesh)
    if (texture !== null) made.push(texture)

    const material = new MeshStandardMaterial({ color: texture === null ? 0xcccccc : 0xffffff, map: texture, roughness: 0.85, metalness: 0 })
    made.push(material)
    const meshObject = new Mesh(geometry, material)
    scene.add(meshObject)

    const camera = new PerspectiveCamera(40, 1, 0.01, 100)
    let currentBounds = mesh.bounds
    let view = framing(mesh.bounds)
    const controls = new OrbitControls(camera, canvas)
    made.push(controls)
    controls.enablePan = false
    controls.enableDamping = false

    const render = (): void => renderer.render(scene, camera)
    const resetView = (): void => {
      camera.position.set(...view.position)
      controls.target.copy(new Vector3(...view.target))
      controls.update()
      render()
    }
    controls.addEventListener('change', render)

    const setMesh = (nextMesh: Studio3dPreviewMesh): void => {
      const nextGeometry = buildGeometry(nextMesh)
      const nextTexture = buildTexture(nextMesh)
      const oldGeometry = geometry
      const oldTexture = texture
      geometry = nextGeometry
      texture = nextTexture
      meshObject.geometry = nextGeometry
      material.map = nextTexture
      material.color.setHex(nextTexture === null ? 0xcccccc : 0xffffff)
      material.needsUpdate = true
      oldGeometry.dispose()
      oldTexture?.dispose()

      const boundsChanged = !sameBounds(currentBounds, nextMesh.bounds)
      currentBounds = nextMesh.bounds
      view = framing(nextMesh.bounds)
      if (boundsChanged) {
        resetView()
      } else {
        render()
      }
    }

    const resize = (width: number, height: number): void => {
      if (width <= 0 || height <= 0) return
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      render()
    }
    resize(canvas.clientWidth || 480, canvas.clientHeight || 320)
    resetView()

    return {
      setMesh,
      resetView,
      resize,
      dispose() {
        controls.removeEventListener('change', render)
        controls.dispose()
        geometry.dispose()
        material.dispose()
        texture?.dispose()
        letGo(renderer)
      }
    }
  } catch {
    // A model this PC can't draw: let go of what was made and of the context, and show the plain note instead.
    for (const thing of made) thing.dispose()
    letGo(renderer)
    return null
  }
}

/**
 * The visual check's contact sheet (PR 3D-8): four views of `mesh` in a 2x2 grid on a plain background, drawn
 * once on a canvas of exactly width x height (pixel ratio 1) and saved as PNG bytes. Null when this PC cannot draw.
 */
export async function renderContactSheet(mesh: Studio3dPreviewMesh, width: number, height: number): Promise<Uint8Array | null> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  let renderer: WebGLRenderer
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  } catch {
    return null
  }
  const geometry = new BufferGeometry()
  const material = new MeshStandardMaterial({ roughness: 0.85, metalness: 0 })
  let texture: DataTexture | null = null
  try {
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
    renderer.outputColorSpace = SRGBColorSpace
    renderer.setScissorTest(true)

    const scene = new Scene()
    scene.background = new Color(0xeeeeee)
    scene.add(new AmbientLight(0xffffff, 1.2))
    const sun = new DirectionalLight(0xffffff, 1.6)
    sun.position.set(1.5, 3, 2.5)
    scene.add(sun)

    geometry.setAttribute('position', new BufferAttribute(float32(mesh.positions), 3))
    geometry.setAttribute('normal', new BufferAttribute(float32(mesh.normals), 3))
    geometry.setAttribute('uv', new BufferAttribute(float32(mesh.uvs), 2))
    geometry.setIndex(new BufferAttribute(uint32(mesh.indices), 1))
    if (mesh.texture !== null) {
      texture = new DataTexture(uint8(mesh.texture.rgba), mesh.texture.width, mesh.texture.height, RGBAFormat, UnsignedByteType)
      texture.colorSpace = SRGBColorSpace
      texture.flipY = false
      texture.needsUpdate = true
      material.map = texture
    } else {
      material.color = new Color(0xcccccc)
    }
    scene.add(new Mesh(geometry, material))

    const cellW = Math.floor(width / 2)
    const cellH = Math.floor(height / 2)
    const camera = new PerspectiveCamera(40, cellW / cellH, 0.01, 100)
    contactSheetViews(mesh.bounds).forEach((view, i) => {
      // WebGL counts rows from the bottom: the first view goes top-left
      const left = (i % 2) * cellW
      const bottom = i < 2 ? height - cellH : 0
      renderer.setViewport(left, bottom, cellW, cellH)
      renderer.setScissor(left, bottom, cellW, cellH)
      camera.position.set(...view.position)
      camera.lookAt(new Vector3(...view.target))
      camera.updateProjectionMatrix()
      renderer.render(scene, camera)
    })

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return blob === null ? null : new Uint8Array(await blob.arrayBuffer())
  } catch {
    return null
  } finally {
    geometry.dispose()
    material.dispose()
    texture?.dispose()
    letGo(renderer)
  }
}
