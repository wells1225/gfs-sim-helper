// @vitest-environment node
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type { ReadOnlyFile } from '../fs-read.ts'
import type { Gate, GateResult, MakerUsage, WriteRequest } from '../ports.ts'
import {
  type BudgetDeps,
  type BudgetReservation,
  MAKER_ALLOWED_MODELS,
  MAKER_IMAGE_SIDE_AT_MOST,
  MAKER_IMAGES_AT_MOST,
  MAKER_MONTHLY_CAP_CENTS,
  MAKER_PER_MOD_CAP_CENTS,
  calculateUsageCostCents,
  estimateMaxCostCents,
  imageInputTokensAtMost,
  isMakerAllowedModel,
  readBudgetSummary,
  reserveBudget,
  settleBudget
} from './budget.ts'

// The real reader, with a note of every file opened and how many bytes were read from it. A test may
// set `change` to stand between the budget and the handle: what a file swapped after the first look shows.
const reader = vi.hoisted(() => ({
  opened: [] as { file: string; bytesRead: number; closed: boolean }[],
  change: null as ((handle: ReadOnlyFile) => ReadOnlyFile) | null
}))
// The real first look (lstat), with a way for a test to change what it says about the budget file.
const looked = vi.hoisted(() => ({
  change: null as ((seen: { dev: bigint; ino: bigint }) => { dev?: bigint; ino?: bigint }) | null
}))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const lstat = async (path: unknown, options?: unknown): Promise<unknown> => {
    const info = await (real.lstat as (path: unknown, options?: unknown) => Promise<unknown>)(path, options)
    const bigint = typeof options === 'object' && options !== null && (options as { bigint?: unknown }).bigint === true
    if (looked.change === null || !bigint || !String(path).endsWith('maker-budget.json')) return info
    const seen = info as { dev: bigint; ino: bigint }
    const changed = looked.change(seen)
    // The real answer stays underneath, so isFile() and the rest still work.
    return Object.create(seen as object, {
      dev: { value: changed.dev ?? seen.dev, enumerable: true },
      ino: { value: changed.ino ?? seen.ino, enumerable: true }
    }) as unknown
  }
  return { ...real, lstat, default: { ...real, lstat } }
})
vi.mock('../fs-read.ts', async (original) => {
  const real = await original<typeof import('../fs-read.ts')>()
  return {
    ...real,
    async openForRead(file: string): Promise<ReadOnlyFile> {
      const handle = await real.openForRead(file)
      const note = { file, bytesRead: 0, closed: false }
      reader.opened.push(note)
      const shown = reader.change === null ? handle : reader.change(handle)
      return {
        size: shown.size,
        ...(shown.identity === undefined ? {} : { identity: shown.identity }),
        async read(buffer: Uint8Array, position: number, length?: number) {
          const count = await shown.read(buffer, position, length)
          note.bytesRead += count
          return count
        },
        async close() {
          note.closed = true
          await handle.close()
        }
      }
    }
  }
})

interface FakeGate extends Gate {
  requests: WriteRequest[]
  answer: GateResult | 'throw' | 'done-without-writing' | null
  delayMs: number
}

/** Records every request and really writes, so the budget reads back what it stored. */
function fakeGate(): FakeGate {
  const gate: FakeGate = {
    requests: [],
    answer: null,
    delayMs: 0,
    async run(request) {
      gate.requests.push(request)
      if (gate.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, gate.delayMs))
      if (gate.answer === 'throw') throw new Error('gate broke')
      if (gate.answer === 'done-without-writing') return { status: 'done' }
      if (gate.answer) return gate.answer
      for (const op of request.ops) {
        if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
        else if (op.op === 'write') {
          await mkdir(dirname(op.path), { recursive: true })
          await writeFile(op.path, op.data)
        } else throw new Error(`the budget may not ask for ${op.op}`)
      }
      return { status: 'done' }
    }
  }
  return gate
}

let tmp: string
let gate: FakeGate
let now: Date
let deps: BudgetDeps
let file: string

beforeEach(async () => {
  reader.opened = []
  reader.change = null
  looked.change = null
  tmp = await mkdtemp(join(tmpdir(), 'sims-helper-budget-'))
  gate = fakeGate()
  now = new Date('2026-11-28T12:00:00.000Z')
  const paths = appPaths({ localAppData: join(tmp, 'Local'), desktopDir: join(tmp, 'Desktop') })
  deps = { gate, paths, clock: { now: () => now } }
  file = join(paths.stateDir, 'maker-budget.json')
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

const usage = (inputTokens: number, outputTokens: number, cacheWrite = 0, cacheRead = 0): MakerUsage => ({
  inputTokens,
  outputTokens,
  cacheCreationInputTokens: cacheWrite,
  cacheReadInputTokens: cacheRead
})

// Opus: 16_384 output tokens are 163.84 cents; 2_500 characters are at most 7_756 input tokens, 15.512 cents more.
const OPUS_BIG = { model: 'claude-opus-5-5', promptChars: 2_500, maxOutputTokens: 16_384 } as const
const OPUS_BIG_CENTS = 180
const SMALL = { model: 'claude-haiku-5-5', promptChars: 100, maxOutputTokens: 1_000 } as const // 1 cent: 0.0834 in, 0.75 out

async function reserved(input: Parameters<typeof reserveBudget>[1]): Promise<BudgetReservation> {
  const result = await reserveBudget(deps, input)
  if (!result.ok) throw new Error(`not reserved: ${result.why}`)
  return result.reservation
}

async function writeBudget(value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value))
}

async function onDisk(): Promise<{ months: Record<string, number>; projects: Record<string, number>; pending: BudgetReservation[] }> {
  return JSON.parse(await readFile(file, 'utf8'))
}

describe('the caps and the models', () => {
  it('holds the caps and the three models the contract names', () => {
    expect(MAKER_MONTHLY_CAP_CENTS).toBe(10_000)
    expect(MAKER_PER_MOD_CAP_CENTS).toBe(400)
    expect(MAKER_ALLOWED_MODELS).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])
  })

  it('allows only those three models', () => {
    for (const model of MAKER_ALLOWED_MODELS) expect(isMakerAllowedModel(model)).toBe(true)
    for (const model of ['claude-fable-5-2', 'claude-opus-5-5 ', 'CLAUDE-OPUS-5-5', '', null, undefined, 5, ['claude-opus-5-5'], {}]) {
      expect(isMakerAllowedModel(model)).toBe(false)
    }
  })
})

