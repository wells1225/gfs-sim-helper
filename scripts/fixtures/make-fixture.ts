import { mkdir, open, readdir, readFile, realpath, rm, utimes } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeDefaultPayload, parseHexUint32, parseHexUint64, writeDbpf, writeRawDbpf } from './dbpf.ts'
import type { ResourceKey } from './dbpf.ts'
import { writeMinimalVersionPe } from './pe.ts'
import { createRng } from './prng.ts'
import { resourceEntryFromSpec } from './resources.ts'
import type { AppStateFileSpec, FixtureSpec, GameInstallSpec, UserFolderSpec } from './spec-types.ts'
import {
  renderBetterExceptionsHtml,
  renderConfigLog,
  renderCurseForgeAddonGameInstance,
  renderGameVersion,
  renderGameVersionWithBinaryPrefix,
  renderLastCrash,
  renderLastException,
  renderLastUiException,
  renderMcccLastExceptionHtml,
  renderOptionsIni,
  renderResourceCfg
} from './templates.ts'
import { makeDummyPyc, writeZip } from './zip.ts'

export interface GenerateResult {
  specName: string
  outDir: string
  fileCount: number
  elapsedMs: number
}

interface PlannedFile {
  relPath: string
  data: Buffer
  mtime: Date
}

const WRITE_CONCURRENCY = 64

const BULK_PACKAGE_CATEGORIES = [
  'CAS/Hair',
  'CAS/Tops',
  'CAS/Bottoms',
  'CAS/Shoes',
  'CAS/Accessories/Glasses',
  'CAS/SkinDetails/Presets/Eyebrows',
  'BuildBuy/Kitchen/Counters/Modern',
  'BuildBuy/LivingRoom/Sofas',
  'BuildBuy/Lighting/Lamps/Vintage/Wall',
  'BuildBuy/Clutter/Books/Desk/Tiny/Misc',
  'Gameplay/Traits',
  'Gameplay/Careers/Overrides'
] as const

// Made-up folder names: the repo is public, so no real creator is named here.
const BULK_SCRIPT_CREATORS = [
  'Creator01',
  'Creator02',
  'Creator03',
  'Creator04',
  'Creator05',
  'Creator06',
  'Creator07',
  'Creator08',
  'Creator09',
  'Creator10'
] as const

const BULK_RESOURCE_TYPES = [
  0x03b33ddf, // Tuning XML
  0x545ac67a, // SimData
  0x034aeecb, // CASP
  0x220557da, // STBL
  0x319e4f1d // Object Catalog
] as const

