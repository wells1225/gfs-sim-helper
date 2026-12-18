// Crash-to-Culprit v2 (docs/plan/v0.9.0-core-bundle.md §5.1): names the one .package or .ts4script an error log
// points to. Read-only. Any doubt (two candidate files, a skipped package, the time cap) gives silence, never a hit.
import {
  CORE_CAPS,
  CULPRIT_READY,
  type CulpritClue,
  type CulpritHit,
  type CulpritReport
} from '../../shared/corebundle.ts'
import type { Inventory, LogKind, LogReport, ModFile, RelPath } from '../../shared/model.ts'
import { readClueText } from '../logs/clue-text.ts'
import { logNamesMod, type ScanInput } from '../rules/rules.ts'
import { type Clue, collectClues, type LogText } from './clues.ts'
import { type LookupResult, lookUpProbes, type Probe } from './lookup.ts'

export interface FindCulpritsInput {
  folderPath: string
  inventory: Inventory
  logs: LogReport[]
}

export interface FindCulpritsOptions {
  enabled?: boolean // defaults to CULPRIT_READY
  now?: () => number // injectable clock for the time cap
  readText?: (folderPath: string, report: LogReport) => Promise<string | null>
}

/** The folder prefix the app gives everything it installs (MAKER_FOLDER_PREFIX in maker/install.ts). */
export const HELPER_FOLDER_PREFIX = 'Sims Helper - '

const CLUE_LOG_KINDS: ReadonlySet<LogKind> = new Set(['exception', 'uiException', 'betterExceptions', 'mccc'])
const MAX_CLUES_PER_HIT = 5

type Candidate = { file: ModFile; clue: Clue; match: CulpritHit['match'] }

function timeOf(iso: string): number {
  return Date.parse(iso)
}

/** The newest maxClueLogs log files of the kinds that carry error text, one report per file. */
function pickLogs(logs: readonly LogReport[]): LogReport[] {
  const byFile = new Map<string, LogReport>()
  for (const log of logs) {
    if (!CLUE_LOG_KINDS.has(log.kind) || Number.isNaN(timeOf(log.fileModifiedAt))) continue
    if (!byFile.has(log.file)) byFile.set(log.file, log)
  }
  return [...byFile.values()]
    .sort((a, b) => timeOf(b.fileModifiedAt) - timeOf(a.fileModifiedAt) || (a.file < b.file ? -1 : 1))
    .slice(0, CORE_CAPS.maxClueLogs)
}

function baseNameOf(relPath: RelPath): string {
  return relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase()
}

function isInHelperFolder(relPath: RelPath): boolean {
  const prefix = HELPER_FOLDER_PREFIX.toLowerCase()
  return relPath
    .split('/')
    .slice(0, -1)
    .some((folder) => folder.toLowerCase().startsWith(prefix))
}

function isClueFile(file: ModFile): boolean {
  return file.kind === 'package' || file.kind === 'script'
}

/** Groups logNamesMod already names. It reads only the inventory and the logs. */
function groupsNamedByLogs(inventory: Inventory, logs: LogReport[]): Set<string> {
  const scan = { inventory, logs } as ScanInput
  return new Set(logNamesMod(scan).flatMap((f) => f.groupIds))
}

function probesOf(clues: readonly Clue[]): Probe[] {
  const probes: Probe[] = []
  for (const clue of clues) {
    const target = clue.target
    if (target.kind === 'file-name') continue
    const type = target.kind === 'resource-key' ? target.type : null
    for (const instance of target.instances) probes.push({ id: clue.key, instance, type })
  }
  return probes
}

