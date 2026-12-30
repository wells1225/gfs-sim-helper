import type {
  AssistProvider,
  Finding,
  MakerBuildFailure,
  MakerModFileSpec,
  MakerProject,
  MakerProjectStatus
} from '../../shared/model.ts'
import { formatBytes } from '../fixes/words.ts'
import { MAX_REQUEST_CHARS } from '../requests/words.ts'

export const MAX_MOD_PROMPT_CHARS = 3_000

export const SCRIPT_MOD_NOTE =
  'This mod includes a script. Make sure Script Mods are turned on in The Sims 4 Game Options.'

export const EXAMPLE_IDEAS: readonly { label: string; prompt: string }[] = [
  {
    label: 'Faster homework',
    prompt: 'Make teen and child Sims finish their school homework twice as fast without losing fun.'
  },
  {
    label: 'Cozy tea moodlet',
    prompt: 'Give Sims a cozy +2 Happy moodlet for 4 hours whenever they finish drinking a cup of tea.'
  },
  {
    label: 'Faster cooking skill',
    prompt: 'Help Sims build their Cooking and Gourmet Cooking skills 50 percent faster when cooking at home.'
  },
  {
    label: 'Bookworm reading boost',
    prompt: 'Give Sims with the Bookworm trait extra fun and faster skill gain whenever they read books.'
  }
]

export const CAN_MAKE_EXAMPLES: readonly { title: string; detail: string }[] = [
  {
    title: 'Speed and balance tweaks',
    detail: 'Faster homework, quicker skill gain, slower needs decay, easier bills, or faster gardening.'
  },
  {
    title: 'Moodlets and traits',
    detail: 'Custom happy or cozy moodlets after activities, or custom traits with helpful bonuses.'
  },
  {
    title: 'Everyday gameplay rules',
    detail: 'Stop annoying habits (like grabbing water nonstop), or tweak friendships, clubs, holidays, and lot traits.'
  },
  {
    title: 'Cheat bar commands and pop-ups',
    detail: 'Fun commands you can type in the cheat bar or custom in-game notifications.'
  }
]

export const CANNOT_MAKE_EXAMPLES: readonly { title: string; detail: string }[] = [
  {
    title: 'Clothes, hair, and makeup',
    detail: 'New outfits, shoes, hairstyles, eyelashes, skin overlays, or body presets.'
  },
  {
    title: 'Custom finishes',
    detail: 'Wallpaper, flooring, or recolors of existing custom content.'
  },
  {
    title: 'Custom poses and animations',
    detail: 'Pose packs or brand-new Sim animations.'
  },
  {
    title: 'Huge multi-system overhauls',
    detail: 'Very large mods that change dozens of game systems at once.'
  }
]

export function countChars(text: string): number {
  let n = 0
  for (const _ of text) n += 1
  return n
}

export function formatDollars(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.round(cents)) : 0
  return `$${(safe / 100).toFixed(2)}`
}

export function formatProjectFiles(files: readonly MakerModFileSpec[]): string {
  if (files.length === 0) return ''
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0)
  const countLabel = files.length === 1 ? '1 file' : `${files.length} files`
  return `${countLabel} · ${formatBytes(totalBytes)}`
}

export function installButtonLabel(project: MakerProject): string {
  if (project.version > 1) {
    return `Install update (v${project.version})`
  }
  return 'Install into Sims 4'
}

export interface StatusMeta {
  label: string
  variant: 'ok' | 'secondary' | 'warn' | 'destructive' | 'outline'
}

export const PROJECT_STATUS_META: Readonly<Record<MakerProjectStatus, StatusMeta>> = {
  ready: { label: 'Ready to install', variant: 'ok' },
  installed: { label: 'Installed', variant: 'secondary' },
  'needs-fix': { label: 'Needs fix', variant: 'warn' },
  failed: { label: 'Could not finish', variant: 'destructive' },
  draft: { label: 'Not finished yet', variant: 'outline' }
}

export interface FailureCopy {
  title: string
  detail: string
  canRetry: boolean
  showAskTyler: boolean
  showKeySetup?: boolean
  showChatGpt?: boolean
  chatGptActionLabel?: string
}

