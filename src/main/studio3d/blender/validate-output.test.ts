// @vitest-environment node
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeGlb } from '../package/glb.ts'
import { buildCubeGeometry, buildGoldenCubeTexture } from '../package/k1-cube.ts'
import { encodePng } from '../package/png.ts'
import { BLENDER_ARCHETYPES } from './archetypes.ts'
import { MAX_RESULT_JSON_BYTES, OUTPUT_FILES, validateBlenderOutput } from './validate-output.ts'

async function writeValidDecorWorkDir(dir: string): Promise<void> {
  const cube = buildCubeGeometry(0.4)
  const glb = encodeGlb(cube)
  const png = encodePng(buildGoldenCubeTexture(64))
  await writeFile(join(dir, OUTPUT_FILES.lod0), glb)
  await writeFile(join(dir, OUTPUT_FILES.lod1), glb)
  await writeFile(join(dir, OUTPUT_FILES.lod2), glb)
  await writeFile(join(dir, OUTPUT_FILES.diffuse), png)
  await writeFile(
    join(dir, OUTPUT_FILES.result),
    JSON.stringify({
      status: 'ok',
      archetype: 'tabletop-decor',
      bounds: { min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] },
      fit: {
        scaleApplied: 1,
        translationApplied: [0, 0, 0],
        measuredContactHeight: null,
        targetContactHeight: null,
        correctionRatio: null
      },
      lods: [
        { lod: 0, file: 'lod0.glb', triangles: 12, vertices: 24 },
        { lod: 1, file: 'lod1.glb', triangles: 12, vertices: 24 },
        { lod: 2, file: 'lod2.glb', triangles: 12, vertices: 24 }
      ],
      texture: { file: 'diffuse.png', width: 64, height: 64, baked: true }
    })
  )
}

