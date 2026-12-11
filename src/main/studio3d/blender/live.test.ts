// @vitest-environment node
// Live Windows end-to-end tests of the 3D-7 Blender geometry pipeline running headless portable Blender 5.2.5
// inside 3D-6's real sandbox-run.exe (AppContainer + Job Object).
// Skipped unless SANDBOX_RUN_LIVE_DIR, BLENDER_DIR and SANDBOX_RUN_LIVE_ROOT are set on Windows.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Gate } from '../../ports.ts'
import { BPY_GUARD_MODULE } from '../bpy/guard.ts'
import { compileObjectPackage } from '../package/compile.ts'
import { encodeGlb } from '../package/glb.ts'
import { K1_DECOR_DONOR_PROFILE } from '../package/k1-cube.ts'
import { admitStart } from '../run/admit.ts'
import { readFileFacts } from '../run/facts.ts'
import { createJobManager } from '../run/jobs.ts'
import type { SandboxLauncher } from '../run/protocol.ts'
import { probeVram } from '../run/vram.ts'
import { BLENDER_ARCHETYPES } from './archetypes.ts'
import { computeUvArea } from './geometry-checks.ts'
import { runBlenderPipeline } from './pipeline.ts'

const launcherDir = process.env.SANDBOX_RUN_LIVE_DIR
const blenderDir = process.env.BLENDER_DIR
const root = process.env.SANDBOX_RUN_LIVE_ROOT
const live = process.platform === 'win32' && !!launcherDir && !!blenderDir && !!root

function diskGate(base: string): Gate {
  const inside = (path: string): string => {
    if (!path.startsWith(base)) throw new Error(`outside test root: ${path}`)
    return path
  }
  return {
    async run(request) {
      for (const op of request.ops) {
        if (op.op === 'mkdir') mkdirSync(inside(op.path), { recursive: true })
        else if (op.op === 'write') writeFileSync(inside(op.path), op.data, { flag: 'wx' })
        else if (op.op === 'remove') rmSync(inside(op.path), { recursive: true, force: true })
        else throw new Error(`unexpected op ${op.op}`)
      }
      return { status: 'done' }
    }
  }
}

/** Builds a high-poly floating UV sphere GLB (~8,192 triangles) for testing Mode C decimation & grounding. */
function buildHighPolySphereGlb(latSegs = 64, lonSegs = 64, radius = 1.0, centerY = 2.5): Uint8Array {
  const verts: number[] = []
  const norms: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let lat = 0; lat <= latSegs; lat += 1) {
    const theta = (lat * Math.PI) / latSegs
    const sinT = Math.sin(theta)
    const cosT = Math.cos(theta)
    for (let lon = 0; lon <= lonSegs; lon += 1) {
      const phi = (lon * 2 * Math.PI) / lonSegs
      const nx = sinT * Math.cos(phi)
      const ny = cosT
      const nz = sinT * Math.sin(phi)
      verts.push(nx * radius, centerY + ny * radius, nz * radius)
      norms.push(nx, ny, nz)
      uvs.push(lon / lonSegs, lat / latSegs)
    }
  }
  const stride = lonSegs + 1
  for (let lat = 0; lat < latSegs; lat += 1) {
    for (let lon = 0; lon < lonSegs; lon += 1) {
      const a = lat * stride + lon
      const b = a + stride
      indices.push(a, a + 1, b)
      indices.push(a + 1, b + 1, b)
    }
  }
  return encodeGlb({
    positions: Float32Array.from(verts),
    normals: Float32Array.from(norms),
    uvs: Float32Array.from(uvs),
    indices: Uint32Array.from(indices)
  })
}

const VALID_CHAIR_BPY = `
import bpy

def add_box(name, cx, cy, cz, sx, sy, sz):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(cx, cy, cz))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (sx, sy, sz)

# Blender Z-up, +Y back / -Y front (maps to Sims 4 Y-up, -Z back / +Z front).
# Seat pan top at z = 0.462 (4% below the measured 0.481 target -> within 10% uniform correction!).
# Floating +0.20 m above floor to verify grounding.
z_off = 0.20
add_box("seat", 0.0, 0.0, z_off + 0.437, 0.44, 0.44, 0.05)
add_box("back", 0.0, 0.19, z_off + 0.67, 0.44, 0.06, 0.48)
for lx in (-0.18, 0.18):
    for ly in (-0.18, 0.18):
        add_box(f"leg_{lx}_{ly}", lx, ly, z_off + 0.206, 0.04, 0.04, 0.412)

mat = bpy.data.materials.new("Oak")
bsdf = mat.node_tree.nodes.get("Principled BSDF")
if bsdf is not None:
    bsdf.inputs["Base Color"].default_value = (0.45, 0.28, 0.14, 1.0)
for obj in bpy.context.scene.objects:
    if obj.type == "MESH":
        obj.data.materials.append(mat)
`