describe('what a call costs', () => {
  it('prices a million tokens of each kind at the ceiling prices', () => {
    const million = 1_000_000
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(million, 0))).toBe(150)
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(0, million))).toBe(750)
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(0, 0, million))).toBe(200)
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(0, 0, 0, million))).toBe(15)
    expect(calculateUsageCostCents('claude-sonnet-5-5', usage(million, million, million, million))).toBe(400 + 2000 + 500 + 40)
    expect(calculateUsageCostCents('claude-opus-5-5', usage(million, million, million, million))).toBe(2000 + 10_000 + 2500 + 200)
  })

  it('rounds up to whole cents, and any token at all costs a cent', () => {
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(0, 0))).toBe(0)
    expect(calculateUsageCostCents('claude-haiku-5-5', usage(0, 0, 0, 1))).toBe(1)
    expect(calculateUsageCostCents('claude-opus-5-5', usage(1, 0))).toBe(1)
    expect(calculateUsageCostCents('claude-sonnet-5-5', usage(2_500, 501))).toBe(3) // 1 + 1.002 cents
    expect(calculateUsageCostCents('claude-opus-5-5', usage(1_000, 16_384))).toBe(166)
  })

  it('rounds the sum once, not each part', () => {
    // 0.4 + 0.4 cents: one cent, where rounding each part up would say two.
    expect(calculateUsageCostCents('claude-sonnet-5-5', usage(1_000, 200))).toBe(1)
  })

  it('throws on token counts it cannot trust, so they never read as free', () => {
    const bad: unknown[] = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null, undefined, 2_000_000_000]
    for (const value of bad) {
      for (const field of ['inputTokens', 'outputTokens', 'cacheCreationInputTokens', 'cacheReadInputTokens']) {
        expect(() => calculateUsageCostCents('claude-haiku-5-5', { ...usage(1, 1), [field]: value } as MakerUsage)).toThrow(RangeError)
      }
    }
    expect(() => calculateUsageCostCents('claude-haiku-5-5', null as unknown as MakerUsage)).toThrow(RangeError)
    expect(() => calculateUsageCostCents('gpt' as 'claude-haiku-5-5', usage(1, 1))).toThrow(RangeError)
  })

  it('estimates three input tokens for every character, 256 more for the framing, and every output token used', () => {
    expect(estimateMaxCostCents('claude-opus-5-5', 2_500, 16_384)).toBe(OPUS_BIG_CENTS)
    expect(estimateMaxCostCents('claude-haiku-5-5', 0, 0)).toBe(1) // the 256 framing tokens alone
    expect(estimateMaxCostCents('claude-haiku-5-5', 1, 0)).toBe(1)
    expect(estimateMaxCostCents('claude-sonnet-5-5', 250_000, 16_384)).toBe(333) // 300.1024 cents in, 32.768 out
    expect(estimateMaxCostCents('claude-opus-5-5', 0.5, 0.5)).toBe(estimateMaxCostCents('claude-opus-5-5', 1, 1))
  })

  it('never estimates less than three tokens for every character cost when used', () => {
    for (const model of MAKER_ALLOWED_MODELS) {
      for (const [chars, out] of [[0, 1], [1, 1], [999, 4096], [10_000, 1], [123_457, 16_384], [2_000_000, 16_384]] as const) {
        const estimate = estimateMaxCostCents(model, chars, out)
        expect(estimate).toBeGreaterThanOrEqual(calculateUsageCostCents(model, usage(chars, out)))
        expect(estimate).toBeGreaterThanOrEqual(calculateUsageCostCents(model, usage(chars * 3, out)))
        expect(estimate).toBe(calculateUsageCostCents(model, usage(chars * 3 + 256, out)))
      }
    }
  })

  it('reserves at least the bill for 10_000 characters sent to Opus with one output token', () => {
    // Astra's first case: 10_000 characters billed as 10_000 input tokens. The first estimate reserved 9 cents for a 21 cent call.
    const billed = calculateUsageCostCents('claude-opus-5-5', usage(10_000, 1))
    expect(billed).toBe(21)
    expect(estimateMaxCostCents('claude-opus-5-5', 10_000, 1)).toBeGreaterThanOrEqual(billed)
  })

  it('reserves at least the bill when 10_000 characters are billed as more tokens than characters', () => {
    // Astra's case: 10_000 characters billed as 11_000 input tokens cost 23 cents, and 21 were reserved.
    // A character (one UTF-16 unit) is at most three UTF-8 bytes, and a token is never less than one byte.
    const estimate = estimateMaxCostCents('claude-opus-5-5', 10_000, 1)
    expect(calculateUsageCostCents('claude-opus-5-5', usage(11_000, 1))).toBe(23)
    for (const inputTokens of [11_000, 20_000, 30_000, 30_256]) {
      expect(estimate).toBeGreaterThanOrEqual(calculateUsageCostCents('claude-opus-5-5', usage(inputTokens, 1)))
    }
    expect(estimate).toBe(61) // 30_256 input tokens are 60.512 cents, and the one output token 0.01 more
  })

  it('throws on a size that is negative or not a finite number, and on a model that is not allowed', () => {
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5' as unknown as number, 1e12]) {
      expect(() => estimateMaxCostCents('claude-haiku-5-5', value, 10)).toThrow(RangeError)
      expect(() => estimateMaxCostCents('claude-haiku-5-5', 10, value)).toThrow(RangeError)
    }
    expect(() => estimateMaxCostCents('claude-fable-5-2' as 'claude-haiku-5-5', 10, 10)).toThrow(RangeError)
  })
})

