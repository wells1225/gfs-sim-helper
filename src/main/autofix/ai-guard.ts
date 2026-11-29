// The allow/deny guard for an AI auto-fix reply (docs/plan/v0.5.0-auto-fix.md). The AI's text is data, never a
// plan: it may name a verdict, groups and findings, and say a few plain words. Every fix that comes out of here
// was already in the scan, or is a set-aside of a group in the scan. Nothing is read from the reply but four
// keys, no path in it is ever used, and any doubt answers null: no AI plan at all. No disk access, no state.
// The AI's own words are checked and then thrown away: the words handed back are written in this file.
import type { ExceptionVerdictKind, FixId, FixRequest, RelPath, Scan } from '../../shared/model.ts'

/**
 * The short ids the AI was given in place of the real ones (G1, F1...), each with the real id it stands for.
 * An id in the reply counts only when one of the maps holds it: a real scan id names nothing.
 */
export interface AiOpaqueIdMaps {
  opaqueToGroupId: ReadonlyMap<string, string>
  opaqueToFindingId: ReadonlyMap<string, string>
}

export interface ValidatedAiDiagnosis {
  verdict: ExceptionVerdictKind
  plainExplanation: string // written here from the verdict and the suspects' labels; never the AI's words
  suspectGroupIds: string[] // verified to exist in scan.inventory.groups, max 3, unique
  verifiedFixes: Array<{
    fix: Exclude<FixId, 'enable-group'>
    request: FixRequest
    findingId: string | null
    groupId: string | null
  }>
}

export const AI_AUTOFIX_MAX_SUSPECTS = 3

type VerifiedFix = ValidatedAiDiagnosis['verifiedFixes'][number]

const VERDICTS: ReadonlySet<string> = new Set<ExceptionVerdictKind>([
  'safe-to-ignore',
  'update-mod',
  'set-aside',
  'likely-game-bug',
  'run-fifty-fifty'
])
// The verdicts that say "leave her mods alone". No fix is ever queued for one of them, whatever else the reply names.
const NO_FIX_VERDICTS: ReadonlySet<string> = new Set<ExceptionVerdictKind>([
  'safe-to-ignore',
  'likely-game-bug',
  'run-fifty-fifty'
])
// The whole reply: these keys and no other. A reply with one more key is not the reply that was asked for.
const KNOWN_KEYS: ReadonlySet<string> = new Set(['verdict', 'plainExplanation', 'suspectGroupIds', 'suggestedFindingIds'])

const RAW_CHARS_AT_MOST = 20_000
const IDS_AT_MOST = 100
const EXPLANATION_CHARS_AT_MOST = 500
const EXPLANATION_RAW_CHARS_AT_MOST = 2_000
const LABEL_CHARS_AT_MOST = 60
const LABEL_NOT_SHOWN = 'a mod in your Mods folder'

// The words this guard hands back. Fixed text, plus the labels of verified suspects where a line names them.
const SAYS_SAFE_TO_IGNORE = 'AI review of your logs suggests this error is likely harmless and safe to ignore if your game plays normally.'
const SAYS_GAME_BUG =
  'AI review of your logs suggests this looks like a Sims 4 game bug rather than your mods. You do not need to remove your mods — try Repair in the EA app if it keeps happening.'
const SAYS_FIFTY_FIFTY = 'AI review of your logs did not pinpoint a single mod. Smart 50/50 is the safest way to narrow it down.'
const SAYS_UPDATE_SOMETHING =
  'AI review of your logs suggests one of your mods may need an update from its creator. Smart 50/50 is the safest way to find which one.'
const SAYS_STEPS_BELOW = 'AI review of your logs pointed to the safe steps below, which your check-up had already found.'
const FENCE = '```'

// Characters that take no room on the screen, or turn the reading order around. Taken out before anything is
// checked, so one of them cannot split a word the checks look for.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g

