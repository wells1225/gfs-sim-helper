import { gameEligibility, SAVE_AND_CLOSE } from './run/guard.ts'
import { addonPaths } from './addon/state.ts'
import { createPictureRunner, pictureTool } from './local/prompt-picture.ts'
import { basename, extname } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import {
  STUDIO3D_READY,
  type FixOutcome,
  type Studio3dCreatePreview,
  type Studio3dCreateRequest,
  type Studio3dCreateResult,
  type Studio3dPickedImage,
  type Studio3dPreviewMesh,
  type Studio3dProject
} from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import type { PlanSource } from '../assist/plan.ts'
import { readHistory } from '../maker/install.ts'
import { resolveSimsFolder } from '../maker/sims.ts'
import type { AppContext } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import { oneAtATime } from '../safety/lock.ts'
import {
  deleteStudio3dProject,
  installCreation,
  installStudio3dProject,
  projectLock,
  reconcileInstall,
  studio3dGroupId,
  type InstallableCreation,
  type InstallStore
} from './install/install.ts'
import { BPY_GUARD_MODULE } from './bpy/guard.ts'
import { judgeBpyScript } from './bpy/verdict.ts'
import { createDescribeEngine, type DescribeEngineDeps } from './engine/describe.ts'
import { createDescribeSandbox, type DescribeSandbox } from './engine/sandbox.ts'
import { describeInstallNote, describeInstallSource } from './engine/install.ts'
import { createDescribeStore } from './engine/store.ts'
import { describeDonorProfile } from './engine/templates.ts'
import { decodePng, encodePng } from './package/index.ts'
import { planSwatches, swatchPreviewTexture } from './package/swatch.ts'
import { createMadeCreator, keepColors, type MadeCreatorOptions } from './modular/creator.ts'
import { createStudio3dStore, sha256Hex, STUDIO3D_PROJECT_ID, type StoredStudio3dProject } from './projects/store.ts'
import {
  averageArgb,
  buildPictureGeometry,
  fitTexture,
  isInstallable,
  isPictureArchetype,
  shippedDonorFor,
  type DonorFor,
  type PictureArchetype
} from './projects/templates.ts'

export type Studio3dCreatorChannel =
  | 'studio3d:projects'
  | 'studio3d:preview-mesh'
  | 'studio3d:pick-image'
  | 'studio3d:create-preview'
  | 'studio3d:create'
  | 'studio3d:local-picture'
  | 'studio3d:job-cancel'
  | 'studio3d:qa-sheet'
  | 'studio3d:install'
  | 'studio3d:delete-project'

const NOT_STARTED: FixOutcome = {
  status: 'refused',
  refusal: { why: 'not-started' }
}
/** delete-project's answer when only Sims Helper's own copy went: nothing in her game folder changed. */
const NOTHING_TO_DO: FixOutcome = {
  status: 'refused',
  refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
}

const PICKED_BYTES_AT_MOST = 25 * 1024 * 1024
const PNG_BYTES_AT_MOST = 8 * 1024 * 1024
const PREVIEWS_AT_MOST = 4
const PREVIEW_LIFE_MS = 15 * 60 * 1000
const TITLE_CODE_POINTS_AT_MOST = 60
const NAME_CODE_POINTS_AT_MOST = 80
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

const DEFAULT_TITLE: Record<PictureArchetype, string> = {
  'wall-painting': 'My painting',
  rug: 'My rug'
}

/** What she reads on a creation whose kind cannot go into the game yet (its donor object is not measured). */
export const NOT_INSTALLABLE_YET: Record<PictureArchetype, string> = {
  'wall-painting': 'Wall paintings can’t go into your game just yet. Tyler is checking them first, and then you’ll be able to add them.',
  rug: 'Rugs can’t go into your game just yet. Tyler is checking them first, and then you’ll be able to add them.'
}

const UNREADABLE_PICTURE = 'Sims Helper could not read that picture. Try another one, like a photo or a PNG.'
const NOT_SAVED = 'Sims Helper could not save your creation. Try again in a moment.'

