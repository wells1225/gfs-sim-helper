// Modular builder and Photo to 3D creations (PR 3D-13), for creator-handlers.ts: create-preview and create for both
// modes, the viewer mesh, and their way into Mods. The builder needs nothing but this app: her parts go through the
// kit, the compiler's own fit rules and the project store, and nothing leaves the PC. Photo to 3D runs PR 3D-12's
// handlePhotoCreate with the real local runners, Blender and compiler, through the one sandbox job manager.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  Studio3dCreatePreview,
  Studio3dCreateRequest,
  Studio3dCreateResult,
  Studio3dJobCancel,
  Studio3dPreviewMesh,
  Studio3dSwatch,
  Studio3dTier
} from '../../../shared/model.ts'
import { studio3dPaths } from '../../app-paths.ts'
import type { AppContext } from '../../ports.ts'
import { truncateCodePoints } from '../../requests/names.ts'
import { oneAtATime } from '../../safety/lock.ts'
import { readInstalled } from '../addon/state.ts'
import { DEFAULT_MEMORY_MB, resolvePinnedBlender, runBlenderPipeline } from '../blender/pipeline.ts'
import type { DescribeSandbox } from '../engine/sandbox.ts'
import { projectLock, type InstallSource } from '../install/install.ts'
import { capBlenderJobMemoryMb, resolveStudio3dMemoryProfile, runLocalPhotoTo3d } from '../local/index.ts'
import {
  createPhotoRuns,
  handlePhotoCreate,
  isPhotoArchetype,
  photoEligibility,
  type PhotoArchetype,
  type PhotoBuilt,
  type PhotoCreateItem,
  type PhotoWorkflowDeps
} from '../local/photo-workflow.ts'
import { compileObjectPackage } from '../package/compile.ts'
import { compileSwatchPackage, parseSwatchHex, planSwatches, swatchPreviewTexture, withSwatches } from '../package/swatch.ts'
import type { MeshLodInput, RgbaImage } from '../package/types.ts'
import { STUDIO3D_PROJECT_ID } from '../projects/store.ts'
import {
  buildModularMesh,
  designFromParts,
  MODULAR_KINDS,
  MODULAR_KIT_ID,
  mainMaterialHex,
  modularTexture,
  partsFromDesign,
  type ModularArchetype,
  type ModularDesign
} from '../../../renderer/studio3d/builder/kit.ts'
import { createMadeStore, photoFileRecords, type MadeStore, type StoredMadeProject } from './store.ts'
import { checkModularFit, modularCompileInput, modularDonor, modularLods } from './templates.ts'

const PREVIEWS_AT_MOST = 4
const PREVIEW_LIFE_MS = 15 * 60 * 1000
const PNG_BYTES_AT_MOST = 8 * 1024 * 1024
const TITLE_CODE_POINTS_AT_MOST = 60
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

/** What she reads on a builder or photo creation while its kind's donor is still being checked. */
export const MADE_NOT_INSTALLABLE_YET =
  'This can’t go into your game just yet. Tyler is checking this kind of creation first, and then you’ll be able to add it.'
export const MODULAR_STAYS_HERE = 'Your design stays on this PC. Nothing is sent anywhere.'
export const PHOTO_STAYS_HERE = 'Your photo stays on this PC. Nothing is sent anywhere.'
const NOT_SAVED = 'Sims Helper could not save your creation. Try again in a moment.'
const PHOTO_DESCRIPTION = 'Made from your own photo with Sims Helper.'

function cleanTitle(raw: unknown, fallback: string): string {
  const text = typeof raw === 'string' ? raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : ''
  const title = truncateCodePoints(text, TITLE_CODE_POINTS_AT_MOST).trim()
  return title === '' ? fallback : title
}

function hexOf(argb: number): string {
  return `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`
}

/**
 * Her colors after a remake: the new original first, then every color she had added, except one that now matches
 * the original. Remaking never drops her color variants.
 */
