// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { readDbpfIndex, readDbpfSummary } from '../inventory/dbpf.ts'
import { buildInventory } from '../inventory/index.ts'
import { listScriptEntries } from '../inventory/scripts.ts'
import { runRules } from '../rules/index.ts'
import { decodeSimData, fnv32Utf8, SIMDATA_RESOURCE_TYPE, type SimDataObjectTable } from '../simdata/index.ts'
import {
  encodeStbl,
  fnv32,
  fnv32HighBit,
  fnv64,
  fnv64Bit62,
  fnv64HighBit,
  packDbpf,
  packTs4Script,
  packTuningPackage,
  STBL_GROUP,
  STBL_TYPE,
  stblInstanceId,
  TUNING_TYPE_IDS
} from './pack.ts'

describe('FNV-1 hashing (multiply then XOR)', () => {
  it('matches known FNV-1 32-bit and 64-bit vectors and differs from FNV-1a', () => {
    expect(fnv32('')).toBe(0x811c9dc5)
    expect(fnv32('a')).toBe(0x050c5d7e)
    expect(fnv32('a')).not.toBe(0xe40c292c) // FNV-1a of "a"
    expect(fnv32('foobar')).toBe(0x31f0b262)
    expect(fnv32('foobar')).not.toBe(0xbf9cf968) // FNV-1a of "foobar"

    expect(fnv64('')).toBe(0xcbf29ce484222325n)
    expect(fnv64('a')).toBe(0xaf63bd4c8601b7ben)
    expect(fnv64('a')).not.toBe(0xaf63dc4c8601ec8cn) // FNV-1a of "a"
    expect(fnv64('foobar')).toBe(0x340d8765a4dda9c2n)
    expect(fnv64('foobar')).not.toBe(0x85944171f73967e8n) // FNV-1a of "foobar"
  })

  it('hashes case-insensitively on lowercased UTF-16 code units', () => {
    expect(fnv32('FooBar')).toBe(fnv32('foobar'))
    expect(fnv32('SIMSHELPER_HAPPYBUFF')).toBe(0x804cfcd5)
    expect(fnv64('FooBar')).toBe(fnv64('foobar'))
    expect(fnv64('SIMSHELPER_HAPPYBUFF')).toBe(0x99b02e6cf2bf8315n)
  })

  it('sets the high bit on fnv32HighBit and fnv64HighBit', () => {
    // Base hashes for "a" (32-bit) and "foobar" (64-bit) have high bit = 0.
    expect(fnv32('a') & 0x80000000).toBe(0)
    expect(fnv32HighBit('a')).toBe(0x850c5d7e)

    expect(fnv64('foobar') & 0x8000000000000000n).toBe(0n)
    expect(fnv64HighBit('foobar')).toBe(0xb40d8765a4dda9c2n)
  })

  it('clears bit 63 and sets bit 62 on fnv64Bit62, keeping the low 62 bits (object catalog IDs, live 1.129)', () => {
    expect(fnv64Bit62('foobar')).toBe(0x740d8765a4dda9c2n)
    for (const seed of ['a', 'foobar', 'simshelper:pack:cozy:lamp:obj:original', 'simshelper:studio3d:p1:obj:Ivory']) {
      const id = fnv64Bit62(seed)
      expect(id >= 0x4000000000000000n && id <= 0x7fffffffffffffffn).toBe(true)
      expect(id & 0x3fffffffffffffffn).toBe(fnv64(seed) & 0x3fffffffffffffffn)
    }
  })

  it('places the locale byte in the top byte of stblInstanceId', () => {
    const en = stblInstanceId('SimsHelper_HappyBuff')
    expect(en >> 56n).toBe(0x00n)
    expect(en).toBe(0x00b02e6cf2bf8315n)

    const fr = stblInstanceId('SimsHelper_HappyBuff', 0x05)
    expect(fr >> 56n).toBe(0x05n)
    expect(fr).toBe(0x05b02e6cf2bf8315n)

    expect(() => stblInstanceId('test', 0x100)).toThrow()
    expect(() => stblInstanceId('test', -1)).toThrow()
  })
})

