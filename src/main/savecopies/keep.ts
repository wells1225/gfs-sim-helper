import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { SaveCopy } from '../../shared/model.ts'

/** How many of the newest non-before-play copies are always kept. */
export const KEEP_NEWEST = 10
/** How many of the newest before-play copies are kept in their own bucket (never evicting regular copies). */
export const KEEP_BEFORE_PLAY = CORE_CAPS.keepBeforePlay
/** For each of this many newest game versions, the oldest checked copy is kept too: her saves from before an update. */
export const KEEP_VERSIONS = 3

/** Newest first: by date, then by id. */
export function newestFirst(a: SaveCopy, b: SaveCopy): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** Compares two game versions part by part as numbers ('1.12.0.0' is newer than '1.9.0.0'). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const pb = b.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * The ids of the copies to keep (briefs/pr-15.md, v0.9.0 §5.3.1):
 * - the newest 10 checked non-before-play copies (`by-hand`, `before-change`, `game-updated`),
 * - the newest `KEEP_BEFORE_PLAY` (5) checked `before-play` copies in their own bucket so they never push out regular copies,
 * - plus the oldest checked copy of each of the last 3 game versions across all copies.
 * Only checked copies count: a broken copy cannot be put back, and must never occupy a retention slot or push out a
 * usable checked copy. Every other copy may be removed.
 */
export function copiesToKeep(copies: readonly SaveCopy[]): Set<string> {
  const sorted = [...copies].sort(newestFirst)
  const checkedSorted = sorted.filter((copy) => copy.status === 'checked')
  const regular = checkedSorted.filter((copy) => copy.reason !== 'before-play')
  const beforePlay = checkedSorted.filter((copy) => copy.reason === 'before-play')
  const keep = new Set<string>([
    ...regular.slice(0, KEEP_NEWEST).map((copy) => copy.id),
    ...beforePlay.slice(0, KEEP_BEFORE_PLAY).map((copy) => copy.id)
  ])
  const versions = [...new Set(checkedSorted.flatMap((copy) => (copy.gameVersion === null ? [] : [copy.gameVersion])))]
    .sort((a, b) => compareVersions(b, a))
    .slice(0, KEEP_VERSIONS)
  for (const version of versions) {
    const oldest = checkedSorted.filter((copy) => copy.gameVersion === version).at(-1)
    if (oldest !== undefined) keep.add(oldest.id)
  }
  return keep
}