export function keepColors(original: Studio3dSwatch, previous: readonly Studio3dSwatch[] | undefined): Studio3dSwatch[] {
  const hex = original.colorHex.toLowerCase()
  const kept = (previous ?? []).filter((s) => s.index !== 0 && s.colorHex.toLowerCase() !== hex).map((s) => ({ name: s.name, colorHex: s.colorHex }))
  return planSwatches(original, kept) ?? [{ ...original, index: 0, colorHex: hex }]
}

function previewOf(id: string, projectId: string | null, text: string, eligibility: Studio3dCreatePreview['eligibility']): Studio3dCreatePreview {
  return { id, projectId: projectId ?? '', text, sendsToClaude: false, eligibility, estimatedMaxCents: 0 }
}

/** The PC check's tier, as studio3d:pc-check saved it, or null before her first check. */
export async function readCheckedTier(stateDir: string): Promise<Studio3dTier | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(stateDir, 'pc-check.json'), 'utf8'))
    const tier = (parsed as { result?: { tier?: unknown } } | null)?.result?.tier
    return tier === 'high-local' || tier === 'mid-local' || tier === 'tight-local' || tier === 'procedural-only' ? tier : null
  } catch {
    return null
  }
}

interface PendingModular {
  at: number
  projectId: string | null
  design: ModularDesign
  title: string
}

interface PendingPhoto {
  at: number
  item: PhotoCreateItem
}

export interface MadeCreatorOptions {
  /** Tests swap any step of Photo to 3D; the rest are the real ones. */
  photo?: Partial<PhotoWorkflowDeps>
  /** Tests swap the store's donor check, e.g. to see a measured donor install. */
  donorFor?: typeof modularDonor
}

export interface MadeCreator {
  store: MadeStore
  isMadeRequest(req: Studio3dCreateRequest | undefined): boolean
  isMadePreview(previewId: string): boolean
  preview(req: Studio3dCreateRequest): Promise<Studio3dCreatePreview>
  create(previewId: string): Promise<Studio3dCreateResult>
  cancel(jobId: unknown): Studio3dJobCancel
  isActive(projectId: string): boolean
  installNote(stored: StoredMadeProject): string | null
  previewMesh(stored: StoredMadeProject, lod: 0 | 1 | 2, swatchIndex: number): Promise<Studio3dPreviewMesh | null>
  installSource: InstallSource<StoredMadeProject>
}

function triangleCount(lod: { indices: { length: number } }): number {
  return lod.indices.length / 3
}