describe('what a call with a picture costs (3D Creator, "Describe it")', () => {
  // Anthropic's vision guide: an image is billed ceil(width / 28) * ceil(height / 28) visual tokens. The three allowed
  // models keep an image of up to 1568 px a side at its own size, so nothing is scaled down before it is counted.
  const billedFor = (width: number, height: number): number => Math.ceil(width / 28) * Math.ceil(height / 28)
  const SIZES = [
    [1, 1],
    [27, 29],
    [28, 28],
    [29, 29],
    [200, 200],
    [533, 533], // 400 billed; width * height / 750 says 379
    [1568, 1], // 56 billed; width * height / 750 says 3
    [1, 1568],
    [1000, 1000],
    [1092, 1092],
    [1024, 768],
    [1456, 819],
    [1541, 1541],
    [1568, 1568]
  ] as const

  it('allows one picture of at most 1568 px a side', () => {
    expect(MAKER_IMAGES_AT_MOST).toBe(1)
    expect(MAKER_IMAGE_SIDE_AT_MOST).toBe(1568)
  })

  it('never counts fewer tokens for a picture than it is billed, by either way of counting', () => {
    for (const [width, height] of SIZES) {
      const bound = imageInputTokensAtMost(width, height)
      expect(Number.isSafeInteger(bound), `${width}x${height}`).toBe(true)
      expect(bound, `${width}x${height}`).toBeGreaterThan(billedFor(width, height))
      expect(bound, `${width}x${height}`).toBeGreaterThan(Math.ceil((width * height) / 750))
    }
    // The sizes the vision guide lists with their token counts.
    expect(imageInputTokensAtMost(200, 200)).toBeGreaterThan(64)
    expect(imageInputTokensAtMost(1000, 1000)).toBeGreaterThan(1_296)
    expect(imageInputTokensAtMost(1092, 1092)).toBeGreaterThan(1_521)
    expect(imageInputTokensAtMost(1568, 1568)).toBe(3_343) // 1568 * 1568 / 750 rounded up is 3_279, and 64 on top
  })

  it('never estimates less than the bill for the text and the picture together', () => {
    for (const model of MAKER_ALLOWED_MODELS) {
      for (const [width, height] of SIZES) {
        for (const [chars, out] of [[0, 1], [999, 4_096], [20_000, 16_384]] as const) {
          const estimate = estimateMaxCostCents(model, chars, out, [{ width, height }])
          const billed = calculateUsageCostCents(model, usage(chars * 3 + 256 + billedFor(width, height), out))
          expect(estimate, `${model} ${width}x${height}`).toBeGreaterThanOrEqual(billed)
          expect(estimate).toBe(calculateUsageCostCents(model, usage(chars * 3 + 256 + imageInputTokensAtMost(width, height), out)))
          expect(estimate).toBeGreaterThanOrEqual(estimateMaxCostCents(model, chars, out))
        }
      }
    }
    // Opus, the largest picture, no text and one output token: 3_599 input tokens are 7.198 cents, and 0.01 more.
    expect(estimateMaxCostCents('claude-opus-5-5', 0, 1, [{ width: 1568, height: 1568 }])).toBe(8)
    expect(estimateMaxCostCents('claude-opus-5-5', 0, 1)).toBe(1)
  })

  it('estimates a request without a picture exactly as before', () => {
    for (const model of MAKER_ALLOWED_MODELS) {
      for (const [chars, out] of [[0, 0], [2_500, 16_384], [250_000, 16_384]] as const) {
        expect(estimateMaxCostCents(model, chars, out, undefined)).toBe(estimateMaxCostCents(model, chars, out))
        expect(estimateMaxCostCents(model, chars, out, [])).toBe(estimateMaxCostCents(model, chars, out))
      }
    }
    expect(estimateMaxCostCents('claude-opus-5-5', 2_500, 16_384, [])).toBe(OPUS_BIG_CENTS)
  })

  it('throws on a picture it cannot price, so it never reads as free', () => {
    const one = { width: 512, height: 512 }
    const bad: unknown[] = [
      [one, one],
      [{ width: 0, height: 512 }],
      [{ width: 512, height: 0 }],
      [{ width: -512, height: 512 }],
      [{ width: 1569, height: 512 }],
      [{ width: 512, height: 1569 }],
      [{ width: 512.5, height: 512 }],
      [{ width: Number.NaN, height: 512 }],
      [{ width: Number.POSITIVE_INFINITY, height: 512 }],
      [{ width: '512', height: 512 }],
      [{ width: 512 }],
      [{}],
      [null],
      [undefined],
      [512],
      'one',
      { width: 512, height: 512 },
      { length: 0 },
      null,
      7
    ]
    for (const images of bad) {
      expect(() => estimateMaxCostCents('claude-haiku-5-5', 10, 10, images as { width: number; height: number }[]), JSON.stringify(images)).toThrow(
        RangeError
      )
    }
    for (const [width, height] of [[0, 1], [1, 0], [1569, 1], [1, 1569], [1.5, 1], [Number.NaN, 1], ['1' as unknown as number, 1]] as const) {
      expect(() => imageInputTokensAtMost(width, height)).toThrow(RangeError)
    }
  })

  it('reserves the picture with the text, and counts it toward the $4 for one creation', async () => {
    const picture = [{ width: 1568, height: 1568 }]
    const withPicture = await reserved({ projectId: 'c-1', model: 'claude-opus-5-5', promptChars: 0, maxOutputTokens: 1, images: picture })
    expect(withPicture.reservedCents).toBe(8)
    expect((await reserved({ projectId: 'c-2', model: 'claude-opus-5-5', promptChars: 0, maxOutputTokens: 1 })).reservedCents).toBe(1)
    expect((await reserved({ projectId: 'c-2', model: 'claude-opus-5-5', promptChars: 0, maxOutputTokens: 1, images: [] })).reservedCents).toBe(1)

    // Two big calls leave 40 cents. 3_948 output tokens and no text are 40 cents exactly; the picture makes it 47.
    await reserved({ projectId: 'c-3', ...OPUS_BIG })
    await reserved({ projectId: 'c-3', ...OPUS_BIG })
    const last = { projectId: 'c-3', model: 'claude-opus-5-5', promptChars: 0, maxOutputTokens: 3_948 } as const
    expect(estimateMaxCostCents(last.model, 0, last.maxOutputTokens)).toBe(40)
    expect(await reserveBudget(deps, { ...last, images: picture })).toMatchObject({ ok: false, why: 'per-mod-cap-reached' })
    expect(await reserveBudget(deps, last)).toMatchObject({ ok: true, reservation: { reservedCents: 40 } })
  })

  it('refuses a request whose picture it cannot price, and writes nothing', async () => {
    const good = { projectId: 'c-1', ...SMALL }
    const one = { width: 512, height: 512 }
    const bad: unknown[] = [
      { ...good, images: [one, one] },
      { ...good, images: [{ width: 1569, height: 512 }] },
      { ...good, images: [{ width: 512, height: 0 }] },
      { ...good, images: [{ width: 512.5, height: 512 }] },
      { ...good, images: [{ width: '512', height: 512 }] },
      { ...good, images: [null] },
      { ...good, images: 'one' },
      { ...good, images: one },
      { ...good, images: null }
    ]
    for (const input of bad) {
      const result = await reserveBudget(deps, input as Parameters<typeof reserveBudget>[1])
      expect(result, JSON.stringify(input)).toMatchObject({ ok: false, why: 'invalid-request' })
    }
    expect(gate.requests).toEqual([])
  })
})

