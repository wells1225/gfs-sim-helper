// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { addonPaths } from '../addon/state.ts'
import { SD_TURBO } from '../addon/manifest.ts'
import { treeSha256 } from '../addon/verify.ts'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { encodePng } from '../package/png.ts'
import type { JobManager, JobRequest } from '../run/jobs.ts'
import { buildPicturePrompt, createPictureRunner, pictureRequest, pictureTool } from './prompt-picture.ts'

const closed = { gameState: async () => 'not-running' as const }
const req = { jobId: 'pic-1', prompt: 'ceramic lamp --output bad.png' }
const tool = { toolDir: '/tools/sd-turbo', exe: { path: '/tools/sd-turbo/sd-cli.exe', bytes: 3, sha256: 'a'.repeat(64) } }
const png = (side: number) => encodePng({ width: side, height: side, rgba: new Uint8Array(side * side * 4) })
function fixture(bytes: Uint8Array | null) {
  const jobs: JobManager = {
    start: vi.fn(async (_request: JobRequest) => ({ status: 'done' as const, exitCode: 0, jobId: 'sandbox', workDir: '/work' })),
    cleanup: vi.fn(async () => true),
    cancel: vi.fn(() => true),
    running: () => false
  }
  const read = vi.fn(async () => bytes)
  return {
    jobs,
    read,
    runner: createPictureRunner(
      closed,
      async () => tool,
      async () => jobs,
      read
    )
  }
}

