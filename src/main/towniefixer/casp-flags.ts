// v0.10.0 townie fixer: the shipped CAS part flag table (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §1.2 item 9,
// §2.3 d, §5.2.2). It ships EMPTY: an empty table patches nothing, and the guard answers not-ready. Only the Live
// checks PR fills it, and only from the L-T2 evidence on Tylers_PC (Fable writes the literal). No feature PR edits
// this file: the engine takes the table as a parameter, and its tests use a test table.
import type { TownieFlagTable } from './engine-api.ts'

export const SHIPPED_TOWNIE_FLAGS: TownieFlagTable = []
