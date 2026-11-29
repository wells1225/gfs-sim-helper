// @vitest-environment node
// v0.5.0 fix hardening: repair-resource-cfg, UTF-16LE Options.ini, move-script-up that checks the kind and can skip
// a clash, and the origin an auto-fix run passes in.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as fsp from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import type { FixOutcome, JournalOrigin, Scan } from '../../shared/model.ts'
import { sampleJournalEntry, sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import { parseResourceCfgDetails, readResourceCfg } from '../inventory/resource-cfg.ts'
import type { ActionPlan, FixDeps, Gate, GateResult, Safety, WriteRequest } from '../ports.ts'
import { groupsFor, pkg, script } from '../rules/testing.ts'
import { createBackup, runAction, undo } from '../safety/index.ts'
import { makeWorkspace, pathExists, type WorkspaceTools } from '../safety/testing/harness.ts'
import { applyFix, clearCaches, planFix, STANDARD_RESOURCE_CFG } from './index.ts'

// Pass-through spies, so a test can count how often Resource.cfg is opened and read.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const spied = { ...real, open: vi.fn(real.open), readFile: vi.fn(real.readFile) }
  return { ...spied, default: spied }
})

const SPECS = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures/specs')
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  roots.push(dir)
  return dir
}

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const AUTO: JournalOrigin = { by: 'auto-fix', runId: 'run-1', issue: 'mods-not-showing' }

/** A safety layer that records plans and answers done, or what `answer` says. */
function recordingSafety(answer?: (plan: ActionPlan) => FixOutcome): Safety & { plans: ActionPlan[] } {
  const plans: ActionPlan[] = []
  return {
    plans,
    async runAction(plan: ActionPlan): Promise<FixOutcome> {
      plans.push(plan)
      return answer?.(plan) ?? { status: 'done', entry: sampleJournalEntry({ id: plan.entryId, action: plan.action, origin: plan.origin }) }
    },
    async listJournal() {
      return []
    }
  } as unknown as Safety & { plans: ActionPlan[] }
}

/** A gate that records requests and, unless told to refuse, does the two staging ops on disk. */
function recordingGate(refuse = false): Gate & { requests: WriteRequest[] } {
  const requests: WriteRequest[] = []
  return {
    requests,
    async run(request): Promise<GateResult> {
      requests.push(request)
      if (refuse) return { status: 'refused', refusal: { reason: 'check-failed', path: 'x' } as never }
      for (const op of request.ops) {
        if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
        if (op.op === 'write') await writeFile(op.path, op.data, { flag: 'wx' })
        if (op.op === 'remove') await rm(op.path, { recursive: true, force: true })
      }
      return { status: 'done' }
    }
  }
}

function depsAt(root: string, safety: Safety, gate?: Gate): FixDeps {
  let n = 0
  return {
    safety,
    paths: appPaths({ localAppData: join(root, 'LocalAppData'), appData: join(root, 'Roaming'), desktopDir: join(root, 'Desktop') }),
    newId: () => `20261128-12000${++n}-abcd`,
    ...(gate ? { gate } : {})
  }
}

/** A Sims folder under root with a Mods folder, and the scan of it. */
async function simsAt(root: string, change: Partial<Scan['inventory']> = {}): Promise<{ sims: string; mods: string; scan: Scan }> {
  const sims = join(root, 'The Sims 4')
  const mods = join(sims, 'Mods')
  await mkdir(mods, { recursive: true })
  const base = sampleScan()
  const scan: Scan = {
    ...base,
    folder: { path: sims, inOneDrive: false, newestFileAt: new Date('2026-11-24T12:00:00.000Z') },
    inventory: { ...base.inventory, modsDir: mods, ...change }
  }
  return { sims, mods, scan }
}

