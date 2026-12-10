// Photo to 3D (PR 3D-12): her re-encoded photo -> local model (trellis.cpp Q8/Q4 or TripoSR, local/tier.ts) ->
// sandboxed Blender cleanup (fit, LODs, clean PNG re-export, blender/pipeline.ts) -> package compile
// (package/compile.ts) -> saved project. Every step is injected, so creator-handlers.ts wires it with one call to
// handlePhotoCreate. Nothing here talks to the network, and her photo never leaves the PC.
import type {
  GameRunState,
  Progress,
  Studio3dComponentId,
  Studio3dCreateFailure,
  Studio3dCreateResult,
  Studio3dEligibility,
  Studio3dJobCancel,
  Studio3dProject,
  Studio3dTier
} from '../../../shared/model.ts'
import { manifestComponent } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import type { BlenderPipelineRequest, BlenderPipelineResult, ValidatedBlenderOutput } from '../blender/types.ts'
import type { CompileObjectInput, DonorProfile } from '../package/types.ts'
import type { PinnedFile } from '../run/admit-types.ts'
import { PYTHON_EMBED_PIN } from './python-runtime.ts'
import { checkLocalRunnerReadiness } from './tier.ts'
import { LOCAL_AI_MESSAGES, type LocalAiFailureCode, type LocalAiInput, type LocalAiOutcome } from './types.ts'

/** The five kinds she can pick, each fitted by Blender to one archetype's envelope. */
export const PHOTO_ARCHETYPES = ['tabletop-decor', 'table-plant', 'lamp', 'side-table', 'dining-chair'] as const
export type PhotoArchetype = (typeof PHOTO_ARCHETYPES)[number]

export function isPhotoArchetype(value: unknown): value is PhotoArchetype {
  return typeof value === 'string' && (PHOTO_ARCHETYPES as readonly string[]).includes(value)
}

const PHOTO_PRICE: Readonly<Record<PhotoArchetype, number>> = {
  'tabletop-decor': 45,
  'table-plant': 60,
  lamp: 120,
  'side-table': 150,
  'dining-chair': 180
}

const PHOTO_DESCRIPTION = 'Made from your own photo with Sims Helper.'

/** The Blender job's input name: trellis-cli and TripoSR both write GLB, so Blender re-exports clean PNGs from it. */
export const PHOTO_MESH_FILE = 'photo.glb'

/** Stage count for the 'studio3d-job' progress event: shape, clean-up, package. */
export const PHOTO_STEPS = 3

export const PHOTO_MESSAGES = {
  cancelled: 'Stopped. Nothing was changed.',
  notInstallable: 'This kind of creation can’t go into your game just yet. Tyler is checking it first, and then you’ll be able to add it.',
  notPacked: "Sims Helper couldn't get this ready for your game. Nothing was changed. Try another photo.",
  notSaved: 'Sims Helper could not save your creation. Try again in a moment.',
  notReady: 'Photo to 3D is not ready on this PC yet.'
} as const

/** One photo creation, as create-preview stored it. `jobId` is the preview id she can cancel with. */
export interface PhotoCreateItem {
  jobId: string
  projectId: string | null
  archetype: PhotoArchetype
  title: string
  imagePng: Uint8Array
}

/** Everything a finished photo creation produced: what the project store keeps and what the viewer shows. */
export interface PhotoBuilt {
  item: PhotoCreateItem
  output: ValidatedBlenderOutput
  /** The compiled package, or null when the archetype's donor is not measured yet (then `installNote` is set). */
  packageBytes: Uint8Array | null
  packageSha256: string | null
  installNote: string | null
  triangles: number
  colorArgb: number
}

export interface PhotoBlender {
  toolDir: string
  exe: PinnedFile
}

export interface PhotoWorkflowDeps {
  tier(): Promise<Studio3dTier | null>
  readInstalled(): Promise<InstalledState>
  /** blender/pipeline.ts resolvePinnedBlender against the installed state; null when Blender is missing. */
  resolveBlender(installed: InstalledState): PhotoBlender | null
  gameState(): Promise<GameRunState>
  /** local/index.ts runLocalPhotoTo3d, bound to its LocalAiDeps. */
  runLocal(tier: Studio3dTier, input: LocalAiInput): Promise<LocalAiOutcome>
  /** blender/pipeline.ts runBlenderPipeline, bound to the job manager. */
  runBlender(request: BlenderPipelineRequest, blender: PhotoBlender): Promise<BlenderPipelineResult>
  /** package/compile.ts compileObjectPackage. */
  compile(input: CompileObjectInput): { ok: true; bytes: Uint8Array; sha256: string } | { ok: false; reasons: readonly string[] }
  /** The measured donor for this archetype, or null while it is still unmeasured (PR 3D-8 and 3D-10 add them). */
  donorFor(archetype: PhotoArchetype): DonorProfile | null
  /** Saves the creation through the project store; null when it could not be saved. */
  save(built: PhotoBuilt): Promise<Studio3dProject | null>
  emit(progress: Progress): void
  /** Stops the running sandboxed job (JobManager.cancel); false when no job is running right now. */
  cancelJob(): boolean
}