describe('reading the budget', () => {
  it('starts clean at zero for the current UTC month when there is no file, and writes nothing', async () => {
    expect(await readBudgetSummary(deps, 'm-1')).toEqual({
      summary: {
        monthKey: '2026-11',
        monthlyCapCents: 10_000,
        monthlySpentCents: 0,
        monthlyRemainingCents: 10_000,
        perModCapCents: 400,
        monthlyCapReached: false,
        damaged: false
      },
      projectSpentCents: 0
    })
    expect(gate.requests).toEqual([])
  })

  it('uses the UTC month, not the local one', async () => {
    now = new Date('2026-12-31T23:59:59.999Z')
    expect((await readBudgetSummary(deps)).summary.monthKey).toBe('2026-12')
    now = new Date('2027-01-01T00:00:00.000Z')
    expect((await readBudgetSummary(deps)).summary.monthKey).toBe('2027-01')
  })

  it('answers damaged, never rejects, when the clock gives nothing usable', async () => {
    for (const clock of [() => new Date(Number.NaN), () => { throw new Error('no clock') }, () => 'now' as unknown as Date]) {
      const broken = { ...deps, clock: { now: clock } }
      expect((await readBudgetSummary(broken)).summary.damaged).toBe(true)
      const result = await reserveBudget(broken, { projectId: 'm-1', ...SMALL })
      expect(result).toMatchObject({ ok: false, why: 'budget-damaged' })
    }
    expect(gate.requests).toEqual([])
  })
})

describe('reserving', () => {
  it('reserves the worst case before the call and writes it through the gate as state', async () => {
    const result = await reserveBudget(deps, { projectId: 'm-1', ...OPUS_BIG })
    expect(result).toMatchObject({
      ok: true,
      reservation: { monthKey: '2026-11', projectId: 'm-1', model: 'claude-opus-5-5', reservedCents: OPUS_BIG_CENTS },
      summary: { monthlySpentCents: OPUS_BIG_CENTS, monthlyRemainingCents: 10_000 - OPUS_BIG_CENTS, damaged: false }
    })
    expect(gate.requests).toHaveLength(1)
    const request = gate.requests[0]!
    expect(request.reason).toBe('state')
    expect(request.folderPath).toBeNull()
    expect(request.ops.map((op) => op.op)).toEqual(['mkdir', 'write'])
    expect(request.ops[0]).toEqual({ op: 'mkdir', path: deps.paths.stateDir })
    expect(request.ops[1]).toMatchObject({ op: 'write', path: file, mode: 'replace' })
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(OPUS_BIG_CENTS)
  })

  it('stops a mod at $4: two big Opus calls fit, the third does not', async () => {
    await reserved({ projectId: 'm-1', ...OPUS_BIG })
    await reserved({ projectId: 'm-1', ...OPUS_BIG })
    const third = await reserveBudget(deps, { projectId: 'm-1', ...OPUS_BIG })
    expect(third).toMatchObject({ ok: false, why: 'per-mod-cap-reached', summary: { monthlySpentCents: 2 * OPUS_BIG_CENTS } })
    expect((await reserveBudget(deps, { projectId: 'm-2', ...OPUS_BIG })).ok).toBe(true) // another mod has its own $4
  })

  it('lets a mod reach exactly $4 and not one cent more', async () => {
    await writeBudget({ version: 1, months: { '2026-11': 399 }, projects: { 'm-1': 399 }, pending: [] })
    expect((await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).ok).toBe(true)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'per-mod-cap-reached' })
  })

  it('stops the month at $100, counting every mod', async () => {
    await writeBudget({ version: 1, months: { '2026-11': 9_999 }, projects: {}, pending: [] })
    expect((await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).ok).toBe(true)
    const next = await reserveBudget(deps, { projectId: 'm-2', ...SMALL })
    expect(next).toMatchObject({
      ok: false,
      why: 'monthly-cap-reached',
      summary: { monthlySpentCents: 10_000, monthlyRemainingCents: 0, monthlyCapReached: true }
    })
  })

  it('refuses a call that would pass the monthly cap even when a cent is left', async () => {
    await writeBudget({ version: 1, months: { '2026-11': 9_900 }, projects: {}, pending: [] })
    const result = await reserveBudget(deps, { projectId: 'm-1', ...OPUS_BIG })
    expect(result).toMatchObject({ ok: false, why: 'monthly-cap-reached', summary: { monthlyCapReached: false } })
    expect(gate.requests).toEqual([])
  })

  it('refuses one call whose own estimate is over a cap, with nothing spent yet', async () => {
    // 200_000 characters to Opus are up to 1_200.512 cents of input alone: over the $4 for one mod.
    expect(await reserveBudget(deps, { projectId: 'm-1', model: 'claude-opus-5-5', promptChars: 200_000, maxOutputTokens: 1 })).toMatchObject({
      ok: false,
      why: 'per-mod-cap-reached',
      summary: { monthlySpentCents: 0 }
    })
    expect(await reserveBudget(deps, { projectId: 'm-1', model: 'claude-opus-5-5', promptChars: 5_000_000, maxOutputTokens: 1 })).toMatchObject({
      ok: false,
      why: 'monthly-cap-reached'
    })
    expect(gate.requests).toEqual([])
    expect(await reserveBudget(deps, { projectId: 'm-1', model: 'claude-opus-5-5', promptChars: 10_000, maxOutputTokens: 1 })).toMatchObject({
      ok: true,
      reservation: { reservedCents: 61 }
    })
  })

  it('starts a new month at zero, and keeps what each mod has used', async () => {
    await reserved({ projectId: 'm-1', ...OPUS_BIG })
    await reserved({ projectId: 'm-1', ...OPUS_BIG })
    await writeBudget({ version: 1, months: { '2026-11': 10_000 }, projects: { 'm-1': 340 }, pending: [] })
    expect((await readBudgetSummary(deps)).summary.monthlyCapReached).toBe(true)
    now = new Date('2026-12-01T00:00:00.000Z')
    const { summary, projectSpentCents } = await readBudgetSummary(deps, 'm-1')
    expect(summary).toMatchObject({ monthKey: '2026-12', monthlySpentCents: 0, monthlyCapReached: false })
    expect(projectSpentCents).toBe(340)
    // The $4 for one mod is for its whole life: a new month does not give it more.
    expect(await reserveBudget(deps, { projectId: 'm-1', ...OPUS_BIG })).toMatchObject({ ok: false, why: 'per-mod-cap-reached' })
    expect((await reserveBudget(deps, { projectId: 'm-2', ...OPUS_BIG })).ok).toBe(true)
  })

  it('refuses a request it cannot price, and writes nothing', async () => {
    const good = { projectId: 'm-1', ...SMALL }
    const bad: unknown[] = [
      { ...good, projectId: '' },
      { ...good, projectId: '__proto__' },
      { ...good, projectId: '../m' },
      { ...good, projectId: 'a'.repeat(65) },
      { ...good, projectId: 7 },
      { ...good, model: 'claude-fable-5-2' },
      { ...good, promptChars: -1 },
      { ...good, promptChars: Number.NaN },
      { ...good, promptChars: 1.5 },
      { ...good, promptChars: Number.POSITIVE_INFINITY },
      { ...good, maxOutputTokens: 0 },
      { ...good, maxOutputTokens: -5 },
      { ...good, maxOutputTokens: Number.NaN },
      { ...good, maxOutputTokens: 1e12 },
      null,
      undefined
    ]
    for (const input of bad) {
      const result = await reserveBudget(deps, input as Parameters<typeof reserveBudget>[1])
      expect(result, JSON.stringify(input)).toMatchObject({ ok: false, why: 'invalid-request' })
    }
    expect(gate.requests).toEqual([])
  })

  it('answers write-failed and reserves nothing when the gate refuses, fails or throws', async () => {
    const answers: FakeGate['answer'][] = [
      { status: 'refused', refusal: { reason: 'game-state-unknown' } as never },
      { status: 'failed', opsDone: 0, detail: 'disk full' },
      'throw',
      'done-without-writing'
    ]
    for (const answer of answers) {
      gate.answer = answer
      expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'write-failed' })
    }
    gate.answer = null
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(0)
  })

  it('does not let a failed task block the ones after it', async () => {
    gate.answer = 'throw'
    const failed = reserveBudget(deps, { projectId: 'm-1', ...SMALL })
    const brokenClock = readBudgetSummary({ ...deps, clock: null as never })
    const next = reserveBudget(deps, { projectId: 'm-1', ...SMALL }) // waits in line behind the two above
    expect(await failed).toMatchObject({ ok: false, why: 'write-failed' })
    gate.answer = null
    expect((await brokenClock).summary.damaged).toBe(true)
    await next
    expect((await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).ok).toBe(true)
  })
})

