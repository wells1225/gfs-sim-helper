import { askPlan, changePlan, planModel, planState, type PlanSource } from './plan.ts'
import { askMuse, type MuseTransport } from './muse.ts'
import type { Handlers } from '../../shared/ipc.ts'
import type { AssistPreview, KeyStatus } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { ask, assistOffer, buildPreview } from './index.ts'

export type AssistChannel =
  | 'assist:plan'
  | 'assist:status'
  | 'assist:preview'
  | 'assist:send'
  | 'assist:set-key'
  | 'assist:clear-key'

// No handler here logs a request or passes on an error: `assist:set-key` carries the key.
export function assistHandlers(ctx: AppContext, muse?: MuseTransport, runtime?: PlanSource): Handlers<AssistChannel> {
  // The newest preview she was shown. `assist:send` sends only this text, so the renderer cannot change it.
  let revision = 0
  let kept: AssistPreview | null = null

  async function keyStatus(): Promise<KeyStatus> {
    try {
      return await ctx.keyStore.status()
    } catch {
      return 'not-set'
    }
  }

  return {
    async 'assist:plan'(action) {
      if (action !== 'usage') {
        revision++
        kept = null
      }
      return changePlan(await runtime, action)
    },

    async 'assist:status'() {
      const key = await keyStatus()
      const plan = await planState(await runtime)
      const offer = assistOffer(ctx.session.scan, muse || plan === 'ready' ? 'set' : key)
      return { key, offer, ...(runtime ? { plan } : {}), ...(muse ? { museAvailable: true } : {}) }
    },

    async 'assist:preview'(req) {
      kept = null
      const current = ++revision
      const scan = ctx.session.scan
      if (scan === null) return null
      if (
        req !== undefined &&
        (!req ||
          (req.provider !== 'claude' && req.provider !== 'muse' && req.provider !== 'chatgpt') ||
          typeof req.question !== 'string' ||
          req.question.length > 500)
      )
        return null
      const provider = req?.provider ?? 'claude'
      const preview = buildPreview(scan, ctx.redact, ctx.newId(), req?.question)
      const [plan, key] = await Promise.all([planState(await runtime), keyStatus()])
      const target = provider === 'chatgpt' ? await planModel(await runtime, plan) : {}
      if (current !== revision || ctx.session.scan !== scan) return null
      kept = { ...preview, ...target, plan, provider, claudeAvailable: key === 'set', museAvailable: !!muse }
      return { ...kept }
    },

    async 'assist:send'(req) {
      const previewId: unknown = req?.previewId
      const preview = kept
      if (preview === null || typeof previewId !== 'string' || previewId !== preview.id) {
        return { status: 'no-answer', why: 'preview-expired' }
      }
      kept = null
      if (preview.provider === 'chatgpt') return askPlan(await runtime, preview)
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
