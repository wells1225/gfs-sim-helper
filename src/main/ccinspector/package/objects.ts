// Fail-soft COBJ + OBJD metadata decoder wrapping studio3d/package/decode.ts (docs/plan/v0.8.0-cc-inspector.md §4.3).
import { CC_TYPES } from '../../../shared/ccinspector.ts'
import { decodeCobj, decodeObjd } from '../../studio3d/package/decode.ts'
import type { CcResourceRef } from './casp.ts'
import { formatInstanceHex } from './reader.ts'
import { sanitizeCcName } from './stbl.ts'

export interface DecodedCobjMeta {
  nameHash: number
  thumbnailHash: bigint
}

export interface DecodedObjdMeta {
  fullDecode: true
  fallbackName: string | null
  meshRefs: CcResourceRef[]
}

export function decodeCobjMeta(bytes: Uint8Array): { ok: true; value: DecodedCobjMeta } | { ok: false; why: string } {
  try {
    const decoded = decodeCobj(bytes)
    return {
      ok: true,
      value: {
        nameHash: decoded.common.nameHash >>> 0,
        thumbnailHash: decoded.common.thumbnailHash
      }
    }
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : 'cobj-decode-failed' }
  }
}

export function decodeObjdMeta(bytes: Uint8Array): { ok: true; value: DecodedObjdMeta } | { ok: false; why: string } {
  try {
    const decoded = decodeObjd(bytes)
    const nameProp = decoded.byName.Name
    const fallbackName = nameProp && nameProp.kind === 'string' ? sanitizeCcName(nameProp.text) : null
    const modelProp = decoded.byName.Model
    const meshRefs: CcResourceRef[] = []
    if (modelProp && modelProp.kind === 'keys') {
      for (const k of modelProp.keys) {
        if ((k.type === CC_TYPES.MODL || k.type === CC_TYPES.MLOD) && k.instance !== 0n) {
          meshRefs.push({
            type: k.type >>> 0,
            group: k.group >>> 0,
            instance: k.instance,
            instanceHex: formatInstanceHex(k.instance)
          })
        }
      }
    }
    return {
      ok: true,
      value: {
        fullDecode: true,
        fallbackName,
        meshRefs
      }
    }
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : 'objd-decode-failed' }
  }
}
