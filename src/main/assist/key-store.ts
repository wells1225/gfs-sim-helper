// The only file that holds the API key in the clear, decrypts it, or hands it to the network
// (contracts.md, section 8). Nothing here logs, and nothing here throws: an error can carry the key
// in its text, so every error is dropped and the caller gets one of a fixed set of answers.
import Anthropic from '@anthropic-ai/sdk'
import type { KeySetResult, KeyStatus } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import { isMakerAllowedModel } from '../maker/budget.ts'
import type {
  AssistMessage,
  AssistReply,
  KeyStoreDeps,
  MakerFailReason,
  MakerMessage,
  MakerReply,
  MakerTurn,
  MakerUsage
} from '../ports.ts'

type FailReason = Extract<AssistReply, { status: 'failed' }>['why']

const FILE_VERSION = 1 // first byte of key.bin; the bytes from safeStorage.encryptString follow
const KEY_FILE_BYTES_AT_MOST = 64 * 1024
const KEY_CHARS_AT_MOST = 512
const USABLE_KEY = /^[\x21-\x7e]+$/ // what a request header can carry: no white space, no control characters

const API_URL = 'https://api.anthropic.com' // fixed here, so ANTHROPIC_BASE_URL cannot send the key elsewhere
const API_VERSION = '2026-10-21' // what SDK 1.13.0 sends; fixed here, so the environment cannot change it
const TIMEOUT_MS = 60_000
const RETRIES = 1
const ANSWER_TOKENS_AT_MOST = 4096
// Haiku 5.5 and Sonnet 5.5 think before they answer, and thinking counts toward max_tokens.
// Without this room a short answer budget can be used up before any text is written.
const THINKING_TOKENS = 2048

const FAIL_REASONS: readonly FailReason[] = ['no-key', 'key-rejected', 'declined', 'offline', 'limit-reached', 'error']

// The Mod Maker (docs/plan/v0.4.0-mod-maker.md). Its token limit is sent as it is, with nothing added:
// budget.ts reserves the cost of exactly this many output tokens before the call.
const MAKER_TIMEOUT_MS = 180_000
// Never raised: budget.ts reserves the cost of one request, and a retry would send a second paid one on it.
const MAKER_RETRIES = 0
const MAKER_TOKENS_AT_MOST = 16_384
const MAKER_TURNS_AT_MOST = 10
const MAKER_EFFORTS: readonly NonNullable<MakerMessage['effort']>[] = ['low', 'medium', 'high']
const MAKER_FAIL_REASONS: readonly MakerFailReason[] = [...FAIL_REASONS, 'cut-off']

function failed(why: FailReason): AssistReply {
  return { status: 'failed', why }
}

function isUsableKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= KEY_CHARS_AT_MOST && USABLE_KEY.test(key)
}

function canEncrypt(deps: KeyStoreDeps): boolean {
  try {
    return deps.safeStorage.isEncryptionAvailable() === true
  } catch {
    return false
  }
}

/** The bytes for key.bin, or null when safeStorage did not really encrypt the key. */
function seal(deps: KeyStoreDeps, key: string): Uint8Array | null {
  try {
    const encrypted = Buffer.from(deps.safeStorage.encryptString(key))
    if (encrypted.length === 0 || encrypted.includes(Buffer.from(key, 'utf8'))) return null
    return Buffer.concat([Buffer.from([FILE_VERSION]), encrypted])
  } catch {
    return null
  }
}

/** The stored key, or null when there is no file, it is not ours, or it does not decrypt. Never writes. */
async function readStoredKey(deps: KeyStoreDeps): Promise<string | null> {
  try {
    const file = await readKeyFile(deps.paths.keyFile)
    if (file === null || file.length < 2 || file[0] !== FILE_VERSION) return null
    const key = deps.safeStorage.decryptString(file.subarray(1))
    return isUsableKey(key) ? key : null
  } catch {
    return null
  }
}

/** The file's bytes, or null when it is over the limit. The size is checked before anything is read. */
async function readKeyFile(path: string): Promise<Buffer | null> {
  const file = await openForRead(path)
  try {
    if (file.size > KEY_FILE_BYTES_AT_MOST) return null
    // Never more than the size seen above, so a file that grows meanwhile cannot fill the memory.
    const bytes = Buffer.alloc(file.size)
    return bytes.subarray(0, await file.read(bytes, 0))
  } finally {
    await file.close()
  }
}

export async function keyStatus(deps: KeyStoreDeps): Promise<KeyStatus> {
  try {
    if (!canEncrypt(deps)) return 'encryption-unavailable'
    return (await readStoredKey(deps)) === null ? 'not-set' : 'set'
  } catch {
    return 'not-set'
  }
}

