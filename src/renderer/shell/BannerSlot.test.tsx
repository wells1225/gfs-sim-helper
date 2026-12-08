import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BANNER_IDS, type BannerId } from '../../shared/patchday.ts'
import { BANNER_TIERS, BannerSlot, pickShown, type BannerStatus } from './BannerSlot.tsx'
import { emptyBanners } from './test-utils.tsx'

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

function makeStatuses(
  activeIds: readonly BannerId[],
  replyIds: readonly BannerId[] = []
): BannerStatus[] {
  const activeSet = new Set(activeIds)
  const replySet = new Set(replyIds)
  return BANNER_IDS.map((id) => ({
    id,
    tier: BANNER_TIERS[id],
    active: activeSet.has(id),
    reply: replySet.has(id)
  }))
}

describe('pickShown (pure banner arbitration)', () => {
  it('marks all banners idle when none are active', () => {
    const out = pickShown(makeStatuses([]), false)
    for (const id of BANNER_IDS) {
      expect(out[id]).toBe('idle')
    }
  })

  it('never folds recovery even when cap is 0 or all other banners are active', () => {
    const out = pickShown(makeStatuses([...BANNER_IDS]), false, 0)
    expect(out.recovery).toBe('shown')
    expect(out['playsets-interrupted']).toBe('shown')
    expect(out['playsets-mods-off']).toBe('shown')
    expect(out.fifty).toBe('shown')
    expect(out['play-notice']).toBe('folded')
    expect(out['game-update']).toBe('folded')
    expect(out['app-update']).toBe('folded')
    expect(out.share).toBe('folded')
  })

  it('fills budget in BANNER_IDS order: recovery + game-update shown, app-update folded', () => {
    const out = pickShown(makeStatuses(['recovery', 'game-update', 'app-update']), false)
    expect(out.recovery).toBe('shown')
    expect(out['game-update']).toBe('shown')
    expect(out['app-update']).toBe('folded')
  })

  it('shows play-notice reply without spending the budget', () => {
    const out = pickShown(
      makeStatuses(['play-notice', 'game-update', 'app-update', 'share'], ['play-notice']),
      false
    )
    expect(out['play-notice']).toBe('shown')
    expect(out['game-update']).toBe('shown')
    expect(out['app-update']).toBe('shown')
    expect(out.share).toBe('folded')
  })

  it('shows all active fold banners when expanded is true', () => {
    const out = pickShown(makeStatuses(['recovery', 'fifty', 'game-update', 'app-update']), true)
    expect(out.recovery).toBe('shown')
    expect(out.fifty).toBe('shown')
    expect(out['game-update']).toBe('shown')
    expect(out['app-update']).toBe('shown')
  })
})

describe('BannerSlot component', () => {
  it('renders frames in exact BANNER_IDS order, folds extras behind "Show N more", expands, and resets on route change', async () => {
    const user = userEvent.setup()
    const banners = emptyBanners({
      recovery: <div role="alert">Recovery alert</div>,
      'playsets-interrupted': <div role="status">Play set interrupted</div>,
      'playsets-mods-off': <div role="status">Mods switched off</div>,
      fifty: <div role="status">50/50 running</div>,
      'play-notice': <div role="status" aria-label="Game update">Game updated</div>,
      'game-update': <div role="status">Game update split</div>,
      'app-update': <div role="status">App update ready</div>,
      share: <div role="status">Share ready</div>
    })

    const route1 = { screen: 'what-happened' }
    const { container, rerender } = render(<BannerSlot banners={banners} routeKey={route1} />)

    const frames = Array.from(container.querySelectorAll<HTMLElement>('[data-banner]'))
    expect(frames.map((el) => el.dataset.banner)).toEqual([...BANNER_IDS])

    // Always-tier frames are visible; fold-tier frames are hidden.
    for (const id of ['recovery', 'playsets-interrupted', 'playsets-mods-off', 'fifty'] as const) {
      expect(container.querySelector(`[data-banner="${id}"]`)).not.toHaveAttribute('hidden')
    }
    for (const id of ['play-notice', 'game-update', 'app-update', 'share'] as const) {
      expect(container.querySelector(`[data-banner="${id}"]`)).toHaveAttribute('hidden')
    }

    const showMore = screen.getByRole('button', { name: 'Show 4 more notices' })
    expect(showMore).toHaveAttribute('aria-expanded', 'false')

    await user.click(showMore)
    expect(screen.getByRole('button', { name: 'Hide extra notices' })).toHaveAttribute('aria-expanded', 'true')
    for (const id of BANNER_IDS) {
      expect(container.querySelector(`[data-banner="${id}"]`)).not.toHaveAttribute('hidden')
    }

    // Route change resets expanded back to collapsed.
    const route2 = { screen: 'mods' }
    rerender(<BannerSlot banners={banners} routeKey={route2} />)
    expect(screen.getByRole('button', { name: 'Show 4 more notices' })).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('[data-banner="app-update"]')).toHaveAttribute('hidden')
  })

  it('keeps a folded banner mounted so its effects and timers continue ticking', () => {
    vi.useFakeTimers()
    const ticks: number[] = []

    function TickingBanner() {
      const [count, setCount] = useState(0)
      useEffect(() => {
        const id = setInterval(() => {
          setCount((n) => {
            ticks.push(n + 1)
            return n + 1
          })
        }, 1000)
        return () => clearInterval(id)
      }, [])
      return <div role="status">Update tick {count}</div>
    }

    const banners = emptyBanners({
      recovery: <div role="alert">Recovery</div>,
      fifty: <div role="status">50/50</div>,
      'app-update': <TickingBanner />
    })

    const { container } = render(<BannerSlot banners={banners} routeKey="r1" />)
    expect(container.querySelector('[data-banner="app-update"]')).toHaveAttribute('hidden')
    expect(screen.getByRole('button', { name: 'Show 1 more notice' })).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(ticks).toEqual([1, 2, 3])
  })

  it('recognizes a Play status reply inside play-notice and shows it without spending budget', () => {
    const banners = emptyBanners({
      recovery: <div role="alert">Recovery</div>,
      fifty: <div role="status">50/50</div>,
      'play-notice': (
        <div role="status" aria-label="Play status">
          Starting The Sims 4...
        </div>
      ),
      'app-update': <div role="status">App update ready</div>
    })

    const { container } = render(<BannerSlot banners={banners} routeKey="r1" />)
    expect(container.querySelector('[data-banner="recovery"]')).not.toHaveAttribute('hidden')
    expect(container.querySelector('[data-banner="fifty"]')).not.toHaveAttribute('hidden')
    expect(container.querySelector('[data-banner="play-notice"]')).not.toHaveAttribute('hidden')
    expect(container.querySelector('[data-banner="app-update"]')).toHaveAttribute('hidden')
    expect(screen.getByRole('button', { name: 'Show 1 more notice' })).toBeInTheDocument()
  })

  it('leaves idle banner frames empty with empty:hidden and shows no toggle button', () => {
    function IdleBanner() {
      return null
    }
    const banners = emptyBanners({
      recovery: <IdleBanner />,
      'app-update': <IdleBanner />
    })

    const { container } = render(<BannerSlot banners={banners} routeKey="r1" />)
    const recoveryFrame = container.querySelector<HTMLElement>('[data-banner="recovery"]')!
    expect(recoveryFrame.firstElementChild).toBeNull()
    expect(recoveryFrame.childNodes.length).toBe(0)
    expect(recoveryFrame.className).toContain('empty:hidden')
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull()
  })
})