describe('untrusted Blender output validator', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sims-helper-blender-val-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('accepts valid lod0..lod2 GLBs + diffuse.png + result.json', async () => {
    await writeValidDecorWorkDir(root)
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('ok')
    if (res.status !== 'ok') return
    expect(res.output.lods).toHaveLength(3)
    expect(res.output.lods[0].triangles).toBe(12)
    expect(res.output.diffuse.width).toBe(64)
    expect(res.output.diffuse.height).toBe(64)
    expect(res.output.bakedTexture).toBe(true)
    expect(res.output.bounds.min[1]).toBeCloseTo(0, 5)
  })

  it('refuses symlinks for output files and workDir', async () => {
    await writeValidDecorWorkDir(root)
    const outside = join(root, 'outside.png')
    await writeFile(outside, encodePng(buildGoldenCubeTexture(64)))
    await rm(join(root, OUTPUT_FILES.diffuse))
    await symlink(outside, join(root, OUTPUT_FILES.diffuse))

    const fileLinkRes = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(fileLinkRes.status).toBe('invalid')
    if (fileLinkRes.status === 'invalid') {
      expect(fileLinkRes.detail).toContain('plain file')
    }

    const dirLink = join(root, 'dir-link')
    await symlink(root, dirLink)
    const dirLinkRes = await validateBlenderOutput(dirLink, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(dirLinkRes.status).toBe('invalid')
    if (dirLinkRes.status === 'invalid') {
      expect(dirLinkRes.detail).toContain('plain directory')
    }
  })

  it('refuses hard-linked output files', async () => {
    await writeValidDecorWorkDir(root)
    await link(join(root, OUTPUT_FILES.lod0), join(root, 'hardlink-alias.glb'))
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail).toContain('hard link')
    }
  })

  it('refuses oversized result.json before parsing', async () => {
    await writeValidDecorWorkDir(root)
    await writeFile(join(root, OUTPUT_FILES.result), ' '.repeat(MAX_RESULT_JSON_BYTES + 10))
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail).toContain('exceeds cap')
    }
  })

  it('propagates does-not-fit using the vetted archetype suggestion copy', async () => {
    await writeFile(
      join(root, OUTPUT_FILES.result),
      JSON.stringify({
        status: 'does-not-fit',
        reason: 'contact-height-mismatch',
        message: 'untrusted arbitrary text',
        detail: 'Measured seat height 0.620 m needs 27.4% vertical adjustment'
      })
    )
    const spec = BLENDER_ARCHETYPES['dining-chair']
    const res = await validateBlenderOutput(root, spec)
    expect(res.status).toBe('does-not-fit')
    if (res.status !== 'does-not-fit') return
    expect(res.reason).toBe('contact-height-mismatch')
    expect(res.message).toBe(spec.doesNotFitMessage)
    expect(res.detail).toContain('0.620 m')
  })

  it('rejects a GLB that exceeds archetype envelope even if result.json claims ok', async () => {
    await writeValidDecorWorkDir(root)
    // Tabletop decor envelope is [-0.25..0.25], y <= 0.55; 0.8m cube exceeds it!
    const hugeGlb = encodeGlb(buildCubeGeometry(0.8))
    await writeFile(join(root, OUTPUT_FILES.lod0), hugeGlb)
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('does-not-fit')
    if (res.status === 'does-not-fit') {
      expect(res.reason).toBe('exceeds-envelope')
    }
  })

  it('still refuses a LOD2 that sank below the floor and out of the envelope (the Tylers_PC trellis case)', async () => {
    // Pin for the lods.py fix: LOD0 fits, LOD2 sank to y = -0.027 and poked out to z = 0.255 after decimation.
    await writeValidDecorWorkDir(root)
    const sunk = buildCubeGeometry(0.4)
    for (let i = 0; i < sunk.positions.length; i += 3) {
      if (sunk.positions[i + 1]! <= 0) sunk.positions[i + 1] = -0.027
      if (sunk.positions[i + 2]! > 0) sunk.positions[i + 2] = 0.255
    }
    await writeFile(join(root, OUTPUT_FILES.lod2), encodeGlb(sunk))
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('does-not-fit')
    if (res.status === 'does-not-fit') {
      expect(res.reason).toBe('exceeds-envelope')
      expect(res.detail).toContain('LOD2')
    }
  })

  it('rejects a LOD over compiler triangle cap (LOD2 > 800 triangles)', async () => {
    await writeValidDecorWorkDir(root)
    // Build a tiny mesh inside envelope with 900 triangles (> 800 LOD2 cap).
    const triCount = 900
    const positions = new Float32Array(triCount * 3 * 3)
    const normals = new Float32Array(triCount * 3 * 3)
    const uvs = new Float32Array(triCount * 3 * 2)
    const indices = new Uint32Array(triCount * 3)
    for (let t = 0; t < triCount; t += 1) {
      const base = t * 3
      const y = (t / triCount) * 0.3
      positions.set([-0.1, y, 0.0, 0.1, y, 0.0, 0.0, y + 0.01, 0.05], base * 3)
      for (let k = 0; k < 3; k += 1) {
        normals.set([0, 0, 1], (base + k) * 3)
        uvs.set([k === 1 ? 1 : 0, k === 2 ? 1 : 0], (base + k) * 2)
        indices[base + k] = base + k
      }
    }
    const heavyGlb = encodeGlb({ positions, normals, uvs, indices })
    await writeFile(join(root, OUTPUT_FILES.lod0), heavyGlb)
    await writeFile(join(root, OUTPUT_FILES.lod1), heavyGlb)
    await writeFile(join(root, OUTPUT_FILES.lod2), heavyGlb)

    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail).toContain('exceeding cap 800')
    }
  })

  it('rejects corrupted GLB bytes and corrupted PNG bytes', async () => {
    await writeValidDecorWorkDir(root)
    await writeFile(join(root, OUTPUT_FILES.lod1), new Uint8Array([1, 2, 3, 4, 5, 6]))
    const badGlb = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(badGlb.status).toBe('invalid')
    if (badGlb.status === 'invalid') {
      expect(badGlb.detail).toContain('lod1.glb')
    }

    await writeValidDecorWorkDir(root)
    await writeFile(join(root, OUTPUT_FILES.diffuse), new Uint8Array(64))
    const badPng = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(badPng.status).toBe('invalid')
    if (badPng.status === 'invalid') {
      expect(badPng.detail).toContain('diffuse.png')
    }
  })

  it('rejects PNG wider than 1024x1024', async () => {
    await writeValidDecorWorkDir(root)
    const oversized = encodePng({ width: 1025, height: 8, rgba: new Uint8Array(1025 * 8 * 4) })
    await writeFile(join(root, OUTPUT_FILES.diffuse), oversized)
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail).toContain('1025x8')
    }
  })

  it('rejects missing workDir cleanly', async () => {
    const missingDir = join(root, 'does-not-exist')
    await mkdir(join(root, 'other'))
    const res = await validateBlenderOutput(missingDir, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
  })

  it('rejects floating LOD2 even when LOD0 is properly grounded', async () => {
    await writeValidDecorWorkDir(root)
    const cube = buildCubeGeometry(0.4)
    const liftedPositions = Float32Array.from(cube.positions)
    for (let i = 1; i < liftedPositions.length; i += 3) {
      liftedPositions[i] = liftedPositions[i]! + 0.12 // floats 12 cm above y = 0, still inside envelope y <= 0.55!
    }
    await writeFile(join(root, OUTPUT_FILES.lod2), encodeGlb({ ...cube, positions: liftedPositions }))
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail).toContain('grounded')
    }
  })

  it('rejects unknown does-not-fit reason as invalid instead of mislabeling', async () => {
    await writeFile(
      join(root, OUTPUT_FILES.result),
      JSON.stringify({ status: 'does-not-fit', reason: 'made-up-reason', detail: 'bad' })
    )
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['dining-chair'])
    expect(res.status).toBe('invalid')
  })

  it('sanitizes and bounds untrusted GLB error text (bidi controls, C1, huge extension names)', async () => {
    await writeValidDecorWorkDir(root)
    // Craft a minimal GLB whose extensionsRequired has a 2 KB string with bidi override \u202e and C1 control \u0085.
    const maliciousExt = `BAD_\u202e\u0085\u200b_${'X'.repeat(2000)}`
    const doc = JSON.stringify({ asset: { version: '2.0' }, extensionsRequired: [maliciousExt] })
    const rawJson = new TextEncoder().encode(doc)
    const jsonLen = (rawJson.length + 3) & ~3
    const glb = new Uint8Array(12 + 8 + jsonLen)
    const view = new DataView(glb.buffer)
    view.setUint32(0, 0x46546c67, true)
    view.setUint32(4, 2, true)
    view.setUint32(8, glb.length, true)
    view.setUint32(12, jsonLen, true)
    view.setUint32(16, 0x4e4f534a, true)
    glb.set(rawJson, 20)
    for (let i = rawJson.length; i < jsonLen; i += 1) glb[20 + i] = 0x20

    await writeFile(join(root, OUTPUT_FILES.lod0), glb)
    const res = await validateBlenderOutput(root, BLENDER_ARCHETYPES['tabletop-decor'])
    expect(res.status).toBe('invalid')
    if (res.status === 'invalid') {
      expect(res.detail.length).toBeLessThanOrEqual(400)
      expect(res.detail).not.toMatch(/[\u0080-\u009f\u202a-\u202e\u200b-\u200d]/)
    }
  })
})