describe('encodeStbl (STBL v5)', () => {
  it('writes exact STBL v5 header and UTF-8 entries including multi-byte Unicode', () => {
    const entries = [
      { key: fnv32('buff_title'), text: 'Cozy Vibes' },
      { key: fnv32('buff_desc'), text: 'Café — こんにちは 🏡' },
      { key: 0x00000001, text: '' }
    ]

    const buf = encodeStbl(entries)
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const decoder = new TextDecoder()

    // 21-byte header
    expect(decoder.decode(buf.subarray(0, 4))).toBe('STBL')
    expect(view.getUint16(4, true)).toBe(5)
    expect(view.getUint8(6)).toBe(0)
    expect(view.getBigUint64(7, true)).toBe(3n)
    expect(view.getUint16(15, true)).toBe(0)

    const encoder = new TextEncoder()
    const expectedNullTermLen = entries.reduce((sum, e) => sum + encoder.encode(e.text).length + 1, 0)
    expect(view.getUint32(17, true)).toBe(expectedNullTermLen)

    // Decode repeated entries starting at offset 21
    let offset = 21
    const decoded: { key: number; flags: number; text: string }[] = []
    for (let i = 0; i < entries.length; i += 1) {
      const key = view.getUint32(offset, true)
      const flags = view.getUint8(offset + 4)
      const byteLen = view.getUint16(offset + 5, true)
      const text = decoder.decode(buf.subarray(offset + 7, offset + 7 + byteLen))
      decoded.push({ key, flags, text })
      offset += 7 + byteLen
    }

    expect(offset).toBe(buf.length)
    expect(decoded).toEqual([
      { key: entries[0]!.key, flags: 0, text: 'Cozy Vibes' },
      { key: entries[1]!.key, flags: 0, text: 'Café — こんにちは 🏡' },
      { key: 1, flags: 0, text: '' }
    ])
  })

  it('fails closed on duplicate keys, invalid keys, and strings over 65535 UTF-8 bytes', () => {
    expect(() =>
      encodeStbl([
        { key: 0x12345678, text: 'first' },
        { key: 0x12345678, text: 'duplicate' }
      ])
    ).toThrow(/duplicate/i)

    expect(() => encodeStbl([{ key: -1, text: 'bad' }])).toThrow()
    expect(() => encodeStbl([{ key: 0x1_0000_0000, text: 'bad' }])).toThrow()
    expect(() => encodeStbl([{ key: 1.5, text: 'bad' }])).toThrow()
    expect(() => encodeStbl([{ key: 1, text: 'a'.repeat(65536) }])).toThrow(/65535/)
  })
})

