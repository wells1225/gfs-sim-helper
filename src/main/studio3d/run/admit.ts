// "May this exe start" (v0.6.0-3d-creator.md, section 2.5): Fable writes the verdict lines.
import type { AdmitDeps, AdmitRequest, AdmitVerdict } from './admit-types.ts'

export async function admitStart(_request: AdmitRequest, _deps: AdmitDeps): Promise<AdmitVerdict> {
  throw new Error('admitStart: not written yet')
}
