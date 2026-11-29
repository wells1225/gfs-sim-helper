// The local spend guard for the Mod Maker (docs/plan/v0.4.0-mod-maker.md, "Dual budget safety").
// Every answer here errs toward counting too much: a cost is rounded up, a call that may have been
// billed stays counted, and a budget file that cannot be trusted blocks spending instead of starting
// again at zero. Nothing here throws to a caller except the two pure cost functions on bad numbers.
import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { MakerBudgetSummary } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import type { AppPaths, Clock, Gate, MakerUsage } from '../ports.ts'

export const MAKER_MONTHLY_CAP_CENTS = 10_000
export const MAKER_PER_MOD_CAP_CENTS = 400
export const MAKER_ALLOWED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const
export type MakerAllowedModel = (typeof MAKER_ALLOWED_MODELS)[number]

export function isMakerAllowedModel(model: unknown): model is MakerAllowedModel {
  return typeof model === 'string' && (MAKER_ALLOWED_MODELS as readonly string[]).includes(model)
}

interface Price {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
}

// Cents for a million tokens, set above the list price on purpose so this file never counts less than the bill.
const PRICES: Readonly<Record<MakerAllowedModel, Price>> = {
  'claude-haiku-5-5': { input: 150, output: 750, cacheWrite: 200, cacheRead: 15 },
  'claude-sonnet-5-5': { input: 400, output: 2000, cacheWrite: 500, cacheRead: 40 },
  'claude-opus-5-5': { input: 2000, output: 10_000, cacheWrite: 2500, cacheRead: 200 }
}
const TOKENS_PER_PRICE = 1_000_000
// Three input tokens are counted for every character of the prompt: a character here is one UTF-16 unit,
// which is at most three UTF-8 bytes, and a token is never less than one byte. FRAMING_TOKENS go on top
// for what the API adds around the turns. Never lowered: a reservation must not be smaller than the
// input charge of its request.
const TOKENS_PER_CHAR_AT_MOST = 3
const FRAMING_TOKENS = 256
const COUNT_AT_MOST = 1_000_000_000 // far above any real request, and keeps every product an exact integer

// A picture sent with a request (3D Creator, "Describe it"). One picture for each request and 1568 px a side at
// most: at that size none of the three allowed models scales a picture down, so its size here is the size billed.
export const MAKER_IMAGES_AT_MOST = 1
export const MAKER_IMAGE_SIDE_AT_MOST = 1568
// Anthropic's vision guide (read 2026-11-29) bills ceil(width / 28) * ceil(height / 28) visual tokens. Its older
// rule of thumb was width * height / 750. The bound takes the larger of the two, counts one more 28 px patch
// each way than the guide does, and puts 64 tokens on top for what the API adds around a picture.
// Never lowered: a reservation must not be smaller than the input charge of its request.
const IMAGE_PATCH_PX = 28
const IMAGE_PIXELS_FOR_A_TOKEN = 750
const IMAGE_FRAMING_TOKENS = 64

const FILE_VERSION = 1
const FILE_NAME = 'maker-budget.json'
const FILE_BYTES_AT_MOST = 512 * 1024
const MONTHS_KEPT = 12
const PENDING_AT_MOST = 64
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/ // starts with a letter or digit, so never '__proto__'
const RESERVATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export interface BudgetDeps {
  gate: Gate
  paths: AppPaths
  clock: Clock
}

export interface BudgetReservation {
  id: string
  monthKey: string
  projectId: string
  model: MakerAllowedModel
  reservedCents: number
}

export type ReserveResult =
  | { ok: true; reservation: BudgetReservation; summary: MakerBudgetSummary }
  | {
      ok: false
      why: 'monthly-cap-reached' | 'per-mod-cap-reached' | 'budget-damaged' | 'invalid-request' | 'write-failed'
      summary: MakerBudgetSummary
    }

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isUsage(usage: unknown): usage is MakerUsage {
  if (typeof usage !== 'object' || usage === null) return false
  const u = usage as Record<string, unknown>
  return [u['inputTokens'], u['outputTokens'], u['cacheCreationInputTokens'], u['cacheReadInputTokens']].every(
    (count) => isCount(count) && count <= COUNT_AT_MOST
  )
}

function centsFor(price: Price, usage: MakerUsage): number {
  const millionths =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    usage.cacheCreationInputTokens * price.cacheWrite +
    usage.cacheReadInputTokens * price.cacheRead
  return Math.ceil(millionths / TOKENS_PER_PRICE)
}

function isImageSide(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAKER_IMAGE_SIDE_AT_MOST
}