describe('STANDARD_RESOURCE_CFG', () => {
  it('is what the game writes: packages load up to 5 folders deep', async () => {
    const root = await tempDir('sims-v05-cfg-')
    await writeFile(join(root, 'Resource.cfg'), STANDARD_RESOURCE_CFG)
    expect(await readResourceCfg(root)).toEqual({ status: 'ok', maxPackageDepth: 5 })
    expect(STANDARD_RESOURCE_CFG.split('\r\n')[0]).toBe('Priority 500')
  })
})

describe('parseResourceCfgDetails', () => {
  it.each([
    ['PackedFile *.package', 0, false],
    ['PackedFile ./*/*.package', 1, false],
    ['PackedFile *\\*\\*.package', 2, false],
    ['PackedFile Overrides/*.package', 0, true],
    ['PackedFile Overrides/*/*.package', 0, true],
    ['PackedFile Custom/Sub/*.package', 0, true],
    ['PackedFile */*.txt', 0, false],
    ['PackedFile Overrides/*.txt', 0, false],
    ['PackedFile */*.dbc', 0, false],
    ['PackedFile */*.package', 1, false],
    ['PackedFile */*', 1, false],
    ['PackedFile */*.*', 1, false],
    ['PackedFile Overrides/High/Priority.package', 0, true],
    ['PackedFile Overrides/override_*.package', 0, true],
    ['PackedFile */*.package\nPackedFile Overrides/High/Priority.package', 1, true],
    ['PackedFile */override_*.package', 0, true],
    ['PackedFile */Priority.package', 0, true],
    ['PackedFile */*.pack', 0, false],
    ['PackedFile Overrides/notes.txt', 0, false],
    ['PackedFile */package.txt', 0, false],
    ['PackedFile */.package', 0, false],
    ['PackedFile */????.???', 0, false],
    ['PackedFile */*.pack*', 1, false],
    ['PackedFile Overrides/????.???????', 0, true]
  ])('%s: depth %i, named folders %s', (line, maxPackageDepth, hasNamedSubfolders) => {
    expect(parseResourceCfgDetails(`Priority 500\n${line}\n`)).toEqual({ maxPackageDepth, hasNamedSubfolders })
  })

  it('stays fast and safe on a crafted line with many repeated wildcards', () => {
    const started = performance.now()
    expect(parseResourceCfgDetails(`PackedFile */${'*a'.repeat(200)}b.package\n`)).toEqual({
      maxPackageDepth: 0,
      hasNamedSubfolders: true
    })
    expect(parseResourceCfgDetails(`PackedFile */${'*a'.repeat(200)}x.txt\n`)).toEqual({
      maxPackageDepth: 0,
      hasNamedSubfolders: false
    })
    expect(parseResourceCfgDetails(`PackedFile */${'*.'.repeat(20)}x\n`)).toEqual({
      maxPackageDepth: 0,
      hasNamedSubfolders: false
    })
    expect(parseResourceCfgDetails(`PackedFile */${'*'.repeat(300)}.package\n`)).toEqual({
      maxPackageDepth: 1,
      hasNamedSubfolders: false
    })
    expect(performance.now() - started).toBeLessThan(200)
  })
})

