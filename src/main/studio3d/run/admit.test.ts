import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GameRunState } from '../../../shared/model.ts'
import { admitStart } from './admit.ts'
import type { AdmitDeps, AdmitRequest, FileFacts, JobKind } from './admit-types.ts'
import type { VramReport } from './protocol.ts'

const toolsDir = join('C:', 'data', 'addons', 'studio3d', 'tools')
const toolDir = join(toolsDir, 'blender')
const exePath = join(toolDir, 'blender.exe')
const harnessPath = join('C:', 'data', 'addons', 'studio3d', 'outbox', 'job-1', 'harness.py')
const EXE_SHA = 'a'.repeat(64)
const HARNESS_SHA = 'b'.repeat(64)
const GB = 1024 ** 3

function request(kind: JobKind, change: Partial<AdmitRequest> = {}): AdmitRequest {
  return {
    kind,
    toolsDir,
    toolDir,
    exe: { path: exePath, bytes: 1000, sha256: EXE_SHA },
    harness: [{ path: harnessPath, bytes: 20, sha256: HARNESS_SHA }],
    args: ['--background', '--factory-startup', '--python', harnessPath],
    vramBytesNeeded: kind === 'blender' ? null : 4 * GB,
    ...change
  }
}

interface DepsOptions {
  game?: GameRunState | 'throws'
  vram?: VramReport | 'throws'
  files?: Record<string, FileFacts | null | 'throws'>
}

function deps(options: DepsOptions = {}): AdmitDeps & { asked: { game: number; vram: number } } {
  const files: Record<string, FileFacts | null | 'throws'> = {
    [exePath]: { isFile: true, links: 1, bytes: 1000, sha256: EXE_SHA },
    [harnessPath]: { isFile: true, links: 1, bytes: 20, sha256: HARNESS_SHA },
    ...options.files
  }
  const asked = { game: 0, vram: 0 }
  return {
    asked,
    async gameState() {
      asked.game += 1
      if (options.game === 'throws') throw new Error('no answer')
      return options.game ?? 'not-running'
    },
    async fileFacts(path) {
      const facts = files[path]
      if (facts === 'throws') throw new Error('unreadable')
      return facts ?? null
    },
    async probeVram() {
      asked.vram += 1
      if (options.vram === 'throws') throw new Error('probe broke')
      return options.vram ?? { status: 'ok', adapters: [{ name: 'GPU', vendorId: 4318, dedicatedBytes: 12 * GB, freeBytes: 8 * GB }] }
    }
  }
}

const ALLOW = { verdict: 'allow' }
const deny = (why: string) => ({ verdict: 'deny', why })

describe('admitStart: the pinned files', () => {
  it('allows a Blender job whose exe and harness match their pins', async () => {
    expect(await admitStart(request('blender'), deps())).toEqual(ALLOW)
  })

  it.each<[string, FileFacts | null | 'throws']>([
    ['missing', null],
    ['unreadable', 'throws'],
    ['a folder or link', { isFile: false, links: 1, bytes: 1000, sha256: EXE_SHA }],
    ['hard-linked', { isFile: true, links: 2, bytes: 1000, sha256: EXE_SHA }],
    ['a different size', { isFile: true, links: 1, bytes: 999, sha256: EXE_SHA }],
    ['different bytes', { isFile: true, links: 1, bytes: 1000, sha256: 'c'.repeat(64) }]
  ])('denies exe-changed when the exe is %s', async (_what, facts) => {
    expect(await admitStart(request('blender'), deps({ files: { [exePath]: facts } }))).toEqual(deny('exe-changed'))
  })

  it.each<[string, FileFacts | null | 'throws']>([
    ['missing', null],
    ['unreadable', 'throws'],
    ['a link', { isFile: false, links: 1, bytes: 20, sha256: HARNESS_SHA }],
    ['hard-linked', { isFile: true, links: 3, bytes: 20, sha256: HARNESS_SHA }],
    ['different bytes', { isFile: true, links: 1, bytes: 20, sha256: 'd'.repeat(64) }]
  ])('denies harness-changed when a harness file is %s', async (_what, facts) => {
    expect(await admitStart(request('blender'), deps({ files: { [harnessPath]: facts } }))).toEqual(deny('harness-changed'))
  })

  it('denies a pin that is not a SHA-256', async () => {
    const odd = request('blender', { exe: { path: exePath, bytes: 1000, sha256: 'A'.repeat(64) } })
    expect(await admitStart(odd, deps({ files: { [exePath]: { isFile: true, links: 1, bytes: 1000, sha256: 'A'.repeat(64) } } }))).toEqual(
      deny('exe-changed')
    )
  })
})