function parseUtcDate(iso: string): Date {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid ISO timestamp: ${iso}`)
  }
  return new Date(ms)
}

function joinPosix(...parts: string[]): string {
  return parts.map((p) => p.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')
}

function parseKeys(keys: ReadonlyArray<{ type: string; group: string; instance: string }>): ResourceKey[] {
  return keys.map((k) => ({
    type: parseHexUint32(k.type),
    group: parseHexUint32(k.group),
    instance: parseHexUint64(k.instance)
  }))
}

function encodeVarint(value: bigint): number[] {
  let v = BigInt.asUintN(64, value)
  const out: number[] = []
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return out
}

function encodeProtoStringField(fieldNumber: number, text: string): Buffer {
  const utf8 = Buffer.from(text, 'utf8')
  const tag = encodeVarint(BigInt((fieldNumber << 3) | 2))
  const len = encodeVarint(BigInt(utf8.length))
  return Buffer.concat([Buffer.from(tag), Buffer.from(len), utf8])
}

function encodeProtoVarintField(fieldNumber: number, value: bigint): Buffer {
  const tag = encodeVarint(BigInt((fieldNumber << 3) | 0))
  return Buffer.concat([Buffer.from(tag), Buffer.from(encodeVarint(value))])
}

function makeMinimalFixtureJpeg(width = 32, height = 32): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, (height >>> 8) & 0xff, height & 0xff, (width >>> 8) & 0xff, width & 0xff, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0xff, 0xd9
  ])
}

function makeFixtureCaspBytes(name: string, geomRefs: readonly bigint[]): Buffer {
  const utf16 = Buffer.alloc(name.length * 2)
  for (let i = 0; i < name.length; i += 1) {
    utf16.writeUInt16BE(name.charCodeAt(i), i * 2)
  }
  const bodySize = 4 + 1 + utf16.length + 4
  const tgiOffset = bodySize
  // Always emit at least one RLE2 key so CASP decodes as 'full' even when geomRefs is empty.
  const keys: Array<{ type: number; group: number; instance: bigint }> = [
    ...geomRefs.map((inst) => ({ type: 0x015a1849, group: 0, instance: inst })),
    { type: 0x3453cf95, group: 0, instance: 0x0000000100000001n }
  ]
  const out = Buffer.alloc(8 + tgiOffset + 1 + keys.length * 16)
  out.writeUInt32LE(0x2f, 0)
  out.writeUInt32LE(tgiOffset, 4)
  out.writeUInt32LE(0, 8)
  out[12] = utf16.length
  utf16.copy(out, 13)
  const tablePos = 8 + tgiOffset
  out[tablePos] = keys.length
  let pos = tablePos + 1
  for (const k of keys) {
    out.writeBigUInt64LE(k.instance, pos)
    out.writeUInt32LE(k.type >>> 0, pos + 8)
    out.writeUInt32LE(k.group >>> 0, pos + 12)
    pos += 16
  }
  return out
}

function planGameInstall(install: GameInstallSpec, baseDate: Date, files: PlannedFile[]): void {
  const root = install.relPath

  // Minimal valid PE64 executable carrying a VS_VERSIONINFO resource + base Data folder
  files.push({
    relPath: joinPosix(root, 'Game/Bin/TS4_x64.exe'),
    data: writeMinimalVersionPe(install.version),
    mtime: baseDate
  })
  const clientKeys: ResourceKey[] = [{ type: 0x220557da, group: 0x00000000, instance: 0x0000000000000001n }]
  if (install.eaClientKeys) {
    const geomCount = install.eaClientKeys.geomCount ?? 0
    for (let g = 0; g < geomCount; g += 1) {
      clientKeys.push({ type: 0x015a1849, group: 0x00000000, instance: 0x0000000400000001n + BigInt(g) })
    }
    for (const hex of install.eaClientKeys.caspInstances ?? []) {
      clientKeys.push({ type: 0x034aeecb, group: 0x00000000, instance: parseHexUint64(hex) })
    }
    for (const hex of install.eaClientKeys.objdInstances ?? []) {
      clientKeys.push({ type: 0xc0db5ae7, group: 0x00000000, instance: parseHexUint64(hex) })
    }
    for (const hex of install.eaClientKeys.modlInstances ?? []) {
      clientKeys.push({ type: 0x01661233, group: 0x00000000, instance: parseHexUint64(hex) })
    }
  }
  files.push({
    relPath: joinPosix(root, 'Data/Client/ClientFullBuild0.package'),
    data: writeDbpf({
      keys: clientKeys,
      seed: 101
    }),
    mtime: baseDate
  })

  for (let i = 0; i < install.packs.length; i += 1) {
    const pack = install.packs[i] as string
    files.push({
      relPath: joinPosix(root, pack, 'SimulationFullBuild0.package'),
      data: writeDbpf({
        keys: [{ type: 0x03b33ddf, group: i + 1, instance: BigInt(0x100000 + i) }],
        seed: 200 + i
      }),
      mtime: baseDate
    })
  }

  for (let i = 0; i < (install.deltaOnlyPacks ?? []).length; i += 1) {
    const pack = (install.deltaOnlyPacks as string[])[i] as string
    files.push({
      relPath: joinPosix(root, 'Delta', pack, 'SimulationDeltaBuild0.package'),
      data: writeDbpf({
        keys: [{ type: 0x03b33ddf, group: 0x80000000 + i, instance: BigInt(0x200000 + i) }],
        seed: 400 + i
      }),
      mtime: baseDate
    })
  }
}

function decodePayload(spec: { content?: string; text?: string; base64?: string; hex?: string }): Buffer | null {
  if (spec.base64 !== undefined) {
    return Buffer.from(spec.base64, 'base64')
  }
  if (spec.hex !== undefined) {
    return Buffer.from(spec.hex.replace(/\s+/g, ''), 'hex')
  }
  const text = spec.text ?? spec.content
  if (text !== undefined) {
    return Buffer.from(text, 'utf8')
  }
  return null
}

function makeSavePayload(label: string, rng: ReturnType<typeof createRng>, bytes?: number): Buffer {
  const header = Buffer.from(label, 'ascii')
  if (bytes === undefined) {
    return Buffer.concat([header, rng.bytes(32)])
  }
  if (bytes <= header.length) {
    return header.subarray(0, Math.max(0, bytes))
  }
  return Buffer.concat([header, rng.bytes(bytes - header.length)])
}

function planUserFolder(
  folder: UserFolderSpec,
  baseDate: Date,
  specSeed: number,
  folderIndex: number,
  files: PlannedFile[],
  emptyDirs: Set<string>
): void {
  const root = folder.relPath
  const folderDate = folder.folderMtime ? parseUtcDate(folder.folderMtime) : baseDate
  const optionsDate = folder.optionsMtime ? parseUtcDate(folder.optionsMtime) : folderDate
  const versionDate = folder.gameVersionMtime ? parseUtcDate(folder.gameVersionMtime) : folderDate
  const thumbDate = folder.thumbCacheMtime ? parseUtcDate(folder.thumbCacheMtime) : folderDate
  const rng = createRng((specSeed ^ ((folderIndex + 1) * 0x9e3779b1)) >>> 0)

  // Core user files
  if (!folder.omitOptionsIni) {
    files.push({
      relPath: joinPosix(root, 'Options.ini'),
      data: Buffer.from(renderOptionsIni(folder.options), 'utf8'),
      mtime: optionsDate
    })
  }
  files.push({
    relPath: joinPosix(root, 'GameVersion.txt'),
    data: folder.gameVersionBinaryPrefix
      ? renderGameVersionWithBinaryPrefix(folder.gameVersion)
      : Buffer.from(renderGameVersion(folder.gameVersion), 'utf8'),
    mtime: versionDate
  })
  files.push({
    relPath: joinPosix(root, 'Config.log'),
    data: Buffer.from(renderConfigLog(folder.gameVersion), 'utf8'),
    mtime: folderDate
  })

  // Mods/Resource.cfg
  files.push({
    relPath: joinPosix(root, 'Mods/Resource.cfg'),
    data: Buffer.from(renderResourceCfg(folder.resourceCfgDepth ?? 5), 'utf8'),
    mtime: folderDate
  })

  // saves/ (8-digit Slot_XXXXXXXX.save + rolling .ver0..4)
  if (folder.saves !== undefined) {
    for (const slot of folder.saves) {
      const slotDate = slot.mtime ? parseUtcDate(slot.mtime) : folderDate
      files.push({
        relPath: joinPosix(root, 'saves', slot.name),
        data: makeSavePayload(`SIMS4-FIXTURE-SAVE-${slot.name}:`, rng, slot.bytes),
        mtime: slotDate
      })
      const verCount = Math.max(0, Math.min(5, slot.verCount ?? 0))
      for (let v = 0; v < verCount; v += 1) {
        files.push({
          relPath: joinPosix(root, 'saves', `${slot.name}.ver${v}`),
          data: makeSavePayload(`SIMS4-FIXTURE-SAVE-${slot.name}-VER${v}:`, rng),
          mtime: new Date(slotDate.getTime() - (v + 1) * 3600_000)
        })
      }
    }
  } else {
    files.push({
      relPath: joinPosix(root, 'saves/Slot_00000002.save'),
      data: Buffer.concat([Buffer.from('SIMS4-FIXTURE-SAVE-00000002:', 'ascii'), rng.bytes(32)]),
      mtime: folderDate
    })
    files.push({
      relPath: joinPosix(root, 'saves/Slot_00000002.save.ver0'),
      data: Buffer.concat([Buffer.from('SIMS4-FIXTURE-SAVE-VER0:', 'ascii'), rng.bytes(32)]),
      mtime: new Date(folderDate.getTime() - 3600_000)
    })
    files.push({
      relPath: joinPosix(root, 'saves/Slot_00000002.save.ver1'),
      data: Buffer.concat([Buffer.from('SIMS4-FIXTURE-SAVE-VER1:', 'ascii'), rng.bytes(32)]),
      mtime: new Date(folderDate.getTime() - 7200_000)
    })
  }

  // Tray/ (realistic protobuf Tray sets when trayItems is provided, else default placeholder set)
  if (folder.trayItems && folder.trayItems.length > 0) {
    const thumbJpg = makeMinimalFixtureJpeg(48, 48)
    const thumbHeader = Buffer.alloc(24, 0x01)
    const wrappedThumb = Buffer.concat([thumbHeader, thumbJpg])
    for (let t = 0; t < folder.trayItems.length; t += 1) {
      const item = folder.trayItems[t]!
      const instHex = `0x${parseHexUint64(item.instance).toString(16).toLowerCase().padStart(16, '0')}`
      const typePrefix = item.kind === 'household' ? '0x00000001' : item.kind === 'lot' ? '0x00000002' : '0x00000003'
      const baseName = `${typePrefix}!${instHex}`
      const mtime = new Date(folderDate.getTime() - t * 60_000)

      const metaParts: Buffer[] = []
      if (item.title) metaParts.push(encodeProtoStringField(3, item.title))
      if (item.creator) metaParts.push(encodeProtoStringField(27, item.creator))
      if (metaParts.length === 0) metaParts.push(encodeProtoVarintField(1, 1n))
      files.push({
        relPath: joinPosix(root, `Tray/${baseName}.trayitem`),
        data: Buffer.concat(metaParts),
        mtime
      })

      const dataExt = item.kind === 'household' ? 'householdbinary' : item.kind === 'lot' ? 'blueprint' : 'room'
      const dataParts = item.refs.map((hex, rIdx) => encodeProtoVarintField(10 + rIdx, parseHexUint64(hex)))
      let dataBuf = dataParts.length > 0 ? Buffer.concat(dataParts) : encodeProtoVarintField(1, 1n)
      if (item.truncated) {
        // Append an incomplete varint tag/value at the end to simulate a truncated Library file.
        dataBuf = Buffer.concat([dataBuf, Buffer.from([0x10, 0x80, 0x80])])
      }
      files.push({
        relPath: joinPosix(root, `Tray/${baseName}.${dataExt}`),
        data: dataBuf,
        mtime
      })

      const primaryThumbExt = item.kind === 'household' ? 'hhi' : item.kind === 'lot' ? 'bpi' : 'rmi'
      files.push({
        relPath: joinPosix(root, `Tray/${baseName}.${primaryThumbExt}`),
        data: wrappedThumb,
        mtime
      })
      for (let s = 0; s < (item.simThumbs ?? 0); s += 1) {
        const sType = `0x${(0x00000010 + s).toString(16).padStart(8, '0')}`
        files.push({
          relPath: joinPosix(root, `Tray/${sType}!${instHex}.sgi`),
          data: wrappedThumb,
          mtime
        })
      }
    }
  } else {
    const trayPrefix = '0x00000000!0x0001020304050607'
    for (const ext of ['trayitem', 'householdbinary', 'hhi', 'sgi']) {
      files.push({
        relPath: joinPosix(root, `Tray/${trayPrefix}.${ext}`),
        data: Buffer.concat([Buffer.from(`SIMS4-FIXTURE-TRAY-${ext}:`, 'ascii'), rng.bytes(16)]),
        mtime: folderDate
      })
    }
  }

  // Caches
  files.push({
    relPath: joinPosix(root, 'localthumbcache.package'),
    data: writeDbpf({
      keys: [{ type: 0x3c1af1f2, group: 0x00000000, instance: 0x000000000000cafen }],
      seed: specSeed + 11
    }),
    mtime: thumbDate
  })
  files.push({
    relPath: joinPosix(root, 'avatarcache.package'),
    data: writeDbpf({
      keys: [{ type: 0x3c1af1f2, group: 0x00000000, instance: 0x000000000000beefn }],
      seed: specSeed + 12
    }),
    mtime: thumbDate
  })
  files.push({
    relPath: joinPosix(root, 'cachestr/spotlight_en-us.package'),
    data: writeDbpf({
      keys: [{ type: 0x220557da, group: 0x00000000, instance: 0x0000000000001001n }],
      seed: specSeed + 13
    }),
    mtime: thumbDate
  })
  emptyDirs.add(joinPosix(root, 'cache'))
  emptyDirs.add(joinPosix(root, 'onlinethumbnailcache'))

  // Explicit .package files
  for (let i = 0; i < (folder.packages ?? []).length; i += 1) {
    const pkg = (folder.packages as NonNullable<UserFolderSpec['packages']>)[i] as NonNullable<
      UserFolderSpec['packages']
    >[number]
    const keys = parseKeys(pkg.keys)
    const payloads: Array<Buffer | undefined> = keys.map(() => undefined)
    for (const casp of pkg.caspSpecs ?? []) {
      const inst = parseHexUint64(casp.instance)
      const group = casp.group ? parseHexUint32(casp.group) : 0
      const geomRefs = (casp.geomRefs ?? []).map((g) => parseHexUint64(g))
      keys.push({ type: 0x034aeecb, group, instance: inst })
      payloads.push(makeFixtureCaspBytes(casp.name, geomRefs))
      if (casp.withThumb) {
        keys.push({ type: 0x3c1af1f2, group: 0, instance: inst })
        payloads.push(makeMinimalFixtureJpeg(64, 64))
      }
    }
    const seed = pkg.payloadSeed ?? specSeed + 1000 + i
    if (pkg.resources && ((pkg.variant !== undefined && pkg.variant !== 'valid') || (pkg.constantFlags ?? 0) !== 0)) {
      throw new Error(`${pkg.relPath}: resources are written without variant or constantFlags; drop one of them`)
    }
    const data = pkg.resources
      ? writeRawDbpf([
          ...keys.map((key, k) => ({ key, payload: payloads[k] ?? makeDefaultPayload(key, k, seed) })),
          ...pkg.resources.map((resource) => resourceEntryFromSpec(resource))
        ]).bytes
      : writeDbpf({
          keys,
          payloads,
          variant: pkg.variant ?? 'valid',
          constantFlags: pkg.constantFlags ?? 0,
          seed
        })
    files.push({
      relPath: joinPosix(root, 'Mods', pkg.relPath),
      data,
      mtime: pkg.mtime ? parseUtcDate(pkg.mtime) : folderDate
    })
  }

  // Explicit .ts4script files
  for (let i = 0; i < (folder.scripts ?? []).length; i += 1) {
    const script = (folder.scripts as NonNullable<UserFolderSpec['scripts']>)[i] as NonNullable<
      UserFolderSpec['scripts']
    >[number]
    const scriptSeed = script.payloadSeed ?? specSeed + 2000 + i
    const entries = script.entries.map((entrySpec, entryIdx) => {
      if (typeof entrySpec === 'string') {
        return {
          name: entrySpec,
          data: makeDummyPyc(entrySpec, scriptSeed + entryIdx * 31)
        }
      }
      const explicit = decodePayload(entrySpec)
      return {
        name: entrySpec.name,
        data: explicit ?? makeDummyPyc(entrySpec.name, scriptSeed + entryIdx * 31)
      }
    })
    files.push({
      relPath: joinPosix(root, 'Mods', script.relPath),
      data: writeZip(entries),
      mtime: script.mtime ? parseUtcDate(script.mtime) : folderDate
    })
  }

  // Explicit .zip archives dropped in Mods/
  for (const archive of folder.archives ?? []) {
    const entries = archive.entries.map((e) => ({
      name: e.name,
      data: Buffer.from(e.content, 'utf8')
    }))
    files.push({
      relPath: joinPosix(root, 'Mods', archive.relPath),
      data: writeZip(entries),
      mtime: archive.mtime ? parseUtcDate(archive.mtime) : folderDate
    })
  }

  // Extra loose files in Mods/ (text or raw binary, e.g. stray programs)
  for (const extra of folder.extraModFiles ?? []) {
    files.push({
      relPath: joinPosix(root, 'Mods', extra.relPath),
      data: decodePayload(extra) ?? Buffer.alloc(0),
      mtime: extra.mtime ? parseUtcDate(extra.mtime) : folderDate
    })
  }

  // Bulk generated mods (e.g. `big` fixture)
  if (folder.bulkMods) {
    const bulkRng = createRng((specSeed ^ 0x517cc1b7) >>> 0)
    const { packageCount, scriptCount, maxPackageDepth, maxScriptDepth } = folder.bulkMods

    const allowedCategories = BULK_PACKAGE_CATEGORIES.filter((cat) => {
      const depth = cat.split('/').length
      return depth <= maxPackageDepth
    })

    for (let i = 0; i < packageCount; i += 1) {
      const padded = String(i + 1).padStart(5, '0')
      const useRoot = i % 10 === 0 || allowedCategories.length === 0
      const relDir = useRoot ? '' : bulkRng.pick(allowedCategories)
      const fileName = `cc_item_${padded}.package`
      const relPath = relDir ? `${relDir}/${fileName}` : fileName

      const keyCount = 1 + (i % 3)
      const keys: ResourceKey[] = []
      for (let k = 0; k < keyCount; k += 1) {
        const type = BULK_RESOURCE_TYPES[(i + k) % BULK_RESOURCE_TYPES.length] as number
        const high = BigInt(0x00010000 + (i % 1024))
        const low = BigInt((i + 1) * 16 + k)
        keys.push({
          type,
          group: 0x00000000,
          instance: (high << 32n) | low
        })
      }

      const offsetSec = (i % 720) * 60
      const mtime = new Date(folderDate.getTime() - offsetSec * 1000)

      files.push({
        relPath: joinPosix(root, 'Mods', relPath),
        data: writeDbpf({
          keys,
          seed: specSeed + 10000 + i
        }),
        mtime
      })
    }

    for (let i = 0; i < scriptCount; i += 1) {
      const padded = String(i + 1).padStart(4, '0')
      const creator = BULK_SCRIPT_CREATORS[i % BULK_SCRIPT_CREATORS.length] as string
      const atRoot = maxScriptDepth === 0 || i % 5 === 0
      const relPath = atRoot ? `script_mod_${padded}.ts4script` : `${creator}/script_mod_${padded}.ts4script`
      const modPkg = `mod_${padded}`

      const entries = [
        { name: `${modPkg}/__init__.pyc`, data: makeDummyPyc(`${modPkg}/__init__.pyc`, specSeed + 50000 + i * 2) },
        { name: `${modPkg}/main.pyc`, data: makeDummyPyc(`${modPkg}/main.pyc`, specSeed + 50001 + i * 2) }
      ]

      const offsetSec = (i % 300) * 60
      const mtime = new Date(folderDate.getTime() - offsetSec * 1000)

      files.push({
        relPath: joinPosix(root, 'Mods', relPath),
        data: writeZip(entries),
        mtime
      })
    }
  }

  // Logs
  const logs = folder.logs
  if (logs) {
    for (const le of logs.lastExceptions ?? []) {
      files.push({
        relPath: joinPosix(root, le.fileName),
        data: Buffer.from(renderLastException(le), 'utf8'),
        mtime: le.mtime ? parseUtcDate(le.mtime) : folderDate
      })
    }
    for (const ui of logs.lastUiExceptions ?? []) {
      files.push({
        relPath: joinPosix(root, ui.fileName),
        data: Buffer.from(renderLastUiException(ui), 'utf8'),
        mtime: ui.mtime ? parseUtcDate(ui.mtime) : folderDate
      })
    }
    for (const crash of logs.lastCrashes ?? []) {
      files.push({
        relPath: joinPosix(root, crash.fileName),
        data: Buffer.from(renderLastCrash(crash), 'utf8'),
        mtime: crash.mtime ? parseUtcDate(crash.mtime) : folderDate
      })
    }
    for (const be of logs.betterExceptions ?? []) {
      files.push({
        relPath: joinPosix(root, be.fileName),
        data: Buffer.from(renderBetterExceptionsHtml(be), 'utf8'),
        mtime: be.mtime ? parseUtcDate(be.mtime) : folderDate
      })
    }
    for (const mccc of logs.mcccExceptions ?? []) {
      files.push({
        relPath: joinPosix(root, 'Mods', mccc.relPath),
        data: Buffer.from(renderMcccLastExceptionHtml(mccc), 'utf8'),
        mtime: mccc.mtime ? parseUtcDate(mccc.mtime) : folderDate
      })
    }
    for (const rawLog of logs.rawLogs ?? []) {
      files.push({
        relPath: joinPosix(root, rawLog.relPath),
        data: Buffer.from(rawLog.content, 'utf8'),
        mtime: rawLog.mtime ? parseUtcDate(rawLog.mtime) : folderDate
      })
    }
  }
}

/** A folder whose directories, and every directory below it, get `date` as their mtime. */
interface DirDate {
  relPath: string
  date: Date
}

async function writePlannedFiles(
  outDir: string,
  files: readonly PlannedFile[],
  emptyDirs: ReadonlySet<string>,
  baseDate: Date,
  dirDates: readonly DirDate[]
): Promise<void> {
  const leafDirs = new Set<string>([outDir])
  for (const dir of emptyDirs) {
    leafDirs.add(join(outDir, dir))
  }
  for (const file of files) {
    leafDirs.add(dirname(join(outDir, file.relPath)))
  }

  // Create unique leaf directories once before parallel file writes.
  for (const dir of leafDirs) {
    await mkdir(dir, { recursive: true })
  }

  // Collect every directory (including intermediate parents up to outDir) for deterministic mtimes.
  const allDirs = new Set<string>([outDir])
  for (const dir of leafDirs) {
    let current = dir
    while (current.length > outDir.length && !allDirs.has(current)) {
      allDirs.add(current)
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }

  let nextIndex = 0
  const workerCount = Math.min(WRITE_CONCURRENCY, Math.max(1, files.length))

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex
      if (idx >= files.length) {
        return
      }
      nextIndex = idx + 1
      const item = files[idx] as PlannedFile
      const fullPath = join(outDir, item.relPath)
      const handle = await open(fullPath, 'w')
      try {
        await handle.writeFile(item.data)
        await handle.utimes(item.mtime, item.mtime)
      } finally {
        await handle.close()
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  // Set deterministic mtimes on all directories bottom-up. A directory inside a user folder
  // takes that folder's date, so a stale folder never looks newer than its files.
  const roots = dirDates
    .map((d) => ({ dir: join(outDir, d.relPath), date: d.date }))
    .sort((a, b) => b.dir.length - a.dir.length)
  const sortedDirs = [...allDirs].sort((a, b) => b.length - a.length)
  for (const dir of sortedDirs) {
    const root = roots.find((r) => dir === r.dir || dir.startsWith(r.dir + sep))
    const date = root ? root.date : baseDate
    await utimes(dir, date, date)
  }
}

/** Where the app keeps its own data inside a fixture (LOCALAPPDATA is Users/Player/AppData/Local in launchApp). */
export const APP_DATA_REL = 'Users/Player/AppData/Local/SimsHelper'

/** Builder G1: the relPath under APP_DATA_REL for one app-state file, or an error for a path outside state/. */
export function appStateRelPath(relPath: string): string {
  if (typeof relPath !== 'string' || relPath.length === 0) throw new Error('appState: relPath must be a non-empty string')
  if (relPath.includes('\\') || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error(`appState: ${relPath} must be a relative path with forward slashes`)
  }
  const parts = relPath.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`appState: ${relPath} must not hold empty, '.' or '..' parts`)
  }
  if (parts[0] !== 'state' || parts.length < 2) throw new Error(`appState: ${relPath} must sit under state/`)
  return joinPosix(APP_DATA_REL, relPath)
}

function planAppState(entries: readonly AppStateFileSpec[], baseDate: Date, files: PlannedFile[]): void {
  for (const entry of entries) {
    const hasJson = Object.hasOwn(entry, 'json')
    const hasText = typeof entry.text === 'string'
    if (hasJson === hasText) throw new Error(`appState: ${entry.relPath} needs exactly one of json or text`)
    files.push({
      relPath: appStateRelPath(entry.relPath),
      data: Buffer.from(hasJson ? `${JSON.stringify(entry.json, null, 2)}\n` : (entry.text as string), 'utf8'),
      mtime: entry.mtime ? parseUtcDate(entry.mtime) : baseDate
    })
  }
}

export async function loadSpec(specPath: string): Promise<FixtureSpec> {
  const raw = await readFile(specPath, 'utf8')
  return JSON.parse(raw) as FixtureSpec
}

const FORBIDDEN_OUT_SEGMENTS = new Set([
  'electronic arts',
  'the sims 4',
  'saves',
  'tray',
  'mods',
  'desktop',
  'documents'
])

function normalizeForCompare(p: string): string {
  const abs = resolve(p)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function isSamePath(a: string, b: string): boolean {
  return normalizeForCompare(a) === normalizeForCompare(b)
}

function isStrictlyInside(candidate: string, parent: string): boolean {
  const rel = relative(normalizeForCompare(parent), normalizeForCompare(candidate))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel)
}

async function resolveWithRealAncestor(target: string): Promise<string> {
  const abs = resolve(target)
  const tail: string[] = []
  let cur = abs
  while (true) {
    try {
      const real = await realpath(cur)
      return tail.length > 0 ? join(real, ...tail.reverse()) : real
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return abs
      tail.push(basename(cur))
      cur = parent
    }
  }
}

export async function assertSafeFixtureOutDir(
  outDir: string,
  options?: { allowFixturesRoot?: boolean }
): Promise<string> {
  const trimmed = outDir.trim()
  if (!trimmed) {
    throw new Error('Refusing empty fixture output path.')
  }

  const thisDir = dirname(fileURLToPath(import.meta.url))
  const repoRoot = resolve(thisDir, '../..')
  const fixturesRoot = join(repoRoot, 'test', 'fixtures')
  const home = resolve(homedir())
  const tmp = resolve(tmpdir())

  const [absTarget, realTarget, realRepoRoot, realFixturesRoot, realHome, realTmp] = await Promise.all([
    Promise.resolve(resolve(trimmed)),
    resolveWithRealAncestor(trimmed),
    resolveWithRealAncestor(repoRoot),
    resolveWithRealAncestor(fixturesRoot),
    resolveWithRealAncestor(home),
    resolveWithRealAncestor(tmp)
  ])

  const allowFixturesRoot = options?.allowFixturesRoot === true
  const checkOne = (p: string): void => {
    if (dirname(p) === p) {
      throw new Error(`Refusing dangerous fixture output path (filesystem root): ${outDir}`)
    }
    if (isSamePath(p, tmp) || isSamePath(p, realTmp)) {
      throw new Error(`Refusing dangerous fixture output path (temp root): ${outDir}`)
    }
    if (
      isSamePath(p, home) ||
      isSamePath(p, realHome) ||
      isStrictlyInside(home, p) ||
      isStrictlyInside(realHome, p)
    ) {
      throw new Error(`Refusing dangerous fixture output path (home directory): ${outDir}`)
    }
    if (
      isSamePath(p, repoRoot) ||
      isSamePath(p, realRepoRoot) ||
      isStrictlyInside(repoRoot, p) ||
      isStrictlyInside(realRepoRoot, p)
    ) {
      throw new Error(`Refusing dangerous fixture output path (repository root): ${outDir}`)
    }

    const isFixturesExact = isSamePath(p, fixturesRoot) || isSamePath(p, realFixturesRoot)
    if (isFixturesExact && !allowFixturesRoot) {
      throw new Error(`Refusing dangerous fixture output path (test/fixtures root): ${outDir}`)
    }

    const inFixtures = isStrictlyInside(p, fixturesRoot) || isStrictlyInside(p, realFixturesRoot)
    const inRepo = isStrictlyInside(p, repoRoot) || isStrictlyInside(p, realRepoRoot)
    if (inRepo && !inFixtures && !(allowFixturesRoot && isFixturesExact)) {
      throw new Error(`Refusing dangerous fixture output path inside repository outside test/fixtures/: ${outDir}`)
    }

    const inTmp = isStrictlyInside(p, tmp) || isStrictlyInside(p, realTmp)
    const inAllowedRoot = inFixtures || inTmp || (allowFixturesRoot && isFixturesExact)
    if (!inAllowedRoot) {
      const segments = p
        .split(/[\\/]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      for (const seg of segments) {
        if (FORBIDDEN_OUT_SEGMENTS.has(seg)) {
          throw new Error(
            `Refusing dangerous fixture output path containing protected folder "${seg}" outside test/fixtures/ or temp dir: ${outDir}`
          )
        }
      }
    }
  }

  checkOne(absTarget)
  checkOne(realTarget)
  return absTarget
}

function assertInsideOutDir(outDir: string, relPath: string): string {
  const resolvedOut = resolve(outDir)
  const full = resolve(resolvedOut, relPath)
  if (!isStrictlyInside(full, resolvedOut)) {
    throw new Error(`Refusing planned fixture path that escapes output directory: ${relPath}`)
  }
  return full
}

export async function generateFixture(spec: FixtureSpec, outDir: string): Promise<GenerateResult> {
  const start = performance.now()
  const resolvedOut = await assertSafeFixtureOutDir(outDir)
  const baseDate = parseUtcDate(spec.baseTime)

  const files: PlannedFile[] = []
  const emptyDirs = new Set<string>()

  planGameInstall(spec.gameInstall, baseDate, files)

  for (let i = 0; i < spec.userFolders.length; i += 1) {
    const folder = spec.userFolders[i] as UserFolderSpec
    planUserFolder(folder, baseDate, spec.seed, i, files, emptyDirs)
  }

  if (spec.curseForge) {
    files.push({
      relPath: joinPosix(spec.curseForge.relPath),
      data: Buffer.from(renderCurseForgeAddonGameInstance(spec.curseForge), 'utf8'),
      mtime: baseDate
    })
  }

  if (spec.appState) {
    planAppState(spec.appState, baseDate, files)
  }

  const dirDates = spec.userFolders.map((folder) => ({
    relPath: folder.relPath,
    date: folder.folderMtime ? parseUtcDate(folder.folderMtime) : baseDate
  }))

  for (const item of files) {
    assertInsideOutDir(resolvedOut, item.relPath)
  }
  for (const dir of emptyDirs) {
    assertInsideOutDir(resolvedOut, dir)
  }
  for (const dir of dirDates) {
    assertInsideOutDir(resolvedOut, dir.relPath)
  }

  await rm(resolvedOut, { recursive: true, force: true })
  await writePlannedFiles(resolvedOut, files, emptyDirs, baseDate, dirDates)

  const elapsedMs = Math.round(performance.now() - start)
  return {
    specName: spec.name,
    outDir: resolvedOut,
    fileCount: files.length,
    elapsedMs
  }
}

export async function generateAllFixtures(options?: {
  specsDir?: string
  outRoot?: string
  names?: readonly string[]
}): Promise<GenerateResult[]> {
  const thisDir = dirname(fileURLToPath(import.meta.url))
  const repoRoot = resolve(thisDir, '../..')
  const specsDir = options?.specsDir ?? join(thisDir, 'specs')
  const outRoot = await assertSafeFixtureOutDir(options?.outRoot ?? join(repoRoot, 'test/fixtures'), {
    allowFixturesRoot: true
  })

  const entries = (await readdir(specsDir))
    .filter((name) => name.endsWith('.json'))
    .sort()

  const requested = options?.names && options.names.length > 0 ? new Set(options.names) : null
  const results: GenerateResult[] = []

  for (const fileName of entries) {
    const spec = await loadSpec(join(specsDir, fileName))
    if (requested && !requested.has(spec.name)) {
      continue
    }
    const result = await generateFixture(spec, join(outRoot, spec.name))
    results.push(result)
  }

  if (requested) {
    const built = new Set(results.map((r) => r.specName))
    for (const name of requested) {
      if (!built.has(name)) {
        throw new Error(`Unknown fixture spec: ${name}`)
      }
    }
  }

  return results
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  if (process.platform === 'win32') {
    return resolve(entry).toLowerCase() === resolve(fileURLToPath(metaUrl)).toLowerCase()
  }
  return pathToFileURL(resolve(entry)).href === metaUrl
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let outRoot: string | undefined
  const names: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string
    if (arg === '--out' && i + 1 < args.length) {
      outRoot = args[i + 1]
      i += 1
    } else if (!arg.startsWith('-')) {
      names.push(arg)
    }
  }

  const totalStart = performance.now()
  const results = await generateAllFixtures({ outRoot, names })
  for (const r of results) {
    console.log(`fixture ${r.specName.padEnd(16)} ${String(r.fileCount).padStart(5)} files  ${r.elapsedMs} ms`)
  }
  const totalMs = Math.round(performance.now() - totalStart)
  console.log(`Generated ${results.length} fixture(s) in ${totalMs} ms`)
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err)
    process.exitCode = 1
  })
}
