import type { Sha256, Studio3dArchetype, Studio3dCreateFailure, Vec3 } from '../../../shared/model.ts'
import type { ArchetypeCapCategory, BoundingBox3D, MeshLodInput, RgbaImage } from '../package/types.ts'
import type { PinnedFile } from '../run/admit-types.ts'
import type { JobManager } from '../run/jobs.ts'
import type { OutboxFile } from '../run/outbox.ts'

/** Axis-aligned box in Y-up metres (same coordinate system as Sims 4 and glTF 2.0). */
export interface KeepOutBox {
  id: string
  label: string
  min: Vec3
  max: Vec3
}

/** Target horizontal contact surface (e.g., chair seat or tabletop) in Y-up metres. */
export interface ContactPlaneRule {
  label: string
  /** Expected surface height above y = 0, in metres. */
  targetHeight: number
  /** Lowest Y (metres) searched when locating the upward flat surface. */
  bandMin: number
  /** Highest Y (metres) searched when locating the upward flat surface. */
  bandMax: number
  /** Minimum upward flat area in square metres so spikes or edges are ignored. */
  minFlatArea: number
  /** Maximum uniform vertical scale adjustment allowed (0.10 = 10%). */
  maxCorrectionRatio: number
  /** Acceptable final deviation from targetHeight in metres (0.01 = 1 cm). */
  tolerance: number
}

/** Required surface slot point in Y-up metres that must be supported by upward geometry. */
export interface SurfaceSlotPoint {
  id: string
  position: Vec3
  /** Vertical tolerance in metres between the slot Y and supporting face. */
  tolerance: number
}

export interface BlenderArchetypeSpec {
  archetype: Studio3dArchetype
  label: string
  category: ArchetypeCapCategory
  envelope: BoundingBox3D
  /** Minimum extent along each axis so degenerate paper-thin or collapsed meshes are caught. */
  minDimensions: Vec3
  /** Maximum allowed distance from y = 0 for the grounded bottom of the mesh (metres). */
  groundTolerance: number
  /** Horizontal alignment mode inside the envelope. */
  horizontalAlign: 'center' | 'back-to-wall'
  contactPlane: ContactPlaneRule | null
  keepOutBoxes: readonly KeepOutBox[]
  slots: readonly SurfaceSlotPoint[]
  /** Plain-English refusal message shown when the mesh cannot fit this archetype. */
  doesNotFitMessage: string
}

export interface ArchetypeOverrides {
  envelope?: BoundingBox3D
  minDimensions?: Vec3
  groundTolerance?: number
  horizontalAlign?: 'center' | 'back-to-wall'
  contactPlane?: ContactPlaneRule | null
  keepOutBoxes?: readonly KeepOutBox[]
  slots?: readonly SurfaceSlotPoint[]
  doesNotFitMessage?: string
}

export type BlenderInputKind = 'mesh' | 'bpy-script'

export interface BlenderGuardModule {
  /** Plain file name placed in the outbox folder (e.g. 'guard.py'). */
  name: string
  /** Python source text for the in-process audit hook module. */
  source: string
  /** Exact UTF-8 byte length (pinned for admit.ts). */
  bytes: number
  /** Exact SHA-256 hex digest (pinned for admit.ts). */
  sha256: Sha256
}

export type BlenderPipelineInput =
  | {
      kind: 'mesh'
      /** Plain file name with supported extension (.glb, .gltf, .obj, .ply, .stl, .fbx). */
      fileName: string
      bytes: Uint8Array
      /**
       * When true (e.g. Mode C Photo-to-3D unit-scaled outputs), scale uniformly into the target
       * envelope before running seat/surface alignment. Default false (Mode B builds in real metres).
       */
      normalizeScale?: boolean
    }
  | {
      kind: 'bpy-script'
      /** Statically validated generated Python script executed inside the sandbox. */
      script: string
      /** Optional companion plain input files (e.g. reference assets) placed in the outbox. */
      extraFiles?: readonly OutboxFile[]
      /** Optional pinned in-process audit hook module loaded before executing script (PR 3D-8). */
      guardModule?: BlenderGuardModule
      normalizeScale?: boolean
    }

export type BlenderTextureSize = 256 | 512 | 1024

export interface BlenderPipelineRequest {
  archetype: Studio3dArchetype
  archetypeOverrides?: ArchetypeOverrides
  input: BlenderPipelineInput
  /** Target diffuse PNG width/height in pixels (<= 1024). Default 512. */
  textureSize?: BlenderTextureSize
  /** Whether to bake a clean diffuse PNG in Cycles CPU when needed. Default true. */
  bakeDiffuse?: boolean
  /** Sandbox memory cap in MiB. Default 4096. */
  memoryMb?: number
  /** Sandbox wall-clock timeout in seconds. Default 180. */
  timeSec?: number
}

export interface BlenderJobConfigJson {
  format: 1
  archetype: Studio3dArchetype
  label: string
  category: ArchetypeCapCategory
  inputKind: BlenderInputKind
  inputFile: string
  guardModule: string | null
  normalizeScale: boolean
  envelope: BoundingBox3D
  minDimensions: Vec3
  groundTolerance: number
  horizontalAlign: 'center' | 'back-to-wall'
  contactPlane: ContactPlaneRule | null
  keepOutBoxes: readonly KeepOutBox[]
  slots: readonly SurfaceSlotPoint[]
  lodCaps: {
    lod0: number
    lod1: number
    lod2: number
    maxVertices: number
  }
  textureSize: BlenderTextureSize
  bakeDiffuse: boolean
  doesNotFitMessage: string
}

export type FitRefusalReason =
  | 'empty-mesh'
  | 'non-finite-mesh'
  | 'too-small'
  | 'no-contact-surface'
  | 'contact-height-mismatch'
  | 'exceeds-envelope'
  | 'keep-out-intrusion'
  | 'slot-unsupported'

export interface BlenderFitReport {
  scaleApplied: number
  translationApplied: Vec3
  measuredContactHeight: number | null
  targetContactHeight: number | null
  correctionRatio: number | null
}

export interface ValidatedBlenderLod {
  lod: 0 | 1 | 2
  mesh: MeshLodInput
  bounds: BoundingBox3D
  vertices: number
  triangles: number
  glbBytes: Uint8Array
}

export interface ValidatedBlenderOutput {
  lods: readonly [ValidatedBlenderLod, ValidatedBlenderLod, ValidatedBlenderLod]
  diffuse: RgbaImage
  diffusePng: Uint8Array
  bounds: BoundingBox3D
  fit: BlenderFitReport
  bakedTexture: boolean
}

export type OutputValidationResult =
  | { status: 'ok'; output: ValidatedBlenderOutput }
  | { status: 'does-not-fit'; reason: FitRefusalReason; message: string; detail: string }
  | { status: 'invalid'; message: string; detail: string }

export type BlenderPipelineResult =
  | { status: 'ok'; jobId: string; output: ValidatedBlenderOutput }
  | { status: 'does-not-fit'; jobId: string; reason: FitRefusalReason; message: string; detail: string }
  | { status: 'failed'; jobId: string | null; why: Studio3dCreateFailure; message: string; detail: string }

export interface BlenderPipelineDeps {
  jobs: JobManager
  blenderToolDir: string
  blenderExe: PinnedFile
}
