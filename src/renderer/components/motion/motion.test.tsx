import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Studio3dPreviewMesh, Studio3dProject } from '../../../shared/model.ts'
import { About } from '../../About.tsx'
import { ApiProvider } from '../../api.tsx'
import { App } from '../../App.tsx'
import {
  initMotionPreference,
  REDUCE_MOTION_STORAGE_KEY,
  resetMotionPreferenceForTests,
  setUserReduceMotion
} from '../../lib/motion.ts'
import {
  claimFirstCreationCelebration,
  FAVORITE_CREATIONS_STORAGE_KEY,
  FIRST_CREATION_CELEBRATED_KEY,
  hasCelebratedFirstCreation,
  resetPreferencesForTests,
  toggleFavoriteCreation
} from '../../lib/preferences.ts'
import { EaErrorLookup } from '../../savesafety/index.tsx'
import { Creations } from '../../studio3d/creations/Creations.tsx'
import {
  clearSessionSourcePreviewsForTests,
  setSessionSourcePreview
} from '../../studio3d/creations/source-preview-store.ts'
import { Studio3dScreen } from '../../studio3d/Studio3dScreen.tsx'
import { fakeApi } from '../../testing/fake-api.ts'
import { CountPop, StatusText, SuccessCheck, TiltPreview } from './MotionPrimitives.tsx'

vi.mock('../../studio3d/picture/reencode.ts', () => ({
  LONGEST_SIDE: 1024,
  reencodeToPng: vi.fn(async (bytes: Uint8Array) => {
    if (bytes[0] === 0) throw new Error('not a picture')
    return {
      png: new Uint8Array([137, 80, 78, 71]),
      width: 4,
      height: 2,
      thumbnail: 'data:image/png;base64,iVBORw0KGgo='
    }
  })
}))

const viewerMounts = vi.fn()
const viewerDisposes = vi.fn()
vi.mock('../../studio3d/viewer/scene.ts', () => ({
  createPreviewScene: () => {
    viewerMounts()
    return {
      resetView: () => {},
      resize: () => {},
      dispose: () => viewerDisposes()
    }
  }
}))

function createMatchMediaMock(initialMatches: boolean) {
  let matches = initialMatches
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const mql = {
    get matches() {
      return matches
    },
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
    removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
    addListener: (cb: (event: MediaQueryListEvent) => void) => listeners.add(cb),
    removeListener: (cb: (event: MediaQueryListEvent) => void) => listeners.delete(cb),
    dispatchEvent: () => true
  } as unknown as MediaQueryList

  const spy = vi.spyOn(window, 'matchMedia').mockImplementation(() => mql)

  return {
    setMatches(next: boolean) {
      matches = next
      for (const cb of listeners) {
        cb({ matches: next, media: mql.media } as MediaQueryListEvent)
      }
    },
    restore() {
      spy.mockRestore()
    }
  }
}

function sampleProject(overrides: Partial<Studio3dProject> = {}): Studio3dProject {
  return {
    id: 's3-20261213-120000-vase1',
    createdAt: '2026-12-13T12:00:00.000Z',
    updatedAt: '2026-12-13T12:00:00.000Z',
    title: 'Blue Vase',
    mode: 'picture',
    archetype: 'rug',
    status: 'ready',
    swatchCount: 1,
    swatches: [{ index: 0, name: 'Original', colorHex: '#3355aa' }],
    triangles: 12,
    spentCents: 0,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    lastError: null,
    ...overrides
  } as Studio3dProject
}

const SAMPLE_MESH: Studio3dPreviewMesh = {
  projectId: 's3-20261213-120000-vase1',
  lod: 0,
  positions: new Float32Array(9),
  normals: new Float32Array(9),
  uvs: new Float32Array(6),
  indices: new Uint32Array([0, 1, 2]),
  texture: null,
  bounds: { min: [-1, 0, -1], max: [1, 1, 1] }
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  resetMotionPreferenceForTests()
  resetPreferencesForTests()
  clearSessionSourcePreviewsForTests()
  viewerMounts.mockClear()
  viewerDisposes.mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetMotionPreferenceForTests()
  resetPreferencesForTests()
  clearSessionSourcePreviewsForTests()
})