export async function setKey(deps: KeyStoreDeps, key: string): Promise<KeySetResult> {
  let wanted: string | null = null // the key this call tried to store, if it was usable at all
  try {
    if (!canEncrypt(deps)) return 'encryption-unavailable'
    const trimmed = typeof key === 'string' ? key.trim() : null
    if (isUsableKey(trimmed)) {
      const data = seal(deps, trimmed)
      // Not encrypted, so not stored. A key stored before is still there and still works.
      if (data === null) return (await readStoredKey(deps)) === null ? 'encryption-unavailable' : 'not-saved'
      wanted = trimmed
      await deps.gate.run({
        reason: 'key',
        folderPath: null,
        ops: [{ op: 'write', path: deps.paths.keyFile, data, mode: 'replace' }]
      })
    }
  } catch {
    // Whatever went wrong, the answer below is read back from the disk.
  }
  return storedAfterSet(deps, wanted)
}

/**
 * What the disk holds after a try to store `wanted`. The gate's own answer is not trusted: 'set' is
 * only said when the stored key is the one asked for, and 'not-saved' when another key is still there.
 */
async function storedAfterSet(deps: KeyStoreDeps, wanted: string | null): Promise<KeySetResult> {
  try {
    if (!canEncrypt(deps)) return 'encryption-unavailable'
    const stored = await readStoredKey(deps)
    if (stored === null) return 'not-set'
    return stored === wanted ? 'set' : 'not-saved'
  } catch {
    return 'not-set'
  }
}

export async function clearKey(deps: KeyStoreDeps): Promise<KeyStatus> {
  try {
    await deps.gate.run({ reason: 'key', folderPath: null, ops: [{ op: 'remove', path: deps.paths.keyFile }] })
  } catch {
    // The status below is read back from the disk.
  }
  return keyStatus(deps)
}

function isSendable(message: AssistMessage): boolean {
  return (
    typeof message.model === 'string' &&
    message.model !== '' &&
    typeof message.system === 'string' &&
    typeof message.user === 'string' &&
    message.user !== '' &&
    Number.isInteger(message.maxTokens) &&
    message.maxTokens >= 1
  )
}

/** A reply built again from the fields the contract names, so nothing else a transport returns gets out. */
function knownReply(reply: AssistReply, key: string): AssistReply {
  if (reply.status === 'text') {
    const usable = typeof reply.text === 'string' && reply.text !== '' && !reply.text.includes(key)
    return usable ? { status: 'text', text: reply.text } : failed('error')
  }
  return failed(reply.status === 'failed' && FAIL_REASONS.includes(reply.why) ? reply.why : 'error')
}

export async function sendWithKey(deps: KeyStoreDeps, message: AssistMessage): Promise<AssistReply> {
  try {
    if (!isSendable(message)) return failed('error')
    // Decrypted for this one call and kept nowhere else.
    const key = canEncrypt(deps) ? await readStoredKey(deps) : null
    if (key === null) return failed('no-key')
    const transport = deps.transport ?? anthropicTransport
    const { model, system, user, maxTokens } = message
    return knownReply(await transport(key, { model, system, user, maxTokens }), key)
  } catch {
    return failed('error')
  }
}

/** Reads only the error's class and type, never its message: the message can hold the key or her paths. */
function reasonFor(error: unknown): FailReason {
  if (error instanceof Anthropic.APIConnectionError) return 'offline' // timeouts too
  // HTTP 401: the stored key no longer works. 'no-key' is only for a key that is not stored.
  if (error instanceof Anthropic.AuthenticationError) return 'key-rejected'
  if (error instanceof Anthropic.APIError && error.status === 401) return 'key-rejected'
  if (error instanceof Anthropic.RateLimitError) return 'limit-reached'
  if (error instanceof Anthropic.APIError && (error.status === 402 || error.type === 'billing_error')) {
    return 'limit-reached' // the account is out of credit
  }
  return 'error'
}

/** What the SDK gets when a request is not sent, or is answered with a redirect: an error it does not retry. */
function refused(): Response {
  return new Response(null, { status: 502, headers: { 'x-should-retry': 'false' } })
}

/**
 * The only way the built-in transport reaches the network. The SDK reads ANTHROPIC_CUSTOM_HEADERS and
 * has no option to turn that off, and its fetch follows redirects, so neither is left to the SDK:
 * - a request goes to API_URL and nowhere else,
 * - no redirect is followed: one would carry the message to another host, or the key along on this one,
 * - no header from the SDK is passed on. The four below are written here, the key from the stored one.
 * A failure of the network itself is thrown on to the SDK, which reports it as a connection error.
 */
