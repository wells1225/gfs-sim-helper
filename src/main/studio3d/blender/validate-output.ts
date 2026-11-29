// Strict read-only validator for untrusted Blender job outputs in <workDir> (v0.6.0-3d-creator.md §2.3).
// Accepts plain non-hardlinked files only, bounds file sizes before reading, parses GLB/PNG with our pure-TS
// readers (zero three/WASM), and independently verifies envelope, caps, grounding, UVs, winding, contact plane,
// keep-out boxes, and surface slots.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Vec3 } from '../../../shared/model.ts'
import { parseGlb } from '../package/glb.ts'
import { decodePng } from '../package/png.ts'
import { COMPILER_CAPS, type LodLevel, type MeshLodInput } from '../package/types.ts'
import { validateMeshLod } from '../package/validate.ts'
import {
  checkContactPlane,
  checkGroundingAndSize,
  checkKeepOutBoxes,
  checkLodBoundsDrift,
  checkNormalsAndWinding,
  checkSurfaceSlots,
  checkUvBounds,
  checkWallAlignment
} from './geometry-checks.ts'
import type {
  BlenderArchetypeSpec,
  BlenderFitReport,
  FitRefusalReason,
  OutputValidationResult,
  ValidatedBlenderLod
} from './types.ts'

export const MAX_RESULT_JSON_BYTES = 64 * 1024
export const MAX_DIFFUSE_PNG_BYTES = 16 * 1024 * 1024

export const OUTPUT_FILES = {
  result: 'result.json',
  lod0: 'lod0.glb',
  lod1: 'lod1.glb',
  lod2: 'lod2.glb',
  diffuse: 'diffuse.png'
} as const

const PLAIN_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const INVALID_OUTPUT_MESSAGE =
  "Sims Helper couldn't prepare that 3D model cleanly. Nothing was changed. Try again with a simpler shape or clearer photo."

