import type {
  IsoTime,
  ModFile,
  ModGroup,
  ModPatchStatus,
  ModStatusEntry,
  ModStatusReport,
  Scan
} from '../../shared/model.ts'
import type { ModStatusPatchFacts, PatchDayUpdateNote } from '../../shared/patchday.ts'
import { fileMatchesKnownMod } from '../rules/rules.ts'
import {
  CATALOG_CHECKED_FOR,
  isAllowedStatusUrl,
  KNOWN_MODS,
  KNOWN_PATCHES,
  matchKnownMod,
  matchKnownUiMods,
  PER_UPDATE_NOTES,
  SCARLETS_REALM_URL,
  type KnownModSignature,
  type KnownPatch,
  type PerUpdateNote
} from './catalog.ts'
import { canOpenKindsFor } from './links.ts'
import { isClearedForCopy, patchAge, patchAtOf, sinceUpdateOf, timeOf } from './since-update.ts'
import { fitOf, matchingUpdateNote } from './version.ts'

export { patchAge }

export interface CatalogReportOverrides {
  catalog?: readonly KnownModSignature[]
  updateNotes?: readonly PerUpdateNote[]
  knownPatches?: readonly KnownPatch[]
  catalogCheckedFor?: string | null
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

const MCCC_MODULES = new Set([
  'mc_career', 'mc_cas', 'mc_cheats', 'mc_cleaner', 'mc_clubs', 'mc_control',
  'mc_dresser', 'mc_gedcom', 'mc_occult', 'mc_population', 'mc_pregnancy'
])
const TUNER_ENTRIES = ['mc_tuner_dlg.pyc', 'mc_tuner_io.pyc', 'mc_tuner_tuning.pyc', 'mc_tuner_version.pyc']

/** Only extend an existing MCCC line. A folder, package or alias alone cannot claim sibling scripts. */
function mcccComponents(anchors: readonly ModFile[], unclaimed: readonly ModFile[]): ModFile[] {
  const cores = new Set<string>()
  for (const file of anchors) {
    if (file.kind !== 'script' || file.script.status !== 'ok') continue
    if (file.script.entries.some((entry) => entry.toLowerCase() === 'mc_cmd_center.pyc')) {
      cores.add(file.relPath.toLowerCase().replaceAll('\\', '/'))
    }
  }
  if (cores.size === 0) return []

  return unclaimed.filter((file) => {
    if (file.kind !== 'script' || file.script.status !== 'ok') return false
    const path = file.relPath.toLowerCase().replaceAll('\\', '/')
    const start = path.lastIndexOf('/') + 1
    if (!path.endsWith('.ts4script') || !cores.has(path.slice(0, start) + 'mc_cmd_center.ts4script')) return false
    const name = path.slice(start, -'.ts4script'.length)
    // Tuner ships several top-level modules instead of a single mc_tuner.pyc.
    if (name === 'mc_tuner') {
      const entries = new Set(file.script.entries.map((entry) => entry.toLowerCase()))
      return TUNER_ENTRIES.every((entry) => entries.has(entry))
    }
    return MCCC_MODULES.has(name) && file.script.entries.some((entry) => entry.toLowerCase() === `${name}.pyc`)
  })
}

/**
 * A group with no known mod, or one known mod and no script it does not claim, is one line, read by all its files. A folder holding more than one known mod
 * (UI mods, script mods or shared libraries) gets a line for each, read only by that mod's own files, with its own note
 * and creator page, so an old Better BuildBuy never shows up under fresh UI Cheats' name and MCCC never hides behind
 * Lot 51 Core in one Scripts folder. Scripts no known mod claims get one more line of their own.
 */
function statusUnitsOf(
  group: ModGroup,
  files: readonly ModFile[],
  catalog: readonly KnownModSignature[]
): StatusUnit[] {
  const primary = matchKnownMod(group, files, catalog)
  const uiMods = matchKnownUiMods(group, files, catalog)
  // Other known mods count only by a file of their own, so a name in the folder alone never splits a line off.
  const installedModFiles = files.filter((f) => f.kind === 'script' || f.kind === 'package')
  const ownFileMods = catalog.filter((sig) => installedModFiles.some((f) => fileMatchesKnownMod(f, sig)))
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
  if (units.length === 0) {
    return [{ sig: primary, files, label: group.label, split: false }]
  }
  const claimed = new Set(units.flatMap((u) => u.files))
  const mccc = units.find((unit) => unit.sig?.id === 'mccc')
  if (mccc) {
    const components = mcccComponents(mccc.files, installedModFiles.filter((f) => !claimed.has(f)))
    mccc.files = [...mccc.files, ...components]
    for (const file of components) claimed.add(file)
  }
  const otherScripts = installedModFiles.filter((f) => f.kind === 'script' && !claimed.has(f))
  // One known mod is the folder's one line, unless a script no known mod claims sits beside the mod's own files: then
  // each gets a line read by its own files, so a fresh mod never takes the age of an old script beside it.
  if (units.length === 1 && otherScripts.length === 0) {
    return [{ sig: units[0]!.sig, files, label: group.label, split: false }]
  }
  if (otherScripts.length > 0) units.push({ sig: null, files: otherScripts, label: group.label, split: true })
  return units
}

/**
 * Pure local post-patch status report built strictly from the current scan and bundled catalog (zero network calls).
 */
export function buildLocalModStatusReport(
  scan: Scan,
  checkedAt: IsoTime,
  overrides?: CatalogReportOverrides
): ModStatusReport {
  const catalog = overrides?.catalog ?? KNOWN_MODS
  const updateNotes = overrides?.updateNotes ?? PER_UPDATE_NOTES
  const knownPatches = overrides?.knownPatches ?? KNOWN_PATCHES
  const catalogCheckedFor =
    overrides?.catalogCheckedFor !== undefined ? overrides.catalogCheckedFor : CATALOG_CHECKED_FOR

  const filesByGroup = new Map<string, ModFile[]>()
  for (const file of scan.inventory.files) {
    const list = filesByGroup.get(file.groupId)
    if (list) list.push(file)
    else filesByGroup.set(file.groupId, [file])
  }

  const logNamed = logNamedFilesOf(scan)
  const hasUiLog = scan.logs.some((log) => log.kind === 'uiException')
  const gameUpdatedMs = timeOf(scan.facts.gameUpdatedAt)
  const patchAt = patchAtOf(scan, knownPatches)
  const patchMs = patchAt ? patchAt.ms : Number.NaN

  const entries: ModStatusEntry[] = []

  for (const group of scan.inventory.groups) {
    const groupFiles = filesByGroup.get(group.id) ?? []
    if (!matchKnownMod(group, groupFiles, catalog) && !group.hasScript) continue
    for (const unit of statusUnitsOf(group, groupFiles, catalog)) {
      entries.push(
        localEntry(scan, group, unit, logNamesUnit(logNamed, group, unit), hasUiLog, gameUpdatedMs, patchMs, catalog)
      )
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

  const matchedNote = matchingUpdateNote(scan.game?.version, updateNotes)
  const updateNote: PatchDayUpdateNote | null = matchedNote
    ? {
        versionPrefix: matchedNote.versionPrefix,
        kind: matchedNote.kind,
        title: matchedNote.title,
        body: matchedNote.body,
        hasSource: isAllowedStatusUrl(matchedNote.sourceUrl) !== null
      }
    : null

  return {
    checkedAt,
    gameVersion: scan.game?.version ?? null,
    source: 'local-only',
    onlineStatus: 'idle',
    entries,
    unknownCount: entries.filter((e) => e.status === 'unknown').length,
    updateNote,
    catalogCheckedFor
  }
}

function localEntry(
  scan: Scan,
  group: ModGroup,
  unit: StatusUnit,
  logNamed: boolean,
  hasUiLog: boolean,
  gameUpdatedMs: number,
  patchMs: number,
  catalog: readonly KnownModSignature[]
): ModStatusEntry {
  const { sig, files } = unit
  const fit = fitOf(scan.game?.version, sig?.check)
  const clearedForCopy = isClearedForCopy(group, files, sig, fit, catalog)
  const since = sinceUpdateOf(group, files, sig, patchMs, clearedForCopy, catalog)
  const { olderThanPatch, newerThanPatch } = patchAge(group, files, sig, gameUpdatedMs, catalog)

  const patch: ModStatusPatchFacts = {
    checkedFor: sig?.check?.gameVersion ?? null,
    newSinceUpdate: since.newSinceUpdate,
    removalRisk: sig?.removalRisk
      ? { note: sig.removalRisk.note, hasSource: isAllowedStatusUrl(sig.removalRisk.sourceUrl) !== null }
      : null,
    canOpen: canOpenKindsFor(group, sig)
  }

  let status: ModPatchStatus = 'unknown'
  let source: ModStatusEntry['source'] = 'local-rules'
  let note = sig?.patchNote ?? 'Script mod — check the creator page after a Sims 4 update if you see errors.'

  if (logNamed) {
    status = 'broken'
    source = 'local-rules'
    note = 'Mentioned in a recent Sims 4 error log. Set it aside or check the creator page for an updated version.'
  } else if (fit === 'not-checked-yet' && sig?.check) {
    // Per-version reset: her game is newer than check.gameVersion, so never show the stale verdict.
    status = 'not-checked'
    source = 'catalog'
    note = `Not checked for this update yet (last checked for ${sig.check.gameVersion}). Check the creator page before using it.`
  } else if (fit === 'checked' && sig?.check) {
    source = 'catalog'
    const check = sig.check
    if (check.verdict === 'broken') {
      const checkedOnEndMs = Date.parse(`${check.checkedOn}T23:59:59.999Z`)
      if (
        since.newSinceUpdate === 'yes' &&
        !Number.isNaN(since.modDateMs) &&
        !Number.isNaN(checkedOnEndMs) &&
        since.modDateMs > checkedOnEndMs
      ) {
        status = 'unknown'
        note = `Reported broken on ${check.checkedOn}; your copy is newer than that check. It may be the fix.`
      } else {
        status = 'broken'
        note = `Reported broken for this update (checked ${check.checkedOn}).`
      }
    } else if (check.verdict === 'updated') {
      if (since.newSinceUpdate === 'yes') {
        status = 'updated'
        note = 'A fixed version is out, and your copy is newer than the update.'
      } else {
        status = 'update-needed'
        note = `A fixed version is out${check.goodVersion ? ` (${check.goodVersion})` : ''}. Get it from the creator's page.`
      }
    } else if (sig.id === 'mccc' && check.goodVersion) {
      status = clearedForCopy ? 'cleared' : 'update-needed'
      note = `Version ${check.goodVersion} was cleared for this update. File dates can't confirm your version. Compare your download with the release on the creator's page.`
    } else if (clearedForCopy) {
      status = 'cleared'
      note = `Checked for this update${check.goodVersion ? ` (${check.goodVersion})` : ''}: it works as it is.`
    } else {
      status = 'update-needed'
      note = `Check the creator's page for ${check.goodVersion ? `version ${check.goodVersion}` : 'the cleared version'} before using this mod.`
    }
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
    source,
    note,
    checkUrl: sig?.checkUrl ?? SCARLETS_REALM_URL,
    patch
  }
}

/**
 * The post-patch status report, read strictly from the scan on this PC (zero network calls). Scarlet's Realm has no
 * public list to read, so the card opens it and each creator page in her browser instead.
 */
export async function checkModStatus(scan: Scan, options: { checkedAt: IsoTime }): Promise<ModStatusReport> {
  return buildLocalModStatusReport(scan, options.checkedAt)
}