/**
 * The most input tokens one picture of this size can be billed, rounded up. Throws a RangeError for a width or
 * a height that is not a whole number from 1 to 1568, so a bad size can never read as "costs nothing".
 */
export function imageInputTokensAtMost(width: number, height: number): number {
  if (!isImageSide(width) || !isImageSide(height)) throw new RangeError('a picture size for the cost estimate is not usable')
  const byPatches = (Math.ceil(width / IMAGE_PATCH_PX) + 1) * (Math.ceil(height / IMAGE_PATCH_PX) + 1)
  const byPixels = Math.ceil((width * height) / IMAGE_PIXELS_FOR_A_TOKEN)
  return Math.max(byPatches, byPixels) + IMAGE_FRAMING_TOKENS
}

/** The input tokens to count for every picture of a request. Throws a RangeError for anything but a short list of usable sizes. */
function imageTokensFor(images: unknown): number {
  if (images === undefined) return 0
  if (!Array.isArray(images) || images.length > MAKER_IMAGES_AT_MOST) {
    throw new RangeError('the pictures for the cost estimate are not a list the Mod Maker may send')
  }
  let tokens = 0
  for (let at = 0; at < images.length; at += 1) {
    const image: unknown = images[at]
    if (typeof image !== 'object' || image === null) throw new RangeError('a picture for the cost estimate is not usable')
    const { width, height } = image as { width?: unknown; height?: unknown }
    tokens += imageInputTokensAtMost(width as number, height as number)
  }
  return tokens
}

/**
 * The most a request can cost, in whole cents rounded up: three input tokens for every character of the
 * prompt, 256 more for the framing, and every allowed output token used. A picture sent with the request
 * (`images`, the width and height of each in pixels) adds its own bound, see imageInputTokensAtMost; a list
 * of more pictures than a request may carry, or a size that is not usable, throws a RangeError too. `promptChars` is the length of
 * everything sent, the system prompt and every turn, counted as a JavaScript string counts it (UTF-16
 * units). Throws a RangeError for a model that is not allowed or a number that is negative or not
 * finite, so a bad number can never read as "costs nothing".
 * A token is one byte or more, and a character is three bytes at most, so text of any language is not
 * billed above this. Nothing here counts cache writes: what was really used is charged when the call
 * is settled, whatever was reserved.
 */
export function estimateMaxCostCents(
  model: MakerAllowedModel,
  promptChars: number,
  maxOutputTokens: number,
  images?: readonly { width: number; height: number }[]
): number {
  if (!isMakerAllowedModel(model)) throw new RangeError('the model is not one the Mod Maker may use')
  for (const value of [promptChars, maxOutputTokens]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > COUNT_AT_MOST) {
      throw new RangeError('a size for the cost estimate is not a usable number')
    }
  }
  return centsFor(PRICES[model], {
    inputTokens: Math.ceil(promptChars) * TOKENS_PER_CHAR_AT_MOST + FRAMING_TOKENS + imageTokensFor(images),
    outputTokens: Math.ceil(maxOutputTokens),
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0
  })
}

/** What the tokens used cost, in whole cents rounded up. Throws a RangeError for a model or a count it cannot trust. */
export function calculateUsageCostCents(model: MakerAllowedModel, usage: MakerUsage): number {
  if (!isMakerAllowedModel(model)) throw new RangeError('the model is not one the Mod Maker may use')
  if (!isUsage(usage)) throw new RangeError('the token counts are not usable numbers')
  return centsFor(PRICES[model], usage)
}

/** What the budget file holds. A project's total is kept apart from the months, so the per-mod cap never resets. */
interface Ledger {
  months: Map<string, number> // UTC YYYY-MM -> cents billed in that month
  projects: Map<string, number> // project id -> cents billed over its whole life
  pending: BudgetReservation[] // reserved and not yet settled; counted in both totals
}

type Loaded = { kind: 'ok'; ledger: Ledger } | { kind: 'damaged' }

function budgetFile(deps: BudgetDeps): string {
  return join(deps.paths.stateDir, FILE_NAME)
}

