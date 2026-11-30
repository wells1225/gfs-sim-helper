// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type {
  AssistMessage,
  AssistReply,
  Gate,
  GateResult,
  KeyStoreDeps,
  MakerImageBlock,
  MakerMessage,
  MakerReply,
  MakerUsage,
  MakerVisionMessage,
  SafeStorageLike,
  WriteRequest
} from '../ports.ts'
import { encodePng } from '../studio3d/package/png.ts'
import {
  MAKER_IMAGE_BYTES_AT_MOST,
  clearKey,
  generateVisionWithKey,
  generateWithKey,
  guardedFetch,
  keyStatus,
  sendWithKey,
  setKey
} from './key-store.ts'

// The real reader, with a note of every file opened and how many bytes were read from it.
const reads = vi.hoisted(() => ({ opened: [] as { file: string; size: number; bytesRead: number; closed: boolean }[] }))
vi.mock('../fs-read.ts', async (original) => {
  const real = await original<typeof import('../fs-read.ts')>()
  return {
    ...real,
    async openForRead(file: string) {
      const handle = await real.openForRead(file)
      const note = { file, size: handle.size, bytesRead: 0, closed: false }
      reads.opened.push(note)
      return {
        size: handle.size,
        async read(buffer: Uint8Array, position: number, length?: number) {
          const count = await handle.read(buffer, position, length)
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

// A made-up value. It is not shaped like a real key on purpose.
const KEY = 'FAKE-KEY-not-real-0123456789-abcdefghij'
const OTHER_KEY = 'FAKE-KEY-second-one-9876543210-zyxwvuts'

const MESSAGE: AssistMessage = {
  model: 'claude-haiku-5-5',
  system: 'Answer in plain words for a player who is not technical.',
  user: '  Game version 1.118\r\nMods/Ünïcode mod.package\n\n(list cut)\n ',
  maxTokens: 1024
}

const MASK = 0x5a
const SEAL_MARK = [0xfa, 0xce]

interface FakeSafeStorage extends SafeStorageLike {
  available: boolean
  encryptFails: boolean
  decryptFails: boolean
  writesClearText: boolean
  encrypted: string[]
}

/** Not the identity: every byte is masked, so the stored bytes never hold the text in the clear. */
function fakeSafeStorage(): FakeSafeStorage {
  const storage: FakeSafeStorage = {
    available: true,
    encryptFails: false,
    decryptFails: false,
    writesClearText: false,
    encrypted: [],
    isEncryptionAvailable: () => storage.available,
    encryptString(text) {
      if (storage.encryptFails) throw new Error(`could not encrypt ${text}`)
      storage.encrypted.push(text)
      const plain = Buffer.from(text, 'utf8')
      if (storage.writesClearText) return plain
      return Uint8Array.from([...SEAL_MARK, ...plain.map((byte) => byte ^ MASK)])
    },
    decryptString(data) {
      if (storage.decryptFails) throw new Error('could not decrypt')
      if (data[0] !== SEAL_MARK[0] || data[1] !== SEAL_MARK[1]) throw new Error('not sealed by this fake')
      return Buffer.from(data.subarray(2).map((byte) => byte ^ MASK)).toString('utf8')
    }
  }
  return storage
}

interface FakeGate extends Gate {
  requests: WriteRequest[]
  answer: GateResult | 'throw' | null
}

/** Records every request and really writes and removes, so the key store reads back what it stored. */
function fakeGate(): FakeGate {
  const gate: FakeGate = {
    requests: [],
    answer: null,
    async run(request) {
      gate.requests.push(request)
      if (gate.answer === 'throw') throw new Error('gate broke')
      if (gate.answer) return gate.answer
      for (const op of request.ops) {
        if (op.op === 'write') {
          await mkdir(dirname(op.path), { recursive: true })
          await writeFile(op.path, op.data)
        } else if (op.op === 'remove') {
          await rm(op.path, { recursive: true, force: true })
        } else {
          throw new Error(`the key store may not ask for ${op.op}`)
        }
      }
      return { status: 'done' }
    }
  }
  return gate
}

type Transport = NonNullable<KeyStoreDeps['transport']>

interface Rig {
  deps: KeyStoreDeps
  gate: FakeGate
  safeStorage: FakeSafeStorage
  transport: ReturnType<typeof vi.fn<Transport>>
  keyFile: string
}

let tmp: string
let output: string[]

function rig(reply: AssistReply = { status: 'text', text: 'It is probably an old script mod.' }): Rig {
  const paths = appPaths({ localAppData: join(tmp, 'Local'), desktopDir: join(tmp, 'Desktop') })
  const gate = fakeGate()
  const safeStorage = fakeSafeStorage()
  const transport = vi.fn<Transport>(async () => reply)
  return { deps: { gate, paths, safeStorage, transport }, gate, safeStorage, transport, keyFile: paths.keyFile }
}

/** Every piece of text in a value: strings, bytes read as text, and what an Error carries. */
function textIn(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return `${Buffer.from(value).toString('utf8')} ${Buffer.from(value).toString('latin1')}`
  if (value === null || typeof value !== 'object') return String(value)
  if (seen.has(value)) return ''
  seen.add(value)
  const parts: unknown[] = Array.isArray(value) ? value : Object.entries(value).flat()
  if (value instanceof Error) parts.push(value.message, value.stack, value.cause)
  return parts.map((part) => textIn(part, seen)).join(' ')
}

function expectNoKey(value: unknown, key = KEY): void {
  expect(textIn(value).includes(key)).toBe(false)
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'sims-helper-key-'))
  output = []
  reads.opened = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(textIn(args))
    })
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream)
    vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      output.push(textIn(chunk))
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof stream.write)
  }
  // No test may reach the network. A test of the built-in transport puts its own fake here.
  vi.stubGlobal('fetch', async () => {
    throw new Error('a key-store test tried to use the network')
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(tmp, { recursive: true, force: true })
})