export const BUILD_FAILURE_COPY: Readonly<Record<MakerBuildFailure, FailureCopy>> = {
  'safety-blocked': {
    title: 'This mod did not pass our safety check',
    detail:
      'The mod draft tried to do something Sims Helper does not allow, so nothing was built or changed in your game. Try wording your idea differently, or ask Tyler instead.',
    canRetry: true,
    showAskTyler: true
  },
  'invalid-output': {
    title: 'The mod came back incomplete',
    detail:
      'The reply could not be turned into a working mod, so nothing was changed. Try again, or ask Tyler if it keeps happening.',
    canRetry: true,
    showAskTyler: true
  },
  'cut-off': {
    title: 'That idea was too big for one step',
    detail:
      'The build ran out of room before finishing your mod. Try making the idea a little simpler, or ask Tyler to build it for you.',
    canRetry: true,
    showAskTyler: true
  },
  'key-rejected': {
    title: 'Mod Maker needs Tyler for a moment',
    detail:
      'The key saved on this PC stopped working. Nothing in your game was changed. Ask Tyler to check Key Setup, or send your idea to him instead.',
    canRetry: false,
    showAskTyler: true,
    showKeySetup: true
  },
  declined: {
    title: 'Could not build this idea',
    detail: 'Nothing in your game was changed. Try describing it another way, or send your idea to Tyler instead.',
    canRetry: true,
    showAskTyler: true
  },
  offline: {
    title: 'Could not connect right now',
    detail: 'Check your internet connection and try again. Nothing in your game was changed.',
    canRetry: true,
    showAskTyler: false
  },
  'limit-reached': {
    title: "This month's mod-making limit was reached",
    detail: 'The mod-making account reached its limit for now. You can send this idea to Tyler instead.',
    canRetry: false,
    showAskTyler: true
  },
  'budget-damaged': {
    title: 'Budget tracker needs Tyler to take a look',
    detail:
      'Sims Helper could not read its monthly budget record, so building is paused to keep spending safe. Ask Tyler to check it, or send your idea to him instead.',
    canRetry: false,
    showAskTyler: true
  },
  error: {
    title: 'Something got in the way',
    detail: 'We could not finish building this mod right now. Nothing in your game was changed. Try again in a moment.',
    canRetry: true,
    showAskTyler: true
  }
}

export function isPreviewExpiredDetail(detail: string): boolean {
  return detail.toLowerCase().includes('preview expired')
}

export function buildFailureCopy(
  why: MakerBuildFailure,
  detail: string,
  mode: 'build' | 'fix',
  provider?: AssistProvider
): FailureCopy {
  if (isPreviewExpiredDetail(detail)) {
    return mode === 'fix'
      ? {
          title: 'That fix preview is out of date',
          detail:
            'Your Mods folder changed after you opened this preview, so nothing was spent. Preview the fix again before sending.',
          canRetry: true,
          showAskTyler: false
        }
      : {
          title: 'That preview is out of date',
          detail: 'Nothing was spent. Preview your mod idea again before building.',
          canRetry: true,
          showAskTyler: false
        }
  }
  const lower = detail.toLowerCase()
  if (why === 'error' && (lower.includes('cannot read its list of made mods') || lower.includes('cannot save its list of made mods'))) {
    return {
      title: 'Mod Maker needs Tyler to check its saved list',
      detail: 'Sims Helper could not read or save its list of made mods, so nothing was changed. Ask Tyler to take a look, or send your idea to him instead.',
      canRetry: false,
      showAskTyler: true
    }
  }
  if (provider === 'chatgpt') {
    const cleanDetail = detail.trim()
    if (why === 'limit-reached') {
      return {
        title: 'ChatGPT usage limit reached',
        detail:
          cleanDetail ||
          'Your ChatGPT plan reached its current usage limit. Wait for it to reset, switch to a Claude API key, or ask Tyler instead.',
        canRetry: false,
        showAskTyler: true,
        showChatGpt: true,
        chatGptActionLabel: 'Open AI helpers'
      }
    }
    if (why === 'key-rejected') {
      return {
        title: 'ChatGPT sign-in needs attention',
        detail:
          cleanDetail ||
          'Your ChatGPT session stopped working. Sign in with ChatGPT again in AI helpers, or ask Tyler to help.',
        canRetry: false,
        showAskTyler: true,
        showChatGpt: true,
        chatGptActionLabel: 'Sign in with ChatGPT'
      }
    }
    if (why === 'offline') {
      return {
        title: 'Could not reach ChatGPT right now',
        detail: cleanDetail || 'Check your internet connection and try again. Nothing in your game was changed.',
        canRetry: true,
        showAskTyler: false
      }
    }
    if (why === 'declined') {
      return {
        title: 'ChatGPT could not build this idea',
        detail: 'Nothing in your game was changed. Try describing it another way, or send your idea to Tyler instead.',
        canRetry: true,
        showAskTyler: true
      }
    }
  }
  return BUILD_FAILURE_COPY[why] ?? BUILD_FAILURE_COPY.error
}