/** The current UTC month, or null when the clock gives nothing usable. */
function monthNow(deps: BudgetDeps): string | null {
  try {
    const now = deps.clock.now()
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null
    const key = now.toISOString().slice(0, 7)
    return MONTH_KEY.test(key) ? key : null
  } catch {
    return null
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A map of names to whole cents, or null when any name or amount is not what this file writes. */
function centsMap(value: unknown, name: RegExp): Map<string, number> | null {
  if (!isPlainObject(value)) return null
  const map = new Map<string, number>()
  for (const [key, cents] of Object.entries(value)) {
    if (!name.test(key) || !isCount(cents)) return null
    map.set(key, cents)
  }
  return map
}

function pendingList(value: unknown): BudgetReservation[] | null {
  if (!Array.isArray(value) || value.length > PENDING_AT_MOST) return null
  const list: BudgetReservation[] = []
  const ids = new Set<string>()
  for (const item of value as unknown[]) {
    if (!isPlainObject(item) || Object.keys(item).length !== 5) return null
    const { id, monthKey, projectId, model, reservedCents } = item
    if (typeof id !== 'string' || !RESERVATION_ID.test(id) || ids.has(id)) return null
    if (typeof monthKey !== 'string' || !MONTH_KEY.test(monthKey)) return null
    if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) return null
    if (!isMakerAllowedModel(model) || !isCount(reservedCents)) return null
    ids.add(id)
    list.push({ id, monthKey, projectId, model, reservedCents })
  }
  return list
}

/** The ledger a text holds, or null when the text is anything but a file this module wrote. */
function parseLedger(text: string): Ledger | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || Object.keys(parsed).sort().join() !== 'months,pending,projects,version') return null
  if (parsed['version'] !== FILE_VERSION) return null
  const months = centsMap(parsed['months'], MONTH_KEY)
  const projects = centsMap(parsed['projects'], PROJECT_ID)
  const pending = pendingList(parsed['pending'])
  if (months === null || projects === null || pending === null) return null
  return { months, projects, pending }
}

/**
 * The bytes of the budget file, read through one read-only handle, or null when what was opened is not
 * the plain file that was looked at, is over the size limit, or does not hold exactly the bytes its size
 * says. The size is checked before any memory is taken for it, and the handle is always closed.
 */
async function readLedgerBytes(file: string, seen: { dev: bigint; ino: bigint }): Promise<Uint8Array | null> {
  const handle = await openForRead(file)
  try {
    const { size, identity } = handle
    if (!Number.isSafeInteger(size) || size < 0 || size > FILE_BYTES_AT_MOST) return null
    // The path is opened after it was looked at, so the two must be one file: a link or another file put
    // there in between is not read. A file system that gives no file number (0) cannot be compared, so
    // nothing is read from it: the same answer the write gate gives (safety/gate.ts).
    if (identity === undefined || identity.isFile !== true) return null
    if (seen.ino === 0n || identity.ino === 0n) return null
    if (identity.dev !== seen.dev || identity.ino !== seen.ino) return null
    // One byte more than the size is asked for, so a file that grew since it was opened is seen.
    const bytes = new Uint8Array(size + 1)
    const count = await handle.read(bytes, 0, size + 1)
    return count === size ? bytes.subarray(0, size) : null
  } finally {
    await handle.close()
  }
}