describe('packTs4Script', () => {
  it('packs validated Python files with 16-byte zero .pyc stubs, passes listScriptEntries, and imports live in Python zipimport', async () => {
    const files = [
      {
        path: 'cozy_pkg/helpers.py',
        source: 'def boost_points(base):\n    return base * 3 + 7\n'
      },
      {
        path: 'cozy_pkg/__init__.py',
        source: 'from .helpers import boost_points\n\nMOD_LABEL = "Cozy Boost"\n'
      },
      {
        path: 'happy_top.py',
        source: 'def greet(name):\n    return f"Hello, {name}!"\n'
      }
    ]

    const packed = packTs4Script(files)
    expect(packed.ok).toBe(true)
    if (!packed.ok) return

    // Deterministic across input order
    const packedReversed = packTs4Script([...files].reverse())
    expect(packedReversed.ok).toBe(true)
    if (packedReversed.ok) {
      expect(packedReversed.sha256).toBe(packed.sha256)
      expect(Buffer.compare(packedReversed.bytes, packed.bytes)).toBe(0)
    }

    // SHA-256 matches actual bytes
    expect(packed.sha256).toBe(createHash('sha256').update(packed.bytes).digest('hex'))

    // Inspect ZIP entries and verify every .pyc is exactly 16 zero bytes
    const unzipped = unzipSync(packed.bytes)
    expect(Object.keys(unzipped).sort()).toEqual([
      'cozy_pkg/__init__.py',
      'cozy_pkg/__init__.pyc',
      'cozy_pkg/helpers.py',
      'cozy_pkg/helpers.pyc',
      'happy_top.py',
      'happy_top.pyc'
    ])
    for (const pycName of ['cozy_pkg/__init__.pyc', 'cozy_pkg/helpers.pyc', 'happy_top.pyc']) {
      const pyc = unzipped[pycName]
      expect(pyc).toBeDefined()
      expect(pyc!.length).toBe(16)
      expect(Array.from(pyc!)).toEqual(new Array(16).fill(0))
    }

    const dir = await mkdtemp(join(tmpdir(), 'sims-pack-script-'))
    try {
      const scriptPath = join(dir, 'cozy_boost.ts4script')
      await writeFile(scriptPath, packed.bytes)

      // Passes Sims Helper's own inventory script reader
      const read = await listScriptEntries(scriptPath)
      expect(read.status).toBe('ok')
      if (read.status === 'ok') {
        expect([...read.entries].sort()).toEqual([
          'cozy_pkg/__init__.py',
          'cozy_pkg/__init__.pyc',
          'cozy_pkg/helpers.py',
          'cozy_pkg/helpers.pyc',
          'happy_top.py',
          'happy_top.pyc'
        ])
      }

      // Live Python zipimport test: stale 16-byte zero .pyc is discarded and .py compiles & executes cleanly
      const pyScript = [
        'import json, sys, zipimport',
        'archive = sys.argv[1]',
        'sys.path.insert(0, archive)',
        'importer = zipimport.zipimporter(archive)',
        'top_mod = importer.load_module("happy_top")',
        'pkg_mod = importer.load_module("cozy_pkg")',
        'print(json.dumps({"greet": top_mod.greet("Lila"), "label": pkg_mod.MOD_LABEL, "boost": pkg_mod.boost_points(10)}))'
      ].join('\n')

      const stdout = execFileSync('python3', ['-c', pyScript, scriptPath], { encoding: 'utf8' })
      expect(JSON.parse(stdout.trim())).toEqual({
        greet: 'Hello, Lila!',
        label: 'Cozy Boost',
        boost: 37
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('refuses blocked Python code, private attribute access, bad paths, and empty lists via safety-validator', () => {
    const blockedCases = [
      [{ path: 'bad_os.py', source: 'import os\nx = os.getcwd()\n' }],
      [{ path: 'bad_priv.py', source: 'def f(x):\n    return x._secret\n' }],
      [{ path: '../escape.py', source: 'X = 1\n' }],
      [{ path: 'not_python.txt', source: 'X = 1\n' }],
      []
    ]

    for (const files of blockedCases) {
      const res = packTs4Script(files)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.why).toBe('safety-blocked')
        expect(res.violations && res.violations.length).toBeGreaterThan(0)
      }
    }
  })

  it('fails closed when any packaged directory or nested directory is missing __init__.py', () => {
    const missingRootInit = packTs4Script([{ path: 'pkg/mod.py', source: 'X = 1\n' }])
    expect(missingRootInit.ok).toBe(false)
    if (!missingRootInit.ok) expect(missingRootInit.why).toBe('pack-error')

    const missingNestedInit = packTs4Script([
      { path: 'pkg/__init__.py', source: 'X = 1\n' },
      { path: 'pkg/sub/mod.py', source: 'Y = 2\n' }
    ])
    expect(missingNestedInit.ok).toBe(false)
    if (!missingNestedInit.ok) expect(missingNestedInit.why).toBe('pack-error')

    const nestedOk = packTs4Script([
      { path: 'pkg/__init__.py', source: 'X = 1\n' },
      { path: 'pkg/sub/__init__.py', source: 'Y = 2\n' },
      { path: 'pkg/sub/mod.py', source: 'Z = 3\n' }
    ])
    expect(nestedOk.ok).toBe(true)
  })

  it('writes timezone-independent DOS timestamp bytes (2025-01-01 00:00:00) and identical hashes across timezones', () => {
    const packed = packTs4Script([{ path: 'tz_test.py', source: 'X = 1\n' }])
    expect(packed.ok).toBe(true)
    if (!packed.ok) return

    const view = new DataView(packed.bytes.buffer, packed.bytes.byteOffset, packed.bytes.byteLength)
    // Local file header signature PK\x03\x04, mod time at offset 10, mod date at offset 12
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    expect(view.getUint16(10, true)).toBe(0x0000)
    expect(view.getUint16(12, true)).toBe(0x5a21)

    const hashInTz = (tz: string): string =>
      execFileSync(
        process.execPath,
        [
          '-e',
          `import('./src/main/maker/pack.ts').then((m) => { const r = m.packTs4Script([{ path: 'tz_test.py', source: 'X = 1\\n' }]); if (!r.ok) process.exit(1); process.stdout.write(r.sha256) })`
        ],
        { encoding: 'utf8', env: { ...process.env, TZ: tz } }
      ).trim()

    const utcHash = hashInTz('UTC')
    const nyHash = hashInTz('America/New_York')
    const tokyoHash = hashInTz('Asia/Tokyo')
    expect(utcHash).toBe(packed.sha256)
    expect(nyHash).toBe(utcHash)
    expect(tokyoHash).toBe(utcHash)
  })
})

describe('packDbpf and packTuningPackage (DBPF 2.1)', () => {
  const SAMPLE_BUFF_ID = fnv64HighBit('SimsHelper_CozyBuff')
  const SAMPLE_MODULE_ID = fnv64HighBit('SimsHelper_FastHomework')

  const SAMPLE_BUFF_XML = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<I c="Buff" i="buff" m="buffs.buff" n="SimsHelper_CozyBuff" s="${SAMPLE_BUFF_ID.toString(10)}">`,
    '  <T n="audio_sting_on_add">39b2aa4a:00000000:8af8b916cf64c646</T>',
    '  <T n="buff_description">0x11223344</T>',
    '  <T n="buff_name">0x55667788</T>',
    '  <T n="mood_type">14640</T>',
    '  <T n="mood_weight">2</T>',
    '  <T n="visible">True</T>',
    '  <!-- Repeated tuning notes so zlib compression strictly shrinks the payload for testing -->',
    '  <!-- Repeated tuning notes so zlib compression strictly shrinks the payload for testing -->',
    '  <!-- Repeated tuning notes so zlib compression strictly shrinks the payload for testing -->',
    '</I>'
  ].join('\n')

  const SAMPLE_MODULE_XML = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<M n="SimsHelper_FastHomework" s="${SAMPLE_MODULE_ID.toString(10)}">`,
    '  <C n="HomeworkTuning">',
    '    <T n="speed_multiplier">2.0</T>',
    '  </C>',
    '</M>'
  ].join('\n')

  it('writes valid DBPF 2.1 header/index, compresses with 0x5A42 zlib, and round-trips through readDbpfIndex & readDbpfSummary', async () => {
    const packed = packTuningPackage({
      tuningFiles: [
        { path: 'cozy_buff.xml', xml: SAMPLE_BUFF_XML },
        { path: 'fast_homework.xml', xml: SAMPLE_MODULE_XML }
      ],
      stblStrings: [
        { key: 0x55667788, text: 'Cozy Mood' },
        { keyName: 'cozy_buff_desc', text: 'Feeling extra cozy today.' }
      ],
      stblName: 'SimsHelper_CozyStbl'
    })

    expect(packed.ok).toBe(true)
    if (!packed.ok) return

    const bytes = packed.bytes
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    // Verify 96-byte DBPF 2.1 header
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('DBPF')
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getUint32(8, true)).toBe(1)
    // buff tuning, module tuning, STBL, then the buff's companion SimData
    expect(view.getUint32(36, true)).toBe(4)
    expect(view.getUint32(40, true)).toBe(0)
    expect(view.getUint32(44, true)).toBe(4 + 4 * 32)
    expect(view.getUint32(60, true)).toBe(3)
    const indexOffset = Number(view.getBigUint64(64, true))
    expect(indexOffset).toBeGreaterThanOrEqual(96)
    expect(indexOffset + 4 + 4 * 32).toBe(bytes.length)

    // Verify index flags = 0 and inspect first (zlib-compressed) entry
    expect(view.getUint32(indexOffset, true)).toBe(0)
    const entry0 = indexOffset + 4
    expect(view.getUint32(entry0, true)).toBe(TUNING_TYPE_IDS.buff)
    expect(view.getUint32(entry0 + 4, true)).toBe(0)
    const entry0Offset = view.getUint32(entry0 + 16, true)
    const entry0StoredField = view.getUint32(entry0 + 20, true)
    const entry0RawLen = view.getUint32(entry0 + 24, true)
    const entry0Compression = view.getUint16(entry0 + 28, true)
    const entry0Committed = view.getUint16(entry0 + 30, true)

    expect(entry0Offset).toBe(96)
    expect((entry0StoredField & 0x80000000) >>> 0).toBe(0x80000000)
    const entry0StoredLen = entry0StoredField & 0x7fffffff
    expect(entry0Compression).toBe(0x5a42)
    expect(entry0Committed).toBe(0x0001)
    expect(entry0StoredLen).toBeLessThan(entry0RawLen)

    // Inflate compressed bytes back to exact XML
    const inflated = inflateSync(bytes.subarray(entry0Offset, entry0Offset + entry0StoredLen))
    expect(inflated.toString('utf8')).toBe(SAMPLE_BUFF_XML)

    // Verify through Sims Helper's DBPF readers
    const dir = await mkdtemp(join(tmpdir(), 'sims-pack-dbpf-'))
    try {
      const pkgPath = join(dir, 'cozy_buff.package')
      await writeFile(pkgPath, bytes)

      const summary = await readDbpfSummary(pkgPath)
      expect(summary).toEqual({ status: 'ok', keyCount: 4 })

      const index = await readDbpfIndex(pkgPath)
      expect(index.status).toBe('ok')
      if (index.status === 'ok') {
        const expectedStblInst = `0x${stblInstanceId('SimsHelper_CozyStbl', 0x00).toString(16).toUpperCase().padStart(16, '0')}`
        expect(index.keys).toEqual([
          {
            type: '0x6017E896',
            group: '0x00000000',
            instance: `0x${SAMPLE_BUFF_ID.toString(16).toUpperCase().padStart(16, '0')}`
          },
          {
            type: '0x03B33DDF',
            group: '0x00000000',
            instance: `0x${SAMPLE_MODULE_ID.toString(16).toUpperCase().padStart(16, '0')}`
          },
          {
            type: `0x${STBL_TYPE.toString(16).toUpperCase().padStart(8, '0')}`,
            group: `0x${STBL_GROUP.toString(16).toUpperCase().padStart(8, '0')}`,
            instance: expectedStblInst
          },
          {
            type: '0x545AC67A',
            group: '0x0017E8F6',
            instance: `0x${SAMPLE_BUFF_ID.toString(16).toUpperCase().padStart(16, '0')}`
          }
        ])
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('stores raw (0x0000) when compress=false and auto-hashes missing s attribute (32-bit for trait, 64-bit for other tunings)', () => {
    const traitNoS = '<I c="Trait" i="trait" n="SimsHelper_BookwormPlus" />'
    const buffNoS = '<I c="Buff" i="buff" n="SimsHelper_CozyBuff" />'
    const packed = packTuningPackage({
      tuningFiles: [
        { path: 'bookworm.xml', xml: traitNoS },
        { path: 'cozy_buff.xml', xml: buffNoS }
      ],
      compress: false
    })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return

    const view = new DataView(packed.bytes.buffer, packed.bytes.byteOffset, packed.bytes.byteLength)
    const indexOffset = Number(view.getBigUint64(64, true))

    const traitEntry = indexOffset + 4
    expect(view.getUint32(traitEntry, true)).toBe(TUNING_TYPE_IDS.trait)
    const traitInst = (BigInt(view.getUint32(traitEntry + 8, true)) << 32n) | BigInt(view.getUint32(traitEntry + 12, true))
    expect(traitInst).toBe(BigInt(fnv32HighBit('SimsHelper_BookwormPlus')))
    expect(view.getUint16(traitEntry + 28, true)).toBe(0x0000)

    const buffEntry = traitEntry + 32
    expect(view.getUint32(buffEntry, true)).toBe(TUNING_TYPE_IDS.buff)
    const buffInst = (BigInt(view.getUint32(buffEntry + 8, true)) << 32n) | BigInt(view.getUint32(buffEntry + 12, true))
    expect(buffInst).toBe(fnv64HighBit('SimsHelper_CozyBuff'))
    expect(view.getUint16(buffEntry + 28, true)).toBe(0x0000)
  })

  it('passes buildInventory() and runRules() with zero broken-package, wrong-game-package, or script-too-deep findings', async () => {
    const scriptPack = packTs4Script([
      { path: 'cozy_mod.py', source: 'def tick():\n    return True\n' }
    ])
    const pkgPack = packTuningPackage({
      tuningFiles: [{ path: 'cozy_buff.xml', xml: SAMPLE_BUFF_XML }],
      stblStrings: [{ keyName: 'cozy_title', text: 'Cozy Buff' }]
    })
    expect(scriptPack.ok).toBe(true)
    expect(pkgPack.ok).toBe(true)
    if (!scriptPack.ok || !pkgPack.ok) return

    const simsDir = await mkdtemp(join(tmpdir(), 'sims-pack-integration-'))
    try {
      const modsDir = join(simsDir, 'Mods')
      const modFolder = join(modsDir, 'Sims Helper - Cozy Buff')
      await mkdir(modFolder, { recursive: true })
      await writeFile(
        join(modsDir, 'Resource.cfg'),
        'Priority 500\nPackedFile *.package\nPackedFile */*.package\nPackedFile */*/*.package\n'
      )
      await writeFile(join(modFolder, 'cozy_buff.package'), pkgPack.bytes)
      await writeFile(join(modFolder, 'cozy_mod.ts4script'), scriptPack.bytes)

      const inventory = await buildInventory({ modsDir, curseForgeInstanceFile: null })
      expect(inventory.files.length).toBe(2)

      const nowIso = new Date().toISOString()
      const findings = runRules({
        id: 'scan-pack-test',
        at: nowIso,
        tookMs: 5,
        symptom: 'not-sure',
        folder: { path: simsDir, inOneDrive: false, newestFileAt: new Date() },
        otherFolders: [],
        game: null,
        gameRunning: 'not-running',
        facts: {
          options: { status: 'ok', mods: 'on', scriptMods: 'on' },
          gameUpdatedAt: null,
          thumbCacheAt: null
        },
        inventory,
        logs: []
      })

      const blockedRuleIds = new Set(['broken-package', 'wrong-game-package', 'script-too-deep', 'package-too-deep'])
      expect(findings.filter((f) => blockedRuleIds.has(f.rule))).toEqual([])
      expect(findings).toEqual([])
    } finally {
      await rm(simsDir, { recursive: true, force: true })
    }
  })

  it('refuses invalid XML and bad paths via safety-validator', () => {
    const badInputs = [
      { path: 'doctype.xml', xml: '<!DOCTYPE foo><I i="buff" n="a" s="1" />' },
      { path: 'ns.xml', xml: '<I i="buff" n="a" s="1" xmlns="http://example.com" />' },
      { path: 'badroot.xml', xml: '<Foo i="buff" n="a" s="1" />' },
      { path: '../escape.xml', xml: '<I i="buff" n="a" s="1" />' },
      { path: 'wrong.txt', xml: '<I i="buff" n="a" s="1" />' }
    ]

    for (const file of badInputs) {
      const res = packTuningPackage({ tuningFiles: [file] })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.why).toBe('safety-blocked')
        expect(res.violations && res.violations.length).toBeGreaterThan(0)
      }
    }
  })

  it('fails closed on duplicate TGI keys, unknown resourceType, and empty input', () => {
    expect(() =>
      packDbpf([
        { type: 0x6017e896, group: 0, instance: 1n, data: new Uint8Array([1]) },
        { type: 0x6017e896, group: 0, instance: 1n, data: new Uint8Array([2]) }
      ])
    ).toThrow(/duplicate/i)

    const emptyRes = packTuningPackage({ tuningFiles: [] })
    expect(emptyRes.ok).toBe(false)
    if (!emptyRes.ok) expect(emptyRes.why).toBe('pack-error')

    const unknownTypeRes = packTuningPackage({
      tuningFiles: [{ path: 'a.xml', xml: '<I i="buff" n="a" s="1" />', resourceType: 'not_a_real_type' }]
    })
    expect(unknownTypeRes.ok).toBe(false)
    if (!unknownTypeRes.ok) expect(unknownTypeRes.why).toBe('pack-error')

    const hexInstanceRes = packTuningPackage({
      tuningFiles: [
        { path: 'hex.xml', xml: '<I i="snippet" n="HexTest" s="0x8000000000001234" />', instance: 0x8000000000001234n }
      ],
      compress: false
    })
    expect(hexInstanceRes.ok).toBe(true)
    if (hexInstanceRes.ok) {
      const view = new DataView(hexInstanceRes.bytes.buffer, hexInstanceRes.bytes.byteOffset, hexInstanceRes.bytes.byteLength)
      const idx = Number(view.getBigUint64(64, true)) + 4
      expect(view.getUint32(idx, true)).toBe(TUNING_TYPE_IDS.snippet)
      expect((BigInt(view.getUint32(idx + 8, true)) << 32n) | BigInt(view.getUint32(idx + 12, true))).toBe(0x8000000000001234n)
    }
  })

  it('matches official S4TK DBPF tuning type IDs and rejects conflicting resourceType vs XML i', () => {
    expect(TUNING_TYPE_IDS.broadcaster).toBe(0xdebafb73)
    expect(TUNING_TYPE_IDS.career_track).toBe(0x48c75ce3)
    expect(TUNING_TYPE_IDS.club_seed).toBe(0x2f59b437)
    expect(TUNING_TYPE_IDS.holiday_tradition).toBe(0x3fcd2486)

    const conflict = packTuningPackage({
      tuningFiles: [{ path: 'conflict.xml', xml: '<I i="buff" n="SimsHelper_Conflict" />', resourceType: 'trait' }]
    })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.why).toBe('pack-error')

    const unknownXmlI = packTuningPackage({
      tuningFiles: [{ path: 'unknown_i.xml', xml: '<I i="bogus_type" n="SimsHelper_Bogus" />', resourceType: 'buff' }]
    })
    expect(unknownXmlI.ok).toBe(false)
    if (!unknownXmlI.ok) expect(unknownXmlI.why).toBe('pack-error')
  })

  it('enforces XML s vs DBPF instance consistency, FNV high-bit derivation, and injects missing s into stored XML', () => {
    // Low-bit EA ID in s must be rejected
    const lowBit = packTuningPackage({
      tuningFiles: [{ path: 'low.xml', xml: '<I i="buff" n="SimsHelper_LowBit" s="14640" />' }]
    })
    expect(lowBit.ok).toBe(false)
    if (!lowBit.ok) expect(lowBit.why).toBe('pack-error')

    // Arbitrary high-bit s that contradicts derived FNV of n must be rejected when spec.instance is omitted
    const mismatchedS = packTuningPackage({
      tuningFiles: [{ path: 'mismatch.xml', xml: '<I i="buff" n="SimsHelper_Mismatch" s="0x8000000000001234" />' }]
    })
    expect(mismatchedS.ok).toBe(false)
    if (!mismatchedS.ok) expect(mismatchedS.why).toBe('pack-error')

    // Oversized 64-bit s on a trait must be rejected
    const oversizedTrait = packTuningPackage({
      tuningFiles: [{ path: 'trait64.xml', xml: `<I i="trait" n="SimsHelper_BigTrait" s="${fnv64HighBit('SimsHelper_BigTrait')}" />` }]
    })
    expect(oversizedTrait.ok).toBe(false)
    if (!oversizedTrait.ok) expect(oversizedTrait.why).toBe('pack-error')

    // Missing n attribute on <I> when spec.instance is omitted must be rejected
    const missingN = packTuningPackage({
      tuningFiles: [{ path: 'no_n.xml', xml: '<I i="buff" />' }]
    })
    expect(missingN.ok).toBe(false)
    if (!missingN.ok) expect(missingN.why).toBe('pack-error')

    // Explicit spec.instance validation: low-bit rejected, oversized trait rejected, mismatch with XML s rejected
    const explicitLow = packTuningPackage({
      tuningFiles: [{ path: 'ex_low.xml', xml: '<I i="buff" n="SimsHelper_ExLow" />', instance: 12345n }]
    })
    expect(explicitLow.ok).toBe(false)

    const explicitTrait64 = packTuningPackage({
      tuningFiles: [{ path: 'ex_trait.xml', xml: '<I i="trait" n="SimsHelper_ExTrait" />', instance: 0x8000000100000000n }]
    })
    expect(explicitTrait64.ok).toBe(false)

    const explicitDisagree = packTuningPackage({
      tuningFiles: [{ path: 'ex_disagree.xml', xml: '<I i="buff" n="SimsHelper_ExDis" s="0x8000000000001111" />', instance: 0x8000000000002222n }]
    })
    expect(explicitDisagree.ok).toBe(false)

    // Omitted s injects exact decimal s matching DBPF index instance in stored XML bytes
    const injected = packTuningPackage({
      tuningFiles: [
        { path: 'bookworm.xml', xml: '<I c="Trait" i="trait" n="SimsHelper_BookwormInject" />' },
        { path: 'cozy.xml', xml: '<I c="Buff" i="buff" n="SimsHelper_CozyInject"><T n="visible">True</T></I>' }
      ],
      compress: false
    })
    expect(injected.ok).toBe(true)
    if (!injected.ok) return

    const view = new DataView(injected.bytes.buffer, injected.bytes.byteOffset, injected.bytes.byteLength)
    const idxStart = Number(view.getBigUint64(64, true)) + 4
    const decoder = new TextDecoder()

    const expectedTrait = BigInt(fnv32HighBit('SimsHelper_BookwormInject'))
    const traitInst = (BigInt(view.getUint32(idxStart + 8, true)) << 32n) | BigInt(view.getUint32(idxStart + 12, true))
    const traitOff = view.getUint32(idxStart + 16, true)
    const traitLen = view.getUint32(idxStart + 20, true) & 0x7fffffff
    const traitXml = decoder.decode(injected.bytes.subarray(traitOff, traitOff + traitLen))
    expect(traitInst).toBe(expectedTrait)
    expect(traitXml).toContain(`s="${expectedTrait.toString(10)}"`)

    const buffIdx = idxStart + 32
    const expectedBuff = fnv64HighBit('SimsHelper_CozyInject')
    const buffInst = (BigInt(view.getUint32(buffIdx + 8, true)) << 32n) | BigInt(view.getUint32(buffIdx + 12, true))
    const buffOff = view.getUint32(buffIdx + 16, true)
    const buffLen = view.getUint32(buffIdx + 20, true) & 0x7fffffff
    const buffXml = decoder.decode(injected.bytes.subarray(buffOff, buffOff + buffLen))
    expect(buffInst).toBe(expectedBuff)
    expect(buffXml).toContain(`s="${expectedBuff.toString(10)}"`)
  })
})

function indexEntries(bytes: Uint8Array): { type: number; group: number; instance: bigint; data: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = view.getUint32(36, true)
  let pos = Number(view.getBigUint64(64, true)) + 4
  const out: { type: number; group: number; instance: bigint; data: Uint8Array }[] = []
  for (let i = 0; i < count; i += 1) {
    const offset = view.getUint32(pos + 16, true)
    const stored = bytes.subarray(offset, offset + (view.getUint32(pos + 20, true) & 0x7fffffff))
    out.push({
      type: view.getUint32(pos, true),
      group: view.getUint32(pos + 4, true),
      instance: (BigInt(view.getUint32(pos + 8, true)) << 32n) | BigInt(view.getUint32(pos + 12, true)),
      data: view.getUint16(pos + 28, true) === 0x5a42 ? inflateSync(stored) : stored
    })
    pos += 32
  }
  return out
}

describe('32-bit tuning instance IDs (docs/research/v070-spikes.md §2.2)', () => {
  it('knows the S4TK type IDs for relbit, pie_menu_category, mood and objective', () => {
    expect(TUNING_TYPE_IDS.relbit).toBe(0x0904df10)
    expect(TUNING_TYPE_IDS.pie_menu_category).toBe(0x03e9d964)
    expect(TUNING_TYPE_IDS.mood).toBe(0xba7b60b8)
    expect(TUNING_TYPE_IDS.objective).toBe(0x0069453e)
  })

  it.each([
    ['trait', 'Trait'],
    ['reward', 'Reward'],
    ['aspiration', 'Aspiration'],
    ['relbit', 'RelationshipBit'],
    ['trait', 'Preference'],
    ['snippet', 'ZoneDirectorEventListener']
  ])('derives a 32-bit high-bit ID for i="%s" c="%s" and refuses a 64-bit one', (type, cls) => {
    const name = `SimsHelper_${cls}Width`
    const derived = packTuningPackage({ tuningFiles: [{ path: 'w.xml', xml: `<I c="${cls}" i="${type}" n="${name}" />` }] })
    expect(derived.ok).toBe(true)
    if (!derived.ok) return
    const tuning = indexEntries(derived.bytes).find((e) => e.type === TUNING_TYPE_IDS[type])!
    expect(tuning.instance).toBe(BigInt(fnv32HighBit(name)))
    expect(tuning.instance).toBeLessThanOrEqual(0xffffffffn)

    const wide = packTuningPackage({
      tuningFiles: [{ path: 'w.xml', xml: `<I c="${cls}" i="${type}" n="${name}" />`, instance: fnv64HighBit(name) }]
    })
    expect(wide.ok).toBe(false)
    const lowBit = packTuningPackage({ tuningFiles: [{ path: 'w.xml', xml: `<I c="${cls}" i="${type}" n="${name}" />`, instance: 12345n }] })
    expect(lowBit.ok).toBe(false)
    if (!lowBit.ok) expect(lowBit.detail).toMatch(/Invalid tuning instance ID/)
  })

  it('keeps 64-bit high-bit IDs for other types', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'l.xml', xml: '<I c="Loot" i="action" n="SimsHelper_WideLoot" />' }] })
    expect(packed.ok).toBe(true)
    if (packed.ok) expect(indexEntries(packed.bytes)[0]!.instance).toBe(fnv64HighBit('SimsHelper_WideLoot'))
  })

  it('refuses DevelopmentalMilestone, which needs 31-bit IDs', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'm.xml', xml: '<I c="DevelopmentalMilestone" i="snippet" n="SimsHelper_Milestone" />' }] })
    expect(packed.ok).toBe(false)
    if (!packed.ok) expect(packed.detail).toMatch(/31-bit/)
  })
})

