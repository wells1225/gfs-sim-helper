import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ALWAYS_SHOWN_BANNERS, BANNER_IDS, type BannerId } from '../../shared/patchday.ts'
import { Button } from '../components/ui/button.tsx'

export const BANNERS_SHOWN_CAP = 2

export type BannerTier = 'always' | 'fold'
export type BannerVisibility = 'shown' | 'folded' | 'idle'

export interface BannerStatus {
  id: BannerId
  tier: BannerTier
  active: boolean
  reply: boolean
}

/**
 * Tier per BannerId:
 * - 'always': unfinished safety/mod states that are never folded away (recovery is additionally pinned by
 *   ALWAYS_SHOWN_BANNERS).
 * - 'fold': standing notices that share the cap (play-notice with an active Play status reply bypasses the cap).
 */
export const BANNER_TIERS: Readonly<Record<BannerId, BannerTier>> = {
  recovery: 'always',
  'playsets-interrupted': 'always',
  'playsets-mods-off': 'always',
  fifty: 'always',
  'play-notice': 'fold',
  'game-update': 'fold',
  'app-update': 'fold',
  share: 'fold'
}

function isAlwaysShown(id: BannerId, tier: BannerTier): boolean {
  return tier === 'always' || ALWAYS_SHOWN_BANNERS.includes(id)
}

/**
 * Pure priority arbitration over BANNER_IDS order:
 * 1. Inactive banners are 'idle'.
 * 2. 'always' banners (including 'recovery') are always 'shown' and count toward the budget.
 * 3. Active 'reply' banners (Play status reply) are always 'shown' and do NOT consume budget.
 * 4. Active 'fold' banners fill the remaining budget up to `cap`; extras are 'folded' unless `expanded` is true.
 */
export function pickShown(
  items: readonly BannerStatus[],
  expanded: boolean,
  cap: number = BANNERS_SHOWN_CAP
): Record<BannerId, BannerVisibility> {
  const result = {} as Record<BannerId, BannerVisibility>
  let shownNonReply = 0

  for (const item of items) {
    if (!item.active) {
      result[item.id] = 'idle'
    } else if (isAlwaysShown(item.id, item.tier)) {
      result[item.id] = 'shown'
      shownNonReply += 1
    }
  }

  for (const item of items) {
    if (!item.active || isAlwaysShown(item.id, item.tier)) continue
    if (item.reply) {
      result[item.id] = 'shown'
      continue
    }
    if (shownNonReply < cap) {
      result[item.id] = 'shown'
      shownNonReply += 1
    } else {
      result[item.id] = expanded ? 'shown' : 'folded'
    }
  }

  return result
}

type MeasuredMap = Record<BannerId, { active: boolean; reply: boolean }>

function emptyMeasured(): MeasuredMap {
  const map = {} as MeasuredMap
  for (const id of BANNER_IDS) {
    map[id] = { active: false, reply: false }
  }
  return map
}

function isPresentNode(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false
}

export interface BannerSlotProps {
  banners: Record<BannerId, ReactNode>
  /** Changing this key (e.g. the current Route object) collapses any expanded extra notices. */
  routeKey: unknown
  cap?: number
}

/**
 * Prioritized banner slot in BANNER_IDS order.
 * Every mounted banner stays mounted across route changes (folded banners use `hidden`, never unmounting, so timers
 * and watchers keep running). Empty frames collapse via `empty:hidden` without adding layout gaps.
 */
export function BannerSlot({ banners, routeKey, cap = BANNERS_SHOWN_CAP }: BannerSlotProps) {
  const [measured, setMeasured] = useState<MeasuredMap>(emptyMeasured)
  const [expanded, setExpanded] = useState(false)
  const framesRef = useRef<Partial<Record<BannerId, HTMLDivElement | null>>>({})
  const prevRouteKeyRef = useRef(routeKey)

  useEffect(() => {
    if (prevRouteKeyRef.current !== routeKey) {
      prevRouteKeyRef.current = routeKey
      setExpanded(false)
    }
  }, [routeKey])

  const measure = useCallback(() => {
    setMeasured((prev) => {
      let changed = false
      const next = { ...prev }
      for (const id of BANNER_IDS) {
        const el = framesRef.current[id] ?? null
        const active = el !== null && el.firstElementChild !== null
        const reply = id === 'play-notice' && el !== null && el.querySelector('[aria-label="Play status"]') !== null
        if (prev[id].active !== active || prev[id].reply !== reply) {
          next[id] = { active, reply }
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  const presentIds = BANNER_IDS.filter((id) => isPresentNode(banners[id]))
  const presentKey = presentIds.join(',')

  useLayoutEffect(() => {
    measure()
    if (typeof MutationObserver === 'undefined') return
    const observers: MutationObserver[] = []
    for (const id of BANNER_IDS) {
      const el = framesRef.current[id]
      if (!el) continue
      const observer = new MutationObserver(() => {
        measure()
      })
      observer.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label']
      })
      observers.push(observer)
    }
    return () => {
      for (const observer of observers) observer.disconnect()
    }
  }, [presentKey, measure])

  // Re-measure synchronously if a prop-driven child update happened inside an already-mounted slot.
  useLayoutEffect(() => {
    measure()
  })

  const statuses: BannerStatus[] = BANNER_IDS.map((id) => ({
    id,
    tier: BANNER_TIERS[id],
    active: measured[id].active,
    reply: measured[id].reply
  }))

  const collapsedMap = pickShown(statuses, false, cap)
  const effectiveMap = expanded ? pickShown(statuses, true, cap) : collapsedMap

  let foldedCount = 0
  for (const id of BANNER_IDS) {
    if (collapsedMap[id] === 'folded') foldedCount += 1
  }

  return (
    <>
      {presentIds.map((id) => {
        const tier = BANNER_TIERS[id]
        const always = isAlwaysShown(id, tier)
        // Always frames are never hidden by arbitration; fold frames stay hidden until marked shown.
        const hidden = always ? false : effectiveMap[id] !== 'shown'
        return (
          <div
            key={id}
            ref={(el) => {
              framesRef.current[id] = el
            }}
            data-banner={id}
            className="empty:hidden"
            hidden={hidden}
          >{banners[id]}</div>
        )
      })}
      {foldedCount > 0 && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? 'Hide extra notices'
              : `Show ${foldedCount} more ${foldedCount === 1 ? 'notice' : 'notices'}`}
          </Button>
        </div>
      )}
    </>
  )
}
