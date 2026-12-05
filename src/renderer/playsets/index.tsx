import { PLAY_SETS_READY } from '../../shared/corebundle.ts'

/** Pillar 4 route screen stub (PR-4 replaces this). Renders nothing while PLAY_SETS_READY is false. */
export function PlaySetsScreen(): null {
  if (!PLAY_SETS_READY) return null
  return null
}

/** Pillar 4 shell banner stub (e.g. mods-off notice; PR-4 replaces this). */
export function PlaySetsBanner(): null {
  if (!PLAY_SETS_READY) return null
  return null
}

/** Pillar 4 Home card stub (PR-4 replaces this). Renders nothing while PLAY_SETS_READY is false. */
export function PlaySetsHomeCard(): null {
  if (!PLAY_SETS_READY) return null
  return null
}