describe('Reduced motion preference and pre-paint attribute', () => {
  it('shows the complete success check immediately for both reduced-motion settings', () => {
    const { container } = render(<SuccessCheck />)
    expect(container.querySelector('svg.motion-success-check path.motion-success-mark')).toBeInTheDocument()

    const sheet = new CSSStyleSheet()
    sheet.replaceSync(readFileSync('src/renderer/styles.css', 'utf8'))
    const media = Array.from(sheet.cssRules).find(
      (rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText === '(prefers-reduced-motion: reduce)'
    )
    expect(media).toBeDefined()

    function checkRules(rules: CSSRuleList, prefix: string) {
      const matching = (selector: string) => Array.from(rules).filter(
        (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule &&
          rule.selectorText.split(',').some((part) => part.trim() === prefix + selector)
      )
      const hasRule = (selector: string, property: string, value: string) =>
        matching(selector).some(({ style }) =>
          style.getPropertyValue(property) === value && style.getPropertyPriority(property) === 'important'
        )
      expect(hasRule('*', 'animation-delay', '0s')).toBe(true)
      expect(hasRule('.motion-success-check', 'animation', 'none')).toBe(true)
      expect(hasRule('.motion-success-mark', 'animation', 'none')).toBe(true)
      expect(hasRule('.motion-success-mark', 'stroke-dashoffset', '0')).toBe(true)
      expect(hasRule('.motion-success-mark', 'opacity', '1')).toBe(true)
    }

    checkRules(media!.cssRules, '')
    checkRules(sheet.cssRules, "html[data-reduce-motion='true'] ")
  })

  it('applies data-reduce-motion="true" synchronously before paint from persisted flag or OS preference', () => {
    const mm = createMatchMediaMock(false)
    window.localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, '1')

    const snap = initMotionPreference()
    expect(snap.reduced).toBe(true)
    expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')

    resetMotionPreferenceForTests()
    window.localStorage.clear()
    mm.setMatches(true)
    const osSnap = initMotionPreference()
    expect(osSnap.reduced).toBe(true)
    expect(osSnap.osReduced).toBe(true)
    expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')
    mm.restore()
  })

  it('reacts to live OS prefers-reduced-motion changes and persists user toggle in About', async () => {
    const mm = createMatchMediaMock(false)
    const user = userEvent.setup()

    render(<About />)
    const toggle = screen.getByRole('switch', { name: 'Reduce animations' })
    expect(toggle).not.toBeChecked()
    expect(toggle).toBeEnabled()
    expect(document.documentElement.hasAttribute('data-reduce-motion')).toBe(false)

    await user.click(toggle)
    expect(toggle).toBeChecked()
    expect(window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY)).toBe('1')
    expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')

    await user.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY)).toBe('0')
    expect(document.documentElement.hasAttribute('data-reduce-motion')).toBe(false)

    // Live OS switch to reduce immediately sets html[data-reduce-motion="true"] and respects OS setting.
    act(() => {
      mm.setMatches(true)
    })
    expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')
    expect(toggle).toBeChecked()
    expect(toggle).toBeDisabled()

    act(() => {
      mm.setMatches(false)
    })
    expect(document.documentElement.hasAttribute('data-reduce-motion')).toBe(false)
    expect(toggle).not.toBeChecked()
    expect(toggle).toBeEnabled()
    mm.restore()
  })

  it('keeps reduced motion working in memory when localStorage throws', () => {
    const mm = createMatchMediaMock(false)
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    try {
      setUserReduceMotion(true)
      expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')

      // Subsequent OS events must not discard the in-memory user choice.
      act(() => {
        mm.setMatches(true)
        mm.setMatches(false)
      })
      expect(document.documentElement.getAttribute('data-reduce-motion')).toBe('true')
    } finally {
      setSpy.mockRestore()
      mm.restore()
    }
  })
})