function notReadyPreview(req: Studio3dCreateRequest | undefined): Studio3dCreatePreview {
  const projectId = typeof req?.projectId === 'string' && STUDIO3D_PROJECT_ID.test(req.projectId) ? req.projectId : ''
  return {
    id: '',
    projectId,
    text: '',
    sendsToClaude: false,
    eligibility: { kind: 'not-ready' },
    estimatedMaxCents: 0
  }
}

/** The PNG, JPEG or WebP signature at the start of a file, else null. */
function imageKind(bytes: Uint8Array): 'png' | 'jpeg' | 'webp' | null {
  const at = (i: number): number => bytes[i] ?? -1
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'png'
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg'
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp'
  return null
}

function cleanTitle(raw: unknown, archetype: PictureArchetype): string {
  const text = typeof raw === 'string' ? raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : ''
  const title = truncateCodePoints(text, TITLE_CODE_POINTS_AT_MOST).trim()
  return title === '' ? DEFAULT_TITLE[archetype] : title
}

function hexOf(argb: number): string {
  return `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`
}

interface Pending {
  at: number
  projectId: string | null
  archetype: PictureArchetype
  title: string
  imagePng: Uint8Array
}

export interface Studio3dCreatorOptions {
  enabled?: boolean // defaults to STUDIO3D_READY; tests turn it off
  donorFor?: DonorFor // defaults to the shipped templates' donors
  plan?: PlanSource // ChatGPT subscription runtime for Describe it
  /** Describe it (PR 3D-8): tests swap the sandbox, the pipeline and the wait; the verdict and guard stay real. */
  describe?: Partial<Pick<DescribeEngineDeps, 'sandboxState' | 'runPipeline' | 'cancelPipeline' | 'qaWaitMs' | 'donorFor'>>
  /** Photo to 3D and the Modular builder (PR 3D-13): tests swap Photo to 3D's steps; the kit and checks stay real. */
  made?: MadeCreatorOptions
}

