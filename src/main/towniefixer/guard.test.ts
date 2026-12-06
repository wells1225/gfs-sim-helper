// @vitest-environment node
// v0.10.0 townie fixer: every verdict of guard.ts (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §2.3 a).
import { describe, expect, it, vi } from 'vitest'
import { TOWNIE_CAPS } from '../../shared/ccv2.ts'
import type { StagedReport, TownieCaspFact, TownieFileFacts, TownieFlagTable } from './engine-api.ts'
import {
  TOWNIE_MAX_SELECTED,
  acceptStaged,
  isTownieRequest,
  mayClearStaged,
  mayPatch,
  refusalBeforeChange,
  type TownieGuardDeps,
  type TowniePatchFacts,
  type TownieStagedFacts
} from './guard.ts'

/** A test table: the shipped one is empty until the live checks fill it. */
const TABLE: TownieFlagTable = [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x44 }]
const MADE_AT = 1_000_000

function guardDeps(over: Partial<TownieGuardDeps> = {}): TownieGuardDeps & {
  isRecovering: ReturnType<typeof vi.fn>
  isFiftyFiftyRunning: ReturnType<typeof vi.fn>
} {
  return {
    ready: true,
    table: TABLE,
    request: { snapshotId: 'snap-1', previewId: 'prev-1' },
    isRecovering: vi.fn(async () => false),
    isFiftyFiftyRunning: vi.fn(async () => false),
    scan: { id: 'scan-1', folder: { path: 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4' } },
    savedFolderPath: 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4',
    snapshotId: 'snap-1',
    preview: { previewId: 'prev-1', snapshotId: 'snap-1', scanId: 'scan-1', madeAtMs: MADE_AT },
    now: () => MADE_AT + 60_000,
    ...over
  } as TownieGuardDeps & { isRecovering: ReturnType<typeof vi.fn>; isFiftyFiftyRunning: ReturnType<typeof vi.fn> }
}

describe('refusalBeforeChange', () => {
  it('goes ahead only when every answer is a plain no and everything is current', async () => {
    expect(await refusalBeforeChange(guardDeps())).toBeNull()
  })

  it('answers not-ready with the shipped flag, asking no port at all', async () => {
    const deps = guardDeps({ ready: undefined, isRecovering: vi.fn(async () => true) })
    expect(await refusalBeforeChange(deps)).toEqual({ why: 'not-ready' })
    expect(deps.isRecovering).not.toHaveBeenCalled()
    expect(deps.isFiftyFiftyRunning).not.toHaveBeenCalled()
  })

  it.each<[string, unknown]>([
    ['empty', []],
    ['not a list', { version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x44 }],
    ['a mask of 0', [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0 }]],
    ['a mask past one byte', [{ version: 0x2f, flagOffsetAfterName: 14, clearMask: 0x100 }]],
    ['a version listed twice', [...TABLE, { version: 0x2f, flagOffsetAfterName: 10, clearMask: 0x04 }]],
    ['a fraction', [{ version: 0x2f, flagOffsetAfterName: 14.5, clearMask: 0x44 }]],
    ['a rule that is not an object', [7]]
  ])('answers not-ready for a table that is %s, asking no port', async (_name, table) => {
    const deps = guardDeps({ table: table as TownieFlagTable })
    expect(await refusalBeforeChange(deps)).toEqual({ why: 'not-ready' })
    expect(deps.isRecovering).not.toHaveBeenCalled()
    expect(deps.isFiftyFiftyRunning).not.toHaveBeenCalled()
  })

  it('asks in a fixed order, and the first refusal wins while every later fact is bad too', async () => {
    const bad = {
      request: { snapshotId: 'snap-1' },
      scan: null,
      preview: null
    }
    expect(await refusalBeforeChange(guardDeps({ ...bad, isRecovering: vi.fn(async () => true), isFiftyFiftyRunning: vi.fn(async () => true) }))).toEqual({
      why: 'recovering'
    })
    const badRequest = guardDeps({ ...bad, isFiftyFiftyRunning: vi.fn(async () => true) })
    expect(await refusalBeforeChange(badRequest)).toEqual({ why: 'bad-request' })
    expect(badRequest.isFiftyFiftyRunning, 'a bad request asks 50/50 nothing').not.toHaveBeenCalled()
    expect(await refusalBeforeChange(guardDeps({ scan: null, preview: null, isFiftyFiftyRunning: vi.fn(async () => true) }))).toEqual({
      why: 'fifty-fifty-running'
    })
    expect(await refusalBeforeChange(guardDeps({ scan: null }))).toEqual({ why: 'stale' })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['throws', async () => Promise.reject(new Error('no answer'))],
    ['says yes', async () => true],
    ['answers 0', async () => 0],
    ['answers nothing', async () => undefined],
    ['answers "no"', async () => 'no']
  ])('refuses when a port %s: only a plain false is a no', async (_name, answer) => {
    expect(await refusalBeforeChange(guardDeps({ isRecovering: answer as () => Promise<boolean> }))).toEqual({ why: 'recovering' })
    expect(await refusalBeforeChange(guardDeps({ isFiftyFiftyRunning: answer as () => Promise<boolean> }))).toEqual({
      why: 'fifty-fifty-running'
    })
  })

  it('a port that throws before it returns a promise refuses too', async () => {
    const throws = (): Promise<boolean> => {
      throw new Error('sync')
    }
    expect(await refusalBeforeChange(guardDeps({ isRecovering: throws }))).toEqual({ why: 'recovering' })
  })

  class Request {
    snapshotId = 'snap-1'
    previewId = 'prev-1'
  }
  it.each<[string, unknown]>([
    ['a missing id', { snapshotId: 'snap-1' }],
    ['an extra key', { snapshotId: 'snap-1', previewId: 'prev-1', packageIds: ['p0'] }],
    ['an id with capitals', { snapshotId: 'Snap-1', previewId: 'prev-1' }],
    ['an id too long', { snapshotId: 'a'.repeat(41), previewId: 'prev-1' }],
    ['an id that is not text', { snapshotId: 1, previewId: 'prev-1' }],
    ['a class instance', new Request()],
    ['a list', ['snap-1', 'prev-1']],
    ['null', null],
    ['a getter', Object.defineProperty({ snapshotId: 'snap-1' }, 'previewId', { get: () => 'prev-1', enumerable: true })],
    ['a null prototype', Object.assign(Object.create(null) as object, { snapshotId: 'snap-1', previewId: 'prev-1' })]
  ])('answers bad-request for %s', async (_name, request) => {
    expect(await refusalBeforeChange(guardDeps({ request }))).toEqual({ why: 'bad-request' })
  })

  it.each<[string, Partial<TownieGuardDeps>]>([
    ['no scan', { scan: null }],
    ['a scan with no id', { scan: { id: '', folder: { path: 'C:\\Sims' } } }],
    ['a scan of another folder', { scan: { id: 'scan-1', folder: { path: 'D:\\Other\\The Sims 4' } } }],
    ['no saved folder', { savedFolderPath: null }],
    ['no current snapshot', { snapshotId: null }],
    ['another current snapshot', { snapshotId: 'snap-2' }],
    ['no held preview', { preview: null }],
    ['another preview id', { preview: { previewId: 'prev-2', snapshotId: 'snap-1', scanId: 'scan-1', madeAtMs: MADE_AT } }],
    ['a preview of another snapshot', { preview: { previewId: 'prev-1', snapshotId: 'snap-2', scanId: 'scan-1', madeAtMs: MADE_AT } }],
    ['a preview of another scan', { preview: { previewId: 'prev-1', snapshotId: 'snap-1', scanId: 'scan-0', madeAtMs: MADE_AT } }],
    ['a preview older than its time', { now: () => MADE_AT + TOWNIE_CAPS.previewTtlMillis + 1 }],
    ['a clock that went backwards', { now: () => MADE_AT - 1 }],
    ['a clock that is not a number', { now: () => Number.NaN }],
    ['a clock that throws', { now: () => { throw new Error('clock') } }]
  ])('answers stale for %s', async (_name, over) => {
    expect(await refusalBeforeChange(guardDeps(over))).toEqual({ why: 'stale' })
  })

  it('a preview exactly as old as previewTtlMillis is still current, and the folder compare ignores letter case', async () => {
    expect(await refusalBeforeChange(guardDeps({ now: () => MADE_AT + TOWNIE_CAPS.previewTtlMillis }))).toBeNull()
    expect(await refusalBeforeChange(guardDeps({ now: () => MADE_AT }))).toBeNull()
    expect(
      await refusalBeforeChange(guardDeps({ savedFolderPath: 'c:\\users\\lila\\documents\\electronic arts\\the sims 4' }))
    ).toBeNull()
  })
})

describe('isTownieRequest', () => {
  const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${i}`)

  it('accepts a preview of every file, of a selection, and an apply', () => {
    expect(isTownieRequest('towniefix:preview', { snapshotId: 'snap-1' })).toBe(true)
    expect(isTownieRequest('towniefix:preview', { snapshotId: 'snap-1', packageIds: ['p0', 'p12'] })).toBe(true)
    expect(isTownieRequest('towniefix:preview', { snapshotId: 'snap-1', packageIds: ids(TOWNIE_MAX_SELECTED) })).toBe(true)
    expect(isTownieRequest('towniefix:apply', { snapshotId: 'snap-1', previewId: 'prev-1' })).toBe(true)
    expect(TOWNIE_MAX_SELECTED).toBe(20_000)
  })

  const sparse: string[] = ['p0']
  sparse[2] = 'p2'
  const extra = Object.assign(['p0'], { note: 'x' })
  it.each<[string, unknown]>([
    ['packageIds undefined', { snapshotId: 'snap-1', packageIds: undefined }],
    ['packageIds null', { snapshotId: 'snap-1', packageIds: null }],
    ['an empty selection', { snapshotId: 'snap-1', packageIds: [] }],
    ['one more than a snapshot holds', { snapshotId: 'snap-1', packageIds: ids(TOWNIE_MAX_SELECTED + 1) }],
    ['an id twice', { snapshotId: 'snap-1', packageIds: ['p1', 'p1'] }],
    ['an id with a leading zero', { snapshotId: 'snap-1', packageIds: ['p01'] }],
    ['an item id', { snapshotId: 'snap-1', packageIds: ['i1'] }],
    ['a hole', { snapshotId: 'snap-1', packageIds: sparse }],
    ['an extra key on the list', { snapshotId: 'snap-1', packageIds: extra }],
    ['a selection that is not a list', { snapshotId: 'snap-1', packageIds: 'p0' }],
    ['an extra key', { snapshotId: 'snap-1', previewId: 'prev-1' }],
    ['a bad snapshot id', { snapshotId: '../x' }]
  ])('refuses a preview with %s', (_name, req) => {
    expect(isTownieRequest('towniefix:preview', req)).toBe(false)
  })

  it('refuses an unknown channel and never throws, even for a proxy that throws', () => {
    expect(isTownieRequest('towniefix:cancel' as 'towniefix:apply', { snapshotId: 'snap-1', previewId: 'prev-1' })).toBe(false)
    const trap = new Proxy({}, { ownKeys: () => { throw new Error('trap') } })
    expect(isTownieRequest('towniefix:preview', trap)).toBe(false)
    expect(isTownieRequest('towniefix:apply', trap)).toBe(false)
  })
})

describe('mayPatch', () => {
  const part = (over: Partial<TownieCaspFact> = {}): TownieCaspFact => ({
    version: 0x2f,
    read: 'full',
    compression: 0x0000,
    storedBytes: 600,
    memBytes: 600,
    flagByte: 0x44,
    inEaIndex: false,
    ...over
  })
  const file = (over: Partial<TownieFileFacts> = {}): TownieFileFacts => ({
    header: 'ok',
    indexEntries: 4,
    deletedEntries: 0,
    overlaps: false,
    casp: [part()],
    eaIndex: 'complete',
    ...over
  })
  const facts = (over: Partial<TowniePatchFacts> = {}): TowniePatchFacts => ({
    relPath: 'CAS/Hair/long_hair.package',
    link: false,
    bytes: 4_096,
    file: file(),
    table: TABLE,
    ...over
  })

  it('lets a plain CAS file with the setting on be changed', () => {
    expect(mayPatch(facts())).toBeNull()
    expect(mayPatch(facts({ file: file({ casp: [part({ compression: 0x5a42 })] }) }))).toBeNull()
  })

  type Breaker = { why: string; apply(f: TowniePatchFacts): TowniePatchFacts }
  const onFile = (f: TowniePatchFacts, change: (x: TownieFileFacts) => TownieFileFacts): TowniePatchFacts =>
    f.file ? { ...f, file: change(f.file) } : f
  const onParts = (f: TowniePatchFacts, change: Partial<TownieCaspFact>): TowniePatchFacts =>
    onFile(f, (x) => ({ ...x, casp: x.casp.map((p) => ({ ...p, ...change })) }))
  /** In the order mayPatch asks: each case below also has every later fault. */
  const BREAKERS: Breaker[] = [
    { why: 'helper-folder', apply: (f) => ({ ...f, relPath: 'Sims Helper - Gifts/lamp.package' }) },
    { why: 'link', apply: (f) => ({ ...f, link: true }) },
    { why: 'too-big', apply: (f) => ({ ...f, bytes: TOWNIE_CAPS.maxPackageBytes + 1 }) },
    { why: 'unreadable', apply: (f) => ({ ...f, file: null }) },
    { why: 'damaged', apply: (f) => onFile(f, (x) => ({ ...x, header: 'bad' })) },
    { why: 'packed-differently', apply: (f) => onFile(f, (x) => ({ ...x, deletedEntries: 1 })) },
    { why: 'not-cas', apply: (f) => onFile(f, (x) => ({ ...x, casp: [] })) },
    { why: 'unknown-layout', apply: (f) => onParts(f, { version: 0x30 }) },
    { why: 'packed-differently', apply: (f) => onParts(f, { compression: 0xffff }) },
    { why: 'game-files-unknown', apply: (f) => onFile(f, (x) => ({ ...x, eaIndex: 'unavailable' })) },
    { why: 'replaces-game-item', apply: (f) => onParts(f, { inEaIndex: true }) },
    { why: 'already-off', apply: (f) => onParts(f, { flagByte: 0x00 }) }
  ]

  it.each(BREAKERS.map((b, k) => [k, b.why] as const))('first hit wins: case %i answers %s', (k, why) => {
    const broken = BREAKERS.slice(k).reduce((f, b) => b.apply(f), facts())
    expect(mayPatch(broken)).toBe(why)
  })

  it.each<[string, Partial<TowniePatchFacts>, string]>([
    ['a Sims Helper 3D folder, any case', { relPath: 'sims helper 3d - Chair/chair.package' }, 'helper-folder'],
    ['a From Tyler folder deeper down', { relPath: 'Gifts/From Tyler - Lamp/lamp.package' }, 'helper-folder'],
    ['backslashes', { relPath: 'CAS\\Sims Helper - x\\a.package' }, 'helper-folder'],
    ['an empty path', { relPath: '' }, 'unreadable'],
    ['a path with ..', { relPath: 'CAS/../x.package' }, 'unreadable'],
    ['a path with .', { relPath: './x.package' }, 'unreadable'],
    ['a path with an empty part', { relPath: 'CAS//x.package' }, 'unreadable'],
    ['a link walk that did not finish', { link: undefined as unknown as boolean }, 'link'],
    ['a size that is not a count', { bytes: Number.NaN }, 'unreadable'],
    ['overlapping ranges', { file: file({ overlaps: true }) }, 'packed-differently'],
    ['too many index entries', { file: file({ indexEntries: TOWNIE_CAPS.maxIndexEntries + 1 }) }, 'packed-differently'],
    ['casp that is not a list', { file: file({ casp: null as unknown as TownieCaspFact[] }) }, 'unknown-layout'],
    ['a partial read', { file: file({ casp: [part({ read: 'partial' })] }) }, 'unknown-layout'],
    ['no flag byte found', { file: file({ casp: [part({ flagByte: null })] }) }, 'unknown-layout'],
    ['a part too big when stored', { file: file({ casp: [part({ storedBytes: TOWNIE_CAPS.maxCaspBytes + 1 })] }) }, 'unknown-layout'],
    ['a part too big in memory', { file: file({ casp: [part({ memBytes: TOWNIE_CAPS.maxCaspBytes + 1 })] }) }, 'unknown-layout'],
    ['more parts than index entries', { file: file({ indexEntries: 1, casp: [part(), part()] }) }, 'unknown-layout'],
    ['an empty table', { table: [] }, 'unknown-layout'],
    ['a table with a version twice', { table: [...TABLE, ...TABLE] }, 'unknown-layout'],
    ['an EA answer that is not yes or no', { file: file({ casp: [part({ inEaIndex: null })] }) }, 'game-files-unknown'],
    ['a name that only contains the prefix', { relPath: 'My Sims Helper - x/a.package' }, 'null']
  ])('%s', (_name, over, why) => {
    expect(mayPatch(facts(over))).toBe(why === 'null' ? null : why)
  })

  it('takes the caps at their exact values', () => {
    expect(mayPatch(facts({ bytes: TOWNIE_CAPS.maxPackageBytes }))).toBeNull()
    expect(mayPatch(facts({ file: file({ indexEntries: TOWNIE_CAPS.maxIndexEntries }) }))).toBeNull()
    expect(mayPatch(facts({ file: file({ casp: [part({ storedBytes: TOWNIE_CAPS.maxCaspBytes, memBytes: TOWNIE_CAPS.maxCaspBytes })] }) }))).toBeNull()
    const many = Array.from({ length: TOWNIE_CAPS.maxCaspPerPackage }, () => part())
    expect(mayPatch(facts({ file: file({ indexEntries: many.length, casp: many }) }))).toBeNull()
    const tooMany = [...many, part()]
    expect(mayPatch(facts({ file: file({ indexEntries: tooMany.length, casp: tooMany }) }))).toBe('unknown-layout')
  })

  it('gives the same answer whatever order the parts are listed in', () => {
    const pairs: [TownieCaspFact, TownieCaspFact, string | null][] = [
      [part({ flagByte: 0 }), part(), null],
      [part({ version: 0x30 }), part({ compression: 0xffff }), 'unknown-layout'],
      [part({ compression: 0xffff }), part({ inEaIndex: true }), 'packed-differently'],
      [part({ inEaIndex: null }), part({ inEaIndex: true }), 'game-files-unknown'],
      [part({ inEaIndex: true }), part({ flagByte: 0 }), 'replaces-game-item']
    ]
    for (const [x, y, why] of pairs) {
      expect(mayPatch(facts({ file: file({ casp: [x, y] }) }))).toBe(why)
      expect(mayPatch(facts({ file: file({ casp: [y, x] }) }))).toBe(why)
    }
  })

  it('never throws: a fact that throws when read answers unreadable', () => {
    const trap = facts()
    Object.defineProperty(trap, 'file', { get: () => { throw new Error('trap') } })
    expect(mayPatch(trap)).toBe('unreadable')
  })
})

describe('acceptStaged', () => {
  const report = (over: Partial<Record<keyof StagedReport, unknown>> = {}): StagedReport =>
    ({
      headerSame: true,
      sameEntries: true,
      untouchedIdentical: true,
      indexSame: true,
      patchedOnlyTheBit: true,
      sizeAddsUp: true,
      patched: 3,
      expected: 3,
      ...over
    }) as StagedReport

  it('accepts only when every check is true and as many parts changed as were to change', () => {
    expect(acceptStaged(report())).toBe(true)
    expect(acceptStaged(report({ patched: TOWNIE_CAPS.maxCaspPerPackage, expected: TOWNIE_CAPS.maxCaspPerPackage }))).toBe(true)
  })

  it.each(['headerSame', 'sameEntries', 'untouchedIdentical', 'indexSame', 'patchedOnlyTheBit', 'sizeAddsUp'] as const)(
    'refuses when %s is false, or only truthy',
    (check) => {
      expect(acceptStaged(report({ [check]: false }))).toBe(false)
      expect(acceptStaged(report({ [check]: 1 }))).toBe(false)
      expect(acceptStaged(report({ [check]: undefined }))).toBe(false)
    }
  )

  it.each<[string, Partial<Record<keyof StagedReport, unknown>>]>([
    ['nothing to change', { patched: 0, expected: 0 }],
    ['more parts than a file may hold', { patched: TOWNIE_CAPS.maxCaspPerPackage + 1, expected: TOWNIE_CAPS.maxCaspPerPackage + 1 }],
    ['fewer changed than expected', { patched: 2 }],
    ['more changed than expected', { patched: 4 }],
    ['a count that is not a whole number', { patched: 1.5, expected: 1.5 }],
    ['a count that is text', { patched: '3', expected: 3 }]
  ])('refuses %s', (_name, over) => {
    expect(acceptStaged(report(over))).toBe(false)
  })

  it('never throws', () => {
    expect(acceptStaged(null as unknown as StagedReport)).toBe(false)
    const trap = report()
    Object.defineProperty(trap, 'expected', { get: () => { throw new Error('trap') } })
    expect(acceptStaged(trap)).toBe(false)
  })
})

describe('mayClearStaged', () => {
  const ID = '20261206-120000-tf01'
  const staged = (over: Partial<TownieStagedFacts> = {}): TownieStagedFacts => ({
    entryId: ID,
    journalListed: true,
    entry: null,
    originalExists: false,
    ...over
  })

  it('clears staging that never became a change, and the staging of a townie fix that was undone', () => {
    expect(mayClearStaged(staged())).toBe(true)
    expect(mayClearStaged(staged({ entry: { id: ID, action: 'townie-fix', status: 'undone' }, originalExists: true }))).toBe(true)
  })

  it.each<[string, Partial<TownieStagedFacts>]>([
    ['an unsafe id', { entryId: '../holding' }],
    ['an empty id', { entryId: '' }],
    ['a journal that could not be read', { journalListed: false }],
    ['a journal answer that is only truthy', { journalListed: 1 as unknown as boolean }],
    ['no entry but an original folder', { originalExists: true }],
    ['no entry and an original question that failed', { originalExists: undefined as unknown as boolean }],
    ['a townie fix still done', { entry: { id: ID, action: 'townie-fix', status: 'done' } }],
    ['a townie fix that needs attention', { entry: { id: ID, action: 'townie-fix', status: 'needs-attention' } }],
    ['another action undone', { entry: { id: ID, action: 'install-mod', status: 'undone' } }],
    ['an entry with another id', { entry: { id: 'other', action: 'townie-fix', status: 'undone' } }]
  ])('keeps the folder for %s', (_name, over) => {
    expect(mayClearStaged(staged(over))).toBe(false)
  })
})