/** create-preview's eligibility for a photo creation: what she must do first, before anything starts. */
export async function photoEligibility(deps: Pick<PhotoWorkflowDeps, 'tier' | 'readInstalled' | 'resolveBlender' | 'gameState'>): Promise<Studio3dEligibility> {
  const tier = await deps.tier().catch(() => null)
  if (tier === null || tier === 'procedural-only') return { kind: 'not-ready' }
  let installed: InstalledState
  try {
    installed = await deps.readInstalled()
  } catch {
    return { kind: 'not-ready' }
  }
  const readiness = checkLocalRunnerReadiness(tier, installed)
  if (!readiness.ready && readiness.why === 'procedural-only') return { kind: 'not-ready' }
  const missing: Studio3dComponentId[] = readiness.ready ? [] : [...readiness.missing]
  // An app update that pins a newer tool keeps this mode off until she updates it (plan section 2.1).
  for (const id of readiness.spec.requiredComponents) {
    const record = installed.components[id]
    const wanted = id === 'python' ? PYTHON_EMBED_PIN.version : manifestComponent(id)?.version
    if (record !== undefined && wanted !== undefined && record.version !== wanted) missing.push(id)
  }
  if (deps.resolveBlender(installed) === null) missing.unshift('blender')
  if (missing.length > 0) return { kind: 'needs-addon', components: missing }
  // Fails closed: an unknown answer is treated as running, as the job guard does.
  const game = await deps.gameState().catch((): GameRunState => 'unknown')
  if (game !== 'not-running') return { kind: 'game-running' }
  return { kind: 'ok' }
}

/** How each local-runner refusal reads as a create failure. */
export const LOCAL_FAILURE_TO_CREATE: Readonly<Record<LocalAiFailureCode, Studio3dCreateFailure>> = {
  'procedural-only': 'error',
  'not-installed': 'error',
  'vcpp-missing': 'error',
  'vcpp-too-old': 'error',
  'driver-too-old': 'error',
  'invalid-input': 'invalid-output',
  'game-running': 'game-running',
  'game-unknown': 'game-running',
  'vram-low': 'low-vram',
  'vram-unknown': 'low-vram',
  busy: 'error',
  timeout: 'error',
  memory: 'error',
  'sandbox-unavailable': 'sandbox-unavailable',
  'runner-failed': 'invalid-output',
  'invalid-output': 'invalid-output'
}

function averageArgb(rgba: Uint8Array): number {
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue
    r += rgba[i]!
    g += rgba[i + 1]!
    b += rgba[i + 2]!
    n += 1
  }
  if (n === 0) return 0xff808080
  return ((0xff << 24) | (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)) >>> 0
}

export function photoCompileInput(projectId: string, item: PhotoCreateItem, output: ValidatedBlenderOutput, donor: DonorProfile): CompileObjectInput {
  return {
    projectId,
    title: item.title,
    description: PHOTO_DESCRIPTION,
    price: PHOTO_PRICE[item.archetype],
    lods: output.lods.map((lod) => ({ ...lod.mesh, lod: lod.lod, name: `photo_lod${lod.lod}` })),
    swatches: [{ name: 'original', colorArgb: averageArgb(output.diffuse.rgba), diffuse: output.diffuse, sortPriority: 0 }],
    donor
  }
}

/** Tracks the one photo job that may run, so studio3d:job-cancel can stop it between steps as well as inside one. */
export interface PhotoRuns {
  /** Starts tracking `jobId`; false when another photo job is still running. */
  begin(jobId: string): boolean
  cancelled(jobId: string): boolean
  end(jobId: string): void
  cancel(jobId: string): Studio3dJobCancel
}

