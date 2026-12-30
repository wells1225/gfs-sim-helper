import type { Handlers } from '../../shared/ipc.ts'
import type { AssistProvider, MakerProject, MakerStatus } from '../../shared/model.ts'
import { planState, type PlanSource } from '../assist/plan.ts'
import type { AppContext } from '../ports.ts'
import { MAKER_PER_MOD_CAP_CENTS, readBudgetSummary } from './budget.ts'
import { createMakerEngine } from './engine.ts'
import { installMakerProject, makerGroupId, readHistory, reconcileProjectInstall } from './install.ts'
import { resolveSimsFolder } from './sims.ts'
import { createMakerStore } from './store.ts'

export type MakerChannel =
  | 'maker:status'
  | 'maker:list'
  | 'maker:preview'
  | 'maker:build'
  | 'maker:install'
  | 'maker:fix-preview'
  | 'maker:fix'

export function makerHandlers(ctx: AppContext, plan?: PlanSource): Handlers<MakerChannel> {
  const budgetDeps = { gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }
  const store = createMakerStore({ gate: ctx.gate, paths: ctx.paths })
  const engine = createMakerEngine(ctx, store, plan)

  return {
    async 'maker:status'(): Promise<MakerStatus> {
      const [keyStatus, { summary: budget }, resolvedPlan] = await Promise.all([
        ctx.keyStore.status(),
        readBudgetSummary(budgetDeps),
        plan ? planState(await plan) : Promise.resolve(undefined)
      ])
      const planReady = resolvedPlan === 'ready'
      const defaultProvider: AssistProvider = planReady ? 'chatgpt' : 'claude'
      return {
        keyStatus,
        ...(resolvedPlan !== undefined ? { planStatus: resolvedPlan } : {}),
        defaultProvider,
        budget,
        canBuild: planReady || (keyStatus === 'set' && !budget.monthlyCapReached && !budget.damaged)
      }
    },

    async 'maker:list'(): Promise<MakerProject[]> {
      await ctx.startupRecovery()
      const read = await store.list()
      if (!read.ok) return []
      const journal = await readHistory(ctx)
      const simsFolderPath = await resolveSimsFolder(ctx)
      const byId = new Map((journal ?? []).map((entry) => [entry.id, entry]))
      const out: MakerProject[] = []
      for (const stored of read.projects) {
        const project = { ...stored.project, files: stored.project.files.map((file) => ({ ...file })) }
        const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, project.id)
        if (!summary.damaged) {
          project.spentCents = projectSpentCents
          project.perModCapReached = projectSpentCents >= MAKER_PER_MOD_CAP_CENTS
        }
        // What is in Mods now, read from History and the files themselves: an Undo in History, an install the list
        // could not record, or a version put back all show as they are on disk.
        const onDisk =
          simsFolderPath && journal !== null && stored.payload !== null
            ? await reconcileProjectInstall(simsFolderPath, journal, stored)
            : null
        // The folder, its group and the entry that put it there are always set, or cleared, together.
        const installedAs = (folder: string | null, entryId: string | null): void => {
          project.installedFolder = folder
          project.installedGroupId = folder === null ? null : makerGroupId(project.id)
          project.lastEntryId = folder === null ? null : entryId
        }
        if (onDisk?.ok) {
          const latestRels = new Set(project.files.map((file) => `${onDisk.latestFolder}/${file.name}`.toLowerCase()))
          const onlyLatest = onDisk.latestFolder !== null && onDisk.active.every((file) => latestRels.has(file.rel.toLowerCase()))
          if (onlyLatest) installedAs(onDisk.latestFolder, onDisk.latestEntryId)
          else installedAs(onDisk.activeFolder, onDisk.activeEntryId)
          project.status = onlyLatest ? 'installed' : 'ready'
        } else {
          // An install she undid in History leaves the mod built and ready to install again.
          const last = project.lastEntryId === null ? undefined : byId.get(project.lastEntryId)
          if (last?.status === 'undone') {
            installedAs(null, null)
            if (project.files.length > 0) project.status = 'ready'
          }
        }
        out.push(project)
      }
      return out.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1))
    },

    'maker:preview': (req) => engine.preview(req),
    'maker:build': (req) => engine.build(req),
    'maker:install': (req) => installMakerProject(ctx, store, req),
    'maker:fix-preview': (req) => engine.fixPreview(req),
    'maker:fix': (req) => engine.fix(req)
  }
}