describe('ASCII tuning names (audit §A #6)', () => {
  it.each(['SimsHelper_Café', 'SimsHelper_İstanbul', 'SimsHelper_😀', 'SimsHelper_tab\there'])('refuses n="%s"', (name) => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'u.xml', xml: `<I c="Buff" i="buff" n="${name}" />` }] })
    expect(packed.ok).toBe(false)
    if (!packed.ok) {
      expect(packed.why).toBe('pack-error')
      expect(packed.detail).toMatch(/ASCII/)
    }
  })

  it.each(['SimsHelper_Caf&#233;', 'SimsHelper_Caf&#xE9;', 'SimsHelper_tab&#9;here', 'SimsHelper_Trail&#x09;', '\u00a0SimsHelper_Lead'])(
    'refuses n="%s" after decoding character references, before trimming',
    (name) => {
      const packed = packTuningPackage({ tuningFiles: [{ path: 'u.xml', xml: `<I c="Buff" i="buff" n="${name}" />` }] })
      expect(packed.ok).toBe(false)
      if (!packed.ok) expect(packed.detail).toMatch(/ASCII/)
    }
  )

  it('accepts an ASCII character reference in n and hashes the decoded name', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'u.xml', xml: '<I c="Buff" i="buff" n="sims_helper_&#97;b" />' }] })
    expect(packed.ok).toBe(true)
    if (packed.ok) expect(indexEntries(packed.bytes)[0]!.instance).toBe(fnv64HighBit('sims_helper_ab'))
  })

  it('refuses non-ASCII STBL key names, key texts and STBL names it would hash', () => {
    const tuningFiles = [{ path: 'b.xml', xml: '<I c="Buff" i="buff" n="sims_helper_b" />' }]
    expect(packTuningPackage({ tuningFiles, stblStrings: [{ keyName: 'sims_helper_café', text: 'x' }] }).ok).toBe(false)
    expect(packTuningPackage({ tuningFiles, stblStrings: [{ text: 'Café' }] }).ok).toBe(false)
    expect(packTuningPackage({ tuningFiles, stblStrings: [{ text: 'x' }], stblName: 'sims_helper_café' }).ok).toBe(false)
    // Non-ASCII display text is fine when the key is not hashed from it.
    expect(packTuningPackage({ tuningFiles, stblStrings: [{ keyName: 'sims_helper_cafe', text: 'Café' }] }).ok).toBe(true)
    expect(packTuningPackage({ tuningFiles, stblStrings: [{ key: 0x1234, text: 'Café' }] }).ok).toBe(true)
  })

  it('refuses a non-ASCII n even when the instance is given explicitly', () => {
    const packed = packTuningPackage({
      tuningFiles: [{ path: 'u.xml', xml: '<I c="Buff" i="buff" n="SimsHelper_Naïve" />', instance: fnv64HighBit('x') }]
    })
    expect(packed.ok).toBe(false)
  })

  it('agrees with the SimData UTF-8 hash on every accepted name', () => {
    expect(fnv32('SimsHelper_CozyBuff')).toBe(fnv32Utf8('SimsHelper_CozyBuff'))
  })
})