export function createPhotoRuns(cancelJob: () => boolean): PhotoRuns {
  let current: { jobId: string; cancelled: boolean } | null = null
  return {
    begin(jobId) {
      if (current !== null) return false
      current = { jobId, cancelled: false }
      return true
    },
    cancelled: (jobId) => current?.jobId === jobId && current.cancelled,
    end(jobId) {
      if (current?.jobId === jobId) current = null
    },
    cancel(jobId) {
      if (current === null || current.jobId !== jobId || current.cancelled) return { status: 'nothing-running' }
      current.cancelled = true
      cancelJob()
      return { status: 'cancelled' }
    }
  }
}

function progress(done: number): Progress {
  return { task: 'studio3d-job', stage: done < 2 ? 'building' : 'packing', done, total: PHOTO_STEPS }
}

/**
 * Runs one photo creation from start to end. `projectId` is the id the project is saved under (her existing one
 * when she remakes it, or a fresh one). Answers like studio3d:create.
 */
export async function handlePhotoCreate(
  item: PhotoCreateItem,
  projectId: string,
  deps: PhotoWorkflowDeps,
  runs: PhotoRuns
): Promise<Studio3dCreateResult> {
  const failed = (why: Studio3dCreateFailure, message: string): Studio3dCreateResult => ({ status: 'failed', projectId: item.projectId, why, message })
  const stopped = (): Studio3dCreateResult => failed('cancelled', PHOTO_MESSAGES.cancelled)

  if (!runs.begin(item.jobId)) return failed('error', LOCAL_AI_MESSAGES.busy)
  try {
    const tier = await deps.tier().catch(() => null)
    if (tier === null || tier === 'procedural-only') return failed('error', LOCAL_AI_MESSAGES['procedural-only'])
    const installed = await deps.readInstalled().catch(() => null)
    const blender = installed === null ? null : deps.resolveBlender(installed)
    if (blender === null) return failed('error', LOCAL_AI_MESSAGES['not-installed'])
    // Each check below comes first after an await: a cancel that landed outside a running job still stops here,
    // and a step that failed after she cancelled reads as stopped, not as an error.
    if (runs.cancelled(item.jobId)) return stopped()

    deps.emit(progress(0))
    const shape = await deps.runLocal(tier, { imagePng: item.imagePng })
    if (runs.cancelled(item.jobId)) return stopped()
    if (shape.status === 'stopped') {
      return shape.why === 'cancelled' ? stopped() : failed('game-running', shape.message)
    }
    if (shape.status === 'failed') return failed(LOCAL_FAILURE_TO_CREATE[shape.why], shape.message)

    deps.emit(progress(1))
    // A measured donor's envelope is what the compiler checks, so Blender fits into that same envelope.
    const found = deps.donorFor(item.archetype)
    const donor = found !== null && found.isPlaceholder !== true ? found : null
    const cleaned = await deps.runBlender(
      {
        archetype: item.archetype,
        ...(donor !== null ? { archetypeOverrides: { envelope: donor.envelope } } : {}),
        input: { kind: 'mesh', fileName: PHOTO_MESH_FILE, bytes: shape.glbBytes, normalizeScale: true },
        bakeDiffuse: true
      },
      blender
    )
    if (runs.cancelled(item.jobId)) return stopped()
    if (cleaned.status === 'does-not-fit') return failed('does-not-fit', cleaned.message)
    if (cleaned.status === 'failed') return cleaned.why === 'cancelled' ? stopped() : failed(cleaned.why, cleaned.message)

    deps.emit(progress(2))
    let packageBytes: Uint8Array | null = null
    let packageSha256: string | null = null
    if (donor !== null) {
      const compiled = deps.compile(photoCompileInput(projectId, item, cleaned.output, donor))
      if (runs.cancelled(item.jobId)) return stopped()
      if (!compiled.ok) return failed('invalid-output', PHOTO_MESSAGES.notPacked)
      packageBytes = compiled.bytes
      packageSha256 = compiled.sha256
    }
    if (runs.cancelled(item.jobId)) return stopped()

    const saved = await deps
      .save({
        item,
        output: cleaned.output,
        packageBytes,
        packageSha256,
        installNote: packageBytes === null ? PHOTO_MESSAGES.notInstallable : null,
        triangles: cleaned.output.lods[0].triangles,
        colorArgb: averageArgb(cleaned.output.diffuse.rgba)
      })
      .catch(() => null)
    if (saved === null) return failed('error', PHOTO_MESSAGES.notSaved)
    if (runs.cancelled(item.jobId)) return stopped()
    deps.emit(progress(PHOTO_STEPS))
    return { status: 'ready', project: saved }
  } finally {
    runs.end(item.jobId)
  }
}

