import { SAVE_SAFETY_READY, type BeforePlayCopy } from '../../shared/corebundle.ts'
import type { AppContext } from '../ports.ts'

/** Pillar 3 before-play save copy stub (PR-3 replaces this). Never refuses Play. */
export async function beforePlayCopy(_ctx: AppContext): Promise<BeforePlayCopy> {
  if (!SAVE_SAFETY_READY) return { kind: 'not-needed', why: 'not-ready' }
  return { kind: 'not-needed', why: 'not-ready' }
}
