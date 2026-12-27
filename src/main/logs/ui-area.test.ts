// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LogFrame } from '../../shared/model.ts'
import {
  MAX_UI_AREA_RULES,
  normalizeActionScriptTarget,
  UI_AREA_PREFIX_TABLE,
  uiAreaOf,
  type UiAreaPrefixRule
} from './ui-area.ts'

describe('uiAreaOf and UI_AREA_PREFIX_TABLE (H1 seam)', () => {
  const sampleFrames: LogFrame[] = [
    { path: 'olympus.controls::GUIComponent/validateNow', line: null, origin: 'game' },
    { path: 'widgets.Example::ExampleWidget/onUpdate', line: null, origin: 'game' }
  ]

  it('ships with an empty verified table and returns unknown conservatively until PR-D0', () => {
    expect(UI_AREA_PREFIX_TABLE).toEqual([])
    expect(uiAreaOf('(AS)widgets.Example::ExampleWidget/onUpdate', sampleFrames)).toBe('unknown')
    expect(uiAreaOf(null, [])).toBe('unknown')
    expect(uiAreaOf(undefined, undefined)).toBe('unknown')
  })

  it('normalizes ActionScript targets cleanly and strips method names and debug paths', () => {
    expect(normalizeActionScriptTarget('(AS)widgets.CAS.Panel::CasPanel/onUpdate')).toBe(
      'widgets.cas.panel::caspanel'
    )
    expect(
      normalizeActionScriptTarget('widgets.Example::MenuPanel/refresh()[C:\\Users\\Lila\\src\\Menu.as:42]')
    ).toBe('widgets.example::menupanel')
    expect(normalizeActionScriptTarget('C:\\Users\\Lila\\Menu.as')).toBeNull()
    expect(normalizeActionScriptTarget('   ')).toBeNull()
    expect(normalizeActionScriptTarget(null)).toBeNull()
  })

  it('matches against a supplied prefix table using categoryId first, then innermost frame, preferring longest prefix', () => {
    const table: UiAreaPrefixRule[] = [
      { prefix: 'widgets.', area: 'menu' },
      { prefix: 'widgets.cas.', area: 'cas' },
      { prefix: 'widgets.buildbuy.', area: 'build-buy' },
      { prefix: 'widgets.live.', area: 'live' },
      { prefix: 'widgets.gallery.', area: 'gallery' }
    ]

    // Longest prefix wins over generic 'widgets.'
    expect(uiAreaOf('(AS)widgets.CAS.Traits::TraitPicker/init', sampleFrames, table)).toBe('cas')
    expect(uiAreaOf('(AS)widgets.BuildBuy.Catalog::CatalogGrid/draw', [], table)).toBe('build-buy')
    expect(uiAreaOf('(AS)widgets.Live.HUD::NeedsPanel/refresh', [], table)).toBe('live')
    expect(uiAreaOf('(AS)widgets.Gallery.Feed::GalleryCard/open', [], table)).toBe('gallery')
    expect(uiAreaOf('(AS)widgets.Other::MainMenu/show', [], table)).toBe('menu')

    // Falls back to innermost (last) frame when categoryId is null or unmatched
    const framesWithCasInnermost: LogFrame[] = [
      { path: 'widgets.Live.HUD::Outer/call', line: null, origin: 'game' },
      { path: 'widgets.CAS.Sliders::ColorSlider/apply', line: null, origin: 'game' }
    ]
    expect(uiAreaOf(null, framesWithCasInnermost, table)).toBe('cas')
    expect(uiAreaOf('(AS)unknown.Root::Foo/bar', framesWithCasInnermost, table)).toBe('cas')

    // Unmatched everywhere -> unknown
    expect(uiAreaOf('(AS)other.Root::Foo/bar', [{ path: 'olympus.core::Base/run', line: null, origin: 'game' }], table)).toBe(
      'unknown'
    )
  })

  it('stays bounded on oversized rule tables and 8 MB adversarial inputs', () => {
    const hugeTable: UiAreaPrefixRule[] = Array.from({ length: MAX_UI_AREA_RULES + 100 }, (_, idx) => ({
      prefix: `widgets.area${idx}.`,
      area: 'menu'
    }))
    // Entries past MAX_UI_AREA_RULES are not scanned.
    expect(uiAreaOf(`(AS)widgets.area${MAX_UI_AREA_RULES + 10}.Panel::X/y`, [], hugeTable)).toBe('unknown')
    expect(uiAreaOf('(AS)widgets.area0.Panel::X/y', [], hugeTable)).toBe('menu')

    const eightMb = `(AS)${'a'.repeat(8 * 1024 * 1024)}`
    const start = performance.now()
    expect(uiAreaOf(eightMb, [{ path: eightMb, line: null, origin: 'game' }], hugeTable)).toBe('unknown')
    expect(performance.now() - start).toBeLessThan(500)
  })
})