export function createMadeCreator(ctx: AppContext, sandbox: () => DescribeSandbox, options: MadeCreatorOptions = {}): MadeCreator {
  const store = createMadeStore({ gate: ctx.gate, paths: ctx.paths })
  const donorFor = options.donorFor ?? modularDonor
  const noteFor = (archetype: ModularArchetype): string | null => (donorFor(archetype).isPlaceholder === true ? MADE_NOT_INSTALLABLE_YET : null)
  const paths = studio3dPaths(ctx.paths)
  const modularPending = new Map<string, PendingModular>()
  const photoPending = new Map<string, PendingPhoto>()
  const active = new Map<string, number>() // runs per creation: two remakes of one can overlap in the queue

  /** Keeps at most a few previews, each for a while; answers the new one's id. */
  function hold<T extends { at: number }>(map: Map<string, T>, prefix: string, value: T): string {
    for (const [key, item] of map) if (value.at - item.at > PREVIEW_LIFE_MS) map.delete(key)
    while (map.size >= PREVIEWS_AT_MOST) map.delete(map.keys().next().value!)
    const id = `${prefix}-${ctx.newId()}`
    map.set(id, value)
    return id
  }

  const photoDeps: PhotoWorkflowDeps = {
    tier: () => readCheckedTier(ctx.paths.stateDir),
    readInstalled: () => readInstalled(paths),
    resolveBlender: (installed) => resolvePinnedBlender(paths.toolsDir, installed),
    gameState: () => ctx.gameState(),
    runLocal: async (tier, input) =>
      runLocalPhotoTo3d(tier, input, {
        jobManager: await sandbox().jobManager(),
        paths,
        nvidiaDriver: async () => (await ctx.host.probeNvidiaGpu?.())?.driverVersion ?? null
      }),
    runBlender: async (request, blender) => {
      const memory = resolveStudio3dMemoryProfile()
      const cappedMemoryMb = capBlenderJobMemoryMb(request.memoryMb ?? DEFAULT_MEMORY_MB, memory)
      const nextRequest = cappedMemoryMb < (request.memoryMb ?? DEFAULT_MEMORY_MB) ? { ...request, memoryMb: cappedMemoryMb } : request
      return runBlenderPipeline(nextRequest, { jobs: await sandbox().jobManager(), blenderToolDir: blender.toolDir, blenderExe: blender.exe })
    },
    compile: (input) => compileObjectPackage(input),
    donorFor: (archetype) => donorFor(archetype),
    save: (built) => savePhoto(built),
    emit: (progress) => ctx.emit(progress),
    cancelJob: () => sandbox().cancel(),
    ...options.photo
  }
  const runs = createPhotoRuns(() => photoDeps.cancelJob())

  /** Her existing creation when she remakes one, checked to be the same mode and kind; null for a new one. */
  async function previousOf(projectId: string | null, mode: 'photo' | 'modular', archetype: ModularArchetype): Promise<StoredMadeProject | null | 'bad'> {
    if (projectId === null) return null
    const got = await store.get(projectId)
    if (!got.ok || got.stored === null || got.stored.project.mode !== mode || got.stored.archetype !== archetype) return 'bad'
    return got.stored
  }

  function nextProject(
    previous: StoredMadeProject | null,
    id: string,
    fields: Pick<StoredMadeProject, 'archetype' | 'source'> & {
      mode: 'photo' | 'modular'
      title: string
      colorHex: string
      triangles: number
      note: string | null
    }
  ): StoredMadeProject {
    const nowIso = ctx.clock.now().toISOString()
    const swatches = keepColors({ index: 0, name: 'Original', colorHex: fields.colorHex }, previous?.project.swatches)
    return {
      project: {
        id,
        createdAt: previous?.project.createdAt ?? nowIso,
        updatedAt: nowIso,
        title: fields.title,
        mode: fields.mode,
        archetype: fields.archetype,
        status: 'ready',
        swatchCount: swatches.length,
        swatches,
        triangles: fields.triangles,
        spentCents: previous?.project.spentCents ?? 0,
        installedFolder: previous?.project.installedFolder ?? null,
        installedGroupId: previous?.project.installedGroupId ?? null,
        lastEntryId: previous?.project.lastEntryId ?? null,
        lastError: fields.note
      },
      archetype: fields.archetype,
      version: previous === null ? 1 : previous.version + 1,
      source: fields.source,
      installed: previous?.installed ?? null
    }
  }

  async function savePhoto(built: PhotoBuilt): Promise<StoredMadeProject['project'] | null> {
    const id = built.item.projectId ?? pendingPhotoId.get(built.item.jobId) ?? null
    if (id === null) return null
    const previous = await previousOf(built.item.projectId, 'photo', built.item.archetype)
    if (previous === 'bad') return null
    const files = {
      lods: [built.output.lods[0].glbBytes, built.output.lods[1].glbBytes, built.output.lods[2].glbBytes] as const,
      diffusePng: built.output.diffusePng
    }
    const next = nextProject(previous, id, {
      mode: 'photo',
      archetype: built.item.archetype,
      source: { kind: 'photo', files: photoFileRecords(files) },
      title: built.item.title,
      colorHex: hexOf(built.colorArgb),
      triangles: built.triangles,
      note: built.installNote ?? noteFor(built.item.archetype)
    })
    return (await store.save(next, files)) ? next.project : null
  }
  /** The project id each running photo job saves under (fresh, or the one she is remaking). */
  const pendingPhotoId = new Map<string, string>()

  async function createModular(item: PendingModular): Promise<Studio3dCreateResult> {
    const failed = (why: 'does-not-fit' | 'error', message: string): Studio3dCreateResult => ({ status: 'failed', projectId: item.projectId, why, message })
    const lods = modularLods(item.design)
    const fit = checkModularFit(item.design.archetype, lods)
    if (!fit.ok) return failed('does-not-fit', fit.message)
    const id = item.projectId ?? `s3-${ctx.newId()}`
    if (!STUDIO3D_PROJECT_ID.test(id)) return failed('error', NOT_SAVED)
    return await oneAtATime(projectLock(id), async () => {
      const previous = await previousOf(item.projectId, 'modular', item.design.archetype)
      if (previous === 'bad') return failed('error', NOT_SAVED)
      const next = nextProject(previous, id, {
        mode: 'modular',
        archetype: item.design.archetype,
        source: { kind: 'modular', kitId: MODULAR_KIT_ID, parts: partsFromDesign(item.design) },
        title: item.title,
        colorHex: mainMaterialHex(item.design),
        triangles: triangleCount(lods[0]!),
        note: noteFor(item.design.archetype)
      })
      return (await store.save(next)) ? { status: 'ready', project: next.project } : failed('error', NOT_SAVED)
    })
  }

  /** LOD0..2 and the original texture of a saved creation, or null when Sims Helper's own copy changed. */
  async function readBuild(stored: StoredMadeProject): Promise<{ lods: MeshLodInput[]; texture: RgbaImage } | null> {
    if (stored.source.kind === 'modular') {
      const design = designFromParts(stored.archetype, stored.source.kitId, stored.source.parts)
      return design === null ? null : { lods: modularLods(design), texture: modularTexture() }
    }
    const lods: MeshLodInput[] = []
    let texture: RgbaImage | null = null
    for (const lod of [0, 1, 2] as const) {
      const read = await store.readPhotoMesh(stored, lod)
      if (read === null) return null
      const { positions, normals, uvs, indices } = read.mesh
      lods.push({ lod, name: `photo_lod${lod}`, positions, normals, uvs, indices })
      texture ??= read.texture
    }
    return texture === null ? null : { lods, texture }
  }

  const photoItem = (req: Studio3dCreateRequest, jobId: string, projectId: string | null): PhotoCreateItem | null => {
    const imagePng = req.imagePng
    if (!isPhotoArchetype(req.archetype) || !(imagePng instanceof Uint8Array) || imagePng.length === 0 || imagePng.length > PNG_BYTES_AT_MOST) return null
    const archetype: PhotoArchetype = req.archetype
    return {
      jobId,
      projectId,
      archetype,
      title: cleanTitle(req.title, `My ${MODULAR_KINDS[archetype].name.toLowerCase()}`),
      imagePng: new Uint8Array(imagePng)
    }
  }

  return {
    store,

    isMadeRequest: (req) => req?.mode === 'modular' || req?.mode === 'photo',
    isMadePreview: (previewId) => previewId.startsWith('s3m-') || previewId.startsWith('s3f-'),

    async preview(req) {
      const projectId = typeof req.projectId === 'string' && STUDIO3D_PROJECT_ID.test(req.projectId) ? req.projectId : null
      const now = ctx.clock.now().getTime()
      if (req.mode === 'modular') {
        const design = designFromParts(req.archetype, req.modular?.kitId, req.modular?.parts)
        if (design === null) return previewOf('', projectId, '', { kind: 'not-ready' })
        const title = cleanTitle(req.title, `My ${MODULAR_KINDS[design.archetype].name.toLowerCase()}`)
        const id = hold(modularPending, 's3m', { at: now, projectId, design, title })
        return previewOf(id, projectId, MODULAR_STAYS_HERE, { kind: 'ok' })
      }
      const probe = photoItem(req, '', projectId)
      if (probe === null) return previewOf('', projectId, '', { kind: 'not-ready' })
      const eligibility = await photoEligibility(photoDeps).catch((): Studio3dCreatePreview['eligibility'] => ({ kind: 'not-ready' }))
      if (eligibility.kind !== 'ok') return previewOf('', projectId, PHOTO_STAYS_HERE, eligibility)
      const id = hold(photoPending, 's3f', { at: now, item: probe })
      photoPending.get(id)!.item.jobId = id // the preview id is also the job id she cancels with
      return previewOf(id, projectId, PHOTO_STAYS_HERE, { kind: 'ok' })
    },

    async create(previewId) {
      const now = ctx.clock.now().getTime()
      const modular = modularPending.get(previewId)
      modularPending.delete(previewId)
      if (modular !== undefined) return now - modular.at > PREVIEW_LIFE_MS ? { status: 'not-ready' } : await createModular(modular)
      const photo = photoPending.get(previewId)
      photoPending.delete(previewId)
      if (photo === undefined || now - photo.at > PREVIEW_LIFE_MS) return { status: 'not-ready' }
      const id = photo.item.projectId ?? `s3-${ctx.newId()}`
      if (!STUDIO3D_PROJECT_ID.test(id)) return { status: 'failed', projectId: photo.item.projectId, why: 'error', message: NOT_SAVED }
      pendingPhotoId.set(previewId, id)
      active.set(id, (active.get(id) ?? 0) + 1)
      try {
        return await oneAtATime(projectLock(id), () => handlePhotoCreate(photo.item, id, photoDeps, runs))
      } finally {
        const left = (active.get(id) ?? 1) - 1
        if (left > 0) active.set(id, left)
        else active.delete(id)
        pendingPhotoId.delete(previewId)
      }
    },

    cancel: (jobId) => (typeof jobId === 'string' ? runs.cancel(jobId) : { status: 'nothing-running' }),

    isActive: (projectId) => active.has(projectId),

    installNote: (stored) => noteFor(stored.archetype),

    async previewMesh(stored, lod, swatchIndex) {
      let mesh: Omit<Studio3dPreviewMesh, 'projectId' | 'lod' | 'texture'>
      let base: RgbaImage | null
      if (stored.source.kind === 'modular') {
        const design = designFromParts(stored.archetype, stored.source.kitId, stored.source.parts)
        if (design === null) return null
        mesh = buildModularMesh(design, lod)
        base = modularTexture()
      } else {
        const read = await store.readPhotoMesh(stored, lod)
        if (read === null) return null
        const { positions, normals, uvs, indices, bounds } = read.mesh
        mesh = { positions, normals, uvs, indices, bounds: { min: [...bounds.min], max: [...bounds.max] } }
        base = read.texture
      }
      const texture = base === null ? null : swatchPreviewTexture(base, stored.project.swatches, swatchIndex)
      if (base !== null && texture === null) return null
      return {
        projectId: stored.project.id,
        lod,
        ...mesh,
        texture: texture === null ? null : { width: texture.width, height: texture.height, rgba: texture.rgba }
      }
    },

    installSource: {
      store,
      installable: (stored) => donorFor(stored.archetype).isPlaceholder !== true,
      async compile(stored) {
        const donor = donorFor(stored.archetype)
        if (donor.isPlaceholder === true) return 'not-installable'
        const build = await readBuild(stored)
        if (build === null) return 'file-changed'
        const fit = checkModularFit(stored.archetype, build.lods)
        if (!fit.ok) return { ok: false, why: 'validation-failed', reasons: [fit.detail] }
        const input = modularCompileInput({
          projectId: stored.project.id,
          title: stored.project.title,
          archetype: stored.archetype,
          lods: build.lods,
          swatch: { name: 'original', colorArgb: parseSwatchHex(stored.project.swatches[0]?.colorHex) ?? 0xff808080, diffuse: build.texture, sortPriority: 0 },
          donor,
          ...(stored.source.kind === 'photo' ? { description: PHOTO_DESCRIPTION } : {})
        })
        return compileSwatchPackage(withSwatches(input, stored.project.swatches))
      }
    }
  }
}