describe('move-package-up with a Resource.cfg changed since the scan', () => {
  async function deepPackage(prefix: string) {
    const root = await tempDir(prefix)
    const at = await simsAt(root, { resourceCfg: { status: 'ok', maxPackageDepth: 1 }, files: [pkg('Overrides/High/part.package')] })
    await writeFile(join(at.mods, 'Resource.cfg'), 'Priority 500\nPackedFile */*.package\n')
    await mkdir(join(at.mods, 'Overrides', 'High'), { recursive: true })
    await writeFile(join(at.mods, 'Overrides', 'High', 'part.package'), 'pkg')
    return { root, ...at }
  }

  it('moves the file when Resource.cfg is as the scan saw it', async () => {
    const { root, scan } = await deepPackage('sims-v05-cfgsame-')
    const safety = recordingSafety()
    const res = await applyFix(depsAt(root, safety, recordingGate()), scan, { fix: 'move-package-up', files: ['Overrides/High/part.package'] })
    expect(res.status).toBe('done')
    expect(safety.plans).toHaveLength(1)
  })

  it('refuses when a named-folder line was added at the same depth, and moves nothing', async () => {
    const { root, mods, scan } = await deepPackage('sims-v05-cfgnamed-')
    await writeFile(join(mods, 'Resource.cfg'), 'Priority 500\nPackedFile */*.package\nPackedFile Overrides/High/*.package\n')
    const safety = recordingSafety()

    const res = await applyFix(depsAt(root, safety, recordingGate()), scan, { fix: 'move-package-up', files: ['Overrides/High/part.package'] })

    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(safety.plans).toEqual([])
    expect(await readFile(join(mods, 'Overrides', 'High', 'part.package'), 'utf8')).toBe('pkg')
  })

  it('planFix refuses when the scan already saw a named-folder line', () => {
    const base = sampleScan()
    const scan: Scan = {
      ...base,
      inventory: { ...base.inventory, files: [pkg('Overrides/High/part.package')], resourceCfg: { status: 'ok', maxPackageDepth: 1, hasNamedSubfolders: true } }
    }
    const res = planFix(scan, { fix: 'move-package-up', files: ['Overrides/High/part.package'] }, { holdingDir: join('/data', 'holding'), entryId: 'e-1' })
    expect(res).toMatchObject({ status: 'refused' })
  })
})

describe('repair-resource-cfg (planFix)', () => {
  const at = { holdingDir: join('/data', 'holding'), entryId: 'e-1' }

  it('refuses without a look at the disk', () => {
    expect(planFix(sampleScan(), { fix: 'repair-resource-cfg' }, at)).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(planFix(sampleScan(), { fix: 'repair-resource-cfg' }, { ...at, resourceCfgExists: true })).toMatchObject({ status: 'refused' })
  })

  it('edits an existing file in place, against the hash it was read with', () => {
    const scan = sampleScan()
    const planned = planFix(scan, { fix: 'repair-resource-cfg' }, { ...at, resourceCfgExists: true, resourceCfgBeforeSha256: 'a'.repeat(64) })
    expect(planned).toMatchObject({
      status: 'planned',
      plan: { entryId: 'e-1', action: 'repair-resource-cfg', origin: { by: 'fix' }, groupId: null, hasScript: false }
    })
    if (planned.status !== 'planned') return
    expect(planned.plan.steps).toEqual([
      { kind: 'edit', path: join(scan.inventory.modsDir, 'Resource.cfg'), newText: STANDARD_RESOURCE_CFG, beforeSha256: 'a'.repeat(64) }
    ])
  })

  it('moves a staged copy in from this entry’s holding folder when the file is missing, checked by size and hash', () => {
    const scan = sampleScan()
    const planned = planFix(scan, { fix: 'repair-resource-cfg' }, { ...at, resourceCfgExists: false, origin: AUTO })
    if (planned.status !== 'planned') throw new Error('not planned')
    expect(planned.plan.origin).toEqual(AUTO)
    expect(planned.plan.steps).toEqual([
      {
        kind: 'move',
        from: join('/data', 'holding', 'e-1', 'Mods', 'Resource.cfg'),
        to: join(scan.inventory.modsDir, 'Resource.cfg'),
        expect: { bytes: Buffer.byteLength(STANDARD_RESOURCE_CFG), sha256: sha(STANDARD_RESOURCE_CFG) }
      }
    ])
  })
})

