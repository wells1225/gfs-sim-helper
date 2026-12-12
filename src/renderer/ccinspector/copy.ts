// Plain-language copy for the Custom Content Browser and Library Inspector (docs/plan/v0.8.0-cc-inspector.md §6-§8).
// No hex, no internal resource jargon, no file-format terms.
import type { CcCheckState, CcHealthKind, CcTrayKind } from '../../shared/ccinspector.ts'

export const NOT_IN_TRAY_LABEL = 'Not used in your saved Library (Tray)'

export const NOT_IN_TRAY_NOTICE =
  'This only looks at the Sims, lots and rooms saved in your Library. It does not look inside your saved games, so something here may still be in a game you are playing. Set things aside one at a time; you can put them back from History.'

export function fileNameOf(relPath: string): string {
  const slash = relPath.lastIndexOf('/')
  return slash >= 0 ? relPath.slice(slash + 1) : relPath
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function healthLabel(kind: CcHealthKind): string {
  switch (kind) {
    case 'broken-package':
      return 'Broken file'
    case 'missing-mesh':
      return 'Missing base shape'
    case 'shared-key':
      return 'Shared item'
  }
}

export function healthExplanation(kind: CcHealthKind): string {
  switch (kind) {
    case 'broken-package':
      return 'This file is damaged and may keep the game from loading it cleanly.'
    case 'missing-mesh':
      return 'This looks like a recolor whose main shape file is not in your Mods folder. Check the creator’s download page for the original mesh. If you set it aside earlier, look in History to put it back, then refresh this list.'
    case 'shared-key':
      return 'Two files change the same item. That is often on purpose.'
  }
}

export function trayFallbackTitle(kind: CcTrayKind, modifiedAt: string): string {
  const base = kind === 'household' ? 'A household' : kind === 'lot' ? 'A lot' : 'A room'
  const date = new Date(modifiedAt)
  if (Number.isNaN(date.getTime())) return base
  const formatted = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  return `${base} · ${formatted}`
}

export function trayKindLabel(kind: CcTrayKind): string {
  switch (kind) {
    case 'household':
      return 'Household'
    case 'lot':
      return 'Lot'
    case 'room':
      return 'Room'
  }
}

export function checkStateNotice(check: CcCheckState, which: 'mesh' | 'not-in-tray'): string | null {
  if (check.state === 'on') return null
  if (which === 'mesh') {
    switch (check.why) {
      case 'no-game-files':
        return 'Missing-shape checks are off because Sims Helper could not find your Sims 4 install folder.'
      case 'game-files-unreadable':
        return 'Missing-shape checks are off because the game install files could not all be read.'
      case 'too-many':
        return 'Missing-shape checks are off because your Mods folder has very large or extra files that were skipped.'
      case 'decoder-unsure':
        return 'Missing-shape checks were turned off for this scan so Sims Helper would not flag working custom content by mistake.'
      case 'library-unreadable':
        return 'Missing-shape checks are off for this scan.'
    }
  }
  switch (check.why) {
    case 'no-game-files':
      return 'The "Not used in your saved Library" filter is off because Sims Helper could not find your Sims 4 install folder.'
    case 'game-files-unreadable':
      return 'The "Not used in your saved Library" filter is off because the game install files could not all be read.'
    case 'library-unreadable':
      return 'The "Not used in your saved Library" filter is off because at least one saved Library item could not be read completely.'
    case 'too-many':
      return 'The "Not used in your saved Library" filter is off because your Library has more items than one scan can check at once.'
    case 'decoder-unsure':
      return 'The "Not used in your saved Library" filter is off for this scan.'
  }
}