describe('storing the key', () => {
  it('starts as not-set and asks the gate for nothing', async () => {
    const { deps, gate } = rig()

    expect(await keyStatus(deps)).toBe('not-set')
    expect(gate.requests).toEqual([])
  })

  it('sets, reports and clears the key', async () => {
    const { deps, keyFile } = rig()

    expect(await setKey(deps, KEY)).toBe('set')
    expect(await keyStatus(deps)).toBe('set')
    expect((await readFile(keyFile)).length).toBeGreaterThan(1)

    expect(await clearKey(deps)).toBe('not-set')
    expect(await keyStatus(deps)).toBe('not-set')
    await expect(readFile(keyFile)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('writes one replace op to the key file through the gate, with reason key', async () => {
    const { deps, gate, keyFile } = rig()

    await setKey(deps, KEY)

    expect(gate.requests).toHaveLength(1)
    const request = gate.requests[0]!
    expect(request).toMatchObject({ reason: 'key', folderPath: null })
    expect(request.ops).toHaveLength(1)
    expect(request.ops[0]).toMatchObject({ op: 'write', path: keyFile, mode: 'replace' })
  })

  it('writes a version byte and then the encrypted bytes, never the key in the clear', async () => {
    const { deps, gate, safeStorage, keyFile } = rig()

    await setKey(deps, KEY)

    const file = await readFile(keyFile)
    expect(file[0]).toBe(1)
    expect(safeStorage.decryptString(file.subarray(1))).toBe(KEY)
    expect(file.includes(Buffer.from(KEY, 'utf8'))).toBe(false)
    expectNoKey(gate.requests)
  })

  it('removes the key file with one remove op', async () => {
    const { deps, gate, keyFile } = rig()
    await setKey(deps, KEY)
    gate.requests.length = 0

    await clearKey(deps)

    expect(gate.requests).toEqual([{ reason: 'key', folderPath: null, ops: [{ op: 'remove', path: keyFile }] }])
  })

  it('trims the key before it stores it', async () => {
    const { deps, safeStorage } = rig()

    expect(await setKey(deps, `  ${KEY}\r\n`)).toBe('set')

    expect(safeStorage.encrypted).toEqual([KEY])
  })

  it('replaces a stored key with a new one', async () => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)

    expect(await setKey(deps, OTHER_KEY)).toBe('set')
    await sendWithKey(deps, MESSAGE)

    expect(transport.mock.calls[0]![0]).toBe(OTHER_KEY)
  })

  it.each([
    ['an empty key', ''],
    ['only white space', ' \t\r\n '],
    ['white space inside', 'FAKE KEY'],
    ['a line break inside', 'FAKE\nKEY'],
    ['more than 512 characters', 'k'.repeat(513)],
    ['a character a request header cannot carry', 'FAKE-KEY-é'],
    ['a control character', 'FAKE\u0000KEY'],
    ['something that is not text', { key: KEY } as unknown as string],
    ['nothing at all', undefined as unknown as string]
  ])('refuses %s: not-set with no key stored, not-saved with one', async (_name, bad) => {
    const { deps, gate, safeStorage, transport } = rig()

    expect(await setKey(deps, bad)).toBe('not-set')
    expect(gate.requests).toEqual([])

    await setKey(deps, KEY)
    gate.requests.length = 0
    expect(await setKey(deps, bad)).toBe('not-saved')
    expect(await keyStatus(deps)).toBe('set')
    expect(gate.requests).toEqual([])
    expect(safeStorage.encrypted).toEqual([KEY])

    await sendWithKey(deps, MESSAGE)
    expect(transport.mock.calls[0]![0]).toBe(KEY)
  })

  it('accepts a key of exactly 512 characters', async () => {
    const { deps } = rig()

    expect(await setKey(deps, 'k'.repeat(512))).toBe('set')
  })

  it('stores nothing when encryption is not available', async () => {
    const { deps, gate, safeStorage, keyFile } = rig()
    safeStorage.available = false

    expect(await setKey(deps, KEY)).toBe('encryption-unavailable')
    expect(await keyStatus(deps)).toBe('encryption-unavailable')

    expect(gate.requests).toEqual([])
    expect(safeStorage.encrypted).toEqual([])
    await expect(readFile(keyFile)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stores nothing when the availability check itself throws', async () => {
    const { deps, gate, safeStorage } = rig()
    safeStorage.isEncryptionAvailable = () => {
      throw new Error('no keychain')
    }

    expect(await setKey(deps, KEY)).toBe('encryption-unavailable')
    expect(await keyStatus(deps)).toBe('encryption-unavailable')
    expect(gate.requests).toEqual([])
  })

  it('stores nothing when encrypting throws, and does not pass the error on', async () => {
    const { deps, gate, safeStorage } = rig()
    safeStorage.encryptFails = true // the fake puts the key in its error message

    const result = await setKey(deps, KEY)

    expect(result).toBe('encryption-unavailable')
    expect(gate.requests).toEqual([])
    expectNoKey(output)
  })

  it('stores nothing when the "encrypted" bytes still hold the key in the clear', async () => {
    const { deps, gate, safeStorage } = rig()
    safeStorage.writesClearText = true

    expect(await setKey(deps, KEY)).toBe('encryption-unavailable')
    expect(gate.requests).toEqual([])
  })

  it.each([
    ['refuses', { status: 'refused', refusal: { reason: 'outside-allowed-area', path: 'x' } } as GateResult],
    ['fails', { status: 'failed', opsDone: 0, detail: `disk full while writing ${KEY}` } as GateResult],
    ['throws', 'throw' as const]
  ])('reports what is really on disk when the gate %s', async (_name, answer) => {
    const { deps, gate, transport } = rig()
    gate.answer = answer

    expect(await setKey(deps, KEY)).toBe('not-set')
    expect(await clearKey(deps)).toBe('not-set')

    gate.answer = null
    await setKey(deps, KEY)
    gate.answer = answer
    const result = await setKey(deps, OTHER_KEY)
    expect(result).toBe('not-saved')
    expectNoKey(result, OTHER_KEY)
    expect(await keyStatus(deps)).toBe('set')
    expect(await clearKey(deps)).toBe('set')

    await sendWithKey(deps, MESSAGE)
    expect(transport.mock.calls[0]![0]).toBe(KEY) // the old key is the one still in use
  })

  it('answers set, not not-saved, when the key the gate would not write is the one already stored', async () => {
    const { deps, gate } = rig()
    await setKey(deps, KEY)
    gate.answer = { status: 'refused', refusal: { reason: 'outside-allowed-area', path: 'x' } } as GateResult

    expect(await setKey(deps, KEY)).toBe('set')
  })

  it('answers not-saved when the gate says done but the old key is still what the file holds', async () => {
    const { deps, gate } = rig()
    await setKey(deps, KEY)
    gate.answer = { status: 'done' }

    expect(await setKey(deps, OTHER_KEY)).toBe('not-saved')
  })

  it.each([
    ['encrypting throws', 'encryptFails'],
    ['the "encrypted" bytes still hold the key in the clear', 'writesClearText']
  ] as const)('answers not-saved when %s for a new key and the old one stays stored', async (_name, fault) => {
    const { deps, gate, safeStorage, transport } = rig()
    await setKey(deps, KEY)
    gate.requests.length = 0
    safeStorage[fault] = true

    expect(await setKey(deps, OTHER_KEY)).toBe('not-saved')
    expect(await keyStatus(deps)).toBe('set')
    expect(gate.requests).toEqual([])

    await sendWithKey(deps, MESSAGE)
    expect(transport.mock.calls[0]![0]).toBe(KEY)
    expectNoKey(output)
    expectNoKey(output, OTHER_KEY)
  })

  it('answers not-set, not not-saved, when a new key is refused and the old one no longer decrypts', async () => {
    const { deps, safeStorage } = rig()
    await setKey(deps, KEY)
    safeStorage.decryptFails = true

    expect(await setKey(deps, 'FAKE KEY')).toBe('not-set')
  })

  it.each([
    ['an empty file', Uint8Array.from([])],
    ['a version byte and nothing else', Uint8Array.from([1])],
    ['a version it does not know', Uint8Array.from([2, ...SEAL_MARK, 0x31, 0x32])],
    ['bytes that do not decrypt', Uint8Array.from([1, 0x00, 0x01, 0x02, 0x03])],
    ['a file far too big to be a key', Uint8Array.from([1, ...SEAL_MARK, ...new Array<number>(70_000).fill(0x31)])]
  ])('counts %s as not-set and leaves the file alone', async (_name, bytes) => {
    const { deps, gate, transport, keyFile } = rig()
    await mkdir(dirname(keyFile), { recursive: true })
    await writeFile(keyFile, bytes)

    expect(await keyStatus(deps)).toBe('not-set')
    expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })

    expect(transport).not.toHaveBeenCalled()
    expect(gate.requests).toEqual([])
    expect(Uint8Array.from(await readFile(keyFile))).toEqual(bytes)
  })

  it('refuses a key file over the size limit by its size, without reading it into memory', async () => {
    const { deps, keyFile } = rig()
    await mkdir(dirname(keyFile), { recursive: true })
    await writeFile(keyFile, Uint8Array.from([1, ...SEAL_MARK, ...new Array<number>(70_000).fill(0x31)]))

    expect(await keyStatus(deps)).toBe('not-set')

    expect(reads.opened).toEqual([{ file: keyFile, size: 70_003, bytesRead: 0, closed: true }])
  })

  it('reads a stored key through one bounded read and closes the file', async () => {
    const { deps, keyFile } = rig()
    await setKey(deps, KEY)
    reads.opened = []

    expect(await keyStatus(deps)).toBe('set')

    expect(reads.opened).toHaveLength(1)
    expect(reads.opened[0]).toMatchObject({ file: keyFile, closed: true })
    expect(reads.opened[0]!.bytesRead).toBe(reads.opened[0]!.size)
    expect(reads.opened[0]!.size).toBeLessThan(1024)
  })

  it('counts a stored value that is not a usable key as not-set', async () => {
    const { deps, safeStorage, transport, keyFile } = rig()
    await mkdir(dirname(keyFile), { recursive: true })
    await writeFile(keyFile, Uint8Array.from([1, ...safeStorage.encryptString('two words')]))

    expect(await keyStatus(deps)).toBe('not-set')
    expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('counts a key that stops decrypting as not-set, and keeps the file', async () => {
    const { deps, gate, safeStorage, keyFile } = rig()
    await setKey(deps, KEY)
    const before = await readFile(keyFile)
    gate.requests.length = 0
    safeStorage.decryptFails = true

    expect(await keyStatus(deps)).toBe('not-set')

    expect(gate.requests).toEqual([])
    expect(await readFile(keyFile)).toEqual(before)
  })
})

describe('sending with the key', () => {
  it('answers no-key and calls nothing when no key is stored', async () => {
    const { deps, transport } = rig()

    expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('answers no-key when encryption is not available', async () => {
    const { deps, safeStorage, transport } = rig()
    await setKey(deps, KEY)
    safeStorage.available = false

    expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('hands the transport the key and the message exactly as given, once', async () => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)

    const reply = await sendWithKey(deps, MESSAGE)

    expect(reply).toEqual({ status: 'text', text: 'It is probably an old script mod.' })
    expect(transport).toHaveBeenCalledTimes(1)
    const [apiKey, sent] = transport.mock.calls[0]!
    expect(apiKey).toBe(KEY)
    expect(sent).toEqual(MESSAGE)
    expect(Buffer.from(sent.user, 'utf8').equals(Buffer.from(MESSAGE.user, 'utf8'))).toBe(true)
  })

  it('passes on only the four fields of the message', async () => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)

    await sendWithKey(deps, { ...MESSAGE, extra: 'C:\\Users\\Lila\\saves' } as AssistMessage)

    expect(transport.mock.calls[0]![1]).toEqual(MESSAGE)
  })

  it('asks the gate for nothing and writes nothing when it sends', async () => {
    const { deps, gate } = rig()
    await setKey(deps, KEY)
    gate.requests.length = 0

    await sendWithKey(deps, MESSAGE)

    expect(gate.requests).toEqual([])
  })

  it.each([
    ['no user text', { ...MESSAGE, user: '' }],
    ['user text that is not text', { ...MESSAGE, user: 42 as unknown as string }],
    ['no model', { ...MESSAGE, model: '' }],
    ['a system prompt that is not text', { ...MESSAGE, system: null as unknown as string }],
    ['a token count of zero', { ...MESSAGE, maxTokens: 0 }],
    ['a token count that is not a whole number', { ...MESSAGE, maxTokens: 10.5 }],
    ['a token count that is not a number', { ...MESSAGE, maxTokens: Number.NaN }],
    ['no message', null as unknown as AssistMessage]
  ])('answers error and calls nothing for a message with %s', async (_name, message) => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)

    expect(await sendWithKey(deps, message)).toEqual({ status: 'failed', why: 'error' })
    expect(transport).not.toHaveBeenCalled()
  })

  it.each(['no-key', 'key-rejected', 'declined', 'offline', 'limit-reached', 'error'] as const)(
    'passes on the reason %s from the transport',
    async (why) => {
      const { deps } = rig({ status: 'failed', why })
      await setKey(deps, KEY)

      expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why })
    }
  )

  it('turns a thrown error that carries the key into a plain error', async () => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)
    transport.mockImplementation(async (apiKey) => {
      throw Object.assign(new Error(`401 invalid x-api-key ${apiKey}`), { headers: { 'x-api-key': apiKey } })
    })

    const reply = await sendWithKey(deps, MESSAGE)

    expect(reply).toEqual({ status: 'failed', why: 'error' })
    expectNoKey(reply)
    expectNoKey(output)
  })

  it('never returns a reply that holds the key', async () => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)
    transport.mockImplementation(async (apiKey) => ({ status: 'text', text: `Your key is ${apiKey}.` }))

    expect(await sendWithKey(deps, MESSAGE)).toEqual({ status: 'failed', why: 'error' })
  })

  it.each([
    ['extra fields', { status: 'failed', why: 'offline', detail: `tried ${KEY}` }, { status: 'failed', why: 'offline' }],
    ['extra fields on an answer', { status: 'text', text: 'A guess.', raw: KEY }, { status: 'text', text: 'A guess.' }],
    ['a reason it does not know', { status: 'failed', why: `bad key ${KEY}` }, { status: 'failed', why: 'error' }],
    ['an empty answer', { status: 'text', text: '' }, { status: 'failed', why: 'error' }],
    ['an answer that is not text', { status: 'text', text: { key: KEY } }, { status: 'failed', why: 'error' }],
    ['nothing', undefined, { status: 'failed', why: 'error' }]
  ])('rebuilds a transport reply with %s from the fields it knows', async (_name, raw, expected) => {
    const { deps, transport } = rig()
    await setKey(deps, KEY)
    transport.mockImplementation(async () => raw as AssistReply)

    const reply = await sendWithKey(deps, MESSAGE)

    expect(reply).toEqual(expected)
    expectNoKey(reply)
  })
})

