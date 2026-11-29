// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeGlb } from '../package/glb.ts'
import { validateLocalOutputGlb } from './output.ts'

// trellis-cli.exe v0.8.1 on Tylers_PC writes its base colour as WebP through EXT_texture_webp. These fixtures are
// synthetic: they follow the glTF EXT_texture_webp spec, not a captured trellis-cli file.

const JSON_CHUNK = 0x4e4f534a
const BIN_CHUNK = 0x004e4942
const pad4 = (n: number): number => (n + 3) & ~3

function unpack(glb: Uint8Array): { doc: Record<string, any>; bin: Uint8Array } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  const jsonLen = view.getUint32(12, true)
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)))
  const binLen = view.getUint32(20 + jsonLen, true)
  return { doc, bin: glb.slice(28 + jsonLen, 28 + jsonLen + binLen) }
}

function pack(doc: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const raw = new TextEncoder().encode(JSON.stringify(doc))
  const jsonLen = pad4(raw.length)
  const binLen = pad4(bin.length)
  const total = 12 + 8 + jsonLen + 8 + binLen
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonLen, true)
  view.setUint32(16, JSON_CHUNK, true)
  out.fill(0x20, 20, 20 + jsonLen)
  out.set(raw, 20)
  view.setUint32(20 + jsonLen, binLen, true)
  view.setUint32(24 + jsonLen, BIN_CHUNK, true)
  out.set(bin, 28 + jsonLen)
  return out
}

/** A minimal lossless WebP container (RIFF/WEBP/VP8L) with the given canvas size. */
function webp(width: number, height: number): Uint8Array {
  const payload = new Uint8Array(5)
  payload[0] = 0x2f
  const bits = (width - 1) | ((height - 1) << 14)
  new DataView(payload.buffer).setUint32(1, bits >>> 0, true)
  const chunk = new Uint8Array(8 + pad4(payload.length))
  chunk.set([0x56, 0x50, 0x38, 0x4c], 0) // VP8L
  new DataView(chunk.buffer).setUint32(4, payload.length, true)
  chunk.set(payload, 8)
  const out = new Uint8Array(12 + chunk.length)
  out.set([0x52, 0x49, 0x46, 0x46], 0) // RIFF
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  out.set([0x57, 0x45, 0x42, 0x50], 8) // WEBP
  out.set(chunk, 12)
  return out
}

/** A minimal lossy WebP container (RIFF/WEBP/"VP8 ") with the given frame size. */
function vp8(width: number, height: number): Uint8Array {
  const payload = new Uint8Array(10)
  payload.set([0x9d, 0x01, 0x2a], 3) // key-frame start code after the 3-byte frame tag
  new DataView(payload.buffer).setUint16(6, width, true)
  new DataView(payload.buffer).setUint16(8, height, true)
  const out = new Uint8Array(12 + 8 + pad4(payload.length))
  out.set([0x52, 0x49, 0x46, 0x46], 0)
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  out.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8) // WEBP, "VP8 "
  new DataView(out.buffer).setUint32(16, payload.length, true)
  out.set(payload, 20)
  return out
}

/** A minimal extended WebP container (RIFF/WEBP/VP8X) with the given canvas size. */
function vp8x(width: number, height: number): Uint8Array {
  const out = new Uint8Array(12 + 8 + 10)
  out.set([0x52, 0x49, 0x46, 0x46], 0)
  const view = new DataView(out.buffer)
  view.setUint32(4, out.length - 8, true)
  out.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8) // WEBP, VP8X
  view.setUint32(16, 10, true)
  const w = width - 1
  const h = height - 1
  out.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 24)
  return out
}

const rejects = (image: Uint8Array, reason: string): void => {
  expect(validateLocalOutputGlb(webpGlb({ image }))).toMatchObject({ ok: false, detail: expect.stringContaining(reason) })
}

function triangleGlb(): Uint8Array {
  return encodeGlb({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2])
  })
}

/** The triangle with its base colour stored as WebP, the way trellis-cli writes it. */
function webpGlb(options: { required?: boolean; image?: Uint8Array; extraRequired?: string[] } = {}): Uint8Array {
  const { doc, bin } = unpack(triangleGlb())
  const image = options.image ?? webp(64, 64)
  const imageOff = pad4(bin.length)
  const nextBin = new Uint8Array(pad4(imageOff + image.length))
  nextBin.set(bin, 0)
  nextBin.set(image, imageOff)
  doc.buffers = [{ byteLength: nextBin.length }]
  doc.bufferViews.push({ buffer: 0, byteOffset: imageOff, byteLength: image.length })
  doc.images = [{ bufferView: doc.bufferViews.length - 1, mimeType: 'image/webp' }]
  doc.textures = [{ extensions: { EXT_texture_webp: { source: 0 } } }]
  doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }]
  doc.meshes[0].primitives[0].material = 0
  doc.extensionsUsed = ['EXT_texture_webp']
  const required = [...(options.required === false ? [] : ['EXT_texture_webp']), ...(options.extraRequired ?? [])]
  if (required.length > 0) doc.extensionsRequired = required
  return pack(doc, nextBin)
}

