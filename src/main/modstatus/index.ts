import type {
  IsoTime,
  ModFile,
  ModGroup,
  ModPatchStatus,
  ModStatusEntry,
  ModStatusReport,
  Scan
} from '../../shared/model.ts'
import { fileMatchesKnownMod } from '../rules/rules.ts'
import { KNOWN_MODS, matchKnownMod, matchKnownUiMods, SCARLETS_REALM_URL, type KnownModSignature } from './catalog.ts'

const KNOWN_UI_MODS: readonly KnownModSignature[] = KNOWN_MODS.filter((m) => m.category === 'ui')

function timeOf(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : Number.NaN
}

function newestGroupTime(group: ModGroup, files: readonly ModFile[]): number {
  let newest = timeOf(group.curseForge?.fileDate)
  for (const file of files) {
    const t = timeOf(file.modifiedAt)
    if (!Number.isNaN(t) && (Number.isNaN(newest) || t > newest)) {
      newest = t
    }
  }
  return newest
}

/**
 * How old the mod itself is against the game update. A script mod is watched by its scripts (any one older than the
 * update makes it old, as the crash verdict reads it), a UI mod made of packages only by the files named like it (none named like it: unknown). Fresh
 * CC she drops in the same folder never makes an old mod look new. Other groups keep the newest file of the group.
 */
function patchAge(
  group: ModGroup,
  files: readonly ModFile[],
  sig: KnownModSignature | null,
  gameUpdatedMs: number
): { olderThanPatch: boolean; newerThanPatch: boolean } {
  const none = { olderThanPatch: false, newerThanPatch: false }
  if (Number.isNaN(gameUpdatedMs)) return none
  const scripts = files.filter((f) => f.kind === 'script')
  // Every known UI mod's own files, not only the first one the folder matched: fresh UI Cheats never hides an old
  // More Columns package beside it.
  const matchedUi = files.filter(
    (f) => (f.kind === 'package' || f.kind === 'script') && KNOWN_UI_MODS.some((uiMod) => fileMatchesKnownMod(f, uiMod))
  )
  let watched: readonly ModFile[] | null = null
  if (scripts.length > 0 || matchedUi.length > 0) {
    // An old UI package stays old beside a fresh unrelated script.
    watched = [...new Set([...scripts, ...matchedUi])]
  } else if (sig?.category === 'ui') {
    // Nothing named like the mod: unrelated CC never says how old the mod is.
    return none
  }
  if (watched === null) {
    const groupTime = newestGroupTime(group, files)
    if (Number.isNaN(groupTime)) return none
    return { olderThanPatch: groupTime < gameUpdatedMs, newerThanPatch: groupTime >= gameUpdatedMs }
  }
  const times = watched.map((f) => timeOf(f.modifiedAt)).filter((t) => !Number.isNaN(t))
  if (times.length === 0) return none
  const olderThanPatch = times.some((t) => t < gameUpdatedMs)
  return { olderThanPatch, newerThanPatch: !olderThanPatch }
}

/** One line of the report: a known mod (or the group's other scripts) and the files that are it. */
interface StatusUnit {
  sig: KnownModSignature | null
  files: readonly ModFile[]
  label: string
  /** One of several lines from the same folder. */
  split: boolean
}

/** The files each error log names, by group. */
function logNamedFilesOf(scan: Scan): Map<string, Set<string>> {
  const named = new Map<string, Set<string>>()
  for (const finding of scan.findings) {
    if (finding.rule !== 'log-names-mod') continue
    for (const groupId of finding.groupIds) {
      const files = named.get(groupId) ?? new Set<string>()
      for (const file of finding.files) files.add(file.toLowerCase())
      named.set(groupId, files)
    }
  }
  return named
}

/** A log names the whole line, or in a folder split into lines only the line holding a file the log named. */
function logNamesUnit(named: ReadonlyMap<string, ReadonlySet<string>>, group: ModGroup, unit: StatusUnit): boolean {
  const files = named.get(group.id)
  if (!files) return false
  if (!unit.split) return true
  return unit.files.some((f) => files.has(f.relPath.toLowerCase()))
}

/**
 * A group with no known mod, or one known mod and no script it does not claim, is one line, read by all its files. A folder holding more than one known mod
 * (UI mods, script mods or shared libraries) gets a line for each, read only by that mod's own files, with its own note
 * and creator page, so an old Better BuildBuy never shows up under fresh UI Cheats' name and MCCC never hides behind
 * Lot 51 Core in one Scripts folder. Scripts no known mod claims get one more line of their own.
 */
