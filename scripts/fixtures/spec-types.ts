import type { DbpfVariant } from './dbpf.ts'

export interface ResourceKeySpec {
  type: string
  group: string
  instance: string
}

export interface CaspResourceSpec {
  instance: string
  group?: string
  name: string
  geomRefs?: string[]
  withThumb?: boolean
}

export interface PackageFileSpec {
  /** Relative path inside Mods/, using forward slashes. */
  relPath: string
  keys: ResourceKeySpec[]
  /** Optional decodable CASP resources (and optional THUM_CAS JPEG) emitted alongside `keys`. */
  caspSpecs?: CaspResourceSpec[]
  variant?: DbpfVariant
  constantFlags?: number
  mtime?: string
  /** Optional explicit payload seed so two packages can be made byte-identical or distinct. */
  payloadSeed?: number
  /**
   * v0.10.0: typed resources (resources.ts). When present, the package is written entry by entry (writeRawDbpf):
   * `keys` become default payloads first, then `caspSpecs`, then these. Without it nothing changes. It cannot be
   * combined with a broken `variant` or with `constantFlags` (make-fixture refuses that).
   */
  resources?: ResourceSpec[]
}

/** A key as hex strings; the type comes from the kind ('raw' must give it). */
export interface ResourceKeyHex {
  instance: string
  group?: string
  type?: string
}

export interface ResourceEntrySpec {
  key: ResourceKeyHex
  /** 'zlib' stores it deflated; a number stores it as given under that code. Default 'none'. */
  compression?: 'none' | 'zlib' | number
  deleted?: boolean
  /**
   * Index of an earlier entry to overlap, counted over this package's full entry list: `keys`, then each
   * `caspSpecs` CASP followed by its thumbnail when `withThumb` is set, then `resources`.
   */
  sameBytesAs?: number
}

export type ResourceSpec = ResourceEntrySpec &
  (
    | {
        kind: 'geom'
        vertexCount: number
        version?: number
        embeddedId?: number
        embeddedBytes?: number
        faceCount?: number
        omitVertexData?: boolean
      }
    | {
        kind: 'mlod'
        version?: number
        meshes: Array<{ vertexCount: number; primitiveCount: number; extended?: boolean }>
        fillerChunks?: number
      }
    | {
        kind: 'modl'
        version?: number
        /** Each LOD names an MLOD by key; it becomes a delayed ref to an external key. */
        lods: Array<{ lodId: number; mlod: ResourceKeyHex; flags?: number; minZ?: number; maxZ?: number }>
      }
    | { kind: 'dst'; width: number; height: number; mipCount?: number; fourCC?: 'DST1' | 'DST5' | 'DXT1' | 'DXT5'; body?: 'full' | 'header-only' }
    | { kind: 'rle2' | 'rles' | 'lrle'; width: number; height: number; mipCount?: number; bodyBytes?: number }
    | {
        kind: 'casp'
        name: string
        version?: number
        presetCount?: number
        presetBytes?: number
        flagOffsetAfterName?: number
        flagByte?: number
        bytesAfterFlag?: number
        /** Key table entries; default one RLE2 key. */
        keys?: ResourceKeyHex[]
      }
    | { kind: 'raw'; hex?: string; base64?: string }
  )

export interface TrayItemSpec {
  /** 16-digit hex instance string, e.g. '0x0001020304050607'. */
  instance: string
  kind: 'household' | 'lot' | 'room'
  title?: string
  creator?: string
  /** 64-bit hex instances encoded as varints in the data file. */
  refs: string[]
  /** If true, truncates the data file mid-varint to exercise fail-soft partial/unreadable handling. */
  truncated?: boolean
  /** Number of .sgi Sim thumbnails to emit (households). */
  simThumbs?: number
}

export type ScriptEntrySpec =
  | string
  | {
      name: string
      /** UTF-8 text content (e.g. a .py source entry). */
      text?: string
      /** Base64-encoded raw bytes (e.g. .pyc or binary payload). */
      base64?: string
      /** Hex-encoded raw bytes (e.g. MZ/PE header bytes). */
      hex?: string
    }

export interface ScriptFileSpec {
  /** Relative path inside Mods/, using forward slashes. */
  relPath: string
  /** Entry paths (for dummy .pyc) or explicit entry specs with text/bytes inside the .ts4script zip. */
  entries: ScriptEntrySpec[]
  mtime?: string
  /** Optional explicit seed for deterministic dummy .pyc contents. */
  payloadSeed?: number
}

export interface ArchiveFileSpec {
  /** Relative path inside Mods/, using forward slashes (e.g. Unpacked.zip). */
  relPath: string
  entries: Array<{ name: string; content: string }>
  mtime?: string
}

export interface ExtraModFileSpec {
  /** Relative path inside Mods/, using forward slashes. */
  relPath: string
  /** UTF-8 text content (used when neither base64 nor hex is set). */
  content?: string
  /** Base64-encoded raw bytes (e.g. stray .exe or binary file in Mods/). */
  base64?: string
  /** Hex-encoded raw bytes. */
  hex?: string
  mtime?: string
}

export interface SaveSlotSpec {
  /** Save filename inside saves/, e.g. 'Slot_00000002.save'. */
  name: string
  /** Number of rolling .ver0 .. .ver<N-1> backup files to emit (0..5, default 0). */
  verCount?: number
  /** Optional total byte size for the main .save file (default small fixture payload). */
  bytes?: number
  mtime?: string
}

export interface BulkModsSpec {
  packageCount: number
  scriptCount: number
  maxPackageDepth: number
  maxScriptDepth: number
}