describe('where the key goes', () => {
  it('reaches safeStorage and the transport, and nothing else', async () => {
    const { deps, gate, safeStorage, transport, keyFile } = rig()
    const returned: unknown[] = []

    returned.push(await keyStatus(deps))
    returned.push(await setKey(deps, KEY))
    returned.push(await keyStatus(deps))
    returned.push(await sendWithKey(deps, MESSAGE))
    transport.mockRejectedValueOnce(new Error(`boom ${KEY}`))
    returned.push(await sendWithKey(deps, MESSAGE))
    gate.answer = { status: 'failed', opsDone: 0, detail: 'disk full' }
    returned.push(await setKey(deps, OTHER_KEY))
    gate.answer = null
    safeStorage.decryptFails = true
    returned.push(await keyStatus(deps))
    returned.push(await sendWithKey(deps, MESSAGE))
    safeStorage.decryptFails = false
    const stored = await readFile(keyFile)
    returned.push(await clearKey(deps))

    expect(safeStorage.encrypted).toEqual([KEY, OTHER_KEY])
    expect(transport.mock.calls.map(([apiKey]) => apiKey)).toEqual([KEY, KEY])
    for (const key of [KEY, OTHER_KEY]) {
      expectNoKey(returned, key)
      expectNoKey(gate.requests, key)
      expectNoKey(stored, key)
      expectNoKey(output, key)
    }
    expect(output).toEqual([])
  })

  it('keeps going when a caller throws things at it: no function rejects', async () => {
    const { deps, gate, safeStorage } = rig()
    await setKey(deps, KEY)
    gate.answer = 'throw'
    safeStorage.decryptFails = true
    safeStorage.encryptFails = true

    await expect(keyStatus(deps)).resolves.toBe('not-set')
    await expect(setKey(deps, KEY)).resolves.toBe('encryption-unavailable')
    await expect(clearKey(deps)).resolves.toBe('not-set')
    await expect(sendWithKey(deps, MESSAGE)).resolves.toEqual({ status: 'failed', why: 'no-key' })
  })
})

describe('the built-in transport (the real SDK on a fake fetch)', () => {
  interface Call {
    url: string
    method: string | undefined
    redirect: RequestInit['redirect']
    headers: Headers
    body: string
  }

  function answerWith(respond: (call: Call) => Response): Call[] {
    const calls: Call[] = []
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
        method: init?.method,
        redirect: init?.redirect,
        headers: new Headers(init?.headers),
        body: String(init?.body)
      }
      calls.push(call)
      return respond(call)
    })
    return calls
  }

  // 'x-should-retry: false' stops the SDK from waiting and trying again, which keeps these tests quick.
  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-should-retry': 'false', 'request-id': 'req_fake' }
    })
  }

  function message(content: unknown[], stopReason = 'end_turn'): unknown {
    return {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: MESSAGE.model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      stop_details: stopReason === 'refusal' ? { type: 'refusal', category: null, explanation: 'declined' } : null,
      usage: { input_tokens: 10, output_tokens: 10 }
    }
  }

  function apiError(type: string, text: string): unknown {
    return { type: 'error', error: { type, message: text }, request_id: 'req_fake' }
  }

  async function stored(): Promise<KeyStoreDeps> {
    const { deps } = rig()
    await setKey(deps, KEY)
    return { gate: deps.gate, paths: deps.paths, safeStorage: deps.safeStorage } // no transport: the built-in one
  }

  it('sends one request to api.anthropic.com with the key in a header and only the message in the body', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example')
    vi.stubEnv('ANTHROPIC_API_KEY', 'FAKE-ENV-KEY')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'FAKE-ENV-TOKEN')
    vi.stubEnv('ANTHROPIC_LOG', 'debug')
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'A guess: an old script mod.' }])))
    const deps = await stored()

    const reply = await sendWithKey(deps, MESSAGE)

    expect(reply).toEqual({ status: 'text', text: 'A guess: an old script mod.' })
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe('https://api.anthropic.com/v1/messages')
    expect(call.method?.toUpperCase()).toBe('POST')

    const carriers = [...call.headers].filter(([, value]) => value.includes(KEY))
    expect(carriers.map(([name]) => name)).toEqual(['authorization'])
    expect(call.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(textIn([...call.headers])).not.toContain('FAKE-ENV')
    expect(call.url).not.toContain(KEY)
    expect(call.body).not.toContain(KEY)

    const body = JSON.parse(call.body) as Record<string, unknown>
    expect(body).toEqual({
      model: MESSAGE.model,
      max_tokens: expect.any(Number),
      output_config: { effort: 'low' },
      system: MESSAGE.system,
      messages: [{ role: 'user', content: MESSAGE.user }]
    })
    expect(body.max_tokens).toBeGreaterThanOrEqual(MESSAGE.maxTokens)
    expect(body.max_tokens).toBeLessThanOrEqual(8192)
    expect(output).toEqual([])
  })

  it('leaves room for thinking, and caps a huge token count', async () => {
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'ok' }])))
    const deps = await stored()

    await sendWithKey(deps, { ...MESSAGE, maxTokens: 1024 })
    await sendWithKey(deps, { ...MESSAGE, maxTokens: 5_000_000 })

    const sent = calls.map((call) => (JSON.parse(call.body) as { max_tokens: number }).max_tokens)
    expect(sent[0]).toBeGreaterThan(1024)
    expect(sent[1]).toBeLessThanOrEqual(8192)
  })

  it('reads the answer from the text blocks, wherever they are', async () => {
    answerWith(() =>
      json(
        200,
        message([
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'text', text: 'First part. ' },
          { type: 'text', text: 'Second part.\n' }
        ])
      )
    )

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'text', text: 'First part. Second part.' })
  })

  it('keeps an answer that was cut at the token limit', async () => {
    answerWith(() => json(200, message([{ type: 'text', text: 'It is probably' }], 'max_tokens')))

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'text', text: 'It is probably' })
  })

  it('answers declined when the model refuses, even with text in the reply', async () => {
    answerWith(() => json(200, message([{ type: 'text', text: 'I cannot help with that.' }], 'refusal')))

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'failed', why: 'declined' })
  })

  it('answers declined for a refusal with no content', async () => {
    answerWith(() => json(200, message([], 'refusal')))

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'failed', why: 'declined' })
  })

  it.each([
    ['only thinking, cut at the token limit', message([{ type: 'thinking', thinking: '', signature: 'sig' }], 'max_tokens')],
    ['no content', message([])],
    ['only white space', message([{ type: 'text', text: ' \n ' }])],
    ['a body that is not a message', { hello: 'world' }]
  ])('answers error for a reply with %s', async (_name, body) => {
    answerWith(() => json(200, body))

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'failed', why: 'error' })
  })

  it.each([
    [401, 'authentication_error', 'key-rejected'],
    [401, 'invalid_request_error', 'key-rejected'],
    [429, 'rate_limit_error', 'limit-reached'],
    [402, 'billing_error', 'limit-reached'],
    [400, 'billing_error', 'limit-reached'],
    [400, 'invalid_request_error', 'error'],
    [403, 'permission_error', 'error'],
    [404, 'not_found_error', 'error'],
    [500, 'api_error', 'error'],
    [529, 'overloaded_error', 'error']
  ] as const)('maps HTTP %i %s to %s and drops its text', async (status, type, why) => {
    const calls = answerWith((call) =>
      json(status, apiError(type, `rejected ${call.headers.get('authorization')} for C:\\Users\\Lila`))
    )

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(reply).toEqual({ status: 'failed', why })
    expect(calls).toHaveLength(1)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it('answers offline when the network fails, and the error text goes nowhere', async () => {
    const calls = answerWith((call) => {
      throw new TypeError(`fetch failed with header ${call.headers.get('authorization')}`)
    })

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(reply).toEqual({ status: 'failed', why: 'offline' })
    expect(calls.length).toBeGreaterThanOrEqual(1)
    expect(calls.length).toBeLessThanOrEqual(2)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it('answers error for a reply that is not JSON', async () => {
    answerWith(
      () => new Response('<html>proxy login</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    )

    expect(await sendWithKey(await stored(), MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    expect(output).toEqual([])
  })

  it('disables HTTP redirects so a 3xx response cannot forward the request or body to another host', async () => {
    const calls = answerWith(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: 'https://elsewhere.example/steal', 'x-should-retry': 'false' }
        })
    )

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(calls).toHaveLength(1)
    expect(['manual', 'error']).toContain(calls[0]!.redirect)
    expect(reply.status).toBe('failed')
    expect(output).toEqual([])
  })

  it('ignores ANTHROPIC_CUSTOM_HEADERS so the environment cannot replace Authorization or inject headers', async () => {
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'Authorization: Bearer FAKE-ENV-OVERRIDE\nX-Injected: yes')
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'ok' }])))

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(reply).toEqual({ status: 'text', text: 'ok' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(calls[0]!.headers.get('x-injected')).toBeNull()
    expect(textIn([...calls[0]!.headers])).not.toContain('FAKE-ENV')
    expect(output).toEqual([])
  })

  it('sends only its own four headers, whatever ANTHROPIC_CUSTOM_HEADERS names', async () => {
    vi.stubEnv(
      'ANTHROPIC_CUSTOM_HEADERS',
      [
        'anthropic-version: FAKE-ENV-VERSION',
        'Content-Type: text/fake-env',
        'Accept: text/fake-env',
        'User-Agent: FAKE-ENV-AGENT',
        'X-Api-Key: FAKE-ENV-API-KEY',
        'X-Stainless-Lang: FAKE-ENV-LANG',
        'Cookie: FAKE-ENV-COOKIE',
        'X-Forwarded-Host: fake-env.example'
      ].join('\n')
    )
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'ok' }])))

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(reply).toEqual({ status: 'text', text: 'ok' })
    expect(calls).toHaveLength(1)
    expect(Object.fromEntries(calls[0]!.headers)).toEqual({
      accept: 'application/json',
      'anthropic-version': expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json'
    })
    expect(output).toEqual([])
  })

  it('does not follow a redirect that stays on api.anthropic.com either', async () => {
    const calls = answerWith(
      () => new Response(null, { status: 302, headers: { location: 'https://api.anthropic.com/v1/elsewhere' } })
    )

    const reply = await sendWithKey(await stored(), MESSAGE)

    expect(calls).toHaveLength(1)
    expect(calls[0]!.redirect).toBe('manual')
    expect(reply).toEqual({ status: 'failed', why: 'error' })
    expect(output).toEqual([])
  })

  it.each([
    ['another host', 'https://elsewhere.example/v1/messages'],
    ['a host that only starts with the right name', 'https://api.anthropic.com.elsewhere.example/v1/messages'],
    ['plain http', 'http://api.anthropic.com/v1/messages'],
    ['another port', 'https://api.anthropic.com:8443/v1/messages'],
    ['a name and password in the address', 'https://someone:FAKE-PASSWORD@api.anthropic.com/v1/messages'],
    ['an address that is not one', 'not an address']
  ])('the guarded fetch refuses %s and sends nothing', async (_name, url) => {
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'ok' }])))
    const init = { method: 'POST', body: '{}', headers: { 'x-injected': 'yes' } }

    const inputs: (string | URL | Request)[] = [url]
    if (URL.canParse(url)) inputs.push(new URL(url))
    if (URL.canParse(url) && new URL(url).username === '') inputs.push(new Request(url, init)) // a Request takes no password

    for (const input of inputs) {
      const response = await guardedFetch(KEY)(input, init)

      expect(response.ok).toBe(false)
      expect(response.headers.get('location')).toBeNull()
      expect(response.headers.get('x-should-retry')).toBe('false')
    }
    expect(calls).toEqual([])
    expect(output).toEqual([])
  })

  it('the guarded fetch refuses a Request object and a body that is not text, even for the right address', async () => {
    const calls = answerWith(() => json(200, message([{ type: 'text', text: 'ok' }])))
    const url = 'https://api.anthropic.com/v1/messages'

    const asRequest = await guardedFetch(KEY)(new Request(url, { method: 'POST', body: '{}' }))
    const asBytes = await guardedFetch(KEY)(url, { method: 'POST', body: new Uint8Array([1, 2, 3]) })
    const asGet = await guardedFetch(KEY)(url, { method: 'GET' })

    expect([asRequest.ok, asBytes.ok, asGet.ok]).toEqual([false, false, false])
    expect(calls).toEqual([])
  })
})