describe('companion SimData in packTuningPackage (docs/research/v070-spikes.md §2.1)', () => {
  const BUFF = [
    '<I c="Buff" i="buff" n="sims_helper_cozy_buff">',
    '  <T n="buff_name">0x55667788</T>',
    '  <E n="mood_type">Mood_Happy</E>',
    '</I>'
  ].join('\n')

  it('emits a SimData with the same instance as the buff, in the buff SimData group, after the STBL', () => {
    const packed = packTuningPackage({
      tuningFiles: [{ path: 'cozy_buff.xml', xml: BUFF }],
      stblStrings: [{ key: 0x55667788, text: 'Cozy' }]
    })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return
    const entries = indexEntries(packed.bytes)
    expect(entries.map((e) => e.type)).toEqual([TUNING_TYPE_IDS.buff, STBL_TYPE, SIMDATA_RESOURCE_TYPE])
    const [tuning, , simData] = entries as [(typeof entries)[0], unknown, (typeof entries)[0]]
    expect(simData.group).toBe(0x0017e8f6)
    expect(simData.instance).toBe(tuning.instance)
    expect(simData.instance).toBe(fnv64HighBit('sims_helper_cozy_buff'))

    const doc = decodeSimData(simData.data)
    const table = doc.tables[0] as SimDataObjectTable
    expect(table.name).toBe('sims_helper_cozy_buff')
    expect(doc.schemas[0]!.name).toBe('Buff')
    expect(table.rows[0]!['buff_name']).toBe(0x55667788)

    expect(packed.simData).toEqual({
      companions: [{ path: 'cozy_buff.xml', schema: 'Buff', group: 0x0017e8f6, instance: tuning.instance }],
      skipped: [],
      dropped: [{ path: 'cozy_buff.xml', column: 'mood_type', reason: expect.stringMatching(/tuning ID/) }]
    })
  })

  it('pairs a trait SimData with its 32-bit instance', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 't.xml', xml: '<I c="Trait" i="trait" n="sims_helper_bookworm" />' }] })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return
    const [tuning, simData] = indexEntries(packed.bytes)
    expect(simData!.type).toBe(SIMDATA_RESOURCE_TYPE)
    expect(simData!.group).toBe(0x005fdd0c)
    expect(simData!.instance).toBe(BigInt(fnv32HighBit('sims_helper_bookworm')))
    expect(simData!.instance).toBe(tuning!.instance)
  })

  it('emits no SimData for types that do not use it, or for module roots', () => {
    const packed = packTuningPackage({
      tuningFiles: [
        { path: 'i.xml', xml: '<I c="SuperInteraction" i="interaction" n="sims_helper_chat" />' },
        { path: 'm.xml', xml: '<M n="sims_helper_module"><C n="X" /></M>' }
      ]
    })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return
    expect(indexEntries(packed.bytes).some((e) => e.type === SIMDATA_RESOURCE_TYPE)).toBe(false)
    expect(packed.simData).toEqual({ companions: [], skipped: [], dropped: [] })
  })

  it('still packs a tuning whose class has no measured schema, and reports the skip', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'h.xml', xml: '<I c="HolidayTradition" i="holiday_tradition" n="sims_helper_feast" />' }] })
    expect(packed.ok).toBe(true)
    if (!packed.ok) return
    expect(indexEntries(packed.bytes).map((e) => e.type)).toEqual([TUNING_TYPE_IDS.holiday_tradition])
    expect(packed.simData?.skipped).toEqual([{ path: 'h.xml', reason: expect.stringMatching(/no measured SimData schema/) }])
  })

  it('maps an alias i= to its canonical SimData type (commodity -> statistic group)', () => {
    const packed = packTuningPackage({ tuningFiles: [{ path: 'c.xml', xml: '<I c="Statistic" i="commodity" n="sims_helper_energy" />' }] })
    expect(packed.ok).toBe(true)
    if (packed.ok) expect(packed.simData?.companions[0]?.group).toBe(0x009bc58e)
  })
})