export function guardedFetch(apiKey: string): typeof fetch {
  return async (input, init) => {
    let url: string
    let request: RequestInit
    try {
      if (typeof input !== 'string' && !(input instanceof URL)) return refused()
      const address = new URL(input)
      if (address.origin !== API_URL || address.username !== '' || address.password !== '') return refused()
      if (init?.method !== 'POST' || typeof init.body !== 'string') return refused()
      url = address.href
      request = {
        method: 'POST',
        body: init.body,
        redirect: 'manual',
        headers: {
          accept: 'application/json',
          'anthropic-version': API_VERSION,
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json'
        },
        ...(init.signal ? { signal: init.signal } : {}) // the SDK's timeout
      }
    } catch {
      return refused()
    }
    // Looked up at the time of the call: the SDK is given this function, never the global one.
    const response = await globalThis.fetch(url, request)
    const redirected =
      response.type === 'opaqueredirect' || response.status === 0 || (response.status >= 300 && response.status < 400)
    if (!redirected) return response
    try {
      await response.body?.cancel()
    } catch {
      // Nothing was going to be read from it.
    }
    return refused()
  }
}

/** The default transport: one Messages request, holding the system prompt and the text it was given. */
async function anthropicTransport(apiKey: string, message: AssistMessage): Promise<AssistReply> {
  try {
    const client = new Anthropic({
      apiKey,
      baseURL: API_URL,
      fetch: guardedFetch(apiKey),
      timeout: TIMEOUT_MS,
      maxRetries: RETRIES,
      logLevel: 'off',
      openTelemetry: false
    })
    const reply = await client.messages.create({
      model: message.model,
      max_tokens: Math.min(message.maxTokens, ANSWER_TOKENS_AT_MOST) + THINKING_TOKENS,
      output_config: { effort: 'low' },
      system: message.system,
      messages: [{ role: 'user', content: message.user }]
    })
    // Haiku has no server-side fallback, so a refusal is the final answer for this try.
    if (reply.stop_reason === 'refusal') return failed('declined')
    let text = ''
    for (const block of reply.content) {
      if (block.type === 'text') text += block.text
    }
    text = text.trim()
    return text === '' ? failed('error') : { status: 'text', text }
  } catch (error) {
    return failed(reasonFor(error))
  }
}

function makerFailed(why: MakerFailReason, usage?: MakerUsage): MakerReply {
  return usage === undefined ? { status: 'failed', why } : { status: 'failed', why, usage }
}

/** The message again, holding only the fields the contract names, or null when any of them is not as it must be. */
function sendableMakerMessage(message: MakerMessage): MakerMessage | null {
  if (typeof message !== 'object' || message === null) return null
  const { model, system, messages, maxTokens, effort } = message
  if (!isMakerAllowedModel(model) || typeof system !== 'string') return null
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAKER_TOKENS_AT_MOST) return null
  if (effort !== undefined && !MAKER_EFFORTS.includes(effort)) return null
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAKER_TURNS_AT_MOST) return null
  const turns: MakerTurn[] = []
  for (let i = 0; i < messages.length; i += 1) {
    const turn: unknown = messages[i]
    if (typeof turn !== 'object' || turn === null) return null
    const { role, content } = turn as Partial<MakerTurn>
    // The first turn is hers, and they take turns after it. The last is hers again, checked below.
    if (role !== (i % 2 === 0 ? 'user' : 'assistant')) return null
    if (typeof content !== 'string' || content === '') return null
    turns.push({ role, content })
  }
  if (turns[turns.length - 1]!.role !== 'user') return null
  return { model, system, messages: turns, maxTokens, effort: effort ?? 'medium' }
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * The token counts as whole numbers, or undefined when a count cannot be trusted. A missing cache count
 * is 0. A bad count is never turned into 0: with no usage the caller charges all it reserved.
 */
function makerUsage(
  input: unknown,
  output: unknown,
  cacheCreation: unknown,
  cacheRead: unknown
): MakerUsage | undefined {
  const usage = {
    inputTokens: input,
    outputTokens: output,
    cacheCreationInputTokens: cacheCreation ?? 0,
    cacheReadInputTokens: cacheRead ?? 0
  }
  return Object.values(usage).every(isTokenCount) ? (usage as MakerUsage) : undefined
}

function knownMakerUsage(usage: unknown): MakerUsage | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const u = usage as Record<string, unknown>
  // Each count must be there: only what the API sends may be left out, and makerUsage has read that already.
  if (u['cacheCreationInputTokens'] === undefined || u['cacheReadInputTokens'] === undefined) return undefined
  return makerUsage(u['inputTokens'], u['outputTokens'], u['cacheCreationInputTokens'], u['cacheReadInputTokens'])
}