const FIT_REFUSAL_REASONS: ReadonlySet<FitRefusalReason> = new Set([
  'empty-mesh',
  'non-finite-mesh',
  'too-small',
  'no-contact-surface',
  'contact-height-mismatch',
  'exceeds-envelope',
  'keep-out-intrusion',
  'slot-unsupported'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeText(value: unknown, maxChars = 400): string {
  if (typeof value !== 'string') return ''
  // Strip C0, DEL, C1, bidi override/isolate controls, and zero-width characters, then cap length.
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
    .trim()
    .slice(0, maxChars)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  const x = finiteNumber(value[0])
  const y = finiteNumber(value[1])
  const z = finiteNumber(value[2])
  return x !== null && y !== null && z !== null ? [x, y, z] : null
}

type PlainReadResult = { ok: true; bytes: Uint8Array } | { ok: false; detail: string }

/** Reads one expected plain file inside workDir without following links or exceeding maxBytes. */
export async function readPlainBoundedFile(
  workDir: string,
  fileName: string,
  maxBytes: number
): Promise<PlainReadResult> {
  if (!PLAIN_FILE_NAME.test(fileName)) {
    return { ok: false, detail: `refused non-plain output filename: ${fileName}` }
  }
  const fullPath = join(workDir, fileName)
  let info
  try {
    info = await lstat(fullPath)
  } catch {
    return { ok: false, detail: `missing output file: ${fileName}` }
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return { ok: false, detail: `output ${fileName} is not a plain file` }
  }
  if (info.nlink !== 1) {
    return { ok: false, detail: `output ${fileName} has unexpected hard link count (${info.nlink})` }
  }
  if (info.size <= 0) {
    return { ok: false, detail: `output ${fileName} is empty` }
  }
  if (info.size > maxBytes) {
    return { ok: false, detail: `output ${fileName} size ${info.size} exceeds cap ${maxBytes}` }
  }
  let buf: Buffer
  try {
    buf = await readFile(fullPath)
  } catch {
    return { ok: false, detail: `could not read output file: ${fileName}` }
  }
  if (buf.length <= 0 || buf.length > maxBytes) {
    return { ok: false, detail: `output ${fileName} read length ${buf.length} exceeds cap ${maxBytes}` }
  }
  return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }
}

function parseFitReport(raw: unknown): BlenderFitReport | null {
  if (!isRecord(raw)) return null
  const scaleApplied = finiteNumber(raw.scaleApplied)
  const translationApplied = parseVec3(raw.translationApplied)
  if (scaleApplied === null || scaleApplied <= 0 || translationApplied === null) return null

  const measuredContactHeight =
    raw.measuredContactHeight === null || raw.measuredContactHeight === undefined
      ? null
      : finiteNumber(raw.measuredContactHeight)
  const targetContactHeight =
    raw.targetContactHeight === null || raw.targetContactHeight === undefined
      ? null
      : finiteNumber(raw.targetContactHeight)
  const correctionRatio =
    raw.correctionRatio === null || raw.correctionRatio === undefined
      ? null
      : finiteNumber(raw.correctionRatio)

  if (
    (raw.measuredContactHeight != null && measuredContactHeight === null) ||
    (raw.targetContactHeight != null && targetContactHeight === null) ||
    (raw.correctionRatio != null && correctionRatio === null)
  ) {
    return null
  }
  return {
    scaleApplied,
    translationApplied,
    measuredContactHeight,
    targetContactHeight,
    correctionRatio
  }
}

/**
 * Validates all outputs produced by a sandboxed Blender geometry job in workDir.
 * Never trusts result.json alone: re-parses every GLB and PNG and independently verifies geometry rules.
 */
export async function validateBlenderOutput(
  workDir: string,
  spec: BlenderArchetypeSpec
): Promise<OutputValidationResult> {
  // Confirm workDir itself is a plain directory, not a link.
  try {
    const dirInfo = await lstat(workDir)
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: 'workDir is not a plain directory' }
    }
  } catch {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: 'workDir is missing or unreadable' }
  }

  const resultRead = await readPlainBoundedFile(workDir, OUTPUT_FILES.result, MAX_RESULT_JSON_BYTES)
  if (!resultRead.ok) {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: resultRead.detail }
  }

  let parsedResult: unknown
  try {
    parsedResult = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(resultRead.bytes))
  } catch {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: 'result.json is not valid UTF-8 JSON' }
  }
  if (!isRecord(parsedResult) || typeof parsedResult.status !== 'string') {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: 'result.json has invalid top-level shape' }
  }

  if (parsedResult.status === 'does-not-fit') {
    const rawReason = parsedResult.reason
    if (typeof rawReason !== 'string' || !FIT_REFUSAL_REASONS.has(rawReason as FitRefusalReason)) {
      return {
        status: 'invalid',
        message: INVALID_OUTPUT_MESSAGE,
        detail: `result.json reported unknown does-not-fit reason: ${sanitizeText(rawReason, 40)}`
      }
    }
    const reason = rawReason as FitRefusalReason
    const detail = sanitizeText(parsedResult.detail) || `Mesh refused during fit (${reason})`
    // Always surface our vetted archetype refusal suggestion to her.
    return { status: 'does-not-fit', reason, message: spec.doesNotFitMessage, detail }
  }

  if (parsedResult.status === 'error') {
    const detail = sanitizeText(parsedResult.detail) || sanitizeText(parsedResult.message) || 'Blender reported error'
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail }
  }

  if (parsedResult.status !== 'ok') {
    return {
      status: 'invalid',
      message: INVALID_OUTPUT_MESSAGE,
      detail: `result.json reported unknown status: ${sanitizeText(parsedResult.status, 40)}`
    }
  }

  const fit = parseFitReport(parsedResult.fit)
  if (fit === null) {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: 'result.json is missing a valid fit report' }
  }
  const bakedTexture = isRecord(parsedResult.texture) && parsedResult.texture.baked === true

  const lodEntries: readonly { lod: LodLevel; file: string }[] = [
    { lod: 0, file: OUTPUT_FILES.lod0 },
    { lod: 1, file: OUTPUT_FILES.lod1 },
    { lod: 2, file: OUTPUT_FILES.lod2 }
  ]

  const validatedLods: ValidatedBlenderLod[] = []
  for (const entry of lodEntries) {
    const read = await readPlainBoundedFile(workDir, entry.file, COMPILER_CAPS.maxGlbBytes)
    if (!read.ok) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: read.detail }
    }

    let parsedGlb
    try {
      parsedGlb = parseGlb(read.bytes)
    } catch (err) {
      return {
        status: 'invalid',
        message: INVALID_OUTPUT_MESSAGE,
        detail: sanitizeText(`${entry.file} failed GLB parsing: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const mesh: MeshLodInput = {
      lod: entry.lod,
      name: `${spec.archetype}_lod${entry.lod}`,
      positions: parsedGlb.positions,
      normals: parsedGlb.normals,
      uvs: parsedGlb.uvs,
      indices: parsedGlb.indices
    }

    const lodCheck = validateMeshLod(mesh, spec.category, spec.envelope)
    if (lodCheck.issues.length > 0 || lodCheck.bounds === null) {
      const first = lodCheck.issues[0]
      if (first?.code === 'bounds-outside-envelope') {
        return {
          status: 'does-not-fit',
          reason: 'exceeds-envelope',
          message: spec.doesNotFitMessage,
          detail: sanitizeText(first.detail)
        }
      }
      return {
        status: 'invalid',
        message: INVALID_OUTPUT_MESSAGE,
        detail: sanitizeText(first?.detail ?? `${entry.file} failed mesh validation`)
      }
    }

    const uvFailure = checkUvBounds(mesh.uvs, mesh.indices, entry.lod)
    if (uvFailure !== null) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(uvFailure.detail) }
    }

    const normalFailure = checkNormalsAndWinding(mesh)
    if (normalFailure !== null) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(normalFailure.detail) }
    }

    const groundFailure = checkGroundingAndSize(lodCheck.bounds, spec.minDimensions, spec.groundTolerance, `LOD${entry.lod}`)
    if (groundFailure !== null) {
      if (groundFailure.kind === 'does-not-fit') {
        return {
          status: 'does-not-fit',
          reason: groundFailure.reason ?? 'too-small',
          message: spec.doesNotFitMessage,
          detail: sanitizeText(groundFailure.detail)
        }
      }
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(groundFailure.detail) }
    }

    const wallFailure = checkWallAlignment(lodCheck.bounds, spec, `LOD${entry.lod}`)
    if (wallFailure !== null) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(wallFailure.detail) }
    }

    validatedLods.push({
      lod: entry.lod,
      mesh,
      bounds: lodCheck.bounds,
      vertices: lodCheck.vertices,
      triangles: lodCheck.triangles,
      glbBytes: read.bytes
    })
  }

  const [lod0, lod1, lod2] = validatedLods as [ValidatedBlenderLod, ValidatedBlenderLod, ValidatedBlenderLod]

  // Monotonic LOD simplification and bounds consistency checks.
  if (lod1.triangles > lod0.triangles || lod2.triangles > lod1.triangles) {
    return {
      status: 'invalid',
      message: INVALID_OUTPUT_MESSAGE,
      detail: `LOD triangle counts are not monotonically decreasing (${lod0.triangles}, ${lod1.triangles}, ${lod2.triangles})`
    }
  }
  for (const lower of [lod1, lod2]) {
    const drift = checkLodBoundsDrift(lod0.bounds, lower.bounds, lower.lod)
    if (drift !== null) {
      return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(drift.detail) }
    }
  }

  if (spec.contactPlane !== null) {
    const contactFailure = checkContactPlane(lod0.mesh, spec.contactPlane)
    if (contactFailure !== null) {
      return {
        status: 'does-not-fit',
        reason: contactFailure.reason ?? 'contact-height-mismatch',
        message: spec.doesNotFitMessage,
        detail: sanitizeText(contactFailure.detail)
      }
    }
  }

  const keepOutFailure = checkKeepOutBoxes(lod0.mesh, spec.keepOutBoxes)
  if (keepOutFailure !== null) {
    return {
      status: 'does-not-fit',
      reason: 'keep-out-intrusion',
      message: spec.doesNotFitMessage,
      detail: sanitizeText(keepOutFailure.detail)
    }
  }

  const slotFailure = checkSurfaceSlots(lod0.mesh, spec.slots)
  if (slotFailure !== null) {
    return {
      status: 'does-not-fit',
      reason: 'slot-unsupported',
      message: spec.doesNotFitMessage,
      detail: sanitizeText(slotFailure.detail)
    }
  }

  // Validate diffuse PNG texture.
  const pngRead = await readPlainBoundedFile(workDir, OUTPUT_FILES.diffuse, MAX_DIFFUSE_PNG_BYTES)
  if (!pngRead.ok) {
    return { status: 'invalid', message: INVALID_OUTPUT_MESSAGE, detail: sanitizeText(pngRead.detail) }
  }

  let diffuse
  try {
    diffuse = decodePng(pngRead.bytes, {
      maxWidth: COMPILER_CAPS.maxTextureWidth,
      maxHeight: COMPILER_CAPS.maxTextureHeight
    })
  } catch (err) {
    return {
      status: 'invalid',
      message: INVALID_OUTPUT_MESSAGE,
      detail: sanitizeText(`${OUTPUT_FILES.diffuse} failed PNG decoding: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    status: 'ok',
    output: {
      lods: [lod0, lod1, lod2],
      diffuse,
      diffusePng: pngRead.bytes,
      bounds: lod0.bounds,
      fit,
      bakedTexture
    }
  }
}