describe('local picture', () => {
  it('rechecks live DLL and model hashes even when the file sizes are unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'picture-tools-'))
    const paths = addonPaths(root)
    const folder = join(paths.toolsDir, 'sd-turbo')
    const sha256 = createHash('sha256').update('abc').digest('hex')
    const tree = ['sd-cli.exe', 'ggml.dll'].map((path) => ({ path, bytes: 3, sha256 }))
    const files = SD_TURBO.files
    SD_TURBO.files = [
      { ...files[0]!, treeSha256: treeSha256(tree) },
      { ...files[1]!, bytes: 3, sha256 }
    ]
    try {
      await mkdir(folder, { recursive: true })
      await writeFile(
        paths.installedFile,
        JSON.stringify({ format: 1, components: { 'sd-turbo': { version: SD_TURBO.version, files: [] } } })
      )
      for (const name of ['sd-cli.exe', 'ggml.dll', 'sd_turbo.safetensors']) await writeFile(join(folder, name), 'abc')
      expect((await pictureTool(paths, () => false))?.exe.sha256).toBe(sha256)
      for (const name of ['ggml.dll', 'sd_turbo.safetensors']) {
        await writeFile(join(folder, name), 'xyz')
        await expect(pictureTool(paths, () => false)).rejects.toThrow('Picture tools changed')
        await writeFile(join(folder, name), 'abc')
      }
    } finally {
      SD_TURBO.files = files
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses one AppContainer GPU job, keeps text out of arguments and cleans up before returning pixels', async () => {
    const { jobs, read, runner } = fixture(png(512))
    const result = await runner.render(req)
    expect(result.status).toBe('ready')
    const [request] = vi.mocked(jobs.start).mock.calls[0]!
    expect(request).toMatchObject({ kind: 'gpu-tool', profile: 'appcontainer', exe: tool.exe, vramBytesNeeded: 4 * 1024 ** 3 })
    const args = request.args({ inputDir: '/input', workDir: '/work' })
    expect(args).toContain(join('/input', 'subject.txt'))
    expect(args.join(' ')).not.toContain('bad.png')
    expect(args.join(' ')).toContain('--type f16 --width 512 --height 512 --steps 4 --sampling-method euler_a --cfg-scale 1')
    expect(args.join(' ')).toContain('--clip-on-cpu --vae-on-cpu')
    expect(request.inputs[0]?.data).toContain(req.prompt)
    expect(read).toHaveBeenCalledWith(join('/work', 'picture.png'), 4194304)
    expect(jobs.cleanup).toHaveBeenCalledWith('sandbox')
  })

  it('front-loads a zoomed-out full-object framing that suits any object', () => {
    const text = buildPicturePrompt('  blue ceramic vase  ')
    expect(text.startsWith('Wide full-length studio product photo, zoomed out with generous white margin on all sides, single blue ceramic vase,')).toBe(true)
    expect(text).toContain('entire object fully visible from top to bottom inside the frame')
    expect(text.endsWith('plain white background')).toBe(true)
    expect(text).not.toMatch(/\b(?:legs?|feet|person|people)\b/i)
    expect(text.split(/[\s,]+/).filter(Boolean).length).toBeLessThan(50)
  })

  it('gives each sequential render its own positive seed and keeps the seed it was given', async () => {
    const { jobs, runner } = fixture(png(512))
    await runner.render(req)
    await runner.render({ ...req, jobId: 'pic-2' })
    const seeds = vi.mocked(jobs.start).mock.calls.map(([request]) => {
      const args = request.args({ inputDir: '/input', workDir: '/work' })
      return Number(args[args.indexOf('--seed') + 1])
    })
    expect(seeds).toHaveLength(2)
    for (const seed of seeds) expect(Number.isInteger(seed) && seed > 0).toBe(true)
    expect(seeds[0]).not.toBe(seeds[1])
    const fixed = pictureRequest(tool, 'lamp', 7).args({ inputDir: '/input', workDir: '/work' })
    expect(fixed.slice(fixed.indexOf('--seed'), fixed.indexOf('--seed') + 2)).toEqual(['--seed', '7'])
  })

  it.each([null, new Uint8Array([0]), png(1)])('rejects missing, invalid or wrong-sized output and cleans up', async (bytes) => {
    const { jobs, runner } = fixture(bytes)
    expect((await runner.render(req)).status).toBe('failed')
    expect(jobs.cleanup).toHaveBeenCalledWith('sandbox')
  })

  it('stops only the matching active job and never returns its image', async () => {
    const { jobs, runner, read } = fixture(png(512))
    vi.mocked(jobs.start).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          jobs.cancel = vi.fn(() => {
            resolve({ status: 'stopped', why: 'cancelled', jobId: 'sandbox', message: 'Stopped' })
            return true
          })
        })
    )
    const pending = runner.render(req)
    await vi.waitFor(() => expect(jobs.start).toHaveBeenCalled())
    expect(runner.cancel('pic-2').status).toBe('nothing-running')
    expect(jobs.cancel).not.toHaveBeenCalled()
    expect(runner.cancel(req.jobId).status).toBe('cancelled')
    expect(await pending).toEqual({ status: 'failed', message: 'Stopped' })
    expect(jobs.cancel).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
  })

  it('does not cancel a different sandbox job while checking files', async () => {
    const { jobs } = fixture(null)
    const runner = createPictureRunner(
      closed,
      async () => tool,
      async () => jobs
    )
    const pending = runner.render(req)
    expect(runner.cancel('pic-2').status).toBe('nothing-running')
    expect(runner.cancel(req.jobId).status).toBe('cancelled')
    expect((await pending).status).toBe('failed')
    expect(jobs.start).not.toHaveBeenCalled()
    expect(jobs.cancel).not.toHaveBeenCalled()
  })

  it('asks her to save and close before checking the model if the game probe fails', async () => {
    const resolve = vi.fn()
    const runner = createPictureRunner(
      {
        gameState: async () => {
          throw new Error('unavailable')
        }
      },
      resolve,
      vi.fn()
    )
    expect(await runner.render(req)).toMatchObject({ status: 'failed', message: expect.stringContaining('Save and close') })
    expect(resolve).not.toHaveBeenCalled()
  })

  it('never starts or falls back when setup is missing or validation fails', async () => {
    const get = vi.fn()
    expect(await createPictureRunner(closed, async () => null, get).render(req)).toEqual({ status: 'needs-setup' })
    expect(
      (
        await createPictureRunner(
          closed,
          async () => {
            throw new Error('bad pin')
          },
          get
        ).render(req)
      ).status
    ).toBe('failed')
    expect(get).not.toHaveBeenCalled()
  })
})