/** No file is a clean start. Anything else that is not a readable, plain, well-formed budget file is 'damaged'. */
async function load(deps: BudgetDeps): Promise<Loaded> {
  const file = budgetFile(deps)
  try {
    let info
    try {
      info = await lstat(file, { bigint: true })
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      return missing ? { kind: 'ok', ledger: { months: new Map(), projects: new Map(), pending: [] } } : { kind: 'damaged' }
    }
    if (info.isSymbolicLink() || !info.isFile() || info.size > BigInt(FILE_BYTES_AT_MOST)) return { kind: 'damaged' }
    const bytes = await readLedgerBytes(file, info)
    if (bytes === null) return { kind: 'damaged' }
    const ledger = parseLedger(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return ledger === null ? { kind: 'damaged' } : { kind: 'ok', ledger }
  } catch {
    return { kind: 'damaged' }
  }
}

function monthSpent(ledger: Ledger, monthKey: string): number {
  let cents = ledger.months.get(monthKey) ?? 0
  for (const held of ledger.pending) if (held.monthKey === monthKey) cents += held.reservedCents
  return cents
}

function projectSpent(ledger: Ledger, projectId: string): number {
  let cents = ledger.projects.get(projectId) ?? 0
  for (const held of ledger.pending) if (held.projectId === projectId) cents += held.reservedCents
  return cents
}

function summaryOf(ledger: Ledger, monthKey: string): MakerBudgetSummary {
  const spent = monthSpent(ledger, monthKey)
  return {
    monthKey,
    monthlyCapCents: MAKER_MONTHLY_CAP_CENTS,
    monthlySpentCents: spent,
    monthlyRemainingCents: Math.max(0, MAKER_MONTHLY_CAP_CENTS - spent),
    perModCapCents: MAKER_PER_MOD_CAP_CENTS,
    monthlyCapReached: spent >= MAKER_MONTHLY_CAP_CENTS,
    damaged: false
  }
}

/** What is said when the file, or the clock, cannot be trusted: nothing left to spend. */
function damagedSummary(monthKey: string | null): MakerBudgetSummary {
  return {
    monthKey: monthKey ?? '0000-00',
    monthlyCapCents: MAKER_MONTHLY_CAP_CENTS,
    monthlySpentCents: 0,
    monthlyRemainingCents: 0,
    perModCapCents: MAKER_PER_MOD_CAP_CENTS,
    monthlyCapReached: false,
    damaged: true
  }
}

function addCents(map: Map<string, number>, key: string, cents: number): void {
  if (cents > 0 || map.has(key)) map.set(key, (map.get(key) ?? 0) + cents)
}

/** Counts a held reservation as billed in full. */
function billInFull(ledger: Ledger, held: BudgetReservation): void {
  addCents(ledger.months, held.monthKey, held.reservedCents)
  addCents(ledger.projects, held.projectId, held.reservedCents)
}

/** The file's text: this month and the eleven newest others. A dropped month takes no project total with it. */
function serialize(ledger: Ledger, monthKey: string): string {
  const others = [...ledger.months.keys()].filter((key) => key !== monthKey).sort()
  const kept = [...others.slice(-(MONTHS_KEPT - 1)), monthKey].filter((key) => ledger.months.has(key)).sort()
  return JSON.stringify({
    version: FILE_VERSION,
    months: Object.fromEntries(kept.map((key) => [key, ledger.months.get(key)])),
    projects: Object.fromEntries([...ledger.projects].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    pending: ledger.pending
  })
}

/** Writes the ledger through the gate. False when it is too big, or the gate did not plainly say done. */
async function save(deps: BudgetDeps, ledger: Ledger, monthKey: string): Promise<boolean> {
  try {
    const data = serialize(ledger, monthKey)
    if (Buffer.byteLength(data, 'utf8') > FILE_BYTES_AT_MOST) return false
    const result = await deps.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        { op: 'mkdir', path: deps.paths.stateDir },
        { op: 'write', path: budgetFile(deps), data, mode: 'replace' }
      ]
    })
    return result?.status === 'done'
  } catch {
    return false
  }
}

// One task at a time for each budget file, so two clicks cannot both read the same total and both pass a cap.
const queues = new Map<string, Promise<void>>()

/**
 * The name one budget file waits in line under. Windows reads `C:\State` and `c:\state\` as one folder,
 * so the path is made whole, loses any slash at its end, and is put in small letters. Two files that
 * differ only in capitals share a line on a disk that tells them apart, which only makes one wait.
 */
function lineKey(file: string): string {
  return resolve(file).replace(/[\\/]+$/, '').toLowerCase()
}

function oneAtATime<T>(file: string, task: () => Promise<T>): Promise<T> {
  const key = lineKey(file)
  const before = queues.get(key) ?? Promise.resolve() // never rejects: see `after`
  const result = before.then(task)
  const after = result.then(
    () => undefined,
    () => undefined
  )
  queues.set(key, after)
  void after.then(() => {
    if (queues.get(key) === after) queues.delete(key)
  })
  return result
}

export async function readBudgetSummary(
  deps: BudgetDeps,
  projectId?: string
): Promise<{ summary: MakerBudgetSummary; projectSpentCents: number }> {
  // With a file or a clock that cannot be trusted, a project is shown as having used all it may.
  const blocked = (monthKey: string | null) => ({
    summary: damagedSummary(monthKey),
    projectSpentCents: MAKER_PER_MOD_CAP_CENTS
  })
  try {
    return await oneAtATime(budgetFile(deps), async () => {
      const monthKey = monthNow(deps)
      const loaded = await load(deps)
      if (monthKey === null || loaded.kind === 'damaged') return blocked(monthKey)
      const known = typeof projectId === 'string' && PROJECT_ID.test(projectId)
      return {
        summary: summaryOf(loaded.ledger, monthKey),
        projectSpentCents: known ? projectSpent(loaded.ledger, projectId) : 0
      }
    })
  } catch {
    return blocked(null)
  }
}