/** A reply built again from the fields the contract names, so nothing else a transport returns gets out. */
function knownMakerReply(reply: MakerReply, key: string): MakerReply {
  if (typeof reply !== 'object' || reply === null) return makerFailed('error')
  const usage = knownMakerUsage(reply.usage)
  if (reply.status === 'text') {
    const usable = typeof reply.text === 'string' && reply.text !== '' && !reply.text.includes(key)
    // Text with no usage it can trust is not handed on: there would be nothing to charge it by.
    return usable && usage !== undefined ? { status: 'text', text: reply.text, usage } : makerFailed('error', usage)
  }
  const known = reply.status === 'failed' && MAKER_FAIL_REASONS.includes(reply.why)
  return makerFailed(known ? reply.why : 'error', usage)
}

export async function generateWithKey(deps: KeyStoreDeps, message: MakerMessage): Promise<MakerReply> {
  try {
    const sendable = sendableMakerMessage(message)
    if (sendable === null) return makerFailed('error')
    // Decrypted for this one call and kept nowhere else.
    const key = canEncrypt(deps) ? await readStoredKey(deps) : null
    if (key === null) return makerFailed('no-key')
    const transport = deps.makerTransport ?? anthropicMakerTransport
    return knownMakerReply(await transport(key, sendable), key)
  } catch {
    return makerFailed('error')
  }
}

/**
 * The same reading of an error as reasonFor, but a request that timed out is 'error', not 'offline':
 * it was sent, so it may have been billed, and 'offline' is kept for a request that got no answer at all.
 */
function makerReasonFor(error: unknown): MakerFailReason {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'error'
  return reasonFor(error)
}

/**
 * The text of a finished reply, or null when its content is not a list of blocks, a block is not a
 * plain object with a type that is a word, or a text block holds no text. Nothing is guessed: with
 * one part that cannot be read, no part of the reply is an answer.
 */
function makerText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  let text = ''
  for (let i = 0; i < content.length; i += 1) {
    const block: unknown = content[i]
    if (block === null || typeof block !== 'object' || Array.isArray(block)) return null
    const { type, text: part } = block as { type?: unknown; text?: unknown }
    if (typeof type !== 'string' || type === '') return null
    if (type !== 'text') continue // thinking and the like are left out
    if (typeof part !== 'string') return null
    text += part
  }
  return text
}

/**
 * The Mod Maker's default transport: one Messages request, never streamed and never sent again, with
 * the turns it was given. Once the token counts are read they are reported whatever happens after.
 */
async function anthropicMakerTransport(apiKey: string, message: MakerMessage): Promise<MakerReply> {
  let answered = false
  let usage: MakerUsage | undefined
  try {
    const client = new Anthropic({
      apiKey,
      baseURL: API_URL,
      fetch: guardedFetch(apiKey),
      timeout: MAKER_TIMEOUT_MS,
      maxRetries: MAKER_RETRIES,
      logLevel: 'off',
      openTelemetry: false
    })
    const reply = await client.messages.create({
      model: message.model,
      max_tokens: Math.min(message.maxTokens, MAKER_TOKENS_AT_MOST), // nothing added: see MAKER_TOKENS_AT_MOST
      output_config: { effort: message.effort ?? 'medium' },
      system: message.system,
      messages: message.messages.map(({ role, content }) => ({ role, content }))
    })
    answered = true
    const counts = reply.usage
    usage = makerUsage(
      counts?.input_tokens,
      counts?.output_tokens,
      counts?.cache_creation_input_tokens,
      counts?.cache_read_input_tokens
    )
    // Code that stops part way is never handed on as an answer. The tokens it used are still reported.
    if (reply.stop_reason === 'max_tokens' || reply.stop_reason === 'model_context_window_exceeded') {
      return makerFailed('cut-off', usage)
    }
    if (reply.stop_reason === 'refusal') return makerFailed('declined', usage)
    // Only an answer the model itself ended is whole. Any other stop is not one this request can have.
    if (reply.stop_reason !== 'end_turn') return makerFailed('error', usage)
    const whole = makerText(reply.content)
    if (whole === null) return makerFailed('error', usage)
    const text = whole.trim()
    if (text === '' || text.includes(apiKey) || usage === undefined) return makerFailed('error', usage)
    return { status: 'text', text, usage }
  } catch (error) {
    // An answer came back, so the request was billed: what went wrong after that is a plain error.
    return answered ? makerFailed('error', usage) : makerFailed(makerReasonFor(error))
  }
}
