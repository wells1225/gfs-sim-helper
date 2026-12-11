// Feature A (docs/plan/v0.5.0-auto-fix.md): one calm, plain verdict on her error logs, so a lone harmless
// exception file never reads like a reason to delete her mods. Pure: it reads the scan and its findings only.
import type { ExceptionVerdict, LogReport, ModFile, ModGroup, Scan } from '../../shared/model.ts'
import { KNOWN_MODS } from '../modstatus/catalog.ts'
import { fileMatchesKnownMod } from './rules.ts'

export type VerdictInput = Omit<Scan, 'exceptionVerdict'>

const KNOWN_UI_MODS = KNOWN_MODS.filter((m) => m.category === 'ui')

function isMod(file: ModFile): boolean {
  return file.kind === 'package' || file.kind === 'script'
}

function timeOf(iso: string): number {
  return Date.parse(iso) // NaN for a bad date, which every comparison below treats as false
}

function labelsOf(ids: readonly string[], groups: ReadonlyMap<string, ModGroup>): string[] {
  return ids.map((id) => groups.get(id)?.label ?? 'A mod')
}

const NAMED_AT_MOST = 3

/** Up to three names, then how many more: a sentence she can read, however many mods match. */
function joinLabels(labels: readonly string[]): string {
  const quoted = labels.slice(0, NAMED_AT_MOST).map((l) => `“${l}”`)
  const more = labels.length - quoted.length
  if (quoted.length === 0) return 'one of your mods'
  if (more > 0) return `${quoted.join(', ')} and ${more} more`
  if (quoted.length === 1) return quoted[0]!
  return `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`
}

/**
 * Groups with a script or a known UI mod's own file older than the game update, in the inventory's group order.
 * The same files Mod status watches, so the two never disagree: fresh UI Cheats never hides an old More Columns
 * package beside it, and old unrelated CC never makes a fresh UI mod look outdated.
 */
function outdatedGroupIds(scan: VerdictInput, filesByGroup: ReadonlyMap<string, ModFile[]>): string[] {
  if (scan.facts.gameUpdatedAt === null) return []
  const updatedAt = timeOf(scan.facts.gameUpdatedAt)
  const out: string[] = []
  for (const group of scan.inventory.groups) {
    const files = filesByGroup.get(group.id) ?? []
    const scripts = files.filter((f) => f.kind === 'script')
    const matchedUi = files.filter((f) => isMod(f) && KNOWN_UI_MODS.some((ui) => fileMatchesKnownMod(f, ui)))
    const watched = [...new Set([...scripts, ...matchedUi])]
    if (watched.length === 0) continue
    if (watched.some((f) => timeOf(f.modifiedAt) < updatedAt)) out.push(group.id)
  }
  return out
}

function onlyGameCode(log: LogReport): boolean {
  return log.frames.length > 0 && log.frames.every((f) => f.origin === 'game') && log.modHints.length === 0
}