describe('many clicks at once', () => {
  it('lets only two of ten big calls for one mod through', async () => {
    gate.delayMs = 5
    const results = await Promise.all(
      Array.from({ length: 10 }, () => reserveBudget(deps, { projectId: 'm-1', ...OPUS_BIG }))
    )
    expect(results.filter((result) => result.ok)).toHaveLength(2)
    expect(results.filter((result) => !result.ok && result.why === 'per-mod-cap-reached')).toHaveLength(8)
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(2 * OPUS_BIG_CENTS)
  })

  it('never passes the monthly cap however many mods ask at once', async () => {
    await writeBudget({ version: 1, months: { '2026-11': 9_460 }, projects: {}, pending: [] })
    gate.delayMs = 2
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => reserveBudget(deps, { projectId: `m-${i}`, ...OPUS_BIG }))
    )
    expect(results.filter((result) => result.ok)).toHaveLength(3) // 3 x 180 = all of the 540 left
    const { summary } = await readBudgetSummary(deps)
    expect(summary.monthlySpentCents).toBe(10_000)
    expect(summary.monthlySpentCents).toBeLessThanOrEqual(MAKER_MONTHLY_CAP_CENTS)
  })

  it('keeps one line for one budget file, however its folder is spelled', async () => {
    // Windows reads these as one folder. Two lines for it would let two clicks read the same total.
    const spellings = [
      deps.paths.stateDir,
      deps.paths.stateDir.toUpperCase(),
      deps.paths.stateDir.toLowerCase() + sep,
      deps.paths.stateDir.toUpperCase() + sep + sep
    ]
    expect(new Set(spellings).size).toBe(4)
    let running = 0
    let mostAtOnce = 0
    const real = gate.run.bind(gate)
    gate.run = async (request) => {
      running += 1
      mostAtOnce = Math.max(mostAtOnce, running)
      await new Promise((resolve) => setTimeout(resolve, 10))
      try {
        // Written to the one real file, as a disk that ignores capitals would.
        return await real({ ...request, ops: [{ op: 'write', path: file, data: (request.ops[1] as { data: string }).data, mode: 'replace' }] })
      } finally {
        running -= 1
      }
    }
    const results = await Promise.all(
      spellings.map((stateDir, i) =>
        reserveBudget({ ...deps, paths: { ...deps.paths, stateDir } }, { projectId: `m-${i}`, ...SMALL })
      )
    )
    expect(gate.requests).toHaveLength(4)
    expect(mostAtOnce).toBe(1)
    // Where the disk does ignore capitals (Windows, and macOS by default), all four are one file and none is lost.
    const capitalsIgnored = await lstat(tmp.toUpperCase()).then(() => tmp.toUpperCase() !== tmp, () => false)
    if (capitalsIgnored) {
      expect(results.map((result) => result.ok)).toEqual([true, true, true, true])
      expect((await onDisk()).pending.map((held) => held.projectId).sort()).toEqual(['m-0', 'm-1', 'm-2', 'm-3'])
      expect((await readBudgetSummary(deps)).summary.monthlySpentCents).toBe(4)
    }
  })

  it('gives every reservation its own id', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => reserved({ projectId: `m-${i}`, ...SMALL })))
    expect(new Set(results.map((reservation) => reservation.id)).size).toBe(20)
  })
})

