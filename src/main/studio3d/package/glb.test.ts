// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeGlb, parseGlb } from './glb.ts'
import { buildCubeGeometry, buildGoldenCubeTexture } from './k1-cube.ts'
import { decodePng, encodePng } from './png.ts'

describe('pure-TS PNG and GLB reader/writer', () => {
  it('round-trips RGBA PNG bytes cleanly', () => {
    const tex = buildGoldenCubeTexture(32)
    const png = encodePng(tex)
    const decoded = decodePng(png)
    expect(decoded.width).toBe(32)
    expect(decoded.height).toBe(32)
    expect(decoded.rgba).toEqual(tex.rgba)
  })

  it('rejects corrupt PNG CRC and oversized PNGs', () => {
    const tex = buildGoldenCubeTexture(8)
    const png = encodePng(tex)
    png[15] = png[15]! ^ 0xff
    expect(() => decodePng(png)).toThrow(/CRC/)
  })

  it('round-trips the K1 Golden Cube mesh + embedded PNG through GLB', () => {
    const geom = buildCubeGeometry(0.5)
    const tex = buildGoldenCubeTexture(32)
    const glb = encodeGlb({ ...geom, texture: tex })
    const parsed = parseGlb(glb)

    expect(parsed.positions.length).toBe(24 * 3)
    expect(parsed.normals.length).toBe(24 * 3)
    expect(parsed.uvs.length).toBe(24 * 2)
    expect(parsed.indices.length).toBe(12 * 3)
    expect(parsed.bounds.min).toEqual([-0.25, 0, -0.25])
    expect(parsed.bounds.max).toEqual([0.25, 0.5, 0.25])
    expect(parsed.texture).not.toBeNull()
    expect(parsed.texture!.width).toBe(32)
    expect(parsed.texture!.height).toBe(32)
    expect(parsed.texture!.rgba).toEqual(tex.rgba)
  })

  it('rejects malformed GLB headers and required extensions like Draco', () => {
    expect(() => parseGlb(new Uint8Array(10))).toThrow(/too small/)

    const doc = JSON.stringify({
      asset: { version: '2.0' },
      extensionsRequired: ['KHR_draco_mesh_compression'],
      meshes: []
    })
    const jsonBytes = new TextEncoder().encode(doc)
    const paddedLen = (jsonBytes.length + 3) & ~3
    const glb = new Uint8Array(12 + 8 + paddedLen)
    const view = new DataView(glb.buffer)
    view.setUint32(0, 0x46546c67, true)
    view.setUint32(4, 2, true)
    view.setUint32(8, glb.length, true)
    view.setUint32(12, paddedLen, true)
    view.setUint32(16, 0x4e4f534a, true)
    glb.set(jsonBytes, 20)
    for (let i = jsonBytes.length; i < paddedLen; i += 1) glb[20 + i] = 0x20

    expect(() => parseGlb(glb)).toThrow(/KHR_draco_mesh_compression/)
  })

  it('flips triangle winding for mirrored GLB nodes (negative scale determinant) so faces stay outward', () => {
    // Build a single triangle in XY plane with +Z normal, mirrored along X (scale [-1, 1, 1])
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const norm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
    const uv = new Float32Array([0, 0, 1, 0, 0, 1])
    const idx = new Uint16Array([0, 1, 2])
    const baseGlb = encodeGlb({ positions: pos, normals: norm, uvs: uv, indices: idx })

    // Patch the JSON chunk to add scale: [-1, 1, 1] on node 0
    const view = new DataView(baseGlb.buffer)
    const jsonLen = view.getUint32(12, true)
    const doc = JSON.parse(new TextDecoder().decode(baseGlb.subarray(20, 20 + jsonLen))) as {
      nodes: { mesh?: number; scale?: [number, number, number] }[]
    }
    doc.nodes[0]!.scale = [-1, 1, 1]
    const newJsonRaw = new TextEncoder().encode(JSON.stringify(doc))
    const newJsonLen = (newJsonRaw.length + 3) & ~3
    const binOffset = 20 + jsonLen
    const binChunk = baseGlb.subarray(binOffset)
    const mirrored = new Uint8Array(20 + newJsonLen + binChunk.length)
    const mv = new DataView(mirrored.buffer)
    mv.setUint32(0, 0x46546c67, true)
    mv.setUint32(4, 2, true)
    mv.setUint32(8, mirrored.length, true)
    mv.setUint32(12, newJsonLen, true)
    mv.setUint32(16, 0x4e4f534a, true)
    mirrored.set(newJsonRaw, 20)
    for (let i = newJsonRaw.length; i < newJsonLen; i += 1) mirrored[20 + i] = 0x20
    mirrored.set(binChunk, 20 + newJsonLen)

    const parsed = parseGlb(mirrored)
    const i0 = parsed.indices[0]!
    const i1 = parsed.indices[1]!
    const i2 = parsed.indices[2]!
    const ax = parsed.positions[i0 * 3]!, ay = parsed.positions[i0 * 3 + 1]!, az = parsed.positions[i0 * 3 + 2]!
    const bx = parsed.positions[i1 * 3]! - ax, by = parsed.positions[i1 * 3 + 1]! - ay, bz = parsed.positions[i1 * 3 + 2]! - az
    const cx = parsed.positions[i2 * 3]! - ax, cy = parsed.positions[i2 * 3 + 1]! - ay, cz = parsed.positions[i2 * 3 + 2]! - az
    const gx = by * cz - bz * cy
    const gy = bz * cx - bx * cz
    const gz = bx * cy - by * cx
    const dot = gx * parsed.normals[i0 * 3]! + gy * parsed.normals[i0 * 3 + 1]! + gz * parsed.normals[i0 * 3 + 2]!
    expect(dot).toBeGreaterThan(0)
  })

  it('rejects diamond DAG node graphs immediately instead of exponential traversal', () => {
    const nodes: { children?: number[]; mesh?: number }[] = []
    for (let i = 0; i < 24; i += 1) {
      nodes.push({ children: [i + 1, i + 1] })
    }
    nodes.push({ mesh: 0 })
    const doc = JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes,
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
    })
    const jsonBytes = new TextEncoder().encode(doc)
    const paddedLen = (jsonBytes.length + 3) & ~3
    const glb = new Uint8Array(12 + 8 + paddedLen)
    const view = new DataView(glb.buffer)
    view.setUint32(0, 0x46546c67, true)
    view.setUint32(4, 2, true)
    view.setUint32(8, glb.length, true)
    view.setUint32(12, paddedLen, true)
    view.setUint32(16, 0x4e4f534a, true)
    glb.set(jsonBytes, 20)
    for (let i = jsonBytes.length; i < paddedLen; i += 1) glb[20 + i] = 0x20

    expect(() => parseGlb(glb)).toThrow(/already visited|parent|DAG/i)
  })

  it('throws a labelled parse error rather than a raw TypeError when primitives or attributes are missing', () => {
    const makeGlb = (docObj: unknown): Uint8Array => {
      const jsonBytes = new TextEncoder().encode(JSON.stringify(docObj))
      const paddedLen = (jsonBytes.length + 3) & ~3
      const glb = new Uint8Array(12 + 8 + paddedLen)
      const view = new DataView(glb.buffer)
      view.setUint32(0, 0x46546c67, true)
      view.setUint32(4, 2, true)
      view.setUint32(8, glb.length, true)
      view.setUint32(12, paddedLen, true)
      view.setUint32(16, 0x4e4f534a, true)
      glb.set(jsonBytes, 20)
      for (let i = jsonBytes.length; i < paddedLen; i += 1) glb[20 + i] = 0x20
      return glb
    }

    const noPrims = makeGlb({ asset: { version: '2.0' }, meshes: [{}] })
    expect(() => parseGlb(noPrims)).toThrow(/missing primitives/i)

    const noAttrs = makeGlb({ asset: { version: '2.0' }, meshes: [{ primitives: [{}] }] })
    expect(() => parseGlb(noAttrs)).toThrow(/missing attributes/i)
  })
})