describe('Favorite persistence, privacy, and blocked localStorage resilience', () => {
  it('persists only opaque favorite IDs across remounts and supports favorites filter and sort dropdown', async () => {
    const user = userEvent.setup()
    const a = sampleProject({ id: 's3-alpha-1', title: 'Cozy Chair', createdAt: '2026-12-13T10:00:00.000Z' })
    const b = sampleProject({ id: 's3-beta-2', title: 'Amber Lamp', createdAt: '2026-12-13T12:00:00.000Z' })

    const api = fakeApi({ 'studio3d:preview-mesh': SAMPLE_MESH })
    const { unmount } = render(
      <ApiProvider value={api}>
        <Creations projects={[b, a]} openId={null} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )

    const heartA = screen.getByRole('button', { name: 'Save Cozy Chair to favorites' })
    expect(heartA).toHaveAttribute('aria-pressed', 'false')
    await user.click(heartA)

    expect(screen.getByRole('button', { name: 'Remove Cozy Chair from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    // Privacy: localStorage holds ONLY opaque IDs, never titles or paths.
    const raw = window.localStorage.getItem(FAVORITE_CREATIONS_STORAGE_KEY)
    expect(raw).toBe(JSON.stringify(['s3-alpha-1']))
    expect(raw).not.toContain('Cozy Chair')

    // Filter with Favorites only checkbox.
    await user.click(screen.getByRole('checkbox', { name: /Favorites only/ }))
    expect(screen.getByText('Cozy Chair')).toBeInTheDocument()
    expect(screen.queryByText('Amber Lamp')).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: /Favorites only/ }))

    // Sort with animated dropdown menu.
    await user.click(screen.getByRole('button', { name: /Sort creations/ }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'Favorites first' }))
    const cards = screen.getAllByTestId(/^creation-card-/)
    expect(cards.map((el) => el.getAttribute('data-testid'))).toEqual([
      'creation-card-s3-alpha-1',
      'creation-card-s3-beta-2'
    ])

    // Unmount and remount to verify persistence.
    unmount()
    resetPreferencesForTests()
    render(
      <ApiProvider value={api}>
        <Creations projects={[b, a]} openId={null} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )
    expect(screen.getByRole('button', { name: 'Remove Cozy Chair from favorites' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('keeps favorites and once-only celebration working in memory without repeated reads when localStorage throws', async () => {
    const user = userEvent.setup()
    // Pre-populate one favorite before writes start failing.
    window.localStorage.setItem(FAVORITE_CREATIONS_STORAGE_KEY, JSON.stringify(['s3-old-fav']))

    const getSpy = vi.spyOn(window.localStorage, 'getItem')
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError: blocked storage')
    })

    try {
      const oldFav = sampleProject({ id: 's3-old-fav', title: 'Old Favorite' })
      const second = sampleProject({ id: 's3-second-2', title: 'New Vase' })
      const third = sampleProject({ id: 's3-third-3', title: 'Desk Plant' })

      render(
        <ApiProvider value={fakeApi({ 'studio3d:preview-mesh': null })}>
          <Creations projects={[oldFav, second, third]} openId={null} onOpen={() => {}} onChanged={() => {}} />
        </ApiProvider>
      )

      // Hydrates storage once even with multiple cards.
      const initialReads = getSpy.mock.calls.filter(([k]) => k === FAVORITE_CREATIONS_STORAGE_KEY).length
      expect(initialReads).toBe(1)
      expect(screen.getByRole('button', { name: 'Remove Old Favorite from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )

      // Toggling a new favorite while setItem throws must NOT lose old favorites or discard the new one.
      await user.click(screen.getByRole('button', { name: 'Save New Vase to favorites' }))
      expect(screen.getByRole('button', { name: 'Remove Old Favorite from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByRole('button', { name: 'Remove New Vase from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )

      // Toggling a third favorite preserves both earlier favorites too.
      await user.click(screen.getByRole('button', { name: 'Save Desk Plant to favorites' }))
      expect(screen.getByRole('button', { name: 'Remove Old Favorite from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByRole('button', { name: 'Remove New Vase from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByRole('button', { name: 'Remove Desk Plant from favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )

      // Still zero extra localStorage.getItem reads after initial hydration.
      expect(getSpy.mock.calls.filter(([k]) => k === FAVORITE_CREATIONS_STORAGE_KEY).length).toBe(1)
      expect(setSpy).toHaveBeenCalled()

      // Once-only celebration works in memory even when storage writes throw.
      expect(hasCelebratedFirstCreation()).toBe(false)
      expect(claimFirstCreationCelebration()).toBe(true)
      expect(hasCelebratedFirstCreation()).toBe(true)
      expect(claimFirstCreationCelebration()).toBe(false)

      // Also survives when getItem itself throws on initial hydration.
      resetPreferencesForTests()
      getSpy.mockImplementation(() => {
        throw new Error('SecurityError')
      })
      expect(toggleFavoriteCreation('s3-mem-only')).toBe(true)
      expect(claimFirstCreationCelebration()).toBe(true)
      expect(claimFirstCreationCelebration()).toBe(false)
    } finally {
      getSpy.mockRestore()
      setSpy.mockRestore()
    }
  })
})

describe('Before/after comparison and one-time first creation confetti', () => {
  it('shows before/after source vs 3D output without remounting Viewer, keeps source session-only, and handles restart gracefully', async () => {
    const user = userEvent.setup()
    const item = sampleProject({ id: 's3-compare-1', title: 'Floral Painting' })
    setSessionSourcePreview(item.id, {
      thumbnail: 'data:image/png;base64,iVBORw0KGgo=',
      kind: 'picture'
    })

    // Privacy: source thumbnail never enters localStorage or sessionStorage.
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)

    const api = fakeApi({ 'studio3d:preview-mesh': SAMPLE_MESH })
    const { unmount } = render(
      <ApiProvider value={api}>
        <Creations projects={[item]} openId={item.id} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )

    expect(await screen.findByTestId('studio3d-viewer')).toBeInTheDocument()
    const initialMounts = viewerMounts.mock.calls.length
    expect(initialMounts).toBeGreaterThanOrEqual(1)

    const compareBtn = screen.getByRole('button', { name: 'Before & after' })
    await user.click(compareBtn)

    const beforePanel = screen.getByTestId('creation-before-panel')
    expect(within(beforePanel).getByRole('img', { name: 'Original picture for Floral Painting' })).toHaveAttribute(
      'src',
      'data:image/png;base64,iVBORw0KGgo='
    )
    expect(screen.getByTestId('creation-after-label')).toHaveTextContent('After: 3D view')
    expect(screen.getByTestId('studio3d-viewer')).toBeInTheDocument()
    // Toggling comparison keeps the exact same Viewer scene mounted (no WebGL context reset).
    expect(viewerMounts.mock.calls.length).toBe(initialMounts)
    expect(viewerDisposes.mock.calls.length).toBe(0)

    // Simulate app restart: session-only thumbnails are gone, so Before & after hides gracefully.
    unmount()
    clearSessionSourcePreviewsForTests()

    render(
      <ApiProvider value={api}>
        <Creations projects={[item]} openId={item.id} onOpen={() => {}} onChanged={() => {}} />
      </ApiProvider>
    )
    expect(await screen.findByTestId('studio3d-viewer')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Before & after' })).toBeNull()
    expect(screen.queryByTestId('creation-before-panel')).toBeNull()
  })

  it('shows first-creation confetti strictly once across creations and suppresses it under reduced motion', async () => {
    const mm = createMatchMediaMock(false)
    const user = userEvent.setup()
    let count = 0
    const made: Studio3dProject[] = []
    const api = fakeApi({
      'studio3d:projects': () => [...made],
      'studio3d:pick-image': { status: 'picked', name: 'sunset', bytes: new Uint8Array([255, 216, 255]) },
      'studio3d:create-preview': {
        id: 's3p-1',
        projectId: '',
        text: 'Stays on this PC.',
        sendsToClaude: false,
        eligibility: { kind: 'ok' },
        estimatedMaxCents: 0
      },
      'studio3d:create': () => {
        count += 1
        const next = sampleProject({ id: `s3-first-${count}`, title: `Sunset ${count}` })
        made.unshift(next)
        return { status: 'ready', project: next }
      },
      'studio3d:preview-mesh': SAMPLE_MESH
    })

    render(
      <ApiProvider value={api}>
        <Studio3dScreen />
      </ApiProvider>
    )

    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    await user.click(screen.getByRole('button', { name: 'Make it' }))

    expect(await screen.findByTestId('first-creation-confetti')).toBeInTheDocument()
    expect(window.localStorage.getItem(FIRST_CREATION_CELEBRATED_KEY)).toBe('1')
    // Also auto-registered actual source preview for Before & after comparison.
    expect(await screen.findByRole('button', { name: 'Before & after' })).toBeInTheDocument()

    // Second creation must NOT trigger confetti again.
    await waitFor(() => expect(screen.queryByTestId('first-creation-confetti')).toBeNull(), { timeout: 2000 })
    await user.click(screen.getByRole('button', { name: /Choose a picture/ }))
    await user.click(screen.getByRole('button', { name: 'Make it' }))
    await screen.findByText('Sunset 2')
    expect(screen.queryByTestId('first-creation-confetti')).toBeNull()

    // Under reduced motion, even a fresh first creation skips animated confetti particles.
    cleanup()
    window.localStorage.clear()
    resetPreferencesForTests()
    setUserReduceMotion(true)
    render(
      <ApiProvider value={api}>
        <Studio3dScreen />
      </ApiProvider>
    )
    await user.click(await screen.findByRole('button', { name: /Choose a picture/ }))
    await user.click(screen.getByRole('button', { name: 'Make it' }))
    await screen.findByText('Sunset 3')
    expect(screen.queryByTestId('first-creation-confetti')).toBeNull()
    mm.restore()
  })
})

describe('Meaningful state transitions: page stage, tilt, status text, counts, and error shake', () => {
  it('transitions screens in App without remounting the stage wrapper on same-screen clicks', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      'settings:get': { welcome: 'seen', folderPath: null },
      'journal:recovery': { status: 'finished', touched: [] },
      'journal:list': [],
      'groups:disabled': [],
      'fifty:get': null
    })

    render(
      <ApiProvider value={api}>
        <App initialRoute={{ screen: 'about' }} />
      </ApiProvider>
    )

    const stage = await screen.findByTestId('screen-stage')
    const initialClass = stage.className

    // Clicking the active screen does NOT remount or re-trigger page enter animation.
    await user.click(screen.getByRole('button', { name: 'About' }))
    expect(screen.getByTestId('screen-stage')).toBe(stage)
    expect(stage.className).toBe(initialClass)

    // Navigating to another screen keeps the same stage DOM node and flips transition phase.
    await user.click(screen.getByRole('button', { name: 'History' }))
    expect(screen.getByTestId('screen-stage')).toBe(stage)
    expect(stage.className).not.toBe(initialClass)
  })

  it('bounds TiltPreview rotation to +/-5deg on mouse move and disables tilt under reduced motion', () => {
    const mm = createMatchMediaMock(false)
    render(
      <TiltPreview>
        <div style={{ width: 100, height: 100 }}>Preview</div>
      </TiltPreview>
    )
    const box = document.querySelector('[data-slot="tilt-preview"]') as HTMLElement
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })

    fireEvent.pointerMove(box, { pointerType: 'mouse', clientX: 100, clientY: 0 })
    expect(box.getAttribute('data-tilting')).toBe('true')
    expect(box.style.transform).toContain('rotateX(5deg)')
    expect(box.style.transform).toContain('rotateY(5deg)')

    fireEvent.pointerLeave(box)
    expect(box.hasAttribute('data-tilting')).toBe(false)

    // Under reduced motion, mouse movement applies no tilt transform.
    act(() => {
      setUserReduceMotion(true)
    })
    fireEvent.pointerMove(box, { pointerType: 'mouse', clientX: 100, clientY: 0 })
    expect(box.hasAttribute('data-tilting')).toBe(false)
    expect(box.style.transform).toBe('')
    mm.restore()
  })

  it('updates StatusText and CountPop classes without remounting and shakes invalid form submission', () => {
    const mm = createMatchMediaMock(false)
    const { rerender } = render(
      <div>
        <StatusText text="Checking…" />
        <CountPop value={1}>
          <span>1 mod</span>
        </CountPop>
      </div>
    )

    const statusNode = screen.getByText('Checking…')
    expect(statusNode.className).toContain('motion-status-a')

    rerender(
      <div>
        <StatusText text="Installing…" />
        <CountPop value={2}>
          <span>2 mods</span>
        </CountPop>
      </div>
    )
    expect(screen.getByText('Installing…')).toBe(statusNode)
    expect(statusNode.className).toContain('motion-status-b')
    expect(screen.getByText('2 mods').parentElement?.className).toContain('motion-count-pop-b')

    // Invalid empty submit triggers error shake class on form.
    cleanup()
    const { container } = render(<EaErrorLookup scan={{} as never} enabled />)
    const form = container.querySelector('form')!
    fireEvent.submit(form)
    expect(form.className).toContain('motion-error-shake-a')
    mm.restore()
  })
})