describe('a crash in the middle of a call', () => {
  it('keeps the reserved cents counted in the file, for the month and for the mod', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    // The app stops here: nothing is settled. What a new start reads is only the file.
    expect((await onDisk()).pending).toEqual([reservation])
    const { summary, projectSpentCents } = await readBudgetSummary(deps, 'm-1')
    expect(summary.monthlySpentCents).toBe(OPUS_BIG_CENTS)
    expect(projectSpentCents).toBe(OPUS_BIG_CENTS)
  })

  it('still counts a reservation left behind when later calls are reserved and settled', async () => {
    await reserved({ projectId: 'm-1', ...OPUS_BIG }) // never settled
    const second = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    await settleBudget(deps, second, { billed: false })
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(OPUS_BIG_CENTS)
  })

  it('bills the oldest reservation in full rather than let the list grow without end', async () => {
    const pending = Array.from({ length: 64 }, (_, i) => ({
      id: `r-${i}`,
      monthKey: '2026-11',
      projectId: `old-${i}`,
      model: 'claude-haiku-5-5',
      reservedCents: 3
    }))
    await writeBudget({ version: 1, months: {}, projects: {}, pending })
    await reserved({ projectId: 'm-1', ...SMALL })
    const disk = await onDisk()
    expect(disk.pending).toHaveLength(64)
    expect(disk.pending.some((one) => one.id === 'r-0')).toBe(false)
    expect(disk.projects['old-0']).toBe(3)
    expect((await readBudgetSummary(deps)).summary.monthlySpentCents).toBe(64 * 3 + 1)
  })
})

describe('settling', () => {
  it('charges what the tokens cost when the usage is known', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    const summary = await settleBudget(deps, reservation, { billed: true, usage: usage(1_000, 2_000) })
    expect(summary.monthlySpentCents).toBe(22) // 2 + 20 cents
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(22)
    expect(await onDisk()).toMatchObject({ months: { '2026-11': 22 }, projects: { 'm-1': 22 }, pending: [] })
  })

  it('charges all that was reserved when the call was billed and no usage came back', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    expect((await settleBudget(deps, reservation, { billed: true })).monthlySpentCents).toBe(OPUS_BIG_CENTS)
    expect((await onDisk()).pending).toEqual([])
  })

  it('charges all that was reserved when the usage cannot be trusted', async () => {
    for (const bad of [usage(-5, 10), usage(Number.NaN, 1), { inputTokens: 1 }, 'none', null]) {
      const reservation = await reserved({ projectId: 'm-1', ...SMALL })
      await settleBudget(deps, reservation, { billed: true, usage: bad as MakerUsage })
    }
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(5)
  })

  it('charges the real cost even when it is more than was reserved', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...SMALL }) // 1 cent
    const summary = await settleBudget(deps, reservation, { billed: true, usage: usage(1_000_000, 0) })
    expect(summary.monthlySpentCents).toBe(150)
  })

  it('charges cache writes the estimate never counted, so the file says what was really billed', async () => {
    const reservation = await reserved({ projectId: 'm-1', model: 'claude-opus-5-5', promptChars: 10_000, maxOutputTokens: 1 })
    expect(reservation.reservedCents).toBe(61)
    // 10_000 tokens written to the cache at 2_500 cents a million, and 10_000 read back: 25 + 2 + 0.01 cents.
    const summary = await settleBudget(deps, reservation, { billed: true, usage: usage(0, 1, 10_000, 10_000) })
    expect(summary.monthlySpentCents).toBe(28)
    expect(await onDisk()).toMatchObject({ months: { '2026-11': 28 }, projects: { 'm-1': 28 }, pending: [] })
  })

  it('counts a settle over the cap in full, and then lets nothing more through', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...SMALL })
    await settleBudget(deps, reservation, { billed: true, usage: usage(1_000_000, 1_000_000) }) // 900 cents
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(900)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'per-mod-cap-reached' })
  })

  it('gives the cents back when the call was not billed', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    const summary = await settleBudget(deps, reservation, { billed: false })
    expect(summary).toMatchObject({ monthlySpentCents: 0, monthlyRemainingCents: 10_000 })
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(0)
    expect((await onDisk()).pending).toEqual([])
  })

  it('does not charge twice when the same reservation is settled twice', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    const outcome = { billed: true, usage: usage(1_000, 2_000) } as const
    await settleBudget(deps, reservation, outcome)
    const writes = gate.requests.length
    expect((await settleBudget(deps, reservation, outcome)).monthlySpentCents).toBe(22)
    expect((await settleBudget(deps, reservation, { billed: true })).monthlySpentCents).toBe(22)
    expect(gate.requests).toHaveLength(writes) // nothing to write the second and third time
    await Promise.all([settleBudget(deps, reservation, outcome), settleBudget(deps, reservation, outcome)])
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(22)
  })

  it('does not charge twice when two settles of one reservation run at once', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    gate.delayMs = 5
    await Promise.all(Array.from({ length: 5 }, () => settleBudget(deps, reservation, { billed: true })))
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(OPUS_BIG_CENTS)
  })

  it('charges from the reservation the file holds, not from the one handed in', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    const forged = { ...reservation, reservedCents: 0, model: 'claude-haiku-5-5', projectId: 'm-other' } as BudgetReservation
    await settleBudget(deps, forged, { billed: true })
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(OPUS_BIG_CENTS)
    expect((await readBudgetSummary(deps, 'm-other')).projectSpentCents).toBe(0)
  })

  it('changes nothing for a reservation it never made', async () => {
    await reserved({ projectId: 'm-1', ...SMALL })
    const writes = gate.requests.length
    const made = { id: 'never-made', monthKey: '2026-11', projectId: 'm-1', model: 'claude-haiku-5-5', reservedCents: 50 } as const
    expect((await settleBudget(deps, made, { billed: true })).monthlySpentCents).toBe(1)
    expect((await settleBudget(deps, null as unknown as BudgetReservation, { billed: true })).monthlySpentCents).toBe(1)
    expect(gate.requests).toHaveLength(writes)
  })

  it('bills a call that ran past midnight to the month it was reserved in', async () => {
    now = new Date('2026-11-30T23:59:50.000Z')
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    now = new Date('2026-12-01T00:00:20.000Z')
    const summary = await settleBudget(deps, reservation, { billed: true })
    expect(summary).toMatchObject({ monthKey: '2026-12', monthlySpentCents: 0 })
    expect(await onDisk()).toMatchObject({ months: { '2026-11': OPUS_BIG_CENTS }, projects: { 'm-1': OPUS_BIG_CENTS } })
  })

  it('keeps the reservation counted when the settle cannot be written', async () => {
    const reservation = await reserved({ projectId: 'm-1', ...OPUS_BIG })
    gate.answer = { status: 'failed', opsDone: 0, detail: 'disk full' }
    const summary = await settleBudget(deps, reservation, { billed: false })
    expect(summary.monthlySpentCents).toBe(OPUS_BIG_CENTS)
    gate.answer = null
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(OPUS_BIG_CENTS)
    await settleBudget(deps, reservation, { billed: false }) // and it can be settled later
    expect((await readBudgetSummary(deps, 'm-1')).projectSpentCents).toBe(0)
  })
})