describe('validateLocalOutputGlb with trellis-cli WebP textures', () => {
  it('accepts a small EXT_texture_webp GLB and sends it to Blender instead of parseGlb', () => {
    const result = validateLocalOutputGlb(webpGlb())
    expect(result).toMatchObject({ ok: true, mesh: null, needsDecimation: true, hasEmbeddedTexture: true, triangles: 1 })
  })

  it('accepts the WebP image when the extension is only in extensionsUsed', () => {
    const result = validateLocalOutputGlb(webpGlb({ required: false }))
    expect(result).toMatchObject({ ok: true, mesh: null, needsDecimation: true, hasEmbeddedTexture: true })
  })

  it('still rejects every other required extension', () => {
    const result = validateLocalOutputGlb(webpGlb({ extraRequired: ['KHR_draco_mesh_compression'] }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.detail).toContain('KHR_draco_mesh_compression')
  })

  it('rejects image/webp bytes that are not a WebP container', () => {
    const fake = webp(64, 64)
    fake.set([0x4e, 0x4f, 0x50, 0x45], 8) // "NOPE" instead of "WEBP"
    expect(validateLocalOutputGlb(webpGlb({ image: fake }))).toMatchObject({ ok: false, detail: expect.stringContaining('not a WebP') })
  })

  it('rejects a WebP whose RIFF size runs past its bufferView', () => {
    const bad = webp(64, 64)
    new DataView(bad.buffer).setUint32(4, bad.length + 100, true)
    expect(validateLocalOutputGlb(webpGlb({ image: bad }))).toMatchObject({ ok: false, detail: expect.stringContaining('RIFF size') })
  })

  it('rejects a WebP canvas larger than 4096 pixels on a side', () => {
    expect(validateLocalOutputGlb(webpGlb({ image: webp(8192, 64) }))).toMatchObject({
      ok: false,
      detail: expect.stringContaining('8192x64')
    })
  })

  it('reads the canvas of a lossy VP8 WebP', () => {
    expect(validateLocalOutputGlb(webpGlb({ image: vp8(512, 512) }))).toMatchObject({ ok: true, needsDecimation: true })
    expect(validateLocalOutputGlb(webpGlb({ image: vp8(5000, 512) }))).toMatchObject({
      ok: false,
      detail: expect.stringContaining('5000x512')
    })
  })

  it('reads the canvas of an extended VP8X WebP', () => {
    expect(validateLocalOutputGlb(webpGlb({ image: vp8x(1024, 2048) }))).toMatchObject({ ok: true, needsDecimation: true })
    rejects(vp8x(4097, 16), '4097x16')
  })

  it('rejects a first chunk that does not fit inside the RIFF container', () => {
    // 30 bytes on disk, but RIFF says 25: the VP8X canvas bytes lie outside the container.
    const short = vp8x(64, 64)
    new DataView(short.buffer).setUint32(4, 17, true)
    rejects(short, 'chunk')
    const huge = vp8(64, 64)
    new DataView(huge.buffer).setUint32(16, 0xffffffff, true)
    rejects(huge, 'chunk')
  })

  it('rejects a VP8X chunk whose size is not 10', () => {
    const bad = new Uint8Array(34)
    bad.set(vp8x(64, 64), 0)
    new DataView(bad.buffer).setUint32(4, bad.length - 8, true)
    new DataView(bad.buffer).setUint32(16, 14, true)
    rejects(bad, 'VP8X chunk')
  })

  it('rejects a VP8 interframe, which carries no frame size', () => {
    const inter = vp8(64, 64)
    inter[20] = 0x01
    rejects(inter, 'key frame')
  })

  it('rejects bad signatures and an unknown first chunk', () => {
    const lossless = webp(64, 64)
    lossless[20] = 0x00
    rejects(lossless, 'VP8L signature')
    const lossy = vp8(64, 64)
    lossy[23] = 0x00
    rejects(lossy, 'start code')
    const unknown = vp8(64, 64)
    unknown.set([0x41, 0x4c, 0x50, 0x48], 12) // ALPH
    rejects(unknown, 'not VP8')
  })

  it('sends a GLB that requires EXT_texture_webp to Blender even without a WebP image', () => {
    const { doc, bin } = unpack(triangleGlb())
    doc.extensionsUsed = ['EXT_texture_webp']
    doc.extensionsRequired = ['EXT_texture_webp']
    expect(validateLocalOutputGlb(pack(doc, bin))).toMatchObject({ ok: true, mesh: null, needsDecimation: true })
  })

  it('keeps a small GLB with no WebP on the direct parseGlb path', () => {
    const result = validateLocalOutputGlb(triangleGlb())
    expect(result).toMatchObject({ ok: true, needsDecimation: false })
    if (result.ok) expect(result.mesh).not.toBeNull()
  })
})