export interface OptionsIniSpec {
  modsdisabled: 0 | 1
  scriptmodsenabled: 0 | 1
  showmodliststartup?: 0 | 1
}

export interface LastExceptionReportSpec {
  sessionId: string
  createTime: string
  buildSignature: string
  categoryId: string
  sku?: string
  message: string
  tracebackLines: string[]
  footerLines?: string[]
}

export interface LastExceptionFileSpec {
  fileName: string
  reports: LastExceptionReportSpec[]
  /** If true, cuts off the XML mid-report to test fallback parsing. */
  truncated?: boolean
  mtime?: string
}

export interface LastUiExceptionFileSpec {
  fileName: string
  sessionId: string
  createTime: string
  buildSignature: string
  categoryId: string
  errorText: string
  mtime?: string
}

export interface LastCrashFileSpec {
  fileName: string
  sessionId: string
  createTime: string
  buildSignature: string
  categoryId: string
  stack?: string
  mtime?: string
}

export interface BetterExceptionsFileSpec {
  fileName: string
  createTime: string
  buildSignature: string
  categoryId: string
  possibleCause: string
  confidence: number
  recommendedAction: string
  rawReport: LastExceptionReportSpec
  modList: string[]
  mtime?: string
}

export interface McccExceptionFileSpec {
  /** Relative path inside Mods/, e.g. MCCC/mc_lastexception.html */
  relPath: string
  createTime: string
  gameVersion: string
  tracebackLines: string[]
  mtime?: string
}

export interface RawLogFileSpec {
  /** Relative path inside the Sims user folder (e.g. 'lastException_raw.txt' or 'Mods/MCCC/mc_lastexception.html'). */
  relPath: string
  content: string
  mtime?: string
}

export interface UserFolderLogsSpec {
  lastExceptions?: LastExceptionFileSpec[]
  lastUiExceptions?: LastUiExceptionFileSpec[]
  lastCrashes?: LastCrashFileSpec[]
  betterExceptions?: BetterExceptionsFileSpec[]
  mcccExceptions?: McccExceptionFileSpec[]
  rawLogs?: RawLogFileSpec[]
}

export interface UserFolderSpec {
  /** Relative path under the fixture root, e.g. Users/Player/Documents/Electronic Arts/The Sims 4 */
  relPath: string
  gameVersion: string
  gameVersionMtime?: string
  /**
   * If true, GameVersion.txt has non-text bytes before the version (inferred and unverified
   * layout; see renderGameVersionWithBinaryPrefix).
   */
  gameVersionBinaryPrefix?: boolean
  options: OptionsIniSpec
  /** If true, no Options.ini is written. Everything else in the folder (saves, Tray, Mods) still is. */
  omitOptionsIni?: boolean
  optionsMtime?: string
  /** Number of subfolder levels allowed in Resource.cfg (default 5). */
  resourceCfgDepth?: number
  /** mtime for localthumbcache.package (defaults to baseTime). */
  thumbCacheMtime?: string
  /** Optional override for save/tray/config mtimes (useful for stale secondary folders). */
  folderMtime?: string
  packages?: PackageFileSpec[]
  /** Optional custom save slots and .ver0..4 files; replaces the default Slot_00000002.save set when provided. */
  saves?: SaveSlotSpec[]
  /** Optional realistic Tray items (protobuf + JPEG thumbnails); replaces the default placeholder Tray set. */
  trayItems?: TrayItemSpec[]
  scripts?: ScriptFileSpec[]
  archives?: ArchiveFileSpec[]
  extraModFiles?: ExtraModFileSpec[]
  bulkMods?: BulkModsSpec
  logs?: UserFolderLogsSpec
}

export interface GameInstallSpec {
  /** Relative path under the fixture root, e.g. Program Files/EA Games/The Sims 4 */
  relPath: string
  version: string
  /** Installed pack folders created directly in the install dir (EP##, GP##, SP##, FP##). */
  packs: string[]
  /** Optional pack folders created ONLY inside Delta/ (patch data, not installed packs). */
  deltaOnlyPacks?: string[]
  /** Optional extra keys added into Data/Client/ClientFullBuild0.package for EA index fixtures. */
  eaClientKeys?: {
    geomCount?: number
    caspInstances?: string[]
    objdInstances?: string[]
    modlInstances?: string[]
  }
}

export interface CurseForgeAddonSpec {
  addonID: number
  fileId: number
  displayName: string
  fileNameOnDisk: string
  fileDate: string
  releaseType: 1 | 2 | 3
  downloadUrl: string
  modules: Array<{ name: string; fingerprint: number }>
}

export interface CurseForgeSpec {
  /** Relative path under fixture root, e.g. Users/Player/AppData/Roaming/CurseForge/agent/GameInstances/AddonGameInstance.json */
  relPath: string
  gameInstanceGuid: string
  installPath: string
  installedAddons: CurseForgeAddonSpec[]
}

/**
 * v0.11.0 (builder G1): one file in the app's own state folder, as a later launch would find it. relPath is relative
 * to `Users/Player/AppData/Local/SimsHelper/` and must sit under `state/` (no `..`, no absolute path, no backslash).
 * Exactly one of json (written pretty-printed) or text.
 */
export interface AppStateFileSpec {
  relPath: string
  json?: unknown
  text?: string
  mtime?: string // ISO; defaults to baseTime
}

export interface FixtureSpec {
  name: string
  description: string
  seed: number
  baseTime: string
  gameInstall: GameInstallSpec
  userFolders: UserFolderSpec[]
  curseForge?: CurseForgeSpec
  appState?: AppStateFileSpec[]
}
