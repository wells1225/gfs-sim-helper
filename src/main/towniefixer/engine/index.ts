// v0.10.0 townie fixer engine (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.1 to §5.2.4): the raw reader and
// flag walk (raw.ts), the splice writer (patch.ts) and the independent check (verify.ts, which never loads patch.ts).
// Pure functions over bytes: no file, no gate, never throw. The verdicts over what they answer are the guard's
// mayPatch and acceptStaged.
import type { TownieEngine } from '../engine-api.ts'
import { patchPackage } from './patch.ts'
import { fileFacts } from './raw.ts'
import { verifyStaged } from './verify.ts'

export const townieEngine: TownieEngine = {
  facts: (file, ea, table) => fileFacts(file, ea, table),
  patch: (file, table) => patchPackage(file, table),
  verify: (original, staged, table) => verifyStaged(original, staged, table)
}
