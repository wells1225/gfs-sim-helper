// The TS-to-native contract on real Windows (studio3d-sandbox.yml): launch.ts starts the real sandbox-run.exe, and
// the job manager with the real admit.ts runs pinned portable Blender headless inside it. Skipped unless the
// workflow sets SANDBOX_RUN_LIVE_DIR (the folder holding sandbox-run.exe), BLENDER_DIR and SANDBOX_RUN_LIVE_ROOT.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Gate } from '../../ports.ts'
import { admitStart } from './admit.ts'
import { readFileFacts } from './facts.ts'
import { createJobManager } from './jobs.ts'
import type { SandboxLauncher } from './protocol.ts'
import { probeVram } from './vram.ts'

const launcherDir = process.env.SANDBOX_RUN_LIVE_DIR
const blenderDir = process.env.BLENDER_DIR
const root = process.env.SANDBOX_RUN_LIVE_ROOT
const live = process.platform === 'win32' && !!launcherDir && !!blenderDir && !!root

/** A stand-in for the write gate that does the outbox ops on the disk, inside the test root only. */
function diskGate(base: string): Gate {
  const inside = (path: string) => {
    if (!path.startsWith(base)) throw new Error(`outside the test root: ${path}`)
    return path
  }
  return {
    async run(request) {
      for (const op of request.ops) {
        if (op.op === 'mkdir') mkdirSync(inside(op.path), { recursive: true })
        else if (op.op === 'write') writeFileSync(inside(op.path), op.data, { flag: 'wx' })
        else if (op.op === 'remove') rmSync(inside(op.path), { recursive: true, force: true })
        else throw new Error(`unexpected op ${op.op}`)
      }
      return { status: 'done' }
    }
  }
}

describe.skipIf(!live)('sandbox-run.exe through launch.ts (live, Windows)', () => {
  async function launcher(): Promise<SandboxLauncher> {
    ;(process as { resourcesPath?: string }).resourcesPath = launcherDir!
    return (await import('./launch.ts')).sandboxLauncher
  }

  it('probe-vram answers ok or unknown, never garbage', async () => {
    const report = await probeVram(await launcher())
    expect(['ok', 'unknown']).toContain(report.status)
  })

  it('runs Blender headless inside the sandbox as a job, then cleans up', async () => {
    const sandbox = await launcher()
    const paths = { toolsDir: dirname(blenderDir!), outboxDir: join(root!, 'outbox'), workDir: join(root!, 'SimsHelperWork') }
    const exePath = join(blenderDir!, 'blender.exe')
    const exeFacts = await readFileFacts(exePath)
    expect(exeFacts?.isFile).toBe(true)
    const harness = [
      'import bpy, os, sys',
      'out = sys.argv[sys.argv.index("--") + 1]',
      'open(os.path.join(out, "live.txt"), "w").write(bpy.app.version_string)'
    ].join('\n')
    const manager = createJobManager({
      gate: diskGate(root!),
      paths,
      newId: () => `live-${Date.now()}`,
      gameState: async () => 'not-running',
      holdGpuJob: () => () => undefined,
      launcher: sandbox,
      admit: (request) =>
        admitStart(request, { gameState: async () => 'not-running', fileFacts: readFileFacts, probeVram: () => probeVram(sandbox) })
    })
    const outcome = await manager.start({
      kind: 'blender',
      toolDir: blenderDir!,
      exe: { path: exePath, bytes: exeFacts!.bytes, sha256: exeFacts!.sha256 },
      inputs: [{ name: 'live.py', data: harness }],
      harness: [{ name: 'live.py', bytes: Buffer.byteLength(harness), sha256: createHash('sha256').update(harness).digest('hex') }],
      args: ({ inputDir, workDir }) => ['--background', '--factory-startup', '--python', join(inputDir, 'live.py'), '--', workDir],
      memoryMb: 4096,
      timeSec: 300,
      profile: 'appcontainer',
      vramBytesNeeded: null
    })
    expect(outcome).toMatchObject({ status: 'done', exitCode: 0 })
    if (outcome.status !== 'done') return
    expect(readFileSync(join(outcome.workDir, 'live.txt'), 'utf8')).toMatch(/^5\.2\.5/)
    expect(existsSync(join(paths.outboxDir, outcome.jobId))).toBe(false)
    expect(await manager.cleanup(outcome.jobId)).toBe(true)
    expect(existsSync(outcome.workDir)).toBe(false)
  }, 360_000)
})