export async function reserveBudget(
  deps: BudgetDeps,
  input: {
    projectId: string
    model: MakerAllowedModel
    promptChars: number
    maxOutputTokens: number
    /** The width and height in pixels of every picture sent with the request. Left out for a request of text alone. */
    images?: readonly { width: number; height: number }[]
  }
): Promise<ReserveResult> {
  try {
    return await oneAtATime(budgetFile(deps), async (): Promise<ReserveResult> => {
      const monthKey = monthNow(deps)
      const loaded = await load(deps)
      // A damaged file is left exactly as it is: nothing below writes.
      if (monthKey === null || loaded.kind === 'damaged') {
        return { ok: false, why: 'budget-damaged', summary: damagedSummary(monthKey) }
      }
      const { ledger } = loaded
      const summary = summaryOf(ledger, monthKey)

      let reservedCents: number
      try {
        const { projectId, model, promptChars, maxOutputTokens, images } = input
        const usable =
          typeof projectId === 'string' &&
          PROJECT_ID.test(projectId) &&
          Number.isInteger(promptChars) &&
          Number.isInteger(maxOutputTokens) &&
          maxOutputTokens >= 1
        if (!usable) return { ok: false, why: 'invalid-request', summary }
        reservedCents = estimateMaxCostCents(model, promptChars, maxOutputTokens, images)
      } catch {
        return { ok: false, why: 'invalid-request', summary }
      }
      if (!isCount(reservedCents)) return { ok: false, why: 'invalid-request', summary }

      if (summary.monthlySpentCents + reservedCents > MAKER_MONTHLY_CAP_CENTS) {
        return { ok: false, why: 'monthly-cap-reached', summary }
      }
      if (projectSpent(ledger, input.projectId) + reservedCents > MAKER_PER_MOD_CAP_CENTS) {
        return { ok: false, why: 'per-mod-cap-reached', summary }
      }

      // A call cut off by a crash leaves its reservation here. The list stays short: the oldest is billed in full.
      while (ledger.pending.length >= PENDING_AT_MOST) billInFull(ledger, ledger.pending.shift()!)
      const reservation: BudgetReservation = {
        id: randomUUID(),
        monthKey,
        projectId: input.projectId,
        model: input.model,
        reservedCents
      }
      ledger.pending.push(reservation)
      if (!(await save(deps, ledger, monthKey))) return { ok: false, why: 'write-failed', summary }

      // The gate's "done" is not trusted: the reservation counts only once the file on the disk holds it.
      const stored = await load(deps)
      if (stored.kind === 'damaged') return { ok: false, why: 'write-failed', summary: damagedSummary(monthKey) }
      const held = stored.ledger.pending.find((one) => one.id === reservation.id)
      if (held === undefined || held.reservedCents !== reservedCents || held.projectId !== reservation.projectId) {
        return { ok: false, why: 'write-failed', summary: summaryOf(stored.ledger, monthKey) }
      }
      return { ok: true, reservation: { ...reservation }, summary: summaryOf(stored.ledger, monthKey) }
    })
  } catch {
    return { ok: false, why: 'write-failed', summary: damagedSummary(monthNow(deps)) }
  }
}

/**
 * Ends a reservation. What is charged comes from the reservation as the file holds it, never from the
 * one passed in. A reservation the file no longer holds was settled before, so a second settle changes
 * nothing. When the write fails the reservation stays held, which counts it in full.
 * The charge is what the tokens used cost, and it is not held down to what was reserved or to a cap:
 * when a call cost more (cache writes), the file says so, and the caps then stop the next call.
 */
export async function settleBudget(
  deps: BudgetDeps,
  reservation: BudgetReservation,
  outcome: { billed: false } | { billed: true; usage?: MakerUsage }
): Promise<MakerBudgetSummary> {
  try {
    return await oneAtATime(budgetFile(deps), async () => {
      const monthKey = monthNow(deps)
      const loaded = await load(deps)
      if (monthKey === null || loaded.kind === 'damaged') return damagedSummary(monthKey)
      const { ledger } = loaded
      const before = summaryOf(ledger, monthKey)
      const id: unknown = (reservation as { id?: unknown } | null)?.id
      const at = ledger.pending.findIndex((one) => one.id === id)
      if (at === -1) return before
      const held = ledger.pending[at]!

      let cents = held.reservedCents // billed with no usable count: all that was reserved
      if (isPlainObject(outcome) && outcome['billed'] === false) {
        cents = 0
      } else if (isPlainObject(outcome) && outcome['billed'] === true && outcome['usage'] !== undefined) {
        try {
          cents = calculateUsageCostCents(held.model, outcome['usage'] as MakerUsage)
        } catch {
          cents = held.reservedCents
        }
      }

      ledger.pending.splice(at, 1)
      // Billed to the month the call was made in, and to the project for good.
      addCents(ledger.months, held.monthKey, cents)
      addCents(ledger.projects, held.projectId, cents)
      if (!(await save(deps, ledger, monthKey))) return before
      const stored = await load(deps)
      return stored.kind === 'damaged' ? damagedSummary(monthKey) : summaryOf(stored.ledger, monthKey)
    })
  } catch {
    return damagedSummary(monthNow(deps))
  }
}