describe('a budget file that cannot be trusted', () => {
  const pendingOne = { id: 'r-1', monthKey: '2026-11', projectId: 'm-1', model: 'claude-haiku-5-5', reservedCents: 5 }
  const good = { version: 1, months: { '2026-11': 10 }, projects: { 'm-1': 10 }, pending: [pendingOne] }
  const damagedFiles: [string, unknown][] = [
    ['not JSON', '{ "version": 1, '],
    ['empty', ''],
    ['an array', []],
    ['null', 'null'],
    ['another version', { ...good, version: 2 }],
    ['no version', { months: {}, projects: {}, pending: [] }],
    ['an extra field', { ...good, note: 'reset' }],
    ['a negative month', { ...good, months: { '2026-11': -500 } }],
    ['a fraction', { ...good, months: { '2026-11': 1.5 } }],
    ['a month as text', { ...good, months: { '2026-11': '10' } }],
    ['NaN written as null', { ...good, months: { '2026-11': null } }],
    ['a number too big to count with', { ...good, months: { '2026-11': 2 ** 60 } }],
    ['a month that is not one', { ...good, months: { '2026-13': 1 } }],
    ['months as a list', { ...good, months: [] }],
    ['a negative project', { ...good, projects: { 'm-1': -1 } }],
    ['a project name it never writes', { ...good, projects: { '../x': 1 } }],
    ['pending not a list', { ...good, pending: {} }],
    ['a negative reservation', { ...good, pending: [{ ...pendingOne, reservedCents: -400 }] }],
    ['a reservation for an unknown model', { ...good, pending: [{ ...pendingOne, model: 'free-model' }] }],
    ['a reservation with a field missing', { ...good, pending: [{ id: 'r-1', monthKey: '2026-11', projectId: 'm-1' }] }],
    ['two reservations with one id', { ...good, pending: [pendingOne, pendingOne] }],
    ['bytes that are not UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d])]
  ]

  it('reads the well-formed file these cases are made from', async () => {
    await writeBudget(good)
    expect(await readBudgetSummary(deps, 'm-1')).toMatchObject({ summary: { monthlySpentCents: 15, damaged: false }, projectSpentCents: 15 })
  })

  it.each(damagedFiles)('blocks spending and leaves the file alone: %s', async (_name, content) => {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content))
    const before = await readFile(file)

    const read = await readBudgetSummary(deps, 'm-1')
    expect(read.summary).toMatchObject({ damaged: true, monthlyRemainingCents: 0, monthKey: '2026-11' })
    expect(read.projectSpentCents).toBe(MAKER_PER_MOD_CAP_CENTS)
    const result = await reserveBudget(deps, { projectId: 'm-1', ...SMALL })
    expect(result).toMatchObject({ ok: false, why: 'budget-damaged', summary: { damaged: true } })
    const settled = await settleBudget(deps, pendingOne as BudgetReservation, { billed: false })
    expect(settled.damaged).toBe(true)

    expect(gate.requests).toEqual([])
    expect((await readFile(file)).equals(before)).toBe(true)
  })

  it('blocks spending when the file is a link, even to a well-formed budget', async () => {
    const elsewhere = join(tmp, 'elsewhere.json')
    await writeFile(elsewhere, JSON.stringify({ version: 1, months: {}, projects: {}, pending: [] }))
    await mkdir(dirname(file), { recursive: true })
    await symlink(elsewhere, file)
    expect((await readBudgetSummary(deps)).summary.damaged).toBe(true)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    expect(gate.requests).toEqual([])
  })

  it('blocks spending when the file is a folder or over 512 KB', async () => {
    await mkdir(file, { recursive: true })
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    await rm(file, { recursive: true })
    const padded = JSON.stringify({ version: 1, months: {}, projects: {}, pending: [] }) + ' '.repeat(512 * 1024)
    await writeBudget(padded)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    expect(gate.requests).toEqual([])
  })

  it('reads the file through one read-only handle, no more bytes than its size, and closes it', async () => {
    await writeBudget(good)
    const bytes = (await readFile(file)).length
    expect((await readBudgetSummary(deps, 'm-1')).summary).toMatchObject({ damaged: false, monthlySpentCents: 15 })
    expect(reader.opened).toEqual([{ file, bytesRead: bytes, closed: true }])
  })

  it('does not open a link at all', async () => {
    const elsewhere = join(tmp, 'elsewhere.json')
    await writeFile(elsewhere, JSON.stringify(good))
    await mkdir(dirname(file), { recursive: true })
    await symlink(elsewhere, file)
    expect((await readBudgetSummary(deps)).summary.damaged).toBe(true)
    expect(reader.opened).toEqual([])
  })

  it('refuses by the size of the file it opened, before it reads a byte, when the file grew after the first look', async () => {
    await writeBudget(good)
    reader.change = (handle) => ({ ...handle, size: 512 * 1024 + 1 })
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(true)
    expect(reader.opened).toEqual([{ file, bytesRead: 0, closed: true }])
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    expect(gate.requests).toEqual([])
  })

  it('reads a file of exactly 512 KB and refuses one byte more by its size alone', async () => {
    const text = JSON.stringify({ version: 1, months: {}, projects: {}, pending: [] })
    await writeBudget(text + ' '.repeat(512 * 1024 - text.length))
    expect((await readBudgetSummary(deps)).summary.damaged).toBe(false)
    expect(reader.opened).toEqual([{ file, bytesRead: 512 * 1024, closed: true }])
    reader.opened = []
    await writeBudget(text + ' '.repeat(512 * 1024 - text.length + 1))
    expect((await readBudgetSummary(deps)).summary.damaged).toBe(true)
    expect(reader.opened).toEqual([]) // refused by the first look, before it is opened
  })

  it.each([
    ['another file number', (handle: ReadOnlyFile) => ({ ...handle, identity: { ...handle.identity!, ino: handle.identity!.ino + 1n } })],
    ['another disk', (handle: ReadOnlyFile) => ({ ...handle, identity: { ...handle.identity!, dev: handle.identity!.dev + 1n } })],
    ['something that is not a plain file', (handle: ReadOnlyFile) => ({ ...handle, identity: { ...handle.identity!, isFile: false } })],
    ['nothing to tell it by', (handle: ReadOnlyFile) => ({ size: handle.size, read: handle.read, close: handle.close })]
  ])('blocks spending when the file it opened is not the one it looked at: %s', async (_name, change) => {
    await writeBudget(good)
    const before = await readFile(file)
    reader.change = change
    const read = await readBudgetSummary(deps, 'm-1')
    expect(read.summary).toMatchObject({ damaged: true, monthlyRemainingCents: 0 })
    expect(read.projectSpentCents).toBe(MAKER_PER_MOD_CAP_CENTS)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    expect((await settleBudget(deps, pendingOne as BudgetReservation, { billed: false })).damaged).toBe(true)
    expect(reader.opened).toHaveLength(3)
    expect(reader.opened.every((one) => one.bytesRead === 0 && one.closed)).toBe(true)
    expect(gate.requests).toEqual([])
    expect((await readFile(file)).equals(before)).toBe(true)
    reader.change = null
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(false)
  })

  it.each([
    ['the first look gave no file number', (): void => { looked.change = () => ({ ino: 0n }) }],
    ['neither look gave a file number', (): void => {
      looked.change = () => ({ ino: 0n })
      reader.change = (handle) => ({ ...handle, identity: { ...handle.identity!, ino: 0n } })
    }],
    ['the first look gave no file number and another disk', (): void => {
      looked.change = (seen) => ({ ino: 0n, dev: seen.dev + 1n })
      reader.change = (handle) => ({ ...handle, identity: { ...handle.identity!, ino: 0n } })
    }],
    ['the opened file gave no file number', (): void => {
      reader.change = (handle) => ({ ...handle, identity: { ...handle.identity!, ino: 0n } })
    }]
  ])('blocks spending when a file cannot be told from another: %s', async (_name, arrange) => {
    await writeBudget(good)
    const before = await readFile(file)
    arrange()
    const read = await readBudgetSummary(deps, 'm-1')
    expect(read.summary).toMatchObject({ damaged: true, monthlyRemainingCents: 0 })
    expect(read.projectSpentCents).toBe(MAKER_PER_MOD_CAP_CENTS)
    expect(await reserveBudget(deps, { projectId: 'm-1', ...SMALL })).toMatchObject({ ok: false, why: 'budget-damaged' })
    expect((await settleBudget(deps, pendingOne as BudgetReservation, { billed: false })).damaged).toBe(true)
    expect(reader.opened.every((one) => one.bytesRead === 0 && one.closed)).toBe(true)
    expect(gate.requests).toEqual([])
    expect((await readFile(file)).equals(before)).toBe(true)
    looked.change = null
    reader.change = null
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(false)
  })

  it('blocks spending when the file holds more bytes than the size it was opened with', async () => {
    await writeBudget(JSON.stringify(good) + ' ') // well-formed with or without its last byte
    reader.change = (handle) => ({ ...handle, size: handle.size - 1 })
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(true)
    expect(reader.opened).toHaveLength(1)
    expect(reader.opened[0]!.closed).toBe(true)
    reader.change = null
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(false)
  })

  it('blocks spending when fewer bytes come back than the size it was opened with', async () => {
    await writeBudget(JSON.stringify(good) + ' ')
    reader.change = (handle) => ({
      ...handle,
      read: (buffer, position, length) => handle.read(buffer, position, Math.min(length ?? buffer.byteLength, handle.size - 1 - position))
    })
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(true)
    expect(reader.opened[0]!.closed).toBe(true)
  })

  it('closes the file when the read itself fails, and blocks spending', async () => {
    await writeBudget(good)
    reader.change = (handle) => ({ ...handle, read: () => Promise.reject(new Error('disk gone')) })
    expect((await readBudgetSummary(deps, 'm-1')).summary.damaged).toBe(true)
    expect(reader.opened).toEqual([{ file, bytesRead: 0, closed: true }])
  })

  it('will not write a file bigger than it would read back', async () => {
    // Each project is 67 bytes here, so 7_824 of them leave room for less than one more reservation.
    const projects = Object.fromEntries(Array.from({ length: 7_824 }, (_, i) => [`p-${String(i).padStart(60, '0')}`, 1]))
    await writeBudget({ version: 1, months: {}, projects, pending: [] })
    const before = await readFile(file)
    expect(before.length).toBeLessThanOrEqual(512 * 1024)
    expect(before.length + 150).toBeGreaterThan(512 * 1024)
    expect((await readBudgetSummary(deps)).summary.damaged).toBe(false)
    const result = await reserveBudget(deps, { projectId: 'x'.repeat(64), model: 'claude-opus-5-5', promptChars: 0, maxOutputTokens: 1 })
    expect(result).toMatchObject({ ok: false, why: 'write-failed' })
    expect((await readFile(file)).equals(before)).toBe(true)
  })
})