describe('admitStart: where the tool is', () => {
  it.each<[string, Partial<AdmitRequest>]>([
    ['the tool folder is the tools folder itself', { toolDir: toolsDir, exe: { path: join(toolsDir, 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the tool folder is outside the tools folder', { toolDir: join('C:', 'Windows'), exe: { path: join('C:', 'Windows', 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the tool folder climbs out with ..', { toolDir: join(toolsDir, '..', 'outbox'), exe: { path: join(toolsDir, '..', 'outbox', 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the tool folder only shares a name prefix', { toolDir: `${toolsDir}x`, exe: { path: join(`${toolsDir}x`, 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the exe is outside its tool folder', { exe: { path: join(toolsDir, 'other', 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the exe climbs out with ..', { exe: { path: join(toolDir, '..', 'other', 'blender.exe'), bytes: 1000, sha256: EXE_SHA } }],
    ['the exe is not an .exe', { exe: { path: join(toolDir, 'blender.bat'), bytes: 1000, sha256: EXE_SHA } }]
  ])('denies not-in-tools when %s', async (_what, change) => {
    const files: Record<string, FileFacts> = {}
    if (change.exe) files[change.exe.path] = { isFile: true, links: 1, bytes: 1000, sha256: EXE_SHA }
    expect(await admitStart(request('blender', change), deps({ files }))).toEqual(deny('not-in-tools'))
  })
})

describe('admitStart: the arguments', () => {
  it.each([['a NUL', ['--python', 'x\0y']], ['a very long one', ['x'.repeat(40_000)]]])('denies bad-args for %s', async (_what, args) => {
    expect(await admitStart(request('blender', { args }), deps())).toEqual(deny('bad-args'))
  })
})

describe('admitStart: the game and the GPU (GPU tools and smoke tests)', () => {
  it('does not ask about the game or the GPU for a Blender job', async () => {
    const d = deps({ game: 'running', vram: { status: 'unknown', reason: 'no hardware GPU' } })
    expect(await admitStart(request('blender'), d)).toEqual(ALLOW)
  })

  it.each<JobKind>(['gpu-tool', 'smoke-test'])('allows a %s when the game is closed and enough memory is free', async (kind) => {
    expect(await admitStart(request(kind), deps())).toEqual(ALLOW)
  })

  it.each<[JobKind, GameRunState | 'throws', string]>([
    ['gpu-tool', 'running', 'game-running'],
    ['smoke-test', 'running', 'game-running'],
    ['gpu-tool', 'unknown', 'game-unknown'],
    ['gpu-tool', 'throws', 'game-unknown'],
    ['smoke-test', 'throws', 'game-unknown']
  ])('denies a %s when the game check says %s', async (kind, game, why) => {
    expect(await admitStart(request(kind), deps({ game }))).toEqual(deny(why))
  })

  it.each<[VramReport | 'throws', string]>([
    [{ status: 'unknown', reason: 'no hardware GPU' }, 'vram-unknown'],
    ['throws', 'vram-unknown'],
    [{ status: 'ok', adapters: [{ name: 'GPU', vendorId: 4318, dedicatedBytes: 12 * GB, freeBytes: 4 * GB - 1 }] }, 'vram-low'],
    [
      {
        status: 'ok',
        adapters: [
          { name: 'a', vendorId: 1, dedicatedBytes: 4 * GB, freeBytes: 2 * GB },
          { name: 'b', vendorId: 2, dedicatedBytes: 4 * GB, freeBytes: 2 * GB }
        ]
      },
      'vram-low' // free memory on two GPUs does not add up: a job runs on one
    ]
  ])('denies a GPU tool on the reading %j', async (vram, why) => {
    expect(await admitStart(request('gpu-tool'), deps({ vram }))).toEqual(deny(why))
  })

  it('allows exactly the needed amount', async () => {
    const vram: VramReport = { status: 'ok', adapters: [{ name: 'GPU', vendorId: 4318, dedicatedBytes: 12 * GB, freeBytes: 4 * GB }] }
    expect(await admitStart(request('gpu-tool'), deps({ vram }))).toEqual(ALLOW)
  })

  it.each([null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])('denies a GPU tool that states no usable memory need (%s)', async (need) => {
    const verdict = await admitStart(request('gpu-tool', { vramBytesNeeded: need }), deps())
    expect(verdict.verdict).toBe('deny')
  })

  it('asks the game fresh on every call', async () => {
    const d = deps()
    await admitStart(request('gpu-tool'), d)
    await admitStart(request('gpu-tool'), d)
    expect(d.asked.game).toBe(2)
  })
})

describe('admitStart: fails closed on a broken request', () => {
  it('denies rather than throws on a request with missing parts', async () => {
    const broken = { kind: 'gpu-tool' } as unknown as AdmitRequest
    const verdict = await admitStart(broken, deps())
    expect(verdict.verdict).toBe('deny')
  })

  it('denies an unknown job kind', async () => {
    const verdict = await admitStart(request('mystery' as JobKind), deps())
    expect(verdict.verdict).toBe('deny')
  })
})