/** The one verdict for her logs, or null when the game wrote none. */
export function classifyExceptionVerdict(scan: VerdictInput): ExceptionVerdict | null {
  if (scan.logs.length === 0) return null

  const logFiles = scan.logs.map((l) => l.file)
  const groups = new Map<string, ModGroup>(scan.inventory.groups.map((g) => [g.id, g]))
  const filesByGroup = new Map<string, ModFile[]>()
  for (const file of scan.inventory.files) {
    const list = filesByGroup.get(file.groupId)
    if (list) list.push(file)
    else filesByGroup.set(file.groupId, [file])
  }
  const crashes = scan.logs.filter((l) => l.kind === 'crash')
  const errors = scan.logs.filter((l) => l.kind !== 'crash')
  const uiLog = scan.logs.some((l) => l.kind === 'uiException')
  const hasMods = scan.inventory.files.some(isMod)
  // Files the walk could not open: an empty list then says nothing about whether she has mods.
  const inventoryIncomplete = scan.inventory.skipped.length > 0

  const verdict = (kind: ExceptionVerdict['kind'], headline: string, summary: string, suspectGroupIds: string[] = []): ExceptionVerdict => ({
    kind,
    headline,
    summary,
    suspectGroupIds,
    suspectLabels: labelsOf(suspectGroupIds, groups),
    logFiles
  })

  // 1. A log names a mod, Crash-to-Culprit pinpointed a holding file, or a known UI mod sits beside a UI error log.
  const named = scan.findings.filter((f) => f.rule === 'log-names-mod').flatMap((f) => f.groupIds)
  const culpritFindings = scan.findings.filter((f) => f.rule === 'culprit-package')
  const culprit = culpritFindings.flatMap((f) => f.groupIds)
  const ui = uiLog ? scan.findings.filter((f) => f.rule === 'known-ui-mod').flatMap((f) => f.groupIds) : []
  const suspects = [...new Set([...named, ...culprit, ...ui])].filter((id) => groups.has(id))
  if (suspects.length > 0) {
    const labels = labelsOf(suspects, groups)
    return verdict(
      'set-aside',
      'We spotted a mod that may be behind these errors',
      `Your error logs point at ${joinLabels(labels)}. Setting ${suspects.length === 1 ? 'it' : 'them'} aside is a safe test: nothing is deleted, and you can put ${suspects.length === 1 ? 'it' : 'them'} back from History any time.`,
      suspects
    )
  }

  // 2. Not one mod was read, but some files could not be opened: never blame the game, call it harmless,
  // or claim she has none.
  if (!hasMods && inventoryIncomplete) {
    return verdict(
      'run-fifty-fifty',
      'Your Mods folder could not be checked completely',
      'Some files in your Mods folder could not be opened during this check-up, so we cannot tell whether a mod caused these errors. Close anything using your Mods folder and run a fresh check-up.'
    )
  }

  // 3. No mods at all, or every non-crash/non-UI error mentions only the game's own code (and no culprit hit).
  if (!hasMods) {
    return verdict(
      'likely-game-bug',
      'This looks like a Sims 4 game bug, not your mods',
      'You have no mods in your Mods folder, so these errors come from the game itself. Try Repair in the EA app, or wait for an EA hotfix if it keeps happening.'
    )
  }
  if (
    crashes.length === 0 &&
    !uiLog &&
    culpritFindings.length === 0 &&
    scan.symptom !== 'broken-ui' &&
    scan.symptom !== 'world-select-loop' &&
    errors.length > 0 &&
    errors.every(onlyGameCode)
  ) {
    return verdict(
      'likely-game-bug',
      'This looks like a Sims 4 game bug, not your mods',
      'Your error logs only mention base-game code and no mod files. You do not need to delete your mods — try Repair in the EA app or wait for an EA hotfix if it keeps happening.'
    )
  }

  // 4. One quiet, one-off error and nothing else wrong (keep calm even if an older script mod sits in Mods).
  if (
    crashes.length === 0 &&
    !uiLog &&
    errors.length === 1 &&
    errors[0]!.count <= 1 &&
    errors[0]!.modHints.length === 0 &&
    scan.symptom === 'not-sure'
  ) {
    return verdict(
      'safe-to-ignore',
      'This one-off error is likely safe to ignore',
      'The Sims 4 writes occasional harmless exception files during normal play. If your game feels fine, you do not need to remove any mods.'
    )
  }

  // 5. Nothing named, and logs show crashes, UI errors, or repeating errors with script/UI mods older than the patch.
  const outdated = outdatedGroupIds(scan, filesByGroup)
  if (outdated.length > 0) {
    const labels = labelsOf(outdated, groups)
    return verdict(
      'update-mod',
      'An outdated script or UI mod likely needs an update',
      `The game updated after ${joinLabels(labels)} ${outdated.length === 1 ? 'was' : 'were'} last changed. Script and menu mods usually need a fresh version after a Sims 4 patch, so check for updates from their creators first.`,
      outdated
    )
  }

  // 6. Crashes or repeating errors, mods installed, no culprit named.
  return verdict(
    'run-fifty-fifty',
    'The logs did not name which mod caused this',
    'Smart 50/50 can narrow it down safely by testing your newest and script mods first.'
  )
}