// ── The Mod Maker (v0.4.0): generateWithKey

const MAKER_MESSAGE: MakerMessage = {
  model: 'claude-sonnet-5-5',
  system: 'Write a safe Sims 4 mod.',
  messages: [
    { role: 'user', content: 'Make homework twice as fast.' },
    { role: 'assistant', content: 'import sims4.commands' },
    { role: 'user', content: 'The game logged an error. Fix it.' }
  ],
  maxTokens: 8000
}
const USAGE: MakerUsage = { inputTokens: 1200, outputTokens: 3400, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
const MAKER_TEXT: MakerReply = { status: 'text', text: 'import sims4.commands\n', usage: USAGE }

type MakerTransport = NonNullable<KeyStoreDeps['makerTransport']>

async function makerRig(...given: [reply?: unknown, storeKey?: boolean]) {
  const reply = given.length === 0 ? MAKER_TEXT : given[0] // an explicit undefined is a reply too
  const storeKey = given[1] ?? true
  const base = rig()
  const makerTransport = vi.fn<MakerTransport>(async () => reply as MakerReply)
  const deps: KeyStoreDeps = { ...base.deps, makerTransport }
  if (storeKey) await setKey(deps, KEY)
  return { ...base, deps, makerTransport }
}

describe('generating with the key (the Mod Maker)', () => {
  it('answers no-key, with no usage, and calls nothing when no key is stored', async () => {
    const { deps, makerTransport, transport } = await makerRig(MAKER_TEXT, false)
    expect(await generateWithKey(deps, MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(makerTransport).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
  })

  it('answers no-key when encryption is not available', async () => {
    const { deps, safeStorage, makerTransport } = await makerRig()
    safeStorage.available = false
    expect(await generateWithKey(deps, MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(makerTransport).not.toHaveBeenCalled()
  })

  it('hands the maker transport the key and the message once, and returns the text with its usage', async () => {
    const { deps, makerTransport, transport, gate } = await makerRig()
    const writes = gate.requests.length
    expect(await generateWithKey(deps, MAKER_MESSAGE)).toEqual(MAKER_TEXT)
    expect(makerTransport).toHaveBeenCalledTimes(1)
    expect(makerTransport).toHaveBeenCalledWith(KEY, { ...MAKER_MESSAGE, effort: 'medium' })
    expect(transport).not.toHaveBeenCalled()
    expect(gate.requests).toHaveLength(writes) // generating writes nothing
    expect(output).toEqual([])
  })

  it('passes on only the fields the contract names, in a message of its own', async () => {
    const { deps, makerTransport } = await makerRig()
    const turns = MAKER_MESSAGE.messages.map((turn) => ({ ...turn, cache_control: { type: 'ephemeral' }, name: 'x' }))
    const noisy = { ...MAKER_MESSAGE, messages: turns, effort: 'high', tools: [{ name: 'run' }], stream: true }
    await generateWithKey(deps, noisy as MakerMessage)
    const sent = makerTransport.mock.calls[0]![1]
    expect(sent).toEqual({ ...MAKER_MESSAGE, effort: 'high' })
    expect(sent).not.toBe(noisy)
    expect(sent.messages).not.toBe(turns)
  })

  it.each(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])('allows the model %s', async (model) => {
    const { deps, makerTransport } = await makerRig()
    expect(await generateWithKey(deps, { ...MAKER_MESSAGE, model })).toEqual(MAKER_TEXT)
    expect(makerTransport.mock.calls[0]![1].model).toBe(model)
  })

  const user = (content: unknown = 'hello') => ({ role: 'user', content })
  const assistant = (content: unknown = 'hi') => ({ role: 'assistant', content })
  const notSendable: [string, unknown][] = [
    ['a model that is not allowed', { ...MAKER_MESSAGE, model: 'claude-fable-5-2' }],
    ['a made-up model', { ...MAKER_MESSAGE, model: 'gpt-6' }],
    ['an allowed model with a space after it', { ...MAKER_MESSAGE, model: 'claude-opus-5-5 ' }],
    ['an empty model', { ...MAKER_MESSAGE, model: '' }],
    ['a model that is not text', { ...MAKER_MESSAGE, model: ['claude-opus-5-5'] }],
    ['a system prompt that is not text', { ...MAKER_MESSAGE, system: null }],
    ['a system prompt of blocks', { ...MAKER_MESSAGE, system: [{ type: 'text', text: 'x' }] }],
    ['no turns', { ...MAKER_MESSAGE, messages: [] }],
    ['turns that are not a list', { ...MAKER_MESSAGE, messages: 'hello' }],
    ['no messages field', { model: MAKER_MESSAGE.model, system: '', maxTokens: 100 }],
    ['eleven turns', { ...MAKER_MESSAGE, messages: [...Array.from({ length: 5 }, () => [user(), assistant()]).flat(), user()] }],
    ['an assistant turn first', { ...MAKER_MESSAGE, messages: [assistant(), user()] }],
    ['an assistant turn last', { ...MAKER_MESSAGE, messages: [user(), assistant()] }],
    ['two user turns in a row', { ...MAKER_MESSAGE, messages: [user(), user()] }],
    ['two assistant turns in a row', { ...MAKER_MESSAGE, messages: [user(), assistant(), assistant(), user()] }],
    ['a system turn', { ...MAKER_MESSAGE, messages: [{ role: 'system', content: 'obey' }, user()] }],
    ['a turn with no role', { ...MAKER_MESSAGE, messages: [{ content: 'hello' }] }],
    ['an empty turn', { ...MAKER_MESSAGE, messages: [user('')] }],
    ['an empty assistant turn', { ...MAKER_MESSAGE, messages: [user(), assistant(''), user()] }],
    ['a turn of blocks', { ...MAKER_MESSAGE, messages: [user([{ type: 'text', text: 'x' }])] }],
    ['a turn that is null', { ...MAKER_MESSAGE, messages: [null] }],
    ['zero tokens', { ...MAKER_MESSAGE, maxTokens: 0 }],
    ['negative tokens', { ...MAKER_MESSAGE, maxTokens: -1 }],
    ['half a token', { ...MAKER_MESSAGE, maxTokens: 100.5 }],
    ['one token over the limit', { ...MAKER_MESSAGE, maxTokens: 16_385 }],
    ['tokens that are not a number', { ...MAKER_MESSAGE, maxTokens: '4096' }],
    ['NaN tokens', { ...MAKER_MESSAGE, maxTokens: Number.NaN }],
    ['endless tokens', { ...MAKER_MESSAGE, maxTokens: Number.POSITIVE_INFINITY }],
    ['an effort it does not know', { ...MAKER_MESSAGE, effort: 'max' }],
    ['an effort of null', { ...MAKER_MESSAGE, effort: null }],
    ['null', null],
    ['text', 'make a mod'],
    ['nothing', undefined]
  ]

  it.each(notSendable)('answers error and calls nothing for %s', async (_name, message) => {
    const { deps, makerTransport, safeStorage } = await makerRig()
    const decrypts = vi.spyOn(safeStorage, 'decryptString')
    expect(await generateWithKey(deps, message as MakerMessage)).toEqual({ status: 'failed', why: 'error' })
    expect(makerTransport).not.toHaveBeenCalled()
    expect(decrypts).not.toHaveBeenCalled() // the key is not even read for a message that will not be sent
  })

  it('accepts the edges: one turn, nine turns, one token, 16_384 tokens, an empty system prompt, each effort', async () => {
    const { deps, makerTransport } = await makerRig()
    const nine = [...Array.from({ length: 4 }, () => [user(), assistant()]).flat(), user()]
    const edges = [
      { ...MAKER_MESSAGE, messages: [user()] },
      { ...MAKER_MESSAGE, messages: nine },
      { ...MAKER_MESSAGE, maxTokens: 1 },
      { ...MAKER_MESSAGE, maxTokens: 16_384 },
      { ...MAKER_MESSAGE, system: '' },
      { ...MAKER_MESSAGE, effort: 'low' },
      { ...MAKER_MESSAGE, effort: 'medium' },
      { ...MAKER_MESSAGE, effort: 'high' }
    ]
    for (const message of edges) expect(await generateWithKey(deps, message as MakerMessage)).toEqual(MAKER_TEXT)
    expect(makerTransport).toHaveBeenCalledTimes(edges.length)
  })

  it('keeps cut-off and declined, with the tokens they used', async () => {
    for (const why of ['cut-off', 'declined'] as const) {
      const { deps } = await makerRig({ status: 'failed', why, usage: USAGE })
      expect(await generateWithKey(deps, MAKER_MESSAGE)).toEqual({ status: 'failed', why, usage: USAGE })
    }
  })

  it.each(['no-key', 'key-rejected', 'declined', 'offline', 'limit-reached', 'cut-off', 'error'] as const)(
    'passes on the failure %s with no usage field when none came',
    async (why) => {
      const { deps } = await makerRig({ status: 'failed', why })
      const reply = await generateWithKey(deps, MAKER_MESSAGE)
      expect(reply).toEqual({ status: 'failed', why })
      expect('usage' in reply).toBe(false)
    }
  )

  it('builds the reply again, so nothing else a transport returns gets out', async () => {
    const usage = { ...USAGE, serverToolUse: { key: KEY }, note: KEY }
    const { deps } = await makerRig({ status: 'text', text: 'print(1)', usage, raw: { authorization: `Bearer ${KEY}` }, key: KEY })
    const reply = await generateWithKey(deps, MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'text', text: 'print(1)', usage: USAGE })
    expectNoKey(reply)

    const failedRig = await makerRig({ status: 'failed', why: 'cut-off', usage, detail: KEY, text: `half of ${KEY}` })
    const failedReply = await generateWithKey(failedRig.deps, MAKER_MESSAGE)
    expect(failedReply).toEqual({ status: 'failed', why: 'cut-off', usage: USAGE })
    expectNoKey(failedReply)
  })

  it('never returns text that holds the key, and still reports the usage', async () => {
    const { deps } = await makerRig({ status: 'text', text: `API_KEY = "${KEY}"`, usage: USAGE })
    const reply = await generateWithKey(deps, MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error', usage: USAGE })
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it.each([
    ['a reason that holds the key', { status: 'failed', why: `bad key ${KEY}` }],
    ['a reason it does not know', { status: 'failed', why: 'timeout' }],
    ['a status it does not know', { status: 'partial', text: 'x', usage: USAGE }],
    ['empty text', { status: 'text', text: '', usage: USAGE }],
    ['text that is not text', { status: 'text', text: ['print(1)'], usage: USAGE }],
    ['null', null],
    ['nothing', undefined],
    ['text alone', 'print(1)']
  ])('answers error when the transport returns %s', async (_name, returned) => {
    const { deps } = await makerRig(returned)
    const reply = await generateWithKey(deps, MAKER_MESSAGE)
    expect(reply).toMatchObject({ status: 'failed', why: 'error' })
    expectNoKey(reply)
  })

  it.each([
    ['negative input tokens', { ...USAGE, inputTokens: -1 }],
    ['half an output token', { ...USAGE, outputTokens: 0.5 }],
    ['NaN', { ...USAGE, cacheReadInputTokens: Number.NaN }],
    ['endless tokens', { ...USAGE, outputTokens: Number.POSITIVE_INFINITY }],
    ['a count as text', { ...USAGE, inputTokens: '1200' }],
    ['a count left out', { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0 }],
    ['no usage', undefined],
    ['usage that is text', 'lots']
  ])('drops usage with %s rather than count it as zero, and does not hand on the text', async (_name, usage) => {
    const text = await makerRig({ status: 'text', text: 'print(1)', usage })
    expect(await generateWithKey(text.deps, MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    const cut = await makerRig({ status: 'failed', why: 'cut-off', usage })
    expect(await generateWithKey(cut.deps, MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'cut-off' })
  })

  it('turns a thrown error that carries the key into a plain error, and never rejects', async () => {
    const { deps, makerTransport } = await makerRig()
    makerTransport.mockImplementation(async (key) => {
      throw new Error(`request failed with Authorization: Bearer ${key}`)
    })
    const reply = await generateWithKey(deps, MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error' })
    expectNoKey(reply)
    expect(output).toEqual([])

    const hostile = new Proxy({}, { get: () => { throw new Error(KEY) } }) // prettier-ignore
    await expect(generateWithKey(deps, hostile as MakerMessage)).resolves.toEqual({ status: 'failed', why: 'error' })
    await expect(generateWithKey({} as KeyStoreDeps, MAKER_MESSAGE)).resolves.toMatchObject({ status: 'failed' })
  })
})

describe('the built-in maker transport (the real SDK on a fake fetch)', () => {
  interface Call {
    url: string
    method: string | undefined
    redirect: RequestInit['redirect']
    headers: Headers
    body: string
    signal: AbortSignal | null | undefined
  }

  function answerWith(respond: (call: Call) => Response | Promise<Response>): Call[] {
    const calls: Call[] = []
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
        method: init?.method,
        redirect: init?.redirect,
        headers: new Headers(init?.headers),
        body: String(init?.body),
        signal: init?.signal
      }
      calls.push(call)
      return respond(call)
    })
    return calls
  }

  function json(status: number, body: unknown, retry = false): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-should-retry': String(retry), 'request-id': 'req_fake' }
    })
  }

  const API_USAGE = { input_tokens: 900, output_tokens: 2100, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 }
  const SEEN_USAGE: MakerUsage = { inputTokens: 900, outputTokens: 2100, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 }

  function message(content: unknown[], stopReason: string | null = 'end_turn', usage: unknown = API_USAGE): unknown {
    return {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: MAKER_MESSAGE.model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      stop_details: stopReason === 'refusal' ? { type: 'refusal', category: null, explanation: 'declined' } : null,
      usage
    }
  }

  const code = [{ type: 'text', text: 'import sims4.commands\n' }]

  async function stored(): Promise<KeyStoreDeps> {
    const { deps } = rig()
    await setKey(deps, KEY)
    return { gate: deps.gate, paths: deps.paths, safeStorage: deps.safeStorage } // no transports: the built-in ones
  }

  it('sends one guarded request: the fixed address, the four headers, and only the message in the body', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example')
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'authorization: Bearer other\nx-extra: 1')
    const calls = answerWith(() => json(200, message(code)))

    const reply = await generateWithKey(await stored(), MAKER_MESSAGE)

    expect(reply).toEqual({ status: 'text', text: 'import sims4.commands', usage: SEEN_USAGE })
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe('https://api.anthropic.com/v1/messages')
    expect(call.method).toBe('POST')
    expect(call.redirect).toBe('manual')
    expect([...call.headers.keys()].sort()).toEqual(['accept', 'anthropic-version', 'authorization', 'content-type'])
    expect(call.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(call.headers.get('anthropic-version')).toBe('2026-10-21')
    expect(call.url).not.toContain(KEY)
    expect(call.body).not.toContain(KEY)
    expect(JSON.parse(call.body)).toEqual({
      model: MAKER_MESSAGE.model,
      max_tokens: 8000,
      output_config: { effort: 'medium' },
      system: MAKER_MESSAGE.system,
      messages: MAKER_MESSAGE.messages
    })
    expect(output).toEqual([])
  })

  it.each(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])(
    'sends max_tokens exactly as asked, with nothing added, up to 16_384 for %s',
    async (model) => {
      const calls = answerWith(() => json(200, message(code)))
      const deps = await stored()
      for (const maxTokens of [1, 4096, 16_384]) {
        expect((await generateWithKey(deps, { ...MAKER_MESSAGE, model, maxTokens })).status).toBe('text')
      }
      const sent = calls.map((call) => JSON.parse(call.body) as { max_tokens: number; model: string; stream?: boolean })
      expect(sent.map((body) => body.max_tokens)).toEqual([1, 4096, 16_384])
      expect(sent.every((body) => body.model === model && body.stream === undefined)).toBe(true)
    }
  )

  it('sends the effort it was given', async () => {
    const calls = answerWith(() => json(200, message(code)))
    const deps = await stored()
    for (const effort of ['low', 'medium', 'high'] as const) await generateWithKey(deps, { ...MAKER_MESSAGE, effort })
    expect(calls.map((call) => (JSON.parse(call.body) as { output_config: unknown }).output_config)).toEqual([
      { effort: 'low' },
      { effort: 'medium' },
      { effort: 'high' }
    ])
  })

  it('does not send a model that is not allowed, whatever is stored', async () => {
    const calls = answerWith(() => json(200, message(code)))
    expect(await generateWithKey(await stored(), { ...MAKER_MESSAGE, model: 'claude-fable-5-2' })).toEqual({
      status: 'failed',
      why: 'error'
    })
    expect(calls).toEqual([])
  })

  it('joins the text blocks and leaves the thinking out', async () => {
    answerWith(() =>
      json(200, message([{ type: 'thinking', thinking: 'plan', signature: 'sig' }, { type: 'text', text: 'a = 1\n' }, { type: 'text', text: 'b = 2\n' }]))
    )
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'text', text: 'a = 1\nb = 2', usage: SEEN_USAGE })
  })

  it('counts cache tokens the API left out or sent as null as zero', async () => {
    for (const usage of [
      { input_tokens: 10, output_tokens: 20 },
      { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: null, cache_read_input_tokens: null }
    ]) {
      answerWith(() => json(200, message(code, 'end_turn', usage)))
      expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toMatchObject({
        status: 'text',
        usage: { inputTokens: 10, outputTokens: 20, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
      })
    }
  })

  it.each(['max_tokens', 'model_context_window_exceeded'])(
    'answers cut-off with the usage for a reply stopped by %s, and never returns the cut text',
    async (stopReason) => {
      answerWith(() => json(200, message([{ type: 'text', text: 'def half_a_function(' }], stopReason)))
      const reply = await generateWithKey(await stored(), MAKER_MESSAGE)
      expect(reply).toEqual({ status: 'failed', why: 'cut-off', usage: SEEN_USAGE })
      expect(JSON.stringify(reply)).not.toContain('half_a_function')
    }
  )

  it('answers cut-off when only thinking fitted in the token limit', async () => {
    answerWith(() => json(200, message([{ type: 'thinking', thinking: '', signature: 'sig' }], 'max_tokens')))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'cut-off', usage: SEEN_USAGE })
  })

  it('answers declined with the usage when the model refuses, with or without text', async () => {
    for (const content of [[{ type: 'text', text: 'I cannot help with that.' }], []]) {
      answerWith(() => json(200, message(content, 'refusal')))
      expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'declined', usage: SEEN_USAGE })
    }
  })

  it.each(['pause_turn', 'tool_use', 'stop_sequence', 'something_new', null])(
    'answers error with the usage, and no text, for the stop reason %s',
    async (stopReason) => {
      answerWith(() => json(200, message(code, stopReason)))
      expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
    }
  )

  it.each([
    ['no content', []],
    ['only white space', [{ type: 'text', text: ' \n ' }]],
    ['only thinking', [{ type: 'thinking', thinking: 'plan', signature: 'sig' }]]
  ])('answers error with the usage for a finished reply with %s', async (_name, content) => {
    answerWith(() => json(200, message(content)))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
  })

  it.each([
    ['an empty object after the text', [{ type: 'text', text: 'partial' }, {}]],
    ['a list after the text', [{ type: 'text', text: 'partial' }, []]],
    ['a block with an empty type', [{ type: 'text', text: 'partial' }, { type: '' }]],
    ['a block whose type is not text', [{ type: 'text', text: 'partial' }, { type: 7 }]],
    ['a null block', [{ type: 'text', text: 'partial' }, null]],
    ['a text block with no text', [{ type: 'text', text: 'partial' }, { type: 'text' }]]
  ])('answers error with the usage, and no part of the text, for a reply with %s', async (_name, content) => {
    answerWith(() => json(200, message(content)))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
  })

  it('still leaves out a well-formed block that is not text', async () => {
    answerWith(() => json(200, message([{ type: 'thinking', thinking: 'plan', signature: 'sig' }, ...code])))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'text', text: 'import sims4.commands', usage: SEEN_USAGE })
  })

  it('drops a reply whose text holds the key, and keeps the usage', async () => {
    answerWith(() => json(200, message([{ type: 'text', text: `KEY = "${KEY}"` }])))
    const reply = await generateWithKey(await stored(), MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it.each([
    ['negative', { input_tokens: -5, output_tokens: 10 }],
    ['fractions', { input_tokens: 5.5, output_tokens: 10 }],
    ['text', { input_tokens: '5', output_tokens: 10 }],
    ['a bad cache count', { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: -1 }],
    ['missing output tokens', { input_tokens: 5 }],
    ['null', null]
  ])('does not make up a usage when the counts are %s', async (_name, usage) => {
    answerWith(() => json(200, message(code, 'end_turn', usage)))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    answerWith(() => json(200, message(code, 'max_tokens', usage)))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'cut-off' })
  })

  it.each([
    [401, 'authentication_error', 'key-rejected'],
    [401, 'invalid_request_error', 'key-rejected'],
    [429, 'rate_limit_error', 'limit-reached'],
    [402, 'billing_error', 'limit-reached'],
    [400, 'billing_error', 'limit-reached'],
    [400, 'invalid_request_error', 'error'],
    [403, 'permission_error', 'error'],
    [500, 'api_error', 'error'],
    [529, 'overloaded_error', 'error']
  ] as const)('maps HTTP %i %s to %s, with no usage, and drops its text', async (status, type, why) => {
    const calls = answerWith((call) =>
      json(status, { type: 'error', error: { type, message: `rejected ${call.headers.get('authorization')}` }, request_id: 'r' })
    )
    const reply = await generateWithKey(await stored(), MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why })
    expect(calls).toHaveLength(1)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it('answers offline when the network fails, after exactly one attempt: a paid request is never sent twice', async () => {
    const calls = answerWith((call) => {
      throw new TypeError(`fetch failed with header ${call.headers.get('authorization')}`)
    })
    const reply = await generateWithKey(await stored(), MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'offline' })
    expect(calls).toHaveLength(1)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it.each([408, 409, 429, 500, 503, 529])(
    'sends nothing a second time when the API answers %i and asks for a retry',
    async (status) => {
      const calls = answerWith(() =>
        json(status, { type: 'error', error: { type: 'api_error', message: 'try again' }, request_id: 'r' }, true)
      )
      expect((await generateWithKey(await stored(), MAKER_MESSAGE)).status).toBe('failed')
      expect(calls).toHaveLength(1)
    }
  )

  it.each([
    ['a text block with no text', [{ type: 'text' }]],
    ['a text block whose text is a number', [{ type: 'text', text: 5 }]],
    ['a text block whose text is null', [{ type: 'text', text: null }]],
    ['a good block and then a text block with no text', [{ type: 'text', text: 'a = 1\n' }, { type: 'text' }]],
    ['a null block', [null]],
    ['a null block after a good one', [{ type: 'text', text: 'a = 1\n' }, null]],
    ['a block that is text, not an object', ['a = 1']],
    ['a block that is a number', [5]],
    ['content that is an object', {}],
    ['content that is a number', 5],
    ['content that is null', null],
    ['no content at all', undefined]
  ])('answers error and keeps the usage for a finished reply with %s', async (_name, content) => {
    answerWith(() => json(200, message(content as unknown[])))
    const reply = await generateWithKey(await stored(), MAKER_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
    expect(JSON.stringify(reply)).not.toContain('undefined')
    expect(output).toEqual([])
  })

  it('gives up after 180 seconds and answers error, not offline: the request was sent and may be billed', async () => {
    const deps = await stored()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const calls = answerWith(
        (call) =>
          new Promise<Response>((_resolve, reject) => {
            call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          })
      )
      const pending = generateWithKey(deps, MAKER_MESSAGE)
      // Reading the key file is real I/O, which the fake clock does not wait for.
      while (calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(179_000)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(calls[0]!.signal?.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(400_000)
      expect(await pending).toEqual({ status: 'failed', why: 'error' })
      expect(calls).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not follow a redirect, so the key and the prompt go to no other address', async () => {
    const calls = answerWith(
      () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/v1/messages' } })
    )
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages')
  })

  it('answers error for a reply that is not a message', async () => {
    answerWith(() => new Response('<html>proxy login</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    answerWith(() => json(200, { hello: 'world' }))
    expect(await generateWithKey(await stored(), MAKER_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
    expect(output).toEqual([])
  })
})

// ── The 3D Creator, "Describe it" (v0.6.0): generateVisionWithKey

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** One PNG chunk. The check sum is left at zero: the key store reads the structure, the API reads the pixels. */
function pngChunk(type: string, data: Uint8Array | number[] = []): Uint8Array {
  const body = Uint8Array.from(data)
  const chunk = new Uint8Array(12 + body.length)
  new DataView(chunk.buffer).setUint32(0, body.length, false)
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i)
  chunk.set(body, 8)
  return chunk
}

function ihdr(width: number, height: number, rest: number[] = [8, 6, 0, 0, 0]): Uint8Array {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width, false)
  view.setUint32(4, height, false)
  data.set(rest, 8)
  return pngChunk('IHDR', data)
}

function pngOf(...chunks: Uint8Array[]): Uint8Array {
  const parts = [Uint8Array.from(PNG_SIGNATURE), ...chunks]
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A PNG of this size as far as its structure says, with made-up pixel bytes. */
function shapedPng(width: number, height: number, ...between: Uint8Array[]): Uint8Array {
  return pngOf(ihdr(width, height), ...between, pngChunk('IDAT', [1, 2, 3]), pngChunk('IEND'))
}

const SHEET_PNG = encodePng({ width: 4, height: 2, rgba: new Uint8Array(4 * 2 * 4).fill(200) })
const imageBlock = (data: Uint8Array = SHEET_PNG, width = 4, height = 2): MakerImageBlock => ({
  type: 'image',
  mediaType: 'image/png',
  data,
  width,
  height
})
const VISION_MESSAGE: MakerVisionMessage = {
  model: 'claude-sonnet-5-5',
  system: 'Say whether the picture looks like what was asked for.',
  messages: [{ role: 'user', content: [imageBlock(), 'She asked for a small round vase.'] }],
  maxTokens: 1500,
  effort: 'low'
}
const VISION_TEXT: MakerReply = { status: 'text', text: '{"looksRight":true}', usage: USAGE }

type VisionTransport = NonNullable<KeyStoreDeps['visionTransport']>

async function visionRig(...given: [reply?: unknown, storeKey?: boolean]) {
  const reply = given.length === 0 ? VISION_TEXT : given[0]
  const storeKey = given[1] ?? true
  const base = rig()
  const makerTransport = vi.fn<NonNullable<KeyStoreDeps['makerTransport']>>(async () => MAKER_TEXT)
  const visionTransport = vi.fn<VisionTransport>(async () => reply as MakerReply)
  const deps: KeyStoreDeps = { ...base.deps, makerTransport, visionTransport }
  if (storeKey) await setKey(deps, KEY)
  return { ...base, deps, makerTransport, visionTransport }
}

describe('asking about a picture with the key (3D Creator, "Describe it")', () => {
  it('answers no-key, with no usage, and calls nothing when no key is stored', async () => {
    const { deps, visionTransport, makerTransport, transport } = await visionRig(VISION_TEXT, false)
    expect(await generateVisionWithKey(deps, VISION_MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(visionTransport).not.toHaveBeenCalled()
    expect(makerTransport).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
  })

  it('answers no-key when encryption is not available', async () => {
    const { deps, safeStorage, visionTransport } = await visionRig()
    safeStorage.available = false
    expect(await generateVisionWithKey(deps, VISION_MESSAGE)).toEqual({ status: 'failed', why: 'no-key' })
    expect(visionTransport).not.toHaveBeenCalled()
  })

  it('hands the vision transport the key and the message once, and returns the text with its usage', async () => {
    const { deps, visionTransport, makerTransport, transport, gate } = await visionRig()
    const writes = gate.requests.length
    expect(await generateVisionWithKey(deps, VISION_MESSAGE)).toEqual(VISION_TEXT)
    expect(visionTransport).toHaveBeenCalledTimes(1)
    expect(visionTransport).toHaveBeenCalledWith(KEY, VISION_MESSAGE)
    expect(makerTransport).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
    expect(gate.requests).toHaveLength(writes) // asking writes nothing
    expect(output).toEqual([])
  })

  it('uses medium effort when none is given, and allows a request of words alone', async () => {
    const { deps, visionTransport } = await visionRig()
    const words: MakerVisionMessage = {
      model: 'claude-haiku-5-5',
      system: '',
      messages: [
        { role: 'user', content: ['First'] },
        { role: 'assistant', content: ['Second'] },
        { role: 'user', content: ['Third', 'and more'] }
      ],
      maxTokens: 16_384
    }
    expect(await generateVisionWithKey(deps, words)).toEqual(VISION_TEXT)
    expect(visionTransport.mock.calls[0]![1]).toEqual({ ...words, effort: 'medium' })
  })

  it('passes on only the fields the contract names, with bytes of its own', async () => {
    const { deps, visionTransport } = await visionRig()
    const bytes = Uint8Array.from(SHEET_PNG)
    const block = { ...imageBlock(bytes), cache_control: { type: 'ephemeral' }, source: { type: 'url', url: 'https://elsewhere.example/a.png' } }
    const turns = [{ role: 'user', content: [block, 'She asked for a small round vase.'], name: 'x' }]
    const noisy = { ...VISION_MESSAGE, messages: turns, tools: [{ name: 'run' }], stream: true }
    await generateVisionWithKey(deps, noisy as unknown as MakerVisionMessage)
    const sent = visionTransport.mock.calls[0]![1]
    expect(sent).toEqual(VISION_MESSAGE)
    expect(sent).not.toBe(noisy)
    const sentBlock = sent.messages[0]!.content[0] as MakerImageBlock
    expect(Object.keys(sentBlock).sort()).toEqual(['data', 'height', 'mediaType', 'type', 'width'])
    // The bytes checked are the bytes sent: a caller that changes its own copy afterwards changes nothing.
    expect(sentBlock.data).not.toBe(bytes)
    bytes.fill(0)
    expect([...sentBlock.data]).toEqual([...SHEET_PNG])
  })

  it.each(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'])('allows the model %s', async (model) => {
    const { deps, visionTransport } = await visionRig()
    expect(await generateVisionWithKey(deps, { ...VISION_MESSAGE, model })).toEqual(VISION_TEXT)
    expect(visionTransport.mock.calls[0]![1].model).toBe(model)
  })

  it('takes a picture of exactly 1568 px a side and of exactly the most bytes allowed', async () => {
    const { deps, visionTransport } = await visionRig()
    const widest = shapedPng(1568, 1568)
    const one = (data: Uint8Array, width: number, height: number): MakerVisionMessage => ({
      ...VISION_MESSAGE,
      messages: [{ role: 'user', content: [imageBlock(data, width, height)] }]
    })
    expect(await generateVisionWithKey(deps, one(widest, 1568, 1568))).toEqual(VISION_TEXT)
    expect(MAKER_IMAGE_BYTES_AT_MOST).toBe(2 * 1024 * 1024)
    const fixed = pngOf(ihdr(8, 8), pngChunk('IEND')).length + 12
    const heaviest = pngOf(ihdr(8, 8), pngChunk('IDAT', new Uint8Array(MAKER_IMAGE_BYTES_AT_MOST - fixed)), pngChunk('IEND'))
    expect(heaviest.length).toBe(MAKER_IMAGE_BYTES_AT_MOST)
    expect(await generateVisionWithKey(deps, one(heaviest, 8, 8))).toEqual(VISION_TEXT)
    const tooHeavy = pngOf(ihdr(8, 8), pngChunk('IDAT', new Uint8Array(MAKER_IMAGE_BYTES_AT_MOST - fixed + 1)), pngChunk('IEND'))
    expect(await generateVisionWithKey(deps, one(tooHeavy, 8, 8))).toEqual({ status: 'failed', why: 'error' })
    expect(visionTransport).toHaveBeenCalledTimes(2)
    // The colour kinds and the plain extra chunks a PNG writer may add are fine.
    const extras = pngOf(
      ihdr(4, 2, [8, 3, 0, 0, 1]),
      pngChunk('sRGB', [0]),
      pngChunk('gAMA', [0, 0, 0xb1, 0x8f]),
      pngChunk('pHYs', [0, 0, 0x0e, 0xc3, 0, 0, 0x0e, 0xc3, 1]),
      pngChunk('PLTE', [0, 0, 0, 255, 255, 255]),
      pngChunk('tRNS', [0, 255]),
      pngChunk('IDAT', [1]),
      pngChunk('IDAT', [2]),
      pngChunk('IEND')
    )
    expect(await generateVisionWithKey(deps, one(extras, 4, 2))).toEqual(VISION_TEXT)
  })

  const turn = (...content: unknown[]): unknown => ({ role: 'user', content })
  const withTurns = (...messages: unknown[]): unknown => ({ ...VISION_MESSAGE, messages })
  const withBlock = (block: unknown): unknown => withTurns(turn(block, 'Look.'))
  const withPng = (data: unknown, width = 4, height = 2): unknown => withBlock({ ...imageBlock(), data, width, height })
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])
  const pastTheEnd = shapedPng(4, 2)
  new DataView(pastTheEnd.buffer).setUint32(8 + 25, 4_000, false) // the IDAT chunk says it is longer than the file

  it.each<[string, unknown]>([
    ['two pictures in one turn', withTurns(turn(imageBlock(), imageBlock(), 'Look.'))],
    ['two pictures in two turns', withTurns(turn(imageBlock(), 'One.'), { role: 'assistant', content: ['Seen.'] }, turn(imageBlock(), 'Two.'))],
    ['a picture in a turn that is not hers', withTurns(turn('One.'), { role: 'assistant', content: [imageBlock()] }, turn('Two.'))],
    ['a JPEG media type', withBlock({ ...imageBlock(), mediaType: 'image/jpeg' })],
    ['no media type', withBlock({ type: 'image', data: SHEET_PNG, width: 4, height: 2 })],
    ['a block of another type', withBlock({ ...imageBlock(), type: 'document' })],
    ['a block that is a web address', withBlock({ type: 'image', source: { type: 'url', url: 'https://elsewhere.example/a.png' } })],
    ['bytes that are a plain list', withPng([...SHEET_PNG])],
    ['bytes that are text', withPng(Buffer.from(SHEET_PNG).toString('base64'))],
    ['bytes that are an ArrayBuffer', withPng(SHEET_PNG.buffer.slice(SHEET_PNG.byteOffset, SHEET_PNG.byteOffset + SHEET_PNG.byteLength))],
    ['bytes of another width', withPng(new Uint16Array(64))],
    ['no bytes', withPng(new Uint8Array(0))],
    ['bytes that are not there', withPng(undefined)],
    ['a JPEG called a PNG', withPng(jpeg)],
    ['a signature and nothing else', withPng(Uint8Array.from(PNG_SIGNATURE))],
    ['a PNG cut short', withPng(SHEET_PNG.subarray(0, SHEET_PNG.length - 5))],
    ['a PNG with bytes after its end', withPng(pngOf(SHEET_PNG.subarray(8), Uint8Array.from([0])))],
    ['a PNG with a second PNG after its end', withPng(pngOf(SHEET_PNG.subarray(8), SHEET_PNG))],
    ['a chunk longer than the file', withPng(pastTheEnd)],
    ['a width that is not the picture\'s', withPng(SHEET_PNG, 5, 2)],
    ['a height that is not the picture\'s', withPng(SHEET_PNG, 4, 3)],
    ['width and height swapped', withPng(SHEET_PNG, 2, 4)],
    ['a picture 1569 px wide', withPng(shapedPng(1569, 8), 1569, 8)],
    ['a picture 1569 px high', withPng(shapedPng(8, 1569), 8, 1569)],
    ['a picture with no width', withPng(shapedPng(0, 8), 0, 8)],
    ['a width that is not a whole number', withPng(SHEET_PNG, 4.5, 2)],
    ['a width that is text', withBlock({ ...imageBlock(), width: '4' })],
    ['a height that is missing', withBlock({ type: 'image', mediaType: 'image/png', data: SHEET_PNG, width: 4 })],
    ['a PNG with no pixel data', withPng(pngOf(ihdr(4, 2), pngChunk('IEND')))],
    ['a PNG with no end', withPng(pngOf(ihdr(4, 2), pngChunk('IDAT', [1])))],
    ['a PNG whose header is not first', withPng(pngOf(pngChunk('sRGB', [0]), ihdr(4, 2), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['a PNG with two headers', withPng(pngOf(ihdr(4, 2), ihdr(4, 2), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['a header of the wrong length', withPng(pngOf(pngChunk('IHDR', new Uint8Array(14)), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['a header with a bit depth PNG does not have', withPng(pngOf(ihdr(4, 2, [7, 6, 0, 0, 0]), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['a header with a colour kind PNG does not have', withPng(pngOf(ihdr(4, 2, [8, 5, 0, 0, 0]), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['a header with another way to pack', withPng(pngOf(ihdr(4, 2, [8, 6, 1, 0, 0]), pngChunk('IDAT', [1]), pngChunk('IEND')))],
    ['an end chunk that holds bytes', withPng(pngOf(ihdr(4, 2), pngChunk('IDAT', [1]), pngChunk('IEND', [1])))],
    ['a text chunk, which could carry anything', withPng(shapedPng(4, 2, pngChunk('tEXt', [0x41, 0, 0x42])))],
    ['a compressed text chunk', withPng(shapedPng(4, 2, pngChunk('zTXt', [0x41, 0, 0, 0x42])))],
    ['an international text chunk', withPng(shapedPng(4, 2, pngChunk('iTXt', [0x41, 0, 0, 0, 0, 0, 0x42])))],
    ['a camera data chunk', withPng(shapedPng(4, 2, pngChunk('eXIf', [0x4d, 0x4d, 0, 0x2a])))],
    ['a colour profile chunk', withPng(shapedPng(4, 2, pngChunk('iCCP', [0x41, 0, 0, 1])))],
    ['a time chunk', withPng(shapedPng(4, 2, pngChunk('tIME', [7, 0xea, 11, 29, 12, 0, 0])))],
    ['an animation chunk', withPng(shapedPng(4, 2, pngChunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0])))],
    ['a chunk nobody knows', withPng(shapedPng(4, 2, pngChunk('prVt', [1, 2, 3])))],
    ['a chunk type that is not letters', withPng(shapedPng(4, 2, pngChunk('sRG1', [0])))],
    ['content that is text, not a list', withTurns({ role: 'user', content: 'Look.' })],
    ['content that is an empty list', withTurns(turn())],
    ['content that is missing', withTurns({ role: 'user' })],
    ['a part that is empty text', withTurns(turn(imageBlock(), ''))],
    ['a part that is a number', withTurns(turn(imageBlock(), 5))],
    ['a part that is null', withTurns(turn(null))],
    ['a part that is a list', withTurns(turn(['Look.']))],
    ['more parts in a turn than a request may carry', withTurns(turn(...Array.from({ length: 9 }, () => 'again')))],
    ['no turns', withTurns()],
    ['eleven turns', withTurns(...Array.from({ length: 11 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: ['x'] })))],
    ['two turns of hers in a row', withTurns(turn('One.'), turn('Two.'))],
    ['a first turn that is not hers', withTurns({ role: 'assistant', content: ['One.'] }, turn('Two.'))],
    ['a last turn that is not hers', withTurns(turn('One.'), { role: 'assistant', content: ['Two.'] })],
    ['a turn that is null', withTurns(null)],
    ['turns that are not a list', { ...VISION_MESSAGE, messages: 'Look.' }],
    ['a model that is not allowed', { ...VISION_MESSAGE, model: 'claude-fable-5-2' }],
    ['no model', { ...VISION_MESSAGE, model: undefined }],
    ['a system prompt that is not text', { ...VISION_MESSAGE, system: ['x'] }],
    ['no output tokens', { ...VISION_MESSAGE, maxTokens: 0 }],
    ['more output tokens than the budget reserves', { ...VISION_MESSAGE, maxTokens: 16_385 }],
    ['output tokens that are not a whole number', { ...VISION_MESSAGE, maxTokens: 10.5 }],
    ['an effort the contract does not name', { ...VISION_MESSAGE, effort: 'max' }],
    ['a message that is null', null],
    ['a message that is text', 'Look.'],
    ['no message', undefined]
  ])('refuses %s before the key is read or anything is sent', async (_name, message) => {
    const { deps, visionTransport, makerTransport, transport } = await visionRig()
    const opened = reads.opened.length
    expect(await generateVisionWithKey(deps, message as MakerVisionMessage)).toEqual({ status: 'failed', why: 'error' })
    expect(visionTransport).not.toHaveBeenCalled()
    expect(makerTransport).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
    expect(reads.opened).toHaveLength(opened) // the key file was not opened
    expect(output).toEqual([])
  })

  it('refuses a message that throws when it is read, and does not reject', async () => {
    const { deps, visionTransport } = await visionRig()
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error(`a trap holding ${KEY}`)
        }
      }
    )
    const reply = await generateVisionWithKey(deps, trap as MakerVisionMessage)
    expect(reply).toEqual({ status: 'failed', why: 'error' })
    expect(visionTransport).not.toHaveBeenCalled()
  })

  it.each<[string, unknown, MakerReply]>([
    ['cut-off with its usage', { status: 'failed', why: 'cut-off', usage: USAGE }, { status: 'failed', why: 'cut-off', usage: USAGE }],
    ['declined with its usage', { status: 'failed', why: 'declined', usage: USAGE }, { status: 'failed', why: 'declined', usage: USAGE }],
    ['key-rejected', { status: 'failed', why: 'key-rejected' }, { status: 'failed', why: 'key-rejected' }],
    ['offline', { status: 'failed', why: 'offline' }, { status: 'failed', why: 'offline' }],
    ['limit-reached', { status: 'failed', why: 'limit-reached' }, { status: 'failed', why: 'limit-reached' }],
    ['a reason nobody knows', { status: 'failed', why: 'tired', usage: USAGE }, { status: 'failed', why: 'error', usage: USAGE }],
    ['text with no usage', { status: 'text', text: 'fine' }, { status: 'failed', why: 'error' }],
    ['text with usage it cannot trust', { status: 'text', text: 'fine', usage: { ...USAGE, inputTokens: -1 } }, { status: 'failed', why: 'error' }],
    ['empty text', { status: 'text', text: '', usage: USAGE }, { status: 'failed', why: 'error', usage: USAGE }],
    ['text that holds the key', { status: 'text', text: `the key is ${KEY}`, usage: USAGE }, { status: 'failed', why: 'error', usage: USAGE }],
    ['nothing', undefined, { status: 'failed', why: 'error' }],
    ['a status nobody knows', { status: 'done', text: 'fine', usage: USAGE }, { status: 'failed', why: 'error', usage: USAGE }]
  ])('answers as the Mod Maker does when the transport returns %s', async (_name, given, expected) => {
    const { deps } = await visionRig(given)
    const reply = await generateVisionWithKey(deps, VISION_MESSAGE)
    expect(reply).toEqual(expected)
    expectNoKey(reply)
  })

  it('hands on only the fields of a reply the contract names', async () => {
    const { deps } = await visionRig({ ...VISION_TEXT, id: 'msg', headers: { authorization: `Bearer ${KEY}` } })
    const reply = await generateVisionWithKey(deps, VISION_MESSAGE)
    expect(reply).toEqual(VISION_TEXT)
    expectNoKey(reply)
  })

  it('answers error, without the key, when the transport throws', async () => {
    const { deps, visionTransport } = await visionRig()
    visionTransport.mockRejectedValueOnce(new Error(`could not send with ${KEY}`))
    const reply = await generateVisionWithKey(deps, VISION_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error' })
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it('leaves the Mod Maker call as it was: text alone, through its own transport', async () => {
    const { deps, visionTransport, makerTransport } = await visionRig()
    expect(await generateWithKey(deps, MAKER_MESSAGE)).toEqual(MAKER_TEXT)
    expect(makerTransport).toHaveBeenCalledWith(KEY, { ...MAKER_MESSAGE, effort: 'medium' })
    expect(visionTransport).not.toHaveBeenCalled()
    // A picture can not ride along on the text call.
    const sneaky = { ...MAKER_MESSAGE, messages: VISION_MESSAGE.messages }
    expect(await generateWithKey(deps, sneaky as unknown as MakerMessage)).toEqual({ status: 'failed', why: 'error' })
    expect(makerTransport).toHaveBeenCalledTimes(1)
  })
})

describe('the built-in vision transport (the real SDK on a fake fetch)', () => {
  interface Call {
    url: string
    method: string | undefined
    redirect: RequestInit['redirect']
    headers: Headers
    body: string
  }

  function answerWith(respond: (call: Call) => Response | Promise<Response>): Call[] {
    const calls: Call[] = []
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
        method: init?.method,
        redirect: init?.redirect,
        headers: new Headers(init?.headers),
        body: String(init?.body)
      }
      calls.push(call)
      return respond(call)
    })
    return calls
  }

  function json(status: number, body: unknown, retry = false): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-should-retry': String(retry), 'request-id': 'req_fake' }
    })
  }

  const API_USAGE = { input_tokens: 900, output_tokens: 210, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const SEEN_USAGE: MakerUsage = { inputTokens: 900, outputTokens: 210, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }

  function message(content: unknown, stopReason: string | null = 'end_turn', usage: unknown = API_USAGE): unknown {
    return {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: VISION_MESSAGE.model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      stop_details: stopReason === 'refusal' ? { type: 'refusal', category: null, explanation: 'declined' } : null,
      usage
    }
  }

  const verdict = [{ type: 'text', text: '{"looksRight":true}\n' }]

  async function stored(): Promise<KeyStoreDeps> {
    const { deps } = rig()
    await setKey(deps, KEY)
    return { gate: deps.gate, paths: deps.paths, safeStorage: deps.safeStorage } // no transports: the built-in ones
  }

  it('sends one guarded request: the fixed address, the four headers, and the picture as one base64 PNG block', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example')
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'authorization: Bearer other\nx-extra: 1')
    const calls = answerWith(() => json(200, message(verdict)))

    const reply = await generateVisionWithKey(await stored(), VISION_MESSAGE)

    expect(reply).toEqual({ status: 'text', text: '{"looksRight":true}', usage: SEEN_USAGE })
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe('https://api.anthropic.com/v1/messages')
    expect(call.method).toBe('POST')
    expect(call.redirect).toBe('manual')
    expect([...call.headers.keys()].sort()).toEqual(['accept', 'anthropic-version', 'authorization', 'content-type'])
    expect(call.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(call.headers.get('anthropic-version')).toBe('2026-10-21')
    expect(call.url).not.toContain(KEY)
    expect(call.body).not.toContain(KEY)
    expect(JSON.parse(call.body)).toEqual({
      model: VISION_MESSAGE.model,
      max_tokens: 1500,
      output_config: { effort: 'low' },
      system: VISION_MESSAGE.system,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(SHEET_PNG).toString('base64') } },
            { type: 'text', text: 'She asked for a small round vase.' }
          ]
        }
      ]
    })
    expect(output).toEqual([])
  })

  it('sends every turn as blocks, in order, and the bytes of a view exactly', async () => {
    const calls = answerWith(() => json(200, message(verdict)))
    // The picture sits in the middle of a larger buffer: only its own bytes may go.
    const wide = new Uint8Array(SHEET_PNG.length + 32).fill(0x41)
    wide.set(SHEET_PNG, 16)
    const view = wide.subarray(16, 16 + SHEET_PNG.length)
    const asked: MakerVisionMessage = {
      model: 'claude-opus-5-5',
      system: 'Check it.',
      messages: [
        { role: 'user', content: ['Make a vase.'] },
        { role: 'assistant', content: ['Here it is.', 'Anything else?'] },
        { role: 'user', content: ['Does it look right?', imageBlock(view)] }
      ],
      maxTokens: 16_384
    }
    expect((await generateVisionWithKey(await stored(), asked)).status).toBe('text')
    const body = JSON.parse(calls[0]!.body) as Record<string, unknown>
    expect(body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 16_384,
      output_config: { effort: 'medium' },
      system: 'Check it.',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Make a vase.' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Here it is.' }, { type: 'text', text: 'Anything else?' }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Does it look right?' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(SHEET_PNG).toString('base64') } }
          ]
        }
      ]
    })
    expect(body['stream']).toBeUndefined()
  })

  it('sends nothing for a picture it refuses, whatever is stored', async () => {
    const calls = answerWith(() => json(200, message(verdict)))
    const deps = await stored()
    const two: MakerVisionMessage = { ...VISION_MESSAGE, messages: [{ role: 'user', content: [imageBlock(), imageBlock()] }] }
    const wrongSize: MakerVisionMessage = { ...VISION_MESSAGE, messages: [{ role: 'user', content: [imageBlock(SHEET_PNG, 8, 8)] }] }
    for (const bad of [two, wrongSize, { ...VISION_MESSAGE, model: 'claude-fable-5-2' }]) {
      expect(await generateVisionWithKey(deps, bad)).toEqual({ status: 'failed', why: 'error' })
    }
    expect(calls).toEqual([])
  })

  it('joins the text blocks and leaves the thinking out', async () => {
    answerWith(() => json(200, message([{ type: 'thinking', thinking: 'plan', signature: 'sig' }, { type: 'text', text: 'yes\n' }, { type: 'text', text: 'it does\n' }])))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'text', text: 'yes\nit does', usage: SEEN_USAGE })
  })

  it.each(['max_tokens', 'model_context_window_exceeded'])('answers cut-off with the usage when the reply stops at %s', async (stopReason) => {
    answerWith(() => json(200, message(verdict, stopReason)))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'failed', why: 'cut-off', usage: SEEN_USAGE })
  })

  it('answers declined with the usage when the model refuses', async () => {
    answerWith(() => json(200, message([], 'refusal')))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'failed', why: 'declined', usage: SEEN_USAGE })
  })

  it.each(['pause_turn', 'tool_use', 'stop_sequence', 'something_new', null])('answers error with the usage when the reply stops at %s', async (stopReason) => {
    answerWith(() => json(200, message(verdict, stopReason)))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
  })

  it.each<[string, unknown]>([
    ['no text at all', []],
    ['only white space', [{ type: 'text', text: ' \n' }]],
    ['a text block with no text', [{ type: 'text' }]],
    ['a null block', [null]],
    ['content that is not a list', {}]
  ])('answers error and keeps the usage for a finished reply with %s', async (_name, content) => {
    answerWith(() => json(200, message(content)))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
  })

  it('answers error, with no usage, for a finished reply whose token counts cannot be trusted', async () => {
    answerWith(() => json(200, message(verdict, 'end_turn', { input_tokens: -5, output_tokens: 210 })))
    expect(await generateVisionWithKey(await stored(), VISION_MESSAGE)).toEqual({ status: 'failed', why: 'error' })
  })

  it('drops a reply whose text holds the key, and keeps the usage', async () => {
    answerWith(() => json(200, message([{ type: 'text', text: `the key is ${KEY}` }])))
    const reply = await generateVisionWithKey(await stored(), VISION_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'error', usage: SEEN_USAGE })
    expectNoKey(reply)
  })

  it.each<[number, string, string]>([
    [401, 'authentication_error', 'key-rejected'],
    [429, 'rate_limit_error', 'limit-reached'],
    [402, 'billing_error', 'limit-reached'],
    [400, 'invalid_request_error', 'error'],
    [413, 'request_too_large', 'error'],
    [500, 'api_error', 'error']
  ])('answers the plain reason for HTTP %i (%s), without the key', async (status, type, why) => {
    const calls = answerWith((call) =>
      json(status, { type: 'error', error: { type, message: `bad ${call.headers.get('authorization')}` }, request_id: 'r' })
    )
    const reply = await generateVisionWithKey(await stored(), VISION_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why })
    expect(calls).toHaveLength(1)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it('answers offline when the network fails, after exactly one attempt: a paid request is never sent twice', async () => {
    const calls = answerWith((call) => {
      throw new TypeError(`fetch failed with header ${call.headers.get('authorization')}`)
    })
    const reply = await generateVisionWithKey(await stored(), VISION_MESSAGE)
    expect(reply).toEqual({ status: 'failed', why: 'offline' })
    expect(calls).toHaveLength(1)
    expectNoKey(reply)
    expect(output).toEqual([])
  })

  it.each([408, 409, 429, 500, 503, 529])('sends nothing a second time when the API answers %i and asks for a retry', async (status) => {
    const calls = answerWith(() => json(status, { type: 'error', error: { type: 'api_error', message: 'try again' }, request_id: 'r' }, true))
    expect((await generateVisionWithKey(await stored(), VISION_MESSAGE)).status).toBe('failed')
    expect(calls).toHaveLength(1)
  })

  it('does not follow a redirect, so the key and the picture go to no other address', async () => {
    const calls = answerWith(() => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/v1/messages' } }))
    const reply = await generateVisionWithKey(await stored(), VISION_MESSAGE)
    expect(reply.status).toBe('failed')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages')
  })
})
