// Pure & read-only analyzer classifying broken DBPF, zero-byte, truncated, and unreadable packages.
// All disk reads go strictly through withPackageFile (openForRead in src/main/fs-read.ts). Never writes.
import type { IsoTime, ModFile, ModGroup, RelPath } from '../../../shared/model.ts'
import type { InspectedPackage } from '../../ccinspector/package/index.ts'
import { readPackageIndexFromHandle, withPackageFile } from '../../ccinspector/package/reader.ts'
import { byRelPathName } from './exact-copies.ts'

export type UnreadablePackageKind = 'zero-byte' | 'truncated' | 'broken-dbpf' | 'wrong-game' | 'unreadable'

export interface ClassifiedUnreadablePackage {
  readonly relPath: RelPath
  readonly packageId: string | null
  readonly bytes: number
  readonly modifiedAt: IsoTime
  readonly groupId: string
  readonly partOfScriptMod: boolean
  readonly kind: UnreadablePackageKind
  /** True only for proven structural damage (zero-byte, truncated header/index, or broken DBPF/ZLIB). */
  readonly provenDamaged: boolean
  readonly batchEligible: boolean
  readonly preselected: boolean
  readonly detail: string
}

export interface UnreadablePackageAnalysis {
  readonly items: readonly ClassifiedUnreadablePackage[]
  readonly counts: Readonly<Record<UnreadablePackageKind, number>>
  readonly skippedByCapCount: number
}

export type PackageReadabilityProbe =
  | { readonly status: 'ok'; readonly entryCount: number }
  | { readonly status: 'zero-byte'; readonly detail: string }
  | { readonly status: 'truncated'; readonly detail: string }
  | { readonly status: 'broken-dbpf'; readonly problem: 'bad-magic' | 'bad-index'; readonly detail: string }
  | { readonly status: 'wrong-game'; readonly major: number; readonly minor: number; readonly detail: string }
  | { readonly status: 'too-big'; readonly entryCount: number }
  | { readonly status: 'unreadable'; readonly detail: string }

function isTruncatedDetail(detail: string): boolean {
  return /read only|falls outside|too short|minimum header/i.test(detail)
}

/**
 * Classifies broken DBPF, zero-byte, truncated, wrong-game, and unreadable `.package` files from scan metadata
 * and optional CC inspection output. Never marks `too-big`, `skipped`, `wrong-game`, or transient `unreadable`
 * files as proven damaged or batch-eligible.
 */
export function classifyUnreadablePackages(input: {
  files: readonly ModFile[]
  groups?: readonly ModGroup[]
  inspectedByRelPath?: ReadonlyMap<RelPath, InspectedPackage>
  packageIdByRelPath?: ReadonlyMap<RelPath, string>
}): UnreadablePackageAnalysis {
  const groupById = new Map<string, ModGroup>()
  for (const group of input.groups ?? []) {
    groupById.set(group.id, group)
  }

  const counts: Record<UnreadablePackageKind, number> = {
    'zero-byte': 0,
    truncated: 0,
    'broken-dbpf': 0,
    'wrong-game': 0,
    unreadable: 0
  }
  const items: ClassifiedUnreadablePackage[] = []
  let skippedByCapCount = 0

  for (const file of input.files) {
    if (file.kind !== 'package') continue
    const inspected = input.inspectedByRelPath?.get(file.relPath)
    const group = groupById.get(file.groupId)
    const partOfScriptMod = group?.hasScript ?? false
    const packageId = input.packageIdByRelPath?.get(file.relPath) ?? null

    let kind: UnreadablePackageKind | null = null
    let detail = ''

    if (file.bytes === 0) {
      kind = 'zero-byte'
      detail = 'Package file is 0 bytes'
    } else if (file.dbpf.status === 'broken') {
      if (file.dbpf.problem === 'too-short' || (file.dbpf.problem === 'bad-index' && isTruncatedDetail(file.dbpf.detail))) {
        kind = 'truncated'
      } else {
        kind = 'broken-dbpf'
      }
      detail = file.dbpf.detail
    } else if (file.dbpf.status === 'wrong-game') {
      kind = 'wrong-game'
      detail = `Package version ${file.dbpf.major}.${file.dbpf.minor} (${file.dbpf.game})`
    } else if (file.dbpf.status === 'unreadable') {
      kind = 'unreadable'
      detail = file.dbpf.detail
    } else if (inspected) {
      if (inspected.read === 'broken' && inspected.damaged) {
        kind = 'broken-dbpf'
        detail = 'Proven DBPF or compressed resource damage'
      } else if (inspected.read === 'unreadable') {
        kind = 'unreadable'
        detail = 'Package could not be read during inspection'
      } else if (inspected.read === 'too-big' || inspected.read === 'skipped') {
        skippedByCapCount += 1
        continue
      }
    }

    if (kind === null) continue

    const provenDamaged = kind === 'zero-byte' || kind === 'truncated' || kind === 'broken-dbpf'
    counts[kind] += 1
    items.push({
      relPath: file.relPath,
      packageId,
      bytes: file.bytes,
      modifiedAt: file.modifiedAt,
      groupId: file.groupId,
      partOfScriptMod,
      kind,
      provenDamaged,
      batchEligible: provenDamaged,
      preselected: provenDamaged && !partOfScriptMod,
      detail
    })
  }

  items.sort((a, b) => byRelPathName(a.relPath, b.relPath))

  return {
    items,
    counts,
    skippedByCapCount
  }
}

/**
 * Probes a single `.package` file on disk read-only through `withPackageFile` (`openForRead`).
 * Classifies zero-byte, truncated, broken-dbpf, wrong-game, too-big, unreadable, or ok. Never throws.
 */
export async function inspectPackageReadability(filePath: string): Promise<PackageReadabilityProbe> {
  const opened = await withPackageFile(filePath, async (fh): Promise<PackageReadabilityProbe> => {
    if (fh.size === 0) {
      return { status: 'zero-byte', detail: 'Package file is 0 bytes' }
    }
    const idx = await readPackageIndexFromHandle(fh)
    if (idx.status === 'ok') {
      return { status: 'ok', entryCount: idx.entryCount }
    }
    if (idx.status === 'too-big') {
      return { status: 'too-big', entryCount: idx.entryCount }
    }
    if (idx.status === 'wrong-game') {
      return {
        status: 'wrong-game',
        major: idx.major,
        minor: idx.minor,
        detail: `Unsupported DBPF version ${idx.major}.${idx.minor}`
      }
    }
    if (idx.status === 'unreadable') {
      return { status: 'unreadable', detail: idx.detail }
    }
    if (idx.problem === 'too-short' || (idx.problem === 'bad-index' && isTruncatedDetail(idx.detail))) {
      return { status: 'truncated', detail: idx.detail }
    }
    return { status: 'broken-dbpf', problem: idx.problem, detail: idx.detail }
  })

  if (!opened.ok) {
    return { status: 'unreadable', detail: opened.detail }
  }
  return opened.value
}
