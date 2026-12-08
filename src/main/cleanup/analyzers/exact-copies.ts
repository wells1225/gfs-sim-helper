// Pure exact byte-duplicate analyzer (v0.12.0 CC Cleanup, Opus #4 §1).
// Groups mod files with identical SHA-256 hashes using CurseForge-first keep order.
// Read-only, zero I/O, never calls any file "unused" or a "newer version".
import type { IsoTime, ModFile, ModGroup, RelPath, Sha256 } from '../../../shared/model.ts'

const BACKUP_WORDS = new Set(['backup', 'backups', 'bak', 'copy', 'copies', 'old', 'older'])

export interface KeepOrderCandidate {
  readonly relPath: RelPath
  readonly source: 'curseforge' | 'folder' | 'loose'
  readonly depth: number
  readonly inBackupFolder: boolean
}

export interface ExactCopyEntry {
  readonly relPath: RelPath
  readonly kind: 'package' | 'script'
  readonly bytes: number
  /** File mtime on disk ("Last changed on disk"); never implies a different version. */
  readonly modifiedAt: IsoTime
  readonly depth: number
  readonly groupId: string
  readonly source: 'curseforge' | 'folder' | 'loose'
  readonly curseForgeFileDate: IsoTime | null
  readonly inBackupFolder: boolean
  readonly partOfScriptMod: boolean
  readonly packageId: string | null
  readonly suggestedKeep: boolean
  readonly extraCopy: boolean
  readonly canKeepDifferentCopy: boolean
}

export interface ExactCopySet {
  readonly sha256: Sha256
  readonly bytes: number
  readonly copies: readonly ExactCopyEntry[]
  readonly suggestedKeepRelPath: RelPath
  readonly extraRelPaths: readonly RelPath[]
  readonly totalExtraBytes: number
  readonly scriptsOnly: boolean
}

export interface ExactCopyAnalysis {
  readonly sets: readonly ExactCopySet[]
  readonly totalExtraCopies: number
  readonly totalReclaimableBytes: number
  readonly unreadableHashCount: number
}

/** 'BackupCopy' and 'my_old mods' match; 'Household' and 'Gold' do not. */
export function isBackupFolderName(folder: string): boolean {
  const tokens = folder.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ').split(/\P{L}+/u)
  return tokens.some((word) => BACKUP_WORDS.has(word.toLowerCase()))
}

export function isBackupFolderPath(relPath: RelPath): boolean {
  return relPath.split('/').slice(0, -1).some(isBackupFolderName)
}

export function byRelPathName(a: RelPath, b: RelPath): number {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  if (left !== right) return left < right ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Deterministic keep order (matches rules.ts duplicateFiles):
 * 1. CurseForge-tracked copy first
 * 2. Copy not inside a folder named like a backup/copy/old
 * 3. Shallower folder depth
 * 4. Path name order
 */
export function compareKeepOrder(a: KeepOrderCandidate, b: KeepOrderCandidate): number {
  return (
    Number(b.source === 'curseforge') - Number(a.source === 'curseforge') ||
    Number(a.inBackupFolder) - Number(b.inBackupFolder) ||
    a.depth - b.depth ||
    byRelPathName(a.relPath, b.relPath)
  )
}

function isModFile(file: ModFile): file is Extract<ModFile, { kind: 'package' | 'script' }> {
  return file.kind === 'package' || file.kind === 'script'
}

export function analyzeExactCopies(input: {
  files: readonly ModFile[]
  groups: readonly ModGroup[]
  packageIdByRelPath?: ReadonlyMap<RelPath, string>
}): ExactCopyAnalysis {
  const groupById = new Map<string, ModGroup>()
  for (const group of input.groups) {
    groupById.set(group.id, group)
  }

  const bySha = new Map<Sha256, ExactCopyEntry[]>()
  let unreadableHashCount = 0

  for (const file of input.files) {
    if (!isModFile(file)) continue
    if (file.hash.status === 'unreadable') {
      unreadableHashCount += 1
      continue
    }
    if (file.hash.status !== 'hashed') continue

    const group = groupById.get(file.groupId)
    const source = group?.source ?? 'loose'
    const packageId = file.kind === 'package' ? (input.packageIdByRelPath?.get(file.relPath) ?? null) : null
    const entry: ExactCopyEntry = {
      relPath: file.relPath,
      kind: file.kind,
      bytes: file.bytes,
      modifiedAt: file.modifiedAt,
      depth: file.depth,
      groupId: file.groupId,
      source,
      curseForgeFileDate: group?.curseForge?.fileDate ?? null,
      inBackupFolder: isBackupFolderPath(file.relPath),
      partOfScriptMod: group?.hasScript ?? file.kind === 'script',
      packageId,
      suggestedKeep: false,
      extraCopy: false,
      canKeepDifferentCopy: file.kind === 'package' && packageId !== null
    }

    const bucket = bySha.get(file.hash.sha256)
    if (bucket) bucket.push(entry)
    else bySha.set(file.hash.sha256, [entry])
  }

  const sets: ExactCopySet[] = []
  let totalExtraCopies = 0
  let totalReclaimableBytes = 0

  for (const [sha256, rawCopies] of bySha) {
    if (rawCopies.length < 2) continue
    const sorted = [...rawCopies].sort(compareKeepOrder)
    const copies: ExactCopyEntry[] = sorted.map((copy, index) => ({
      ...copy,
      suggestedKeep: index === 0,
      extraCopy: index > 0
    }))
    const keep = copies[0]!
    const extras = copies.slice(1)
    const totalExtraBytes = extras.reduce((sum, item) => sum + item.bytes, 0)
    totalExtraCopies += extras.length
    totalReclaimableBytes += totalExtraBytes

    sets.push({
      sha256,
      bytes: keep.bytes,
      copies,
      suggestedKeepRelPath: keep.relPath,
      extraRelPaths: extras.map((item) => item.relPath),
      totalExtraBytes,
      scriptsOnly: copies.every((item) => item.kind === 'script')
    })
  }

  sets.sort((a, b) => byRelPathName(a.suggestedKeepRelPath, b.suggestedKeepRelPath))

  return {
    sets,
    totalExtraCopies,
    totalReclaimableBytes,
    unreadableHashCount
  }
}