describe('the months kept', () => {
  it('keeps at most twelve months, the newest ones, and every project total', async () => {
    const months: Record<string, number> = {}
    for (let m = 1; m <= 12; m += 1) months[`2025-${String(m).padStart(2, '0')}`] = m
    for (let m = 1; m <= 10; m += 1) months[`2026-${String(m).padStart(2, '0')}`] = 100 + m
    await writeBudget({ version: 1, months, projects: { old: 399 }, pending: [] })
    const reservation = await reserved({ projectId: 'm-1', ...SMALL })
    await settleBudget(deps, reservation, { billed: true })
    const disk = await onDisk()
    expect(Object.keys(disk.months)).toEqual([
      '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05',
      '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'
    ])
    expect(disk.months['2026-11']).toBe(1)
    expect(disk.projects).toEqual({ 'm-1': 1, old: 399 })
  })

  it('never drops the current month, even when the file holds twelve later ones', async () => {
    const months: Record<string, number> = { '2026-11': 9_999 }
    for (let m = 1; m <= 12; m += 1) months[`2027-${String(m).padStart(2, '0')}`] = 1
    await writeBudget({ version: 1, months, projects: {}, pending: [] })
    const reservation = await reserved({ projectId: 'm-1', ...SMALL })
    await settleBudget(deps, reservation, { billed: true })
    const disk = await onDisk()
    expect(Object.keys(disk.months)).toHaveLength(12)
    expect(disk.months['2026-11']).toBe(10_000)
    expect(await reserveBudget(deps, { projectId: 'm-2', ...SMALL })).toMatchObject({ ok: false, why: 'monthly-cap-reached' })
  })
})
