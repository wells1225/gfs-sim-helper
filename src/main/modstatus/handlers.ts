import type { Handlers } from '../../shared/ipc.ts'
import type { ModStatusReport } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { isAllowedStatusUrl } from './catalog.ts'
import { checkModStatus } from './index.ts'

export type ModStatusChannel = 'modstatus:check' | 'modstatus:open-link'

export function modStatusHandlers(ctx: AppContext): Handlers<ModStatusChannel> {
  return {
    async 'modstatus:check'(req): Promise<ModStatusReport> {
      const scan = ctx.session.scan
      const checkedAt = ctx.clock.now().toISOString()
      const rawScanId = req && typeof req === 'object' ? (req as { scanId?: unknown }).scanId : undefined
      const requestedScanId = typeof rawScanId === 'string' && rawScanId.length > 0 ? rawScanId : null
      // No check-up, or her screen shows another one: nothing from the folder held here is shown on it.
      if (!scan || (requestedScanId !== null && scan.id !== requestedScanId)) {
        return {
          checkedAt,
          gameVersion: null,
          source: 'local-only',
          onlineStatus: 'idle',
          entries: [],
          unknownCount: 0,
          updateNote: null,
          catalogCheckedFor: null
        }
      }
      // Strictly local: an old includeOnline flag is accepted and ignored.
      return await checkModStatus(scan, { checkedAt })
    },

    async 'modstatus:open-link'(req): Promise<'opened' | 'refused'> {
      const url = isAllowedStatusUrl(req && typeof req === 'object' ? req.url : null)
      if (!url) return 'refused'
      return await ctx.openWeb(url)
    }
  }
}
