import { askMuse, type MuseTransport } from './muse.ts'
import type { Handlers } from '../../shared/ipc.ts'
import type { AssistPreview, KeyStatus } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { ask, assistOffer, buildPreview } from './index.ts'

export type AssistChannel =
  | 'assist:status'
  | 'assist:preview'
  | 'assist:send'
  | 'assist:set-key'
  | 'assist:clear-key'

// No handler here logs a request or passes on an error: `assist:set-key` carries the key.
export function assistHandlers(ctx: AppContext, muse?: MuseTransport): Handlers<AssistChannel> {
  // The newest preview she was shown. `assist:send` sends only this text, so the renderer cannot change it.
  let kept: AssistPreview | null = null

  async function keyStatus(): Promise<KeyStatus> {
    try {
      return await ctx.keyStore.status()
    } catch {
      return 'not-set'
    }
  }

  return {
    async 'assist:status'() {
      const key = await keyStatus()
      return { key, offer: assistOffer(ctx.session.scan, muse ? 'set' : key) }
    },

    async 'assist:preview'(req) {
      kept = null
      const scan = ctx.session.scan
      if (scan === null) return null
      if (req !== undefined && (!req || (req.provider !== 'claude' && req.provider !== 'muse') ||
          typeof req.question !== 'string' || req.question.length > 500)) return null
      const provider = req?.provider ?? 'claude'
      kept = { ...buildPreview(scan, ctx.redact, ctx.newId(), req?.question), provider, museAvailable: !!muse }
      return { ...kept }
    },

    async 'assist:send'(req) {
      const previewId: unknown = req?.previewId
      const preview = kept
      if (preview === null || typeof previewId !== 'string' || previewId !== preview.id) {
        return { status: 'no-answer', why: 'preview-expired' }
      }
      kept = null
      if (preview.provider === 'muse') {
        return muse ? askMuse(muse, preview) : { status: 'no-answer', why: 'no-key' }
      }
      return ask(ctx.keyStore, preview)
    },

    async 'assist:set-key'(req) {
      const key: unknown = req?.key
      try {
        return await ctx.keyStore.set(typeof key === 'string' ? key : '')
      } catch {
        const status = await keyStatus()
        return status === 'set' ? 'not-saved' : status
      }
    },

    async 'assist:clear-key'() {
      try {
        return await ctx.keyStore.clear()
      } catch {
        return keyStatus()
      }
    }
  }
}