// Any of these in the explanation refuses it. The first group is src/main/assist/index.ts's list of absolute, UNC,
// file URL, environment-variable, home and dot-relative path starts; the rest is stricter, since these words go on
// her screen as they are: no backslash at all, no folder of her PC by name, and no link.
const PATH_OR_LINK: readonly RegExp[] = [
  /[A-Za-z]:[\\/]/,
  /\\/,
  /file:/i,
  /(?<![\w.:-])\/\/(?=[^\s/])/,
  /(?<!\w)%[A-Za-z_][A-Za-z0-9_()]*%/,
  /(?<![\w.-])~[\\/]/,
  /(?<![\w.-])\$(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|env:[A-Za-z_]\w*)(?:[\\/]|(?![\w]))/i,
  /(?<![\w.-])\.{1,2}[\\/]/,
  /(?<![\w.])\/(?=[^\s/])/,
  /(?:^|[\s'"(\[{,=;:])(?:Users|Documents|Desktop|Downloads|AppData|OneDrive|Program Files(?:\s*\(x86\))?|Windows|Electronic Arts|The Sims 4)[\\/]/i,
  /<user>[\\/]/i,
  /[A-Za-z][A-Za-z0-9+.-]*:\/\//,
  /\bwww\./i
]

// Her saves and Tray, named as a place or a file. The AI has no reason to send her there, so any mention refuses.
const SAVES_OR_TRAY_PLACE: readonly RegExp[] = [
  /(?:[\\/](?:saves|tray)(?![\w-])|(?<![\w.-])(?:saves|tray)[\\/])/i,
  /\b(?:saves?|saved[\s-]+games?|tray)[\s-]+(?:folders?|director(?:y|ies))\b/i,
  /\.(?:save|trayitem|householdbinary|blueprint|hhi|sgi|bpi|rmi|room)\b/i,
  /\bslot_[0-9a-f]{2,}/i
]
// Her saves and Tray, named in passing. "Your saves are safe" is fine; beside one of the words below it is not.
const SAVES_OR_TRAY_WORD =
  /\b(?:saves|saved[\s-]+games?|saves?[\s-]+(?:files?|games?|slots?|data)|(?:your|the|this|that|these|those|her|my|an?|any|each|every|all|old(?:er|est)?|new(?:er|est)?|latest|last|corrupt(?:ed)?|broken|bad)\s+save|tray)\b/i
// Words for changing, removing, moving or going into something.
const TOUCHING_WORD =
  /\b(?:delet|remov|eras|wip|clear|empt|mov|drag|renam|edit|modif|chang|replac|overwrit|trash|discard|reset|destroy|purg|clean|uninstall|open|navigat)\w*|\b(?:get(?:ting)?\s+rid|throw(?:ing)?\s+(?:away|out)|tak(?:e|es|ing)\s+(?:\w+\s+){0,3}out|took\s+(?:\w+\s+){0,3}out|go(?:ing|es)?\s+(?:in)?to|look(?:ing|s)?\s+in(?:side)?|cut\s+(?:and|&)\s+paste)\b/i

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/**
 * The one JSON object in the reply: the whole reply, or the inside of its single fenced block. Anything else is
 * null. Nothing is searched for or repaired: a reply that is not plainly one object is not read at all.
 */
function readReply(rawText: string): Record<string, unknown> | null {
  const text = rawText.replace(/^\ufeff/, '').trim()
  let json = text
  if (!text.startsWith('{')) {
    const parts = text.split(FENCE)
    if (parts.length !== 3) return null
    json = parts[1]!.replace(/^json(?=\s)/i, '').trim()
    if (!json.startsWith('{')) return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!isPlainObject(parsed)) return null
  return Object.keys(parsed).every((key) => KNOWN_KEYS.has(key)) ? parsed : null
}

/** A list of ids as the reply gave it: absent is empty, and anything but a short list of strings is null. */
function readIds(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > IDS_AT_MOST) return null
  const ids: string[] = []
  for (const id of value as unknown[]) {
    if (typeof id !== 'string') return null
    ids.push(id)
  }
  return ids
}

/**
 * True when the words name a path or a link, or send her to her saves or Tray. Read as Windows would fold them,
 * and read whole: her saves in one sentence and "delete it" in the next is the same instruction as both in one.
 */
function isUnsafeToShow(text: string): boolean {
  const folded = text.normalize('NFKC').replace(UNSEEN, '')
  if (PATH_OR_LINK.some((pattern) => pattern.test(folded))) return true
  if (SAVES_OR_TRAY_PLACE.some((pattern) => pattern.test(folded))) return true
  return SAVES_OR_TRAY_WORD.test(folded) && TOUCHING_WORD.test(folded)
}

/**
 * The AI's explanation on one line, checked, with her user name out and at most 500 characters. Null when
 * refused. Only ever a yes or a no for the whole reply: checked() never shows or returns these words.
 */
function readExplanation(value: unknown, redact: (text: string) => string): string | null {
  // Refused by length alone, before any pattern runs over it: a very long run of letters is slow to check.
  if (typeof value !== 'string' || value.length > EXPLANATION_RAW_CHARS_AT_MOST) return null
  const oneLine = value.replace(/\s+/g, ' ').replace(UNSEEN, '').replace(/ {2,}/g, ' ').trim()
  if (oneLine === '' || isUnsafeToShow(oneLine)) return null
  let redacted: unknown
  try {
    redacted = redact(oneLine)
  } catch {
    return null
  }
  if (typeof redacted !== 'string') return null
  let shown = redacted.replace(/\s+/g, ' ').slice(0, EXPLANATION_CHARS_AT_MOST)
  // Never half a character: a cut inside a pair leaves a lone first half.
  if (/[\ud800-\udbff]$/.test(shown)) shown = shown.slice(0, -1)
  shown = shown.trim()
  // The redactor is not trusted either: what it hands back is checked like what went in.
  if (shown === '' || isUnsafeToShow(shown)) return null
  return shown
}

/** A group's label as it may be shown: one short line with her user name out, or plain words in its place. */
function shownLabel(label: unknown, redact: (text: string) => string): string {
  if (typeof label !== 'string' || label.length > EXPLANATION_RAW_CHARS_AT_MOST) return LABEL_NOT_SHOWN
  let redacted: unknown
  try {
    redacted = redact(label)
  } catch {
    return LABEL_NOT_SHOWN
  }
  if (typeof redacted !== 'string') return LABEL_NOT_SHOWN
  let shown = redacted.replace(/\s+/g, ' ').replace(UNSEEN, '').replace(/ {2,}/g, ' ').trim().slice(0, LABEL_CHARS_AT_MOST)
  if (/[\ud800-\udbff]$/.test(shown)) shown = shown.slice(0, -1)
  shown = shown.trim()
  return shown === '' || isUnsafeToShow(shown) ? LABEL_NOT_SHOWN : shown
}

const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? LABEL_NOT_SHOWN) : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`

/**
 * The words for her screen: built here from the verdict, the labels of the suspects that passed the check, and
 * whether any step was queued. Nothing the AI wrote is in them.
 */
function localExplanation(verdict: ExceptionVerdictKind, suspectLabels: readonly string[], hasSteps: boolean): string {
  const named = listed(suspectLabels.slice(0, AI_AUTOFIX_MAX_SUSPECTS))
  switch (verdict) {
    case 'safe-to-ignore':
      return SAYS_SAFE_TO_IGNORE
    case 'likely-game-bug':
      return SAYS_GAME_BUG
    case 'run-fifty-fifty':
      return SAYS_FIFTY_FIFTY
    case 'set-aside':
      if (suspectLabels.length === 0) return hasSteps ? SAYS_STEPS_BELOW : SAYS_FIFTY_FIFTY
      return `AI review of your logs pointed to ${named} as the most likely cause. Setting ${suspectLabels.length === 1 ? 'it' : 'them'} aside is safe and can be undone in one click from History.`
    case 'update-mod':
      if (suspectLabels.length === 0) return hasSteps ? SAYS_STEPS_BELOW : SAYS_UPDATE_SOMETHING
      return `AI review of your logs suggests ${named} may need an update from the creator.`
    default:
      return SAYS_FIFTY_FIFTY
  }
}

/**
 * True only for a Map that was built as one. An object that merely inherits from Map.prototype passes
 * `instanceof Map` but holds no entries of its own, and Map's own `has` throws on it. The check is made here, on
 * the map itself, so it does not depend on the reply naming an id that would have the map looked into.
 */
function isRealMap(value: unknown): value is Map<unknown, unknown> {
  if (!(value instanceof Map)) return false
  try {
    Map.prototype.has.call(value, '')
    return true
  } catch {
    return false
  }
}

/**
 * The two maps, or null when they are not both there as real Maps. There is no other way to read an id: with no
 * maps the reply is refused, whatever it says, and so is a reply that would never have read the map that is wrong.
 */
function readMaps(value: unknown): { groups: Map<unknown, unknown>; findings: Map<unknown, unknown> } | null {
  if (!isPlainObject(value)) return null
  const groups = value.opaqueToGroupId
  const findings = value.opaqueToFindingId
  if (!isRealMap(groups) || !isRealMap(findings)) return null
  return { groups, findings }
}

/**
 * The ids a list in the reply names. Each one is looked up in the map and nowhere else, so an id the AI was
 * never given (a real scan id, a group that was not offered) names nothing. The lookup is Map's own, so a map
 * made to answer for ids it does not hold answers for none of them.
 */
function namedThrough(ids: readonly string[], map: Map<unknown, unknown>): string[] {
  const real: string[] = []
  for (const id of ids) {
    const found: unknown = Map.prototype.get.call(map, id)
    if (typeof found === 'string') real.push(found)
  }
  return real
}

const isFileList = (value: unknown): value is RelPath[] =>
  Array.isArray(value) && value.length > 0 && value.every((file) => typeof file === 'string' && file !== '')

/**
 * A fresh copy of a request a finding in the scan holds, built field by field, or null for one that is never
 * queued from here: enable-group (the guard never puts a mod back), a kind it does not know, a file fix with no
 * files, and a group fix for a group that is not in the scan.
 */
function copyOfRequest(held: unknown, groups: ReadonlySet<string>): Exclude<FixRequest, { fix: 'enable-group' }> | null {
  if (!isPlainObject(held)) return null
  switch (held.fix) {
    case 'turn-mods-on':
    case 'repair-resource-cfg':
    case 'clear-caches':
      return { fix: held.fix }
    case 'move-script-up':
    case 'move-package-up':
    case 'set-aside-files':
      return isFileList(held.files) ? { fix: held.fix, files: [...held.files] } : null
    case 'disable-group':
      return typeof held.groupId === 'string' && groups.has(held.groupId) ? { fix: 'disable-group', groupId: held.groupId } : null
    default:
      return null
  }
}

function checked(
  rawText: unknown,
  scan: Scan,
  redact: (text: string) => string,
  opaqueMaps: unknown
): ValidatedAiDiagnosis | null {
  if (typeof rawText !== 'string' || rawText.length > RAW_CHARS_AT_MOST) return null
  // No maps, or maps that are not maps, refuse the reply before it is read. An id is never looked up as written.
  const maps = readMaps(opaqueMaps)
  if (maps === null) return null
  // The reply is read here, once. Nothing before this guard parses it, so nothing can hand it a second reading.
  const reply = readReply(rawText)
  if (reply === null) return null

  const { verdict } = reply
  if (typeof verdict !== 'string' || !VERDICTS.has(verdict)) return null
  const writtenGroups = readIds(reply.suspectGroupIds)
  const writtenFindings = readIds(reply.suggestedFindingIds)
  if (writtenGroups === null || writtenFindings === null) return null
  // The AI's words decide yes or no for the whole reply, and are then dropped.
  if (readExplanation(reply.plainExplanation, redact) === null) return null

  const namedGroups = namedThrough(writtenGroups, maps.groups)
  const namedFindings = namedThrough(writtenFindings, maps.findings)

  // What the maps gave is then looked up in the scan. One that is not in the scan names nothing.
  const groupsInScan = new Set(scan.inventory.groups.filter((group) => group.files.length > 0).map((group) => group.id))
  const suspectGroupIds = [...new Set(namedGroups.filter((id) => groupsInScan.has(id)))].slice(0, AI_AUTOFIX_MAX_SUSPECTS)

  const verifiedFixes: VerifiedFix[] = []
  if (!NO_FIX_VERDICTS.has(verdict)) {
    const queued = new Set<string>()
    const queue = (request: Exclude<FixRequest, { fix: 'enable-group' }>, findingId: string | null): void => {
      const key = JSON.stringify(request)
      if (queued.has(key)) return
      queued.add(key)
      verifiedFixes.push({ fix: request.fix, request, findingId, groupId: request.fix === 'disable-group' ? request.groupId : null })
    }
    for (const findingId of new Set(namedFindings)) {
      const finding = scan.findings.find((candidate) => candidate.id === findingId)
      if (finding === undefined) continue
      for (const held of finding.fixes) {
        const request = copyOfRequest(held, groupsInScan)
        if (request !== null) queue(request, findingId)
      }
    }
    // Only "set this aside" sets a suspect aside, and only a suspect that is a group in the scan.
    if (verdict === 'set-aside') {
      for (const groupId of suspectGroupIds) queue({ fix: 'disable-group', groupId }, null)
    }
  }

  const suspectLabels = suspectGroupIds.map((id) => shownLabel(scan.inventory.groups.find((group) => group.id === id)?.label, redact))
  const plainExplanation = localExplanation(verdict as ExceptionVerdictKind, suspectLabels, verifiedFixes.length > 0)
  return { verdict: verdict as ExceptionVerdictKind, plainExplanation, suspectGroupIds, verifiedFixes }
}

/**
 * Checks an AI auto-fix reply against the scan it was asked about. Null means "no AI plan": the reply was not
 * the one JSON object asked for, its verdict is not one of the five, its words are not safe to show, or the
 * check itself went wrong. It never throws.
 *
 * `opaqueMaps` must be given: every group and finding id in the reply counts only through the maps, and a real
 * scan id is never looked up as written. With no maps, or with either one missing or not a Map, the answer is null.
 * The `plainExplanation` handed back is written here, from the verdict and the verified suspects' labels.
 */
export function validateAiAutoFixResponse(
  rawText: string,
  scan: Scan,
  redact: (text: string) => string,
  opaqueMaps: AiOpaqueIdMaps
): ValidatedAiDiagnosis | null {
  try {
    return checked(rawText, scan, redact, opaqueMaps)
  } catch {
    return null
  }
}