export async function findCulprits(
  input: FindCulpritsInput,
  options: FindCulpritsOptions = {}
): Promise<CulpritReport> {
  if (!(options.enabled ?? CULPRIT_READY)) return { status: 'off', why: 'not-ready' }
  const now = options.now ?? Date.now
  const readText = options.readText ?? readClueText
  const startedAt = now()

  const picked = pickLogs(input.logs)
  if (picked.length === 0) return { status: 'off', why: 'no-logs' }

  const texts: LogText[] = []
  for (const report of picked) {
    const text = await readText(input.folderPath, report)
    if (text === null) continue
    texts.push({ logFile: report.file, logKind: report.kind, logFileModifiedAt: new Date(report.fileModifiedAt), text })
  }

  const collected = collectClues(texts)
  if (collected.status === 'too-many-clues') return { status: 'off', why: 'too-many-clues' }
  const clues = collected.clues
  if (clues.length === 0) return { status: 'off', why: 'no-clues' }

  const modFiles = input.inventory.files.filter(isClueFile)
  const byPath = new Map<RelPath, ModFile>(modFiles.map((f) => [f.relPath, f]))
  let ambiguous = 0
  const candidates: Candidate[] = []

  // Name clues: matched against the inventory, no file read.
  const byName = new Map<string, ModFile[]>()
  for (const file of modFiles) {
    const name = baseNameOf(file.relPath)
    const list = byName.get(name)
    if (list) list.push(file)
    else byName.set(name, [file])
  }
  for (const clue of clues) {
    if (clue.target.kind !== 'file-name') continue
    const files = new Set<ModFile>()
    const isMultiWordRun = clue.target.names.length > 1
    let matchedExactOrMultiWord = false
    for (const name of clue.target.names) {
      const matched = byName.get(name)
      if (!matched || matched.length === 0) continue
      // A single-word suffix stripped from a multi-word prose run (e.g. 'sofa.package' from
      // 'Error loading Cozy Sofa.package') still counts toward ambiguity, but never blames an unrelated file alone.
      if (!isMultiWordRun || name === clue.target.names[0] || name.includes(' ')) {
        matchedExactOrMultiWord = true
      }
      for (const file of matched) files.add(file)
    }
    if (files.size > 1) ambiguous += 1
    else if (files.size === 1 && matchedExactOrMultiWord) {
      candidates.push({ file: [...files][0]!, clue, match: 'named-in-log' })
    }
  }

  // Key clues: looked up in package indexes, only when there are any.
  const probes = probesOf(clues)
  const packages = modFiles.filter((f) => f.kind === 'package')
  let lookup: Extract<CulpritReport, { status: 'done' }>['lookup'] = 'not-needed'
  let packagesRead = 0
  let packagesSkipped = 0
  if (probes.length > 0) {
    if (packages.length > CORE_CAPS.maxLookupPackages) {
      lookup = 'too-many-packages'
    } else {
      // Packages the inventory already found broken or from another game do not load, so they hold nothing.
      const readable = packages.filter((f) => f.kind === 'package' && f.dbpf.status === 'ok')
      const unreadable = packages.filter((f) => f.kind === 'package' && f.dbpf.status === 'unreadable').length
      packagesSkipped += packages.length - readable.length
      const lookupPackages = readable.map((f) => ({
        relPath: f.relPath,
        bytes: f.bytes,
        modifiedAt: f.modifiedAt,
        ...(f.hash.status === 'hashed' ? { sha256: f.hash.sha256 } : {})
      }))
      const result: LookupResult = await lookUpProbes(
        { modsDir: input.inventory.modsDir, packages: lookupPackages, probes },
        { now, startedAt }
      )
      packagesRead = result.packagesRead
      packagesSkipped += result.packagesSkipped
      if (result.status === 'out-of-time') {
        lookup = 'out-of-time' // a partial pass cannot prove "exactly one", so every holds-resource hit is dropped
      } else {
        lookup = 'done'
        // A package that may load but was not read could hold the same key, so nothing can be proved unique.
        const provable = result.uncertain === 0 && unreadable === 0
        const holders = new Map<string, RelPath[]>()
        for (const [relPath, ids] of result.matches) {
          for (const id of ids) holders.set(id, [...(holders.get(id) ?? []), relPath])
        }
        for (const clue of clues) {
          if (clue.target.kind === 'file-name') continue
          const held = holders.get(clue.key) ?? []
          if (held.length > 1 || (held.length === 1 && !provable)) ambiguous += 1
          else if (held.length === 1) {
            const file = byPath.get(held[0]!)
            if (file) candidates.push({ file, clue, match: 'holds-resource' })
          }
        }
      }
    }
  }

  // §5.1.3 rules 2–5. Rule 1 (exactly one file) was applied above; rule 3 holds because every candidate came from
  // this scan's inventory.files.
  const named = groupsNamedByLogs(input.inventory, input.logs)
  const byFile = new Map<RelPath, Candidate[]>()
  for (const candidate of candidates) {
    const fileTime = timeOf(candidate.file.modifiedAt)
    if (!(fileTime <= candidate.clue.logFileModifiedAt.getTime())) continue // rule 2 (a bad date never counts)
    if (named.has(candidate.file.groupId)) continue // rule 4
    if (isInHelperFolder(candidate.file.relPath)) continue // rule 5
    byFile.set(candidate.file.relPath, [...(byFile.get(candidate.file.relPath) ?? []), candidate])
  }

  const hits: CulpritHit[] = [...byFile.values()].map((list) => {
    const ordered = [...list].sort(
      (a, b) =>
        Number(b.match === 'named-in-log') - Number(a.match === 'named-in-log') ||
        b.clue.logFileModifiedAt.getTime() - a.clue.logFileModifiedAt.getTime()
    )
    const first = ordered[0]!
    const clueList: CulpritClue[] = ordered.slice(0, MAX_CLUES_PER_HIT).map((c) => c.clue.clue)
    const newest = Math.max(...ordered.map((c) => c.clue.logFileModifiedAt.getTime()))
    return {
      relPath: first.file.relPath,
      groupId: first.file.groupId,
      match: first.match,
      clues: clueList,
      logFileModifiedAt: new Date(newest)
    }
  })
  hits.sort(
    (a, b) =>
      Number(b.match === 'named-in-log') - Number(a.match === 'named-in-log') ||
      b.logFileModifiedAt.getTime() - a.logFileModifiedAt.getTime() ||
      (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0)
  )

  return {
    status: 'done',
    hits: hits.slice(0, CORE_CAPS.maxHits),
    ambiguous,
    cluesSeen: clues.length,
    lookup,
    packagesRead,
    packagesSkipped,
    tookMs: Math.max(0, Math.round(now() - startedAt))
  }
}
