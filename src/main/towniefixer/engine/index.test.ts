import { describe, expect, it } from 'vitest'
import { SHIPPED_TOWNIE_FLAGS } from '../casp-flags.ts'
import type { EaCheck } from '../engine-api.ts'
import { acceptStaged, mayPatch } from '../guard.ts'
import { townieEngine } from './index.ts'
import { INDEX_FIRST, SEVERAL, TEST_TABLE, UNCOMPRESSED, buildScenario } from './test-scenarios.ts'

const NOT_EA: EaCheck = { state: 'complete', has: () => false }

describe('townieEngine with the guard', () => {
  it.each([SEVERAL, INDEX_FIRST, UNCOMPRESSED].map((s) => [s.name, s] as const))('%s: facts, mayPatch, patch, verify, acceptStaged', (_, scenario) => {
    const file = buildScenario(scenario, false).bytes
    const facts = townieEngine.facts(file, NOT_EA, TEST_TABLE)
    expect(mayPatch({ relPath: 'CC/top.package', link: false, bytes: file.byteLength, file: facts, table: TEST_TABLE })).toBeNull()
    const patched = townieEngine.patch(file, TEST_TABLE)
    expect(patched.ok).toBe(true)
    if (!patched.ok) return
    expect(acceptStaged(townieEngine.verify(file, patched.data, TEST_TABLE))).toBe(true)
    // Patched once, the file is already off.
    const again = townieEngine.facts(patched.data, NOT_EA, TEST_TABLE)
    expect(mayPatch({ relPath: 'CC/top.package', link: false, bytes: patched.data.byteLength, file: again, table: TEST_TABLE })).toBe('already-off')
    expect(townieEngine.patch(patched.data, TEST_TABLE)).toEqual({ ok: false })
  })

  it('with the shipped (empty) table nothing is patched and nothing passes', () => {
    const file = buildScenario(SEVERAL, false).bytes
    const facts = townieEngine.facts(file, NOT_EA, SHIPPED_TOWNIE_FLAGS)
    expect(facts.casp.every((part) => part.flagByte === null)).toBe(true)
    expect(townieEngine.patch(file, SHIPPED_TOWNIE_FLAGS)).toEqual({ ok: false })
    const staged = buildScenario(SEVERAL, true).bytes
    expect(acceptStaged(townieEngine.verify(file, staged, SHIPPED_TOWNIE_FLAGS))).toBe(false)
  })

  it('a part the EA index holds is left alone as a replacement', () => {
    const file = buildScenario(SEVERAL, false).bytes
    const facts = townieEngine.facts(file, { state: 'complete', has: (_, instance) => instance === 0x13n }, TEST_TABLE)
    expect(mayPatch({ relPath: 'CC/top.package', link: false, bytes: file.byteLength, file: facts, table: TEST_TABLE })).toBe('replaces-game-item')
  })
})
