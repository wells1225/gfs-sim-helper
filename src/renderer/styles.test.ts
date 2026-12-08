// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

/** Extract a top-level balanced `{ ... }` block following a selector/at-rule header regex. */
function extractBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css)
  if (!match) {
    throw new Error(`Could not find block matching ${headerPattern}`)
  }
  const openBrace = css.indexOf('{', match.index + match[0].length - 1)
  if (openBrace === -1) {
    throw new Error(`Missing opening brace for ${headerPattern}`)
  }
  let depth = 0
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(openBrace + 1, i)
    }
  }
  throw new Error(`Unclosed block for ${headerPattern}`)
}

/** Parse `--token: value;` declarations inside a CSS block. */
function parseTokens(block: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  const cleaned = block.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const match of cleaned.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const name = match[1]!.trim()
    const value = match[2]!.trim().replace(/\s+/g, ' ')
    tokens[name] = value
  }
  return tokens
}

function parseOklch(value: string): [number, number, number] {
  const match = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/)
  if (!match) throw new Error(`Not a plain oklch() token: ${value}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function oklchToLinearRgb([L, C, h]: [number, number, number]): [number, number, number] {
  const a = C * Math.cos((h * Math.PI) / 180)
  const b = C * Math.sin((h * Math.PI) / 180)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, B))]
}

function relativeLuminance(oklchValue: string): number {
  const [r, g, b] = oklchToLinearRgb(parseOklch(oklchValue))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const y1 = relativeLuminance(a)
  const y2 = relativeLuminance(b)
  return (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05)
}

describe('styles.css tokens and accessibility rules', () => {
  const rootTokens = parseTokens(extractBlock(stylesCss, /(?:^|\n):root\s*\{/))
  const mediaDarkOuter = extractBlock(stylesCss, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{/)
  const mediaDarkTokens = parseTokens(extractBlock(mediaDarkOuter, /:root:not\(\.light\)\s*\{/))
  const classDarkTokens = parseTokens(extractBlock(stylesCss, /(?:^|\n)\.dark\s*\{/))
  const themeTokens = parseTokens(extractBlock(stylesCss, /@theme\s+inline\s*\{/))

  it('defines identical token names and values in .dark and @media (prefers-color-scheme: dark)', () => {
    expect(Object.keys(classDarkTokens).length).toBeGreaterThanOrEqual(20)
    expect(Object.keys(mediaDarkTokens).sort()).toEqual(Object.keys(classDarkTokens).sort())
    expect(mediaDarkTokens).toEqual(classDarkTokens)
  })

  it('defines every light color token in dark mode as well', () => {
    const lightColorTokenNames = Object.keys(rootTokens)
      .filter((name) => name !== '--radius')
      .sort()
    expect(Object.keys(classDarkTokens).sort()).toEqual(lightColorTokenNames)
  })

  it('wires --control-border into @theme inline and satisfies WCAG 1.4.11 (>= 3:1) in light and dark modes', () => {
    expect(themeTokens['--color-control-border']).toBe('var(--control-border)')

    expect(contrastRatio(rootTokens['--control-border']!, rootTokens['--card']!)).toBeGreaterThanOrEqual(3.0)
    expect(contrastRatio(rootTokens['--control-border']!, rootTokens['--background']!)).toBeGreaterThanOrEqual(3.0)

    expect(contrastRatio(classDarkTokens['--control-border']!, classDarkTokens['--card']!)).toBeGreaterThanOrEqual(3.0)
    expect(
      contrastRatio(classDarkTokens['--control-border']!, classDarkTokens['--background']!)
    ).toBeGreaterThanOrEqual(3.0)
  })

  it('gives --severity-ok comfortable AA contrast (>= 4.5:1) without altering --primary button contrast', () => {
    expect(contrastRatio(rootTokens['--severity-ok']!, rootTokens['--severity-ok-bg']!)).toBeGreaterThanOrEqual(4.9)
    expect(contrastRatio(classDarkTokens['--severity-ok']!, classDarkTokens['--severity-ok-bg']!)).toBeGreaterThanOrEqual(
      4.5
    )

    expect(contrastRatio(rootTokens['--primary-foreground']!, rootTokens['--primary']!)).toBeGreaterThanOrEqual(4.5)
    expect(
      contrastRatio(classDarkTokens['--primary-foreground']!, classDarkTokens['--primary']!)
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('includes @media (forced-colors: active) fallbacks for switches, progress bars, badges, and current nav', () => {
    const forcedColorsBlock = extractBlock(stylesCss, /@media\s*\(\s*forced-colors:\s*active\s*\)\s*\{/)
    expect(forcedColorsBlock).toContain("[data-slot='switch']")
    expect(forcedColorsBlock).toContain("[data-slot='progress']")
    expect(forcedColorsBlock).toContain("[data-slot='badge']")
    expect(forcedColorsBlock).toContain('1px solid CanvasText')
    expect(forcedColorsBlock).toContain('[aria-current]')
    expect(forcedColorsBlock).toContain('underline')
  })
})