export function studio3dCreatorHandlers(ctx: AppContext, options: Studio3dCreatorOptions = {}): Handlers<Studio3dCreatorChannel> {
  const enabled = options.enabled ?? STUDIO3D_READY
  const donorFor = options.donorFor ?? shippedDonorFor
  const store = createStudio3dStore({ gate: ctx.gate, paths: ctx.paths })
  const pending = new Map<string, Pending>()
  const describeStore = createDescribeStore({
    gate: ctx.gate,
    paths: ctx.paths
  })
  let sandbox: DescribeSandbox | null =
    options.describe?.runPipeline === undefined || options.describe?.sandboxState === undefined ? createDescribeSandbox(ctx) : null
  // Photo to 3D shares this one sandbox, so one job manager runs every job (made on first use in tests).
  const sharedSandbox = (): DescribeSandbox => (sandbox ??= createDescribeSandbox(ctx))
  const pictures = createPictureRunner(
    ctx,
    (cancelled) => pictureTool(addonPaths(ctx.paths.dataDir), cancelled),
    () => sharedSandbox().jobManager()
  )
  const made = createMadeCreator(ctx, sharedSandbox, options.made)
  const describeDonorFor = options.describe?.donorFor ?? describeDonorProfile
  const describeSource = describeInstallSource(describeStore, describeDonorFor)
  const describe = createDescribeEngine({
    ctx,
    store: describeStore,
    plan: options.plan,
    judge: judgeBpyScript,
    guardModule: BPY_GUARD_MODULE,
    sandboxState: options.describe?.sandboxState ?? (() => sandbox!.state()),
    runPipeline: options.describe?.runPipeline ?? ((request) => sandbox!.run(request)),
    cancelPipeline: options.describe?.cancelPipeline ?? (() => sandbox?.cancel() ?? false),
    donorFor: describeDonorFor,
    ...(options.describe?.qaWaitMs === undefined ? {} : { qaWaitMs: options.describe.qaWaitMs })
  })

  const pendingColors = new Map<string, { at: number; projectId: string; swatches: unknown }>() // PR 3D-9

  /** Saves her color list on a creation in either store; the original's chip stays as it is. */
  const saveColors = <T extends InstallableCreation>(target: InstallStore<T>, projectId: string, specs: unknown): Promise<T | null> =>
    target.update(projectId, (current) => {
      const original = current.project.swatches[0]
      const swatches = original === undefined ? null : planSwatches(original, specs)
      if (swatches === null) return null
      current.project.swatches = swatches
      current.project.swatchCount = swatches.length
      current.project.updatedAt = ctx.clock.now().toISOString()
      return current
    })

  const installNote = (archetype: PictureArchetype): string | null => (isInstallable(donorFor(archetype)) ? null : NOT_INSTALLABLE_YET[archetype])

  /** The project as she sees it: what is in Mods now, read from History and the file itself. */
  async function present(
    stored: InstallableCreation,
    note: string | null,
    sims: string | null,
    journal: Awaited<ReturnType<typeof readHistory>>
  ): Promise<Studio3dProject> {
    const project = {
      ...stored.project,
      swatches: stored.project.swatches.map((s) => ({ ...s }))
    }
    project.lastError = note
    const onDisk = sims !== null && journal !== null ? await reconcileInstall(sims, journal, stored) : null
    if (onDisk?.ok) {
      const newest = onDisk.active.find((file) => file.sha256 === stored.installed?.sha256) ?? onDisk.active[onDisk.active.length - 1]
      if (newest !== undefined) {
        project.status = 'installed'
        project.installedFolder = newest.rel.split('/')[0]!
        project.installedGroupId = studio3dGroupId(project.id)
        project.lastEntryId = newest.entryId ?? project.lastEntryId
      } else {
        // An install she undid in History, or a file she took out herself: built and ready to install again.
        if (project.status === 'installed') project.status = 'ready'
        project.installedFolder = null
        project.installedGroupId = null
      }
    }
    return project
  }

  return {
    async 'studio3d:projects'() {
      if (!enabled) return []
      await ctx.startupRecovery()
      const stored = await store.list()
      const madeList = await made.store.list()
      const described = await describeStore.list()
      if (stored.length === 0 && madeList.length === 0 && described.length === 0) return []
      const [journal, sims] = await Promise.all([readHistory(ctx), resolveSimsFolder(ctx)])
      const out: Studio3dProject[] = []
      for (const item of described) {
        const project = await present(item, await describeInstallNote(describeStore, item, describeDonorFor), sims, journal)
        // A creation whose checks were cut off (the app closed) is kept as it is: built and ready.
        if (project.status === 'building' && !describe.isActive(project.id)) project.status = 'ready'
        out.push(project)
      }
      for (const item of stored) out.push(await present(item, installNote(item.archetype), sims, journal))
      for (const item of madeList) {
        const project = await present(item, made.installNote(item), sims, journal)
        if (project.status === 'building' && !made.isActive(project.id)) project.status = 'ready'
        out.push(project)
      }
      return out.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1))
    },

    async 'studio3d:preview-mesh'(req): Promise<Studio3dPreviewMesh | null> {
      if (!enabled || !req || typeof req.projectId !== 'string' || !STUDIO3D_PROJECT_ID.test(req.projectId)) return null
      const lod = req.lod === 1 || req.lod === 2 ? req.lod : 0
      const got = await store.get(req.projectId)
      if (got.ok && got.stored === null) {
        const fromMade = await made.store.get(req.projectId)
        if (!fromMade.ok) return null
        if (fromMade.stored !== null) return await made.previewMesh(fromMade.stored, lod, req.swatchIndex ?? 0)
        const described = await describeStore.get(req.projectId)
        if (!described.ok || described.stored === null) return null
        const read = await describeStore.readMesh(described.stored, lod)
        if (read === null) return null
        const { mesh, texture: image } = read
        return {
          projectId: req.projectId,
          lod,
          positions: mesh.positions,
          normals: mesh.normals,
          uvs: mesh.uvs,
          indices: mesh.indices,
          texture: image === null ? null : { width: image.width, height: image.height, rgba: image.rgba },
          bounds: { min: [...mesh.bounds.min], max: [...mesh.bounds.max] }
        }
      }
      if (!got.ok || got.stored === null) return null
      const picture = await store.readTexture(got.stored)
      const texture = picture === null ? null : swatchPreviewTexture(picture, got.stored.project.swatches, req.swatchIndex ?? 0)
      if (texture === null) return null
      const geom = buildPictureGeometry(got.stored.archetype, got.stored.aspect)
      return {
        projectId: req.projectId,
        lod: req.lod === 1 || req.lod === 2 ? req.lod : 0, // all three LODs are the same 12-triangle box
        positions: geom.positions,
        normals: geom.normals,
        uvs: geom.uvs,
        indices: Uint32Array.from(geom.indices),
        texture: {
          width: texture.width,
          height: texture.height,
          rgba: texture.rgba
        },
        bounds: geom.bounds
      }
    },

    async 'studio3d:pick-image'(): Promise<Studio3dPickedImage> {
      if (!enabled) return { status: 'refused', why: 'not-ready' }
      const path = await ctx.pickImage().catch(() => null)
      if (path === null) return { status: 'cancelled' }
      let bytes: Uint8Array
      try {
        const file = await openForRead(path)
        try {
          if (file.identity?.isFile === false) return { status: 'refused', why: 'not-an-image' }
          if (file.size > PICKED_BYTES_AT_MOST) return { status: 'refused', why: 'too-big' }
          bytes = new Uint8Array(file.size)
          const read = await file.read(bytes, 0)
          if (read !== file.size) return { status: 'refused', why: 'not-an-image' }
        } finally {
          await file.close()
        }
      } catch {
        return { status: 'refused', why: 'not-an-image' }
      }
      if (imageKind(bytes) === null) return { status: 'refused', why: 'not-an-image' }
      // Only a short, redacted name goes back; never the path.
      const name = truncateCodePoints(ctx.redact(basename(path, extname(path))).replace(CONTROL, ' ').trim(), NAME_CODE_POINTS_AT_MOST)
      return { status: 'picked', name, bytes }
    },

    async 'studio3d:create-preview'(req): Promise<Studio3dCreatePreview> {
      if (enabled && req?.mode === 'describe') return await describe.preview(req)
      if (enabled && req && made.isMadeRequest(req) && req.swatches === undefined) return await made.preview(req)
      // Her color list for a creation she already has (PR 3D-9): checked again when she saves it.
      if (enabled && req && req.swatches !== undefined) {
        if (typeof req.projectId !== 'string' || !STUDIO3D_PROJECT_ID.test(req.projectId)) return notReadyPreview(req)
        // Checked now against a chip no color can have, so a list that could never be saved is not kept; the
        // original's own chip is checked against the saved project on save. Only the cleaned copy is kept.
        const plan = planSwatches({ index: 0, name: '', colorHex: '' }, req.swatches)
        if (plan === null) return notReadyPreview(req)
        const swatches = plan.slice(1).map((s) => ({ name: s.name, colorHex: s.colorHex }))
        const now = ctx.clock.now().getTime()
        for (const [id, item] of pendingColors) if (now - item.at > PREVIEW_LIFE_MS) pendingColors.delete(id)
        while (pendingColors.size >= PREVIEWS_AT_MOST) pendingColors.delete(pendingColors.keys().next().value!)
        const id = `s3c-${ctx.newId()}`
        pendingColors.set(id, { at: now, projectId: req.projectId, swatches })
        const text = 'Your colors stay on this PC. Nothing is sent anywhere.'
        return {
          id,
          projectId: req.projectId,
          text,
          sendsToClaude: false,
          eligibility: { kind: 'ok' },
          estimatedMaxCents: 0
        }
      }
      if (!enabled || !req || req.mode !== 'picture' || !isPictureArchetype(req.archetype)) return notReadyPreview(req)
      const imagePng = req.imagePng
      if (!(imagePng instanceof Uint8Array) || imagePng.length === 0 || imagePng.length > PNG_BYTES_AT_MOST) return notReadyPreview(req)
      const projectId = typeof req.projectId === 'string' && STUDIO3D_PROJECT_ID.test(req.projectId) ? req.projectId : null
      const now = ctx.clock.now().getTime()
      for (const [id, item] of pending) if (now - item.at > PREVIEW_LIFE_MS) pending.delete(id)
      while (pending.size >= PREVIEWS_AT_MOST) pending.delete(pending.keys().next().value!)
      const id = `s3p-${ctx.newId()}`
      pending.set(id, {
        at: now,
        projectId,
        archetype: req.archetype,
        title: cleanTitle(req.title, req.archetype),
        imagePng: new Uint8Array(imagePng)
      })
      return {
        id,
        projectId: projectId ?? '',
        text: 'Your picture stays on this PC. Nothing is sent anywhere.',
        sendsToClaude: false,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 0
      }
    },

    async 'studio3d:create'(req): Promise<Studio3dCreateResult> {
      if (!enabled) return { status: 'not-ready' }
      if ((await gameEligibility(ctx)).kind === 'game-running') {
        return { status: 'failed', projectId: null, why: 'game-running', message: SAVE_AND_CLOSE }
      }
      const previewId = req && typeof req.previewId === 'string' ? req.previewId : ''
      if (previewId.startsWith('s3d-')) return await describe.create(previewId)
      if (made.isMadePreview(previewId)) return await made.create(previewId)
      const colors = pendingColors.get(previewId)
      pendingColors.delete(previewId)
      if (colors !== undefined) {
        if (ctx.clock.now().getTime() - colors.at > PREVIEW_LIFE_MS) return { status: 'not-ready' }
        const fromMade = await made.store.get(colors.projectId)
        if (!fromMade.ok)
          return {
            status: 'failed',
            projectId: colors.projectId,
            why: 'error',
            message: NOT_SAVED
          }
        const saved = await oneAtATime(projectLock(colors.projectId), (): Promise<InstallableCreation | null> =>
          fromMade.stored !== null ? saveColors(made.store, colors.projectId, colors.swatches) : saveColors(store, colors.projectId, colors.swatches)
        )
        if (saved === null)
          return {
            status: 'failed',
            projectId: colors.projectId,
            why: 'error',
            message: NOT_SAVED
          }
        return { status: 'ready', project: saved.project }
      }
      const item = pending.get(previewId)
      pending.delete(previewId)
      if (item === undefined || ctx.clock.now().getTime() - item.at > PREVIEW_LIFE_MS) return { status: 'not-ready' }

      let fitted
      try {
        const image = decodePng(item.imagePng)
        fitted = {
          aspect: { width: image.width, height: image.height },
          texture: fitTexture(image)
        }
      } catch {
        return {
          status: 'failed',
          projectId: item.projectId,
          why: 'invalid-output',
          message: UNREADABLE_PICTURE
        }
      }
      const texturePng = encodePng(fitted.texture)
      const textureSha256 = sha256Hex(texturePng)
      const nowIso = ctx.clock.now().toISOString()
      const geom = buildPictureGeometry(item.archetype, fitted.aspect)
      const swatch = {
        index: 0,
        name: 'Original',
        colorHex: hexOf(averageArgb(fitted.texture))
      }

      const build = (previous: StoredStudio3dProject | null, id: string): StoredStudio3dProject => {
        // Remaking keeps the colors she added (PR 3D-9's note): each is a tint of the new picture.
        const swatches = keepColors(swatch, previous?.project.swatches)
        return {
          project: {
            id,
            createdAt: previous?.project.createdAt ?? nowIso,
            updatedAt: nowIso,
            title: item.title,
            mode: 'picture',
            archetype: item.archetype,
            status: 'ready',
            swatchCount: swatches.length,
            swatches,
            triangles: geom.indices.length / 3,
            spentCents: previous?.project.spentCents ?? 0,
            installedFolder: previous?.project.installedFolder ?? null,
            installedGroupId: previous?.project.installedGroupId ?? null,
            lastEntryId: previous?.project.lastEntryId ?? null,
            lastError: installNote(item.archetype)
          },
          archetype: item.archetype,
          aspect: fitted.aspect,
          version: previous === null ? 1 : previous.version + 1,
          textureSha256,
          installed: previous?.installed ?? null
        }
      }

      const id = item.projectId ?? `s3-${ctx.newId()}`
      if (!STUDIO3D_PROJECT_ID.test(id))
        return {
          status: 'failed',
          projectId: null,
          why: 'error',
          message: NOT_SAVED
        }
      return await oneAtATime(projectLock(id), async () => {
        let previous: StoredStudio3dProject | null = null
        if (item.projectId !== null) {
          const got = await store.get(item.projectId)
          if (!got.ok || got.stored === null || got.stored.archetype !== item.archetype) {
            return {
              status: 'failed',
              projectId: item.projectId,
              why: 'error',
              message: NOT_SAVED
            }
          }
          previous = got.stored
        }
        const next = build(previous, id)
        const saved = await store.save(next, texturePng)
        if (!saved)
          return {
            status: 'failed',
            projectId: item.projectId,
            why: 'error',
            message: NOT_SAVED
          }
        return { status: 'ready', project: next.project }
      })
    },

    async 'studio3d:local-picture'(req) {
      if (!enabled) return { status: 'failed', message: 'Studio is unavailable.' }
      return pictures.render(req)
    },

    async 'studio3d:job-cancel'(req) {
      if (!enabled) return { status: 'nothing-running' }
      const picture = pictures.cancel(req?.jobId)
      if (picture.status === 'cancelled') return picture
      const photo = made.cancel(req?.jobId)
      if (photo.status === 'cancelled') return photo
      return await describe.cancel(req?.jobId) // Picture mode and the builder run no jobs
    },

    async 'studio3d:qa-sheet'(req) {
      if (!enabled) return { status: 'not-ready' }
      return await describe.qaSheet(req)
    },

    async 'studio3d:install'(req) {
      if (!enabled) return NOT_STARTED
      const projectId = req && typeof req.projectId === 'string' ? req.projectId : ''
      const described = await describeStore.get(projectId)
      if (!described.ok) return NOT_STARTED
      // Never while it is still being made or checked: the build in Sims Helper's copy may still change.
      if (described.stored !== null) return describe.isActive(projectId) ? NOT_STARTED : await installCreation(ctx, describeSource, req)
      const fromMade = await made.store.get(projectId)
      if (!fromMade.ok) return NOT_STARTED
      if (fromMade.stored !== null) return made.isActive(projectId) ? NOT_STARTED : await installCreation(ctx, made.installSource, req)
      return await installStudio3dProject(ctx, { store, donorFor }, req)
    },

    // Deletes Sims Helper's own copy only; refused while any of it may still be in her game (install.ts).
    async 'studio3d:delete-project'(req) {
      if (!enabled) return NOT_STARTED
      const projectId = req && typeof req.projectId === 'string' ? req.projectId : ''
      const described = await describeStore.get(projectId)
      if (!described.ok) return NOT_STARTED
      if (described.stored !== null) return describe.isActive(projectId) ? NOT_STARTED : await deleteStudio3dProject(ctx, describeStore, projectId)
      const fromMade = await made.store.get(projectId)
      if (!fromMade.ok) return NOT_STARTED
      if (fromMade.stored !== null) return made.isActive(projectId) ? NOT_STARTED : await deleteStudio3dProject(ctx, made.store, projectId)
      return await deleteStudio3dProject(ctx, store, projectId)
    }
  }
}