function topFolderSegment(relPath: string): string | null {
  const normalized = relPath.replaceAll('\\', '/').replace(/^\/+/, '')
  const slash = normalized.indexOf('/')
  if (slash <= 0) return null
  return normalized.slice(0, slash)
}

function folderNameFromGroupId(groupId: string): string | null {
  const lower = groupId.toLowerCase()
  if (lower.startsWith('folder:')) return groupId.slice('folder:'.length)
  if (lower.startsWith('dir:')) return groupId.slice('dir:'.length)
  return null
}

/**
 * Matches a Check-up `log-names-mod` finding to an installed Mod Maker project.
 * Inventory assigns folder-based group IDs (such as `folder:...` or `dir:...`), so we match both
 * `project.installedGroupId` and the top folder segment of `finding.files` against `project.installedFolder`.
 */
export function matchFindingToMakerProject(
  finding: Finding,
  projects: readonly MakerProject[]
): MakerProject | null {
  if (finding.rule !== 'log-names-mod' || projects.length === 0) return null

  const groupIdsLower = new Set(finding.groupIds.map((id) => id.toLowerCase()))
  const folderNamesLower = new Set<string>()
  for (const file of finding.files) {
    const folder = topFolderSegment(file)
    if (folder) folderNamesLower.add(folder.toLowerCase())
  }
  for (const groupId of finding.groupIds) {
    const fromGroup = folderNameFromGroupId(groupId)
    if (fromGroup) folderNamesLower.add(fromGroup.toLowerCase())
  }

  for (const project of projects) {
    if (project.installedGroupId && groupIdsLower.has(project.installedGroupId.toLowerCase())) {
      return project
    }
  }

  for (const project of projects) {
    if (project.installedFolder && folderNamesLower.has(project.installedFolder.toLowerCase())) {
      return project
    }
  }

  return null
}

/** Matches a route's fixProjectId or fixGroupId to a project in `maker:list`. */
export function findProjectForFixRoute(
  projects: readonly MakerProject[],
  fixProjectId?: string,
  fixGroupId?: string
): MakerProject | null {
  if (fixProjectId) {
    const byId = projects.find((project) => project.id === fixProjectId)
    if (byId) return byId
  }
  if (fixGroupId) {
    const targetLower = fixGroupId.toLowerCase()
    const byGroup = projects.find((project) => project.installedGroupId?.toLowerCase() === targetLower)
    if (byGroup) return byGroup

    const folderFromGroup = folderNameFromGroupId(fixGroupId)
    if (folderFromGroup) {
      const folderLower = folderFromGroup.toLowerCase()
      const byFolder = projects.find((project) => project.installedFolder?.toLowerCase() === folderLower)
      if (byFolder) return byFolder
    }
  }
  return null
}

/** The plain parts of a preview, read only from known labels and the request tags. Nothing else passes through. */
export interface OutboundSummary {
  gameVersion: string | null
  packs: string | null
  request: string | null
  logFile: string | null
}

function labelledLine(lines: readonly string[], label: string): string | null {
  const line = lines.find((one) => one.startsWith(label))
  if (line === undefined) return null
  const value = line.slice(label.length).trim()
  return value === '' ? null : value
}

export function summarizeOutboundPreview(text: string): OutboundSummary {
  const lines = text.replace(/\r\n|\r/g, '\n').split('\n')
  const open = text.indexOf('<request>\n')
  const close = open === -1 ? -1 : text.indexOf('\n</request>', open)
  const request = open !== -1 && close !== -1 ? text.slice(open + '<request>\n'.length, close).trim() : ''
  return {
    gameVersion: labelledLine(lines, 'Game version:'),
    packs: labelledLine(lines, 'Packs she has:'),
    request: request === '' ? null : request,
    logFile: labelledLine(lines, 'Log file:') ?? labelledLine(lines, 'Error log:')
  }
}

/** A note for Tyler that says an existing mod needs repair, not that a new one should be built. */
export function repairRequestText(project: Pick<MakerProject, 'title' | 'version' | 'prompt'>): string {
  const head = `Please help fix my mod "${project.title}" (v${project.version}). Original idea: `
  const idea = project.prompt.trim()
  const room = MAX_REQUEST_CHARS - countChars(head)
  if (countChars(idea) <= room) return `${head}${idea}`
  const kept = Array.from(idea).slice(0, Math.max(0, room - 1)).join('').trimEnd()
  return `${head}${kept}…`
}