const HIGH_SEAT_CHAIR_BPY = `
import bpy

def add_box(name, cx, cy, cz, sx, sy, sz):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(cx, cy, cz))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (sx, sy, sz)

# Barstool seat at z = 0.58 m -> needs 17.1% reduction to 0.481 (> 10% cap) -> must refuse!
add_box("seat", 0.0, 0.0, 0.555, 0.44, 0.44, 0.05)
add_box("back", 0.0, 0.19, 0.80, 0.44, 0.06, 0.44)
for lx in (-0.18, 0.18):
    for ly in (-0.18, 0.18):
        add_box(f"leg_{lx}_{ly}", lx, ly, 0.265, 0.04, 0.04, 0.53)
`

const BLOCKED_CHAIR_BPY = `
import bpy

def add_box(name, cx, cy, cz, sx, sy, sz):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(cx, cy, cz))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (sx, sy, sz)

# Valid 0.481 m seat, plus a giant spike right in the sitting keep-out box!
add_box("seat", 0.0, 0.0, 0.456, 0.44, 0.44, 0.05)
add_box("back", 0.0, 0.19, 0.70, 0.44, 0.06, 0.44)
add_box("blocker", 0.0, -0.05, 0.70, 0.14, 0.14, 0.42)
for lx in (-0.18, 0.18):
    for ly in (-0.18, 0.18):
        add_box(f"leg_{lx}_{ly}", lx, ly, 0.2155, 0.04, 0.04, 0.431)
`

const SIDE_TABLE_BPY = `
import bpy

def add_box(name, cx, cy, cz, sx, sy, sz):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(cx, cy, cz))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (sx, sy, sz)

# Side table top at z = 0.72 (within 10% of the measured 0.741 target) covering center slot (0, 0.741, 0).
# Legs sit outside the front knee-room box (|x| <= 0.2).
add_box("top", 0.0, 0.0, 0.70, 0.56, 0.56, 0.04)
for lx in (-0.23, 0.23):
    for ly in (-0.23, 0.23):
        add_box(f"leg_{lx}_{ly}", lx, ly, 0.34, 0.04, 0.04, 0.68)
`