function statusUnitsOf(group: ModGroup, files: readonly ModFile[]): StatusUnit[] {
  const primary = matchKnownMod(group, files)
  const uiMods = matchKnownUiMods(group, files)
  // Other known mods count only by a file of their own, so a name in the folder alone never splits a line off.
  const installedModFiles = files.filter((f) => f.kind === 'script' || f.kind === 'package')
  const ownFileMods = KNOWN_MODS.filter((sig) => installedModFiles.some((f) => fileMatchesKnownMod(f, sig)))
  const known = [...new Set([...(primary ? [primary] : []), ...uiMods, ...ownFileMods])]
  if (known.length === 0) return [{ sig: null, files, label: group.label, split: false }]
  const allUnits: StatusUnit[] = known.map((sig) => ({
    sig,
    files: installedModFiles.filter((f) => fileMatchesKnownMod(f, sig)),
    label: sig.displayName,
    split: true
  }))
  // Drop label-only split units with zero own matched files so an absent mod named in a CurseForge bundle title
  // never emits a phantom status entry.
  const units = allUnits.filter((u) => u.files.length > 0)
  const claimed = new Set(units.flatMap((u) => u.files))
  const otherScripts = installedModFiles.filter((f) => f.kind === 'script' && !claimed.has(f))
  if (units.length === 0) {
    return [{ sig: primary, files, label: group.label, split: false }]
  }
  // One known mod is the folder's one line, unless a script no known mod claims sits beside the mod's own files: then
  // each gets a line read by its own files, so a fresh mod never takes the age of an old script beside it.
  if (units.length === 1 && otherScripts.length === 0) {
    return [{ sig: units[0]!.sig, files, label: group.label, split: false }]
  }
  if (otherScripts.length > 0) units.push({ sig: null, files: otherScripts, label: group.label, split: true })
  return units
}

/**
 * Pure local post-patch status report built strictly from the current scan (zero network calls).
 */
export function buildLocalModStatusReport(scan: Scan, checkedAt: IsoTime): ModStatusReport {
  const filesByGroup = new Map<string, ModFile[]>()
  for (const file of scan.inventory.files) {
    const list = filesByGroup.get(file.groupId)
    if (list) list.push(file)
    else filesByGroup.set(file.groupId, [file])
  }

  const logNamed = logNamedFilesOf(scan)
  const hasUiLog = scan.logs.some((log) => log.kind === 'uiException')
  const gameUpdatedMs = timeOf(scan.facts.gameUpdatedAt)

  const entries: ModStatusEntry[] = []

  for (const group of scan.inventory.groups) {
    const groupFiles = filesByGroup.get(group.id) ?? []
    if (!matchKnownMod(group, groupFiles) && !group.hasScript) continue
    for (const unit of statusUnitsOf(group, groupFiles)) {
      entries.push(localEntry(scan, group, unit, logNamesUnit(logNamed, group, unit), hasUiLog, gameUpdatedMs))
    }
  }

  const rank: Record<ModPatchStatus, number> = {
    broken: 0,
    'update-needed': 1,
    'not-checked': 2,
    unknown: 3,
    updated: 4,
    cleared: 5
  }
  entries.sort((a, b) => rank[a.status] - rank[b.status] || a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }))

  return {
    checkedAt,
    gameVersion: scan.game?.version ?? null,
    source: 'local-only',
    onlineStatus: 'idle',
    entries,
    unknownCount: entries.filter((e) => e.status === 'unknown').length,
    updateNote: null,
    catalogCheckedFor: null
  }
}

function localEntry(
  scan: Scan,
  group: ModGroup,
  unit: StatusUnit,
  logNamed: boolean,
  hasUiLog: boolean,
  gameUpdatedMs: number
): ModStatusEntry {
  const { sig, files } = unit
  const { olderThanPatch, newerThanPatch } = patchAge(group, files, sig, gameUpdatedMs)

  let status: ModPatchStatus = 'unknown'
  let note = sig?.patchNote ?? 'Script mod — check the creator page after a Sims 4 update if you see errors.'

  if (logNamed) {
    status = 'broken'
    note = 'Mentioned in a recent Sims 4 error log. Set it aside or check the creator page for an updated version.'
  } else if (sig?.category === 'ui' && (scan.symptom === 'broken-ui' || hasUiLog || olderThanPatch)) {
    status = 'update-needed'
    note = sig.patchNote
  } else if (olderThanPatch) {
    status = 'update-needed'
    note = sig
      ? `${sig.patchNote} Your installed copy looks older than your latest Sims 4 update.`
      : 'Your installed copy looks older than your latest Sims 4 update. Check where you downloaded it.'
  } else if (newerThanPatch) {
    status = 'updated'
    note = 'Your installed copy is newer than your latest Sims 4 update.'
  }

  if (sig?.hiatusNote) note = `${note} ${sig.hiatusNote}`

  return {
    groupId: group.id,
    label: unit.label,
    knownModId: sig?.id ?? null,
    category: sig?.category ?? (group.hasScript ? 'script' : 'other'),
    status,
    source: 'local-rules',
    note,
    checkUrl: sig?.checkUrl ?? SCARLETS_REALM_URL,
    patch: null
  }
}

/**
 * The post-patch status report, read strictly from the scan on this PC (zero network calls). Scarlet's Realm has no
 * public list to read, so the card opens it and each creator page in her browser instead.
 */
export async function checkModStatus(scan: Scan, options: { checkedAt: IsoTime }): Promise<ModStatusReport> {
  return buildLocalModStatusReport(scan, options.checkedAt)
}