describe('repair-resource-cfg (applyFix)', () => {
  it('a Resource.cfg that loads no folder: one edit with the hash of its exact bytes, and no gate call', async () => {
    const root = await tempDir('sims-v05-zero-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'ok', maxPackageDepth: 0 } })
    const broken = 'Priority 500\r\nPackedFile *.package\r\n'
    await writeFile(join(mods, 'Resource.cfg'), broken)
    const safety = recordingSafety()
    const gate = recordingGate()

    const res = await applyFix(depsAt(root, safety, gate), scan, { fix: 'repair-resource-cfg' })

    expect(res.status).toBe('done')
    expect(safety.plans[0]!.steps).toEqual([{ kind: 'edit', path: join(mods, 'Resource.cfg'), newText: STANDARD_RESOURCE_CFG, beforeSha256: sha(broken) }])
    expect(gate.requests).toEqual([])
  })

  it('leaves a healthy Resource.cfg alone, even a custom one', async () => {
    const root = await tempDir('sims-v05-ok-')
    const { mods, scan } = await simsAt(root)
    await writeFile(join(mods, 'Resource.cfg'), 'Priority 500\r\nPackedFile *.package\r\nPackedFile */*.package\r\n')
    const safety = recordingSafety()
    const res = await applyFix(depsAt(root, safety, recordingGate()), scan, { fix: 'repair-resource-cfg' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })
    expect(safety.plans).toEqual([])
  })

  it('leaves a custom Resource.cfg that loads a named folder alone, and reads it as such', async () => {
    const root = await tempDir('sims-v05-named-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'ok', maxPackageDepth: 0 } })
    const custom = 'Priority 501\nPackedFile Overrides/*.package\n'
    await writeFile(join(mods, 'Resource.cfg'), custom)
    expect(await readResourceCfg(mods)).toEqual({ status: 'ok', maxPackageDepth: 0, hasNamedSubfolders: true })
    const safety = recordingSafety()
    const res = await applyFix(depsAt(root, safety, recordingGate()), scan, { fix: 'repair-resource-cfg' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })
    expect(safety.plans).toEqual([])
    expect(await readFile(join(mods, 'Resource.cfg'), 'utf8')).toBe(custom)
  })

  it('refuses a Resource.cfg over 1 MB with nothing planned and nothing staged', async () => {
    const root = await tempDir('sims-v05-big-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'ok', maxPackageDepth: 0 } })
    await writeFile(join(mods, 'Resource.cfg'), '#'.repeat(1024 * 1024) + '\r\nPriority 500\r\n')
    const safety = recordingSafety()
    const gate = recordingGate()
    const res = await applyFix(depsAt(root, safety, gate), scan, { fix: 'repair-resource-cfg' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(safety.plans).toEqual([])
    expect(gate.requests).toEqual([])
  })

  it('opens Resource.cfg once: the same bytes decide that it is broken and give the hash the edit checks', async () => {
    const root = await tempDir('sims-v05-once-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'ok', maxPackageDepth: 0 } })
    const broken = 'Priority 500\r\nPackedFile *.package\r\n'
    await writeFile(join(mods, 'Resource.cfg'), broken)
    const isCfg = (call: unknown[]) => String(call[0]).toLowerCase().endsWith('resource.cfg')
    vi.mocked(fsp.open).mockClear()
    vi.mocked(fsp.readFile).mockClear()
    const safety = recordingSafety()

    const res = await applyFix(depsAt(root, safety, recordingGate()), scan, { fix: 'repair-resource-cfg' })

    expect(res.status).toBe('done')
    expect(safety.plans[0]!.steps).toEqual([{ kind: 'edit', path: join(mods, 'Resource.cfg'), newText: STANDARD_RESOURCE_CFG, beforeSha256: sha(broken) }])
    expect(vi.mocked(fsp.readFile).mock.calls.filter(isCfg)).toEqual([])
    expect(vi.mocked(fsp.open).mock.calls.filter(isCfg)).toHaveLength(1)
  })

  it('a missing Resource.cfg: stages a fresh copy through the gate under the same entry id, then plans the move in', async () => {
    const root = await tempDir('sims-v05-missing-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'missing' } })
    const safety = recordingSafety()
    const gate = recordingGate()
    const deps = depsAt(root, safety, gate)

    const res = await applyFix(deps, scan, { fix: 'repair-resource-cfg' }, undefined, { origin: AUTO })

    expect(res.status).toBe('done')
    const plan = safety.plans[0]!
    const staged = join(deps.paths.holdingDir, plan.entryId, 'Mods', 'Resource.cfg')
    expect(gate.requests).toEqual([
      {
        reason: 'fix',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: dirname(staged) },
          { op: 'write', path: staged, data: STANDARD_RESOURCE_CFG, mode: 'create' }
        ]
      }
    ])
    expect(await readFile(staged, 'utf8')).toBe(STANDARD_RESOURCE_CFG)
    expect(plan).toMatchObject({ action: 'repair-resource-cfg', origin: AUTO })
    expect(plan.steps).toMatchObject([{ kind: 'move', from: staged, to: join(mods, 'Resource.cfg') }])
  })

  it('a missing Resource.cfg without a gate refuses calmly, with nothing planned', async () => {
    const root = await tempDir('sims-v05-nogate-')
    const { scan } = await simsAt(root, { resourceCfg: { status: 'missing' } })
    const safety = recordingSafety()
    expect(await applyFix(depsAt(root, safety), scan, { fix: 'repair-resource-cfg' })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(safety.plans).toEqual([])
  })

  it('a gate refusal of the staging is passed on, with nothing planned', async () => {
    const root = await tempDir('sims-v05-gaterefuse-')
    const { scan } = await simsAt(root, { resourceCfg: { status: 'missing' } })
    const safety = recordingSafety()
    const res = await applyFix(depsAt(root, safety, recordingGate(true)), scan, { fix: 'repair-resource-cfg' })
    expect(res).toMatchObject({ status: 'refused', refusal: { why: 'gate' } })
    expect(safety.plans).toEqual([])
  })

  it('takes the staged copy back out of holding when the move is refused', async () => {
    const root = await tempDir('sims-v05-refused-')
    const { scan } = await simsAt(root, { resourceCfg: { status: 'missing' } })
    const safety = recordingSafety(() => ({ status: 'refused', refusal: { why: 'gate', refusal: { reason: 'game-running' } as never } }))
    const gate = recordingGate()
    const deps = depsAt(root, safety, gate)

    const res = await applyFix(deps, scan, { fix: 'repair-resource-cfg' })

    expect(res.status).toBe('refused')
    const entryDir = join(deps.paths.holdingDir, safety.plans[0]!.entryId)
    expect(gate.requests.at(-1)).toEqual({ reason: 'fix', folderPath: null, ops: [{ op: 'remove', path: entryDir }] })
    expect(await pathExists(entryDir)).toBe(false)
  })

  it('refuses when there is no Mods folder to put it in', async () => {
    const root = await tempDir('sims-v05-nomods-')
    const { mods, scan } = await simsAt(root, { resourceCfg: { status: 'missing' } })
    await rm(mods, { recursive: true })
    const gate = recordingGate()
    const res = await applyFix(depsAt(root, recordingSafety(), gate), scan, { fix: 'repair-resource-cfg' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(gate.requests).toEqual([])
  })
})

describe('repair-resource-cfg on a real Sims folder, through the real gate and safety layer', () => {
  const TOOLS: WorkspaceTools = {
    fs: { mkdir, copyFile, rename, writeFile, rm, utimes },
    makeTempRoot: () => tempDir('sims-v05-real-'),
    generate: async (spec, out) => {
      await generateFixture(await loadSpec(join(SPECS, `${spec}.json`)), out)
    }
  }

  async function realDeps() {
    const ws = await makeWorkspace(TOOLS, 'clean')
    const safety = {
      runAction: (plan: ActionPlan) => runAction(ws.deps, plan),
      undo: (id: string) => undo(ws.deps, id),
      async listJournal() {
        return []
      }
    } as unknown as Safety
    let n = 0
    const deps: FixDeps = { safety, paths: ws.paths, gate: ws.gate, newId: () => `20261128-120000-${String(++n).padStart(4, '0')}` }
    const base = sampleScan()
    const scan: Scan = {
      ...base,
      folder: { path: ws.simsFolder, inOneDrive: false, newestFileAt: new Date('2026-11-24T12:00:00.000Z') },
      inventory: { ...base.inventory, modsDir: ws.mods }
    }
    return { ws, deps, scan, cfg: join(ws.mods, 'Resource.cfg') }
  }

  it('puts a missing Resource.cfg back, and Undo takes it out again', async () => {
    const { ws, deps, scan, cfg } = await realDeps()
    await rm(cfg)
    expect((await createBackup(ws.deps, ws.simsFolder)).status).toBe('verified')

    const res = await applyFix(deps, scan, { fix: 'repair-resource-cfg' })

    expect(res).toMatchObject({ status: 'done', entry: { action: 'repair-resource-cfg', status: 'done', undo: 'can-undo' } })
    expect(await readFile(cfg, 'utf8')).toBe(STANDARD_RESOURCE_CFG)
    if (res.status !== 'done') return
    expect((await undo(ws.deps, res.entry.id)).status).toBe('done')
    expect(await pathExists(cfg)).toBe(false)
  })

  it('repairs a Resource.cfg that loads no folder, and Undo puts her exact bytes back', async () => {
    const { ws, deps, scan, cfg } = await realDeps()
    const broken = Buffer.from('Priority 500\nPackedFile *.package\n# hers\n', 'utf8')
    await writeFile(cfg, broken)
    expect((await createBackup(ws.deps, ws.simsFolder)).status).toBe('verified')

    const res = await applyFix(deps, scan, { fix: 'repair-resource-cfg' })

    expect(res.status).toBe('done')
    expect(await readResourceCfg(ws.mods)).toEqual({ status: 'ok', maxPackageDepth: 5 })
    if (res.status !== 'done') return
    expect((await undo(ws.deps, res.entry.id)).status).toBe('done')
    expect((await readFile(cfg)).equals(broken)).toBe(true)
  })
})

describe('turn-mods-on with a UTF-16LE Options.ini', () => {
  const BOM = Buffer.from([0xff, 0xfe])
  const utf16 = (text: string) => Buffer.concat([BOM, Buffer.from(text, 'utf16le')])

  it('edits the text and hands over the new bytes in UTF-16LE with the byte order mark, against the raw hash', async () => {
    const root = await tempDir('sims-v05-utf16-')
    const { sims, scan } = await simsAt(root)
    const before = utf16('[options]\r\nmodsdisabled=1\r\nscriptmodsenabled=0\r\nlastuser=Lilá\r\n')
    await writeFile(join(sims, 'Options.ini'), before)
    const safety = recordingSafety()

    const res = await applyFix(depsAt(root, safety), scan, { fix: 'turn-mods-on' }, undefined, { origin: AUTO })

    expect(res.status).toBe('done')
    const newText = '[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\nlastuser=Lilá\r\n'
    const step = safety.plans[0]!.steps[0]!
    expect(step).toMatchObject({ kind: 'edit', path: join(sims, 'Options.ini'), newText, beforeSha256: sha(before) })
    expect(step.kind === 'edit' && Buffer.from(step.newBytes!).equals(utf16(newText))).toBe(true)
    expect(safety.plans[0]!.origin).toEqual(AUTO)
  })

  it('refuses a UTF-16 file whose bytes would not survive the round trip', async () => {
    const root = await tempDir('sims-v05-utf16-odd-')
    const { sims, scan } = await simsAt(root)
    await writeFile(join(sims, 'Options.ini'), Buffer.concat([utf16('[options]\r\nmodsdisabled=1\r\n'), Buffer.from([0x41])]))
    const safety = recordingSafety()
    expect(await applyFix(depsAt(root, safety), scan, { fix: 'turn-mods-on' })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(safety.plans).toEqual([])
  })

  it('planFix refuses UTF-16 text without the raw hash', () => {
    const res = planFix(sampleScan(), { fix: 'turn-mods-on' }, { holdingDir: '/h', entryId: 'e', optionsText: 'modsdisabled=1\r\n', optionsEncoding: 'utf16le-bom' })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
  })

  it('a UTF-8 file still gets the old step, with no new bytes', () => {
    const res = planFix(sampleScan(), { fix: 'turn-mods-on' }, { holdingDir: '/h', entryId: 'e', optionsText: 'modsdisabled=1\r\n' })
    if (res.status !== 'planned') throw new Error('not planned')
    expect(res.plan.steps[0]).not.toHaveProperty('newBytes')
  })
})

describe('move-script-up, hardened', () => {
  const files = [
    script('Scripts/A/a.ts4script', ['a/main.pyc']),
    script('Scripts/B/b.ts4script', ['b/main.pyc']),
    script('Scripts/b.ts4script', ['b_old/main.pyc']),
    pkg('Scripts/C/c.package')
  ]
  const scan = (): Scan => {
    const base = sampleScan()
    return { ...base, inventory: { ...base.inventory, files, groups: groupsFor(files) } }
  }
  const at = { holdingDir: '/h', entryId: 'e' }
  const request = { fix: 'move-script-up' as const, files: ['Scripts/A/a.ts4script', 'Scripts/B/b.ts4script'] }

  it('refuses a file that is not a script', () => {
    expect(planFix(scan(), { fix: 'move-script-up', files: ['Scripts/C/c.package'] }, at)).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' }
    })
  })

  it('without skipClashes one taken place still stops them all', () => {
    expect(planFix(scan(), request, at)).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
  })

  it('with skipClashes moves the rest and says which were skipped', () => {
    const planned = planFix(scan(), request, { ...at, skipClashes: true })
    if (planned.status !== 'planned') throw new Error('not planned')
    expect(planned.skipped).toEqual(['Scripts/B/b.ts4script'])
    expect(planned.plan.steps).toHaveLength(1)
    expect(planned.plan.summary).toBe('Moved 1 script mod up a folder')
  })

  it('with skipClashes and every place taken, refuses and reports the skipped files', () => {
    const res = planFix(scan(), { fix: 'move-script-up', files: ['Scripts/B/b.ts4script'] }, { ...at, skipClashes: true })
    expect(res).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' },
      skipped: ['Scripts/B/b.ts4script']
    })
  })

  it('applyFix passes skipClashes and the origin through, and reports the skipped files once the plan stands', async () => {
    const root = await tempDir('sims-v05-scripts-')
    const { scan: diskScan } = await simsAt(root, { files, groups: groupsFor(files) })
    const safety = recordingSafety()
    const skipped: string[][] = []

    const res = await applyFix(depsAt(root, safety), diskScan, request, undefined, {
      origin: AUTO,
      skipClashes: true,
      onSkippedClashes: (c) => skipped.push(c)
    })

    expect(res.status).toBe('done')
    expect(skipped).toEqual([['Scripts/B/b.ts4script']])
    expect(safety.plans[0]!.origin).toEqual(AUTO)
    expect(safety.plans[0]!.steps).toHaveLength(1)
  })

  it('skipClashes never applies to move-package-up', () => {
    const pkgs = [pkg('CAS/a/b/c/d/e/x.package'), pkg('CAS/a/b/c/x.package')]
    const base = sampleScan()
    const s = { ...base, inventory: { ...base.inventory, files: pkgs, groups: groupsFor(pkgs), resourceCfg: { status: 'ok', maxPackageDepth: 4 } as const } }
    const res = planFix(s, { fix: 'move-package-up', files: ['CAS/a/b/c/d/e/x.package'] }, { ...at, skipClashes: true })
    expect(res).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
  })
})

describe('clearCaches origin', () => {
  it('uses the origin it is given, and the plain fix origin otherwise', async () => {
    const root = await tempDir('sims-v05-caches-')
    const sims = join(root, 'The Sims 4')
    await mkdir(sims, { recursive: true })
    await writeFile(join(sims, 'localthumbcache.package'), 'x')
    const safety = recordingSafety()
    await clearCaches(depsAt(root, safety), sims, AUTO)
    await clearCaches(depsAt(root, safety), sims)
    expect(safety.plans.map((p) => p.origin)).toEqual([AUTO, { by: 'fix' }])
  })
})
