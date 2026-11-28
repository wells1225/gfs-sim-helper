import type { Handlers } from '../../shared/ipc.ts'
import type {
  FixOutcome,
  MakerBuildPreview,
  MakerBuildResult,
  MakerFixPreview,
  MakerProject,
  MakerStatus
} from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { readBudgetSummary } from './budget.ts'

export type MakerChannel =
  | 'maker:status'
  | 'maker:list'
  | 'maker:preview'
  | 'maker:build'
  | 'maker:install'
  | 'maker:fix-preview'
  | 'maker:fix'

export function makerHandlers(ctx: AppContext): Handlers<MakerChannel> {
  const budgetDeps = { gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }

  return {
    async 'maker:status'(): Promise<MakerStatus> {
      const [keyStatus, { summary: budget }] = await Promise.all([
        ctx.keyStore.status(),
        readBudgetSummary(budgetDeps)
      ])
      return {
        keyStatus,
        budget,
        canBuild: keyStatus === 'set' && !budget.monthlyCapReached && !budget.damaged
      }
    },

    async 'maker:list'(): Promise<MakerProject[]> {
      return []
    },

    async 'maker:preview'(): Promise<MakerBuildPreview> {
      throw new Error('not implemented: maker:preview')
    },

    async 'maker:build'(): Promise<MakerBuildResult> {
      throw new Error('not implemented: maker:build')
    },

    async 'maker:install'(): Promise<FixOutcome> {
      throw new Error('not implemented: maker:install')
    },

    async 'maker:fix-preview'(): Promise<MakerFixPreview | null> {
      return null
    },

    async 'maker:fix'(): Promise<MakerBuildResult> {
      throw new Error('not implemented: maker:fix')
    }
  }
}