describe.skipIf(!live)('Blender geometry pipeline live inside sandbox-run.exe (Windows)', () => {
  async function makeDeps() {
    ;(process as { resourcesPath?: string }).resourcesPath = launcherDir!
    const sandbox: SandboxLauncher = (await import('../run/launch.ts')).sandboxLauncher
    const paths = {
      toolsDir: dirname(blenderDir!),
      outboxDir: join(root!, 'outbox'),
      workDir: join(root!, 'SimsHelperWork')
    }
    const exePath = join(blenderDir!, 'blender.exe')
    const exeFacts = await readFileFacts(exePath)
    expect(exeFacts?.isFile).toBe(true)
    let seq = 0
    const jobs = createJobManager({
      gate: diskGate(root!),
      paths,
      newId: () => `b3d7-${Date.now()}-${(seq += 1)}`,
      gameState: async () => 'not-running',
      holdGpuJob: () => () => undefined,
      launcher: sandbox,
      admit: (request) =>
        admitStart(request, {
          gameState: async () => 'not-running',
          fileFacts: readFileFacts,
          probeVram: () => probeVram(sandbox)
        })
    })
    return {
      paths,
      deps: {
        jobs,
        blenderToolDir: blenderDir!,
        blenderExe: { path: exePath, bytes: exeFacts!.bytes, sha256: exeFacts!.sha256 }
      }
    }
  }

  it('fits a Mode B dining chair within 1 cm of 0.481 m, bakes diffuse PNG, exports 3 LODs, and cleans up', async () => {
    const { paths, deps } = await makeDeps()
    const res = await runBlenderPipeline(
      {
        archetype: 'dining-chair',
        input: { kind: 'bpy-script', script: VALID_CHAIR_BPY, guardModule: BPY_GUARD_MODULE },
        textureSize: 256,
        bakeDiffuse: true
      },
      deps
    )
    expect(res.status, res.status !== 'ok' ? JSON.stringify(res) : '').toBe('ok')
    if (res.status !== 'ok') return
    expect(res.output.bounds.min[1]).toBeCloseTo(0, 2)
    expect(res.output.fit.measuredContactHeight).toBeCloseTo(0.481, 2)
    expect(res.output.fit.correctionRatio!).toBeLessThanOrEqual(0.1)
    expect(res.output.diffuse.width).toBe(256)
    expect(res.output.diffuse.height).toBe(256)
    expect(res.output.bakedTexture).toBe(true)
    expect(res.output.lods[0].triangles).toBeLessThanOrEqual(10_000)
    expect(res.output.lods[1].triangles).toBeLessThanOrEqual(2_500)
    expect(res.output.lods[2].triangles).toBeLessThanOrEqual(800)
    // I1 & I2: every LOD must stay grounded on y = 0 and preserve non-zero UV area.
    for (const lod of res.output.lods) {
      expect(Math.abs(lod.bounds.min[1])).toBeLessThanOrEqual(0.015)
      expect(computeUvArea(lod.mesh.uvs, lod.mesh.indices)).toBeGreaterThan(0.01)
    }
    expect(existsSync(join(paths.workDir, res.jobId))).toBe(false)
  }, 240_000)

  it('refuses a too-tall barstool as a dining chair with the plain-English suggestion', async () => {
    const { deps } = await makeDeps()
    const res = await runBlenderPipeline(
      {
        archetype: 'dining-chair',
        input: { kind: 'bpy-script', script: HIGH_SEAT_CHAIR_BPY, guardModule: BPY_GUARD_MODULE },
        textureSize: 256
      },
      deps
    )
    expect(res.status).toBe('does-not-fit')
    if (res.status !== 'does-not-fit') return
    expect(res.reason).toBe('contact-height-mismatch')
    expect(res.message).toBe(BLENDER_ARCHETYPES['dining-chair'].doesNotFitMessage)
  }, 240_000)

  it('refuses a dining chair with geometry blocking the sitting keep-out box', async () => {
    const { deps } = await makeDeps()
    const res = await runBlenderPipeline(
      {
        archetype: 'dining-chair',
        input: { kind: 'bpy-script', script: BLOCKED_CHAIR_BPY, guardModule: BPY_GUARD_MODULE },
        textureSize: 256
      },
      deps
    )
    expect(res.status).toBe('does-not-fit')
    if (res.status !== 'does-not-fit') return
    expect(res.reason).toBe('keep-out-intrusion')
    expect(res.message).toBe(BLENDER_ARCHETYPES['dining-chair'].doesNotFitMessage)
  }, 240_000)

  it('decimates a high-poly floating Mode C GLB into LOD0..2 <= caps and compiles a valid .package', async () => {
    const { deps } = await makeDeps()
    const rawGlb = buildHighPolySphereGlb(64, 64, 1.0, 2.5)
    const res = await runBlenderPipeline(
      {
        archetype: 'tabletop-decor',
        input: { kind: 'mesh', fileName: 'photo_raw.glb', bytes: rawGlb, normalizeScale: true },
        textureSize: 256,
        bakeDiffuse: true
      },
      deps
    )
    expect(res.status, res.status !== 'ok' ? JSON.stringify(res) : '').toBe('ok')
    if (res.status !== 'ok') return
    const [lod0, lod1, lod2] = res.output.lods
    expect(lod0.triangles).toBeLessThanOrEqual(6_000)
    expect(lod1.triangles).toBeLessThanOrEqual(2_500)
    expect(lod2.triangles).toBeLessThanOrEqual(800)
    expect(lod1.triangles).toBeLessThanOrEqual(lod0.triangles)
    expect(lod2.triangles).toBeLessThanOrEqual(lod1.triangles)
    expect(res.output.bounds.min[1]).toBeCloseTo(0, 2)

    // Verify outputs feed straight into 3D-3's package compiler!
    const compiled = compileObjectPackage({
      projectId: 'live-3d7-sphere',
      title: 'Live Test Sphere',
      description: 'Generated via Blender 5.2.5 inside sandbox-run.exe',
      price: 25,
      lods: [lod0.mesh, lod1.mesh, lod2.mesh],
      swatches: [{ name: 'default', colorArgb: 0xffb8a99a, diffuse: res.output.diffuse }],
      donor: K1_DECOR_DONOR_PROFILE,
      allowPlaceholderDonor: true
    })
    expect(compiled.ok).toBe(true)
  }, 240_000)

  it('loads required guardModule before running a side-table bpy script and verifies slot support', async () => {
    const { deps } = await makeDeps()
    const guardSource = [
      'installed = False',
      'def install(input_dir, work_dir):',
      '    global installed',
      '    installed = True',
      ''
    ].join('\n')
    const guardModule = {
      name: 'test_guard.py',
      source: guardSource,
      bytes: Buffer.byteLength(guardSource, 'utf8'),
      sha256: createHash('sha256').update(guardSource, 'utf8').digest('hex')
    }
    const res = await runBlenderPipeline(
      {
        archetype: 'side-table',
        input: { kind: 'bpy-script', script: SIDE_TABLE_BPY, guardModule },
        textureSize: 256,
        bakeDiffuse: true
      },
      deps
    )
    expect(res.status, res.status !== 'ok' ? JSON.stringify(res) : '').toBe('ok')
    if (res.status !== 'ok') return
    expect(res.output.fit.measuredContactHeight).toBeCloseTo(0.741, 2)
  }, 240_000)

  it('fails closed when a guardModule does not define install() (B1)', async () => {
    const { deps } = await makeDeps()
    const brokenGuard = 'x = 1\n'
    const res = await runBlenderPipeline(
      {
        archetype: 'tabletop-decor',
        input: {
          kind: 'bpy-script',
          script: 'import bpy\nbpy.ops.mesh.primitive_cube_add(size=0.3)\n',
          guardModule: {
            name: 'broken_guard.py',
            source: brokenGuard,
            bytes: Buffer.byteLength(brokenGuard, 'utf8'),
            sha256: createHash('sha256').update(brokenGuard, 'utf8').digest('hex')
          }
        },
        textureSize: 256
      },
      deps
    )
    expect(res.status).toBe('failed')
    if (res.status === 'failed') {
      expect(res.why).toBe('invalid-output')
      expect(res.detail).toContain('install()')
    }
  }, 240_000)

  it('preserves parent empty rotation & scale when baking transforms (B2) and bakes accurate Standard sRGB albedo (I4)', async () => {
    const { deps } = await makeDeps()
    // Build a tall post along local Z (0.2 x 0.2 x 0.8), parented under an Empty rotated 90 deg on X and scaled 0.5.
    // Wait: in Blender Z-up, rotating (0.2 x 0.8 x 0.2) lying along Y by +90 deg on X stands it upright along Z,
    // and scaling by 0.5 makes it 0.10 x 0.10 x 0.40 (tall!). If parent empty were deleted before baking, it would stay flat (0.20 tall)!
    const script = `
import bpy, math

empty = bpy.data.objects.new("ParentRoot", None)
bpy.context.collection.objects.link(empty)
empty.rotation_euler = (math.radians(90.0), 0.0, 0.0)
empty.scale = (0.5, 0.5, 0.5)

bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
cube = bpy.context.active_object
cube.scale = (0.2, 0.8, 0.2)
cube.parent = empty

# Linear RGB (0.8, 0.2, 0.2) -> sRGB approx (231, 124, 124). Under AgX this would be desaturated!
mat = bpy.data.materials.new("RedMat")
bsdf = mat.node_tree.nodes.get("Principled BSDF")
if bsdf is not None:
    bsdf.inputs["Base Color"].default_value = (0.8, 0.2, 0.2, 1.0)
cube.data.materials.append(mat)
`
    const res = await runBlenderPipeline(
      {
        archetype: 'tabletop-decor',
        input: { kind: 'bpy-script', script, guardModule: BPY_GUARD_MODULE },
        textureSize: 256,
        bakeDiffuse: true
      },
      deps
    )
    expect(res.status, res.status !== 'ok' ? JSON.stringify(res) : '').toBe('ok')
    if (res.status !== 'ok') return

    // Parent transform baked: height (Y) ~ 0.40 m, width (X) ~ 0.10 m, depth (Z) ~ 0.10 m.
    const { min, max } = res.output.bounds
    expect(max[1] - min[1]).toBeCloseTo(0.4, 2)
    expect(max[0] - min[0]).toBeCloseTo(0.1, 2)
    expect(max[2] - min[2]).toBeCloseTo(0.1, 2)

    // Check baked diffuse PNG matches Standard sRGB(0.8, 0.2, 0.2) ~= (231, 124, 124) on lit texels!
    const { rgba, width, height } = res.output.diffuse
    let rSum = 0
    let gSum = 0
    let bSum = 0
    let count = 0
    for (let i = 0; i < width * height; i += 1) {
      const r = rgba[i * 4]!
      const g = rgba[i * 4 + 1]!
      const b = rgba[i * 4 + 2]!
      const a = rgba[i * 4 + 3]!
      // Sample baked face texels (skip transparent/unpainted background if any).
      if (a > 240 && r > g + 40) {
        rSum += r
        gSum += g
        bSum += b
        count += 1
      }
    }
    expect(count).toBeGreaterThan(1000)
    expect(Math.abs(rSum / count - 231)).toBeLessThanOrEqual(8)
    expect(Math.abs(gSum / count - 124)).toBeLessThanOrEqual(8)
    expect(Math.abs(bSum / count - 124)).toBeLessThanOrEqual(8)
  }, 240_000)
})
