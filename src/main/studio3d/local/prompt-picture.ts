import { randomInt } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import type { IpcInvoke } from '../../../shared/ipc.ts'
import type { Studio3dJobCancel } from '../../../shared/model.ts'
import { SD_TURBO } from '../addon/manifest.ts'
import { readInstalled, type AddonPaths } from '../addon/state.ts'
import { checkBeforeStart, type InstalledFileRecord } from '../addon/verify.ts'
import { decodePng, encodePng } from '../package/png.ts'
import { gameEligibility, SAVE_AND_CLOSE } from '../run/guard.ts'
import { readFileFacts } from '../run/facts.ts'
import type { JobDeps, JobManager, JobRequest } from '../run/jobs.ts'
import { capGpuJobMemoryMb, resolveStudio3dMemoryProfile, type Studio3dMemoryProfile } from './memory-profile.ts'
import { readPlainOutputFile } from './output.ts'

type Picture = IpcInvoke['studio3d:local-picture']
const failed = (message: string): Picture['res'] => ({ status: 'failed', message })
const stopped = () => failed('Picture stopped. You can try again.')
const problem = () => failed('Couldn’t make that picture. Check the 3D tools and try again.')

// Both the Vulkan release and the checkpoint are flat. Rebuild the records from disk so the
// existing manifest verifier checks every DLL and the weights, even for same-size changes.
export async function pictureTool(paths: AddonPaths, cancelled: () => boolean) {
  const record = (await readInstalled(paths)).components['sd-turbo']
  if (record?.version !== SD_TURBO.version) return null
  const toolDir = join(paths.toolsDir, 'sd-turbo')
  const files: InstalledFileRecord[] = []
  for (const name of await readdir(toolDir)) {
    if (cancelled()) return null
    const facts = await readFileFacts(join(toolDir, name))
    if (!facts?.isFile || facts.links !== 1) throw new Error('Unreadable picture tool')
    files.push({ path: 'sd-turbo/' + name, bytes: facts.bytes, sha256: facts.sha256 })
  }
  const checked = await checkBeforeStart(SD_TURBO, { version: record.version, files }, paths.toolsDir, {
    sha256: async (path) => (await readFileFacts(path))?.sha256 ?? '',
    size: async (path) => (await lstat(path)).size
  })
  if (!checked.ok) throw new Error('Picture tools changed')
  const launcher = files.find((file) => file.path === SD_TURBO.launcher)!
  return { toolDir, exe: { ...launcher, path: join(paths.toolsDir, launcher.path) } }
}

export const PICTURE_STEPS = 4
export const PICTURE_MEMORY_MB = 12_288

// Object-neutral on purpose: naming legs or feet makes vases and lamps grow them. Stays well under CLIP's 77 tokens.
export function buildPicturePrompt(prompt: string): string {
  return (
    'Isolated 3D product render of a single ' +
    prompt.trim() +
    ', three-quarter angle, full object small and centered in frame with wide empty white space all around, solid plain white background'
  )
}

export function pictureRequest(
  tool: NonNullable<Awaited<ReturnType<typeof pictureTool>>>,
  prompt: string,
  seed = randomInt(1, 0x7fffffff),
  memory: Studio3dMemoryProfile = resolveStudio3dMemoryProfile()
): JobRequest {
  return {
    ...tool,
    kind: 'gpu-tool',
    profile: 'appcontainer',
    memoryMb: capGpuJobMemoryMb(PICTURE_MEMORY_MB, memory),
    timeSec: 300,
    vramBytesNeeded: 4 * 1024 ** 3,
    ...(memory.lowMemory ? { env: { OMP_NUM_THREADS: memory.extraEnv.OMP_NUM_THREADS! } } : {}),
    inputs: [
      { name: 'subject.txt', data: buildPicturePrompt(prompt) }
    ],
    harness: [],
    args: ({ inputDir, workDir }) => [
      '--model',
      join(tool.toolDir, 'sd_turbo.safetensors'),
      '--prompt-file',
      join(inputDir, 'subject.txt'),
      '--output',
      join(workDir, 'picture.png'),
      '--type',
      'f16',
      '--width',
      '512',
      '--height',
      '512',
      '--steps',
      String(PICTURE_STEPS),
      '--sampling-method',
      'euler_a',
      '--cfg-scale',
      '1',
      '--seed',
      String(seed),
      '--clip-on-cpu',
      '--vae-on-cpu'
    ]
  }
}

export function createPictureRunner(
  game: Pick<JobDeps, 'gameState'>,
  resolve: (cancelled: () => boolean) => ReturnType<typeof pictureTool>,
  getJobs: () => Promise<JobManager>,
  read = readPlainOutputFile,
  totalRamBytes: () => number = totalmem
) {
  type Run = { id: string; cancelled: boolean; jobs: JobManager | null }
  let active: Run | null = null
  return {
    cancel(id: string): Studio3dJobCancel {
      if (!active || active.id !== id || active.cancelled) return { status: 'nothing-running' }
      active.cancelled = true
      active.jobs?.cancel()
      return { status: 'cancelled' }
    },
    async render(req: Picture['req']): Promise<Picture['res']> {
      if (active) return failed('Finish the current picture first.')
      if (
        typeof req?.jobId !== 'string' ||
        !/^pic-[a-z0-9-]{1,64}$/i.test(req.jobId) ||
        typeof req.prompt !== 'string' ||
        !req.prompt.trim() ||
        req.prompt.length > 300 ||
        /[<>\u0000-\u001f]/.test(req.prompt)
      ) {
        return failed('Describe one object in a short sentence without special formatting.')
      }
      const run: Run = { id: req.jobId, cancelled: false, jobs: null }
      active = run
      try {
        if ((await gameEligibility(game)).kind === 'game-running') return failed(SAVE_AND_CLOSE)
        if (run.cancelled) return stopped()
        const tool = await resolve(() => run.cancelled).catch(() => undefined)
        if (run.cancelled) return stopped()
        if (tool === undefined)
          return failed('The picture tools look damaged. Remove the 3D add-on in setup, then download the tools again.')
        if (!tool) return { status: 'needs-setup' }
        const jobs = await getJobs()
        if (run.cancelled) return stopped()
        run.jobs = jobs
        const memory = resolveStudio3dMemoryProfile(totalRamBytes())
        const result = await jobs.start(pictureRequest(tool, req.prompt.trim(), undefined, memory))
        run.jobs = null
        if (result.status !== 'done') return failed(result.message)
        let png: Uint8Array
        try {
          if (run.cancelled) return stopped()
          if (result.exitCode !== 0) return problem()
          const bytes = await read(join(result.workDir, 'picture.png'), 4 * 1024 ** 2)
          if (!bytes) return problem()
          const pixels = decodePng(bytes, { maxWidth: 512, maxHeight: 512 })
          if (pixels.width !== 512 || pixels.height !== 512) return problem()
          png = encodePng(pixels)
        } finally {
          await jobs.cleanup(result.jobId)
        }
        return run.cancelled ? stopped() : { status: 'ready', png }
      } catch {
        return problem()
      } finally {
        active = null
      }
    }
  }
}
