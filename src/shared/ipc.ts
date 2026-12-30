import type {
  CcBuildResult,
  CcItemFilter,
  CcItemsPage,
  CcStatus,
  CcThumbOf,
  CcThumbResult,
  CcTrayResult
} from './ccinspector.ts'
import type {
  PlaySetOutcome,
  PlaySetPlan,
  PlaySetsAnswer,
  PlaySetsState,
  SaveSafetySettings
} from './corebundle.ts'
import type { CcItemSort, TownieAnswer, TownieOutcome, TowniePreview, TownieState } from './ccv2.ts'
import type {
  PatchDayAck,
  PatchDayAnswer,
  PatchDayOpenPage,
  PatchDayOpenResult,
  PatchDaySetAsideOutcome,
  PatchDaySetAsidePreview,
  PatchDayState
} from './patchday.ts'
import type {
  AssistAnswer,
  AssistPreview,
  AssistProvider,
  AssistStatus,
  PlanAction,
  PlanState,
  AutoFixIssue,
  AutoFixPlanPreview,
  AutoFixRunOutcome,
  AutoFixUndoOutcome,
  BackupPruneResult,
  BackupStatus,
  BackupSummary,
  ClearHoldingResult,
  DisabledGroup,
  FiftyAnswer,
  FiftyGet,
  FiftyResult,
  FiftyStopResult,
  FixCall,
  FindAnswer,
  FindPreview,
  FixOutcome,
  GameRunState,
  JournalEntry,
  KeySetResult,
  KeyStatus,
  LocalSave,
  LocateView,
  GameVersionWatch,
  MakerBuildPreview,
  MakerBuildResult,
  MakerFixPreview,
  MakerProject,
  MakerStatus,
  ModFolderState,
  ModRequest,
  ModRequestSent,
  ModStatusReport,
  OldSave,
  PlayAnswer,
  PcRole,
  Progress,
  ReportResult,
  SaveCopy,
  SaveCopyMade,
  SaveCopyReason,
  SavePutBack,
  ScanResult,
  Settings,
  ShareReceiveResult,
  ShareSendResult,
  ShareView,
  StartupRecovery,
  Studio3dAddonInstallBy,
  Studio3dAddonResult,
  Studio3dAddonStatus,
  Studio3dCreatePreview,
  Studio3dCreateRequest,
  Studio3dCreateResult,
  Studio3dJobCancel,
  Studio3dPcCheckResult,
  Studio3dPcStatus,
  Studio3dPickedImage,
  Studio3dPreviewMesh,
  Studio3dProject,
  Symptom,
  ThemePackBuildOutcome,
  ThemePackCancel,
  ThemePackPlanOutcome,
  ThemePackPreview,
  ThemePackStatus,
  ThemePackView,
  UpdateInstall,
  UpdateState,
  WaitingOnMod
} from './model.ts'

export interface IpcInvoke {
  // PR 7 owns this block
  'settings:get': { req: void; res: Settings }
  'settings:update': { req: Partial<Settings>; res: Settings } // folderPath must be a folder locate finds now
  'locate:run': { req: void; res: LocateView }
  'scan:run': { req: { folderPath: string; symptom: Symptom }; res: ScanResult } // same folderPath rule
  'game:check': { req: void; res: GameRunState }
  'report:build': { req: { folderPath?: string } | void; res: ReportResult }
  'report:reveal': { req: void; res: void } // shows the last report in Explorer
  // PR 10 owns this block
  'backup:status': { req: void; res: BackupStatus }
  'backup:summary': { req: void; res: BackupSummary }
  'backup:prune': { req: void; res: BackupPruneResult }
  'fix:apply': { req: FixCall; res: FixOutcome }
  'journal:list': { req: void; res: JournalEntry[] } // reads only; waits for the start-up recovery to finish
  'journal:recovery': { req: void; res: StartupRecovery } // reads only: what the start-up recovery did, once it finished
  'journal:undo': { req: { entryId: string }; res: FixOutcome }
  'groups:disabled': { req: void; res: DisabledGroup[] }
  // PR 11 owns this block
  'fifty:get': { req: void; res: FiftyGet } // { status: 'damaged' } when fiftyfifty.json cannot be read
  'fifty:start': { req: void; res: FiftyResult }
  'fifty:begin-round': { req: void; res: FiftyResult }
  'fifty:answer': { req: { answer: FiftyAnswer; round: number }; res: FiftyResult } // round: the round on her screen, so a late click cannot answer the next one
  'fifty:stop': { req: void; res: FiftyStopResult } // FiftyStopPartWay: a damaged-file stop that ended part way
  'fifty:finish': { req: { keep: 'keep-set-aside' | 'put-back' }; res: FiftyResult }
  // PR 12 owns this block
  'assist:plan': { req: PlanAction; res: PlanState }
  'assist:status': { req: void; res: AssistStatus }
  'assist:preview': { req: void | { provider: AssistProvider; question: string }; res: AssistPreview | null }
  'assist:send': { req: { previewId: string }; res: AssistAnswer }
  'assist:set-key': { req: { key: string }; res: KeySetResult } // the only message that carries the key
  'assist:clear-key': { req: void; res: KeyStatus }
  // PR 13 owns this block
  'update:get': { req: void; res: UpdateState }
  'update:check': { req: { by: 'start' | 'click' }; res: UpdateState } // 'start' checks at most once in 24 hours
  'update:download': { req: void; res: UpdateState } // only from 'available'
  'update:install': { req: void; res: UpdateInstall } // only from 'ready'; 'busy' while a change runs
  // PR 14 owns this block
  'share:get': { req: void; res: ShareView } // reads the folder again; may put back a link after an undone Get and close a played slot's Undo
  'share:set-role': { req: { role: PcRole }; res: ShareView }
  'share:find-folder': { req: { by: 'look' | 'pick' | 'make' }; res: ShareView } // pick: main's own dialog; make: create it in My Drive
  'share:check': { req: void; res: ShareView } // writes our hello file, reads the other PC's
  'share:settings': { req: { keepOld?: number; keepInDrive?: number }; res: ShareView }
  'share:local-saves': { req: void; res: LocalSave[] }
  'share:send': { req: { shareId: string } | { slotId: string; name: string }; res: ShareSendResult } // second form: a save's first send
  'share:receive': { req: { shareId: string; seq: number; olderGame: 'stop' | 'go' }; res: ShareReceiveResult }
  'share:keep': { req: { shareId: string; keep: 'mine' | 'theirs' }; res: ShareView } // answers 'which-to-keep'
  'share:old-saves': { req: void; res: OldSave[] }
  'share:restore': { req: { oldId: string }; res: ShareReceiveResult }
  'share:stop': { req: { shareId: string }; res: ShareView } // forgets the link; every file stays
  'share:mod-link': { req: { groupId: string; link: string | null }; res: 'saved' | 'refused' } // typed for a manual mod
  'share:open-link': { req: { linkId: string }; res: 'opened' | 'refused' } // only addresses main validated itself
  'share:find-preview': { req: { shareId: string; seq: number; key: string }; res: FindPreview | null }
  'share:find-send': { req: { previewId: string }; res: FindAnswer }
  // PR 15 owns this block
  'savecopies:list': { req: void; res: SaveCopy[] } // newest first
  'savecopies:make': { req: { reason: SaveCopyReason }; res: SaveCopyMade }
  'savecopies:put-back': { req: { copyId: string; save: string }; res: SavePutBack } // save: a SaveCopyFile name
  // PR 16 owns this block
  'patchguard:watch': { req: void; res: GameVersionWatch }
  'patchguard:seen': { req: void; res: GameVersionWatch } // she said "I've dealt with it": lastSeen := current
  'patchguard:play': { req: { ignoreUpdate: boolean; ignoreRisk?: boolean }; res: PlayAnswer }
  'patchguard:waiting': { req: void; res: WaitingOnMod[] }
  'patchguard:clear-holding': { req: { entryId: string }; res: ClearHoldingResult } // "Clear the old copy", back-in-mods only
  // PR 17 owns this block
  'requests:folder': { req: void; res: ModFolderState }
  'requests:pick-folder': { req: void; res: ModFolderState } // opens main's own folder picker
  'requests:send': { req: { text: string }; res: ModRequestSent }
  'requests:list': { req: void; res: ModRequest[] }
  'requests:install': { req: { requestId: string }; res: FixOutcome }
  // v0.4.0 Mod Maker block
  'maker:status': { req: void; res: MakerStatus }
  'maker:list': { req: void; res: MakerProject[] }
  'maker:preview': { req: { prompt: string; projectId?: string; provider?: AssistProvider }; res: MakerBuildPreview }
  'maker:build': { req: { previewId: string }; res: MakerBuildResult }
  'maker:install': { req: { projectId: string }; res: FixOutcome }
  'maker:fix-preview': { req: { projectId: string; logFile?: string; provider?: AssistProvider }; res: MakerFixPreview | null }
  'maker:fix': { req: { previewId: string }; res: MakerBuildResult }
  // v0.5.0 One-Click Auto-Fixer & Mod Status block
  'autofix:preview': { req: { issue: AutoFixIssue; useAi?: boolean; aiPreviewId?: string; scanId?: string }; res: AutoFixPlanPreview }
  'autofix:run': { req: { planId: string }; res: AutoFixRunOutcome }
  'autofix:undo-run': { req: { runId: string }; res: AutoFixUndoOutcome }
  'modstatus:check': { req: { includeOnline?: boolean; scanId?: string }; res: ModStatusReport }
  'modstatus:open-link': { req: { url: string }; res: 'opened' | 'refused' }
  // 3D Creator PC Checker (Phase 1)
  'studio3d:pc-status': { req: void; res: Studio3dPcStatus }
  'studio3d:pc-check': { req: { localOnly?: boolean } | void; res: Studio3dPcCheckResult }
  // v0.6.0 3D Creator (PR 3D-2 contract). Every channel answers not-ready while STUDIO3D_READY is false.
  'studio3d:addon-status': { req: void; res: Studio3dAddonStatus } // PR 3D-5
  'studio3d:addon-install': { req: { by: Studio3dAddonInstallBy }; res: Studio3dAddonResult } // progress on the 'progress' event
  'studio3d:addon-cancel': { req: void; res: Studio3dAddonResult }
  'studio3d:addon-remove': { req: void; res: Studio3dAddonResult } // removes tools only, never her projects
  'studio3d:projects': { req: void; res: Studio3dProject[] } // PR 3D-4; newest first
  'studio3d:preview-mesh': { req: { projectId: string; lod?: 0 | 1 | 2; swatchIndex?: number }; res: Studio3dPreviewMesh | null }
  'studio3d:pick-image': { req: void; res: Studio3dPickedImage } // main's own dialog; never returns the path
  'studio3d:create-preview': { req: Studio3dCreateRequest; res: Studio3dCreatePreview }
  'studio3d:create': { req: { previewId: string }; res: Studio3dCreateResult }
  'studio3d:local-picture': {
    req: { jobId: string; prompt: string }
    res: { status: 'ready'; png: Uint8Array } | { status: 'needs-setup' } | { status: 'failed'; message: string }
  }
  'studio3d:job-cancel': { req: { jobId: string }; res: Studio3dJobCancel } // jobId: the create preview's id
  'studio3d:qa-sheet': { req: { jobId: string; round: 1 | 2; png: Uint8Array }; res: Studio3dCreateResult }
  'studio3d:install': { req: { projectId: string }; res: FixOutcome } // backup first, Undo in History
  'studio3d:delete-project': { req: { projectId: string }; res: FixOutcome }
  // v0.7.0 Theme Packs (TP-6). Every channel answers not-ready while THEMEPACK_READY is false.
  'themepack:status': { req: void; res: ThemePackStatus }
  'themepack:list': { req: void; res: ThemePackView[] } // newest first; what is in Mods read from History and the disk
  'themepack:preview': { req: { idea: string; packId?: string }; res: ThemePackPreview } // sends nothing; packId: retry a pack not built yet
  'themepack:plan': { req: { previewId: string }; res: ThemePackPlanOutcome } // the paid calls; one plan per pack at a time
  'themepack:cancel': { req: { packId: string }; res: ThemePackCancel }
  'themepack:install': { req: { packId: string }; res: FixOutcome } // backup first, Undo in History
  'themepack:delete': { req: { packId: string }; res: FixOutcome } // Sims Helper's own copy; refused while in her game
  'themepack:build': { req: { packId: string }; res: ThemePackBuildOutcome } // Finish building a saved draft; no paid call
  // v0.8.0 CC Inspector. Every channel answers not-ready while CC_INSPECTOR_READY is false. All read-only.
  'ccinspector:status': { req: void; res: CcStatus }
  'ccinspector:build': { req: { refresh?: boolean }; res: CcBuildResult } // progress on the 'progress' event
  'ccinspector:cancel': { req: void; res: { status: 'not-ready' | 'cancelled' | 'nothing-running' } }
  'ccinspector:items': {
    req: { snapshotId: string; page: number; pageSize: number; filter?: CcItemFilter; sort?: CcItemSort } // v0.10.0 adds sort
    res: CcItemsPage
  }
  'ccinspector:tray': { req: { snapshotId: string; trayId?: string }; res: CcTrayResult }
  'ccinspector:thumbnail': { req: { snapshotId: string } & CcThumbOf; res: CcThumbResult }
  // v0.9.0 Core Bundle (docs/plan/v0.9.0-core-bundle.md). Every channel answers not-ready while its pillar flag is false.
  'savesafety:settings': { req: void; res: SaveSafetySettings }
  'savesafety:set-before-play': { req: { on: boolean }; res: SaveSafetySettings }
  'playsets:state': { req: void; res: PlaySetsState }
  'playsets:preview': { req: { scanId: string; setId: string }; res: PlaySetsAnswer<PlaySetPlan> }
  'playsets:save': { req: { scanId: string; name: string; replaceId?: string }; res: PlaySetsAnswer<PlaySetsState> }
  'playsets:rename': { req: { setId: string; name: string }; res: PlaySetsAnswer<PlaySetsState> }
  'playsets:delete': { req: { setId: string }; res: PlaySetsAnswer<PlaySetsState> }
  'playsets:switch': { req: { scanId: string; setId: string }; res: PlaySetOutcome }
  'playsets:restore-all': { req: { scanId: string }; res: PlaySetOutcome }
  'playsets:mods-off': { req: { scanId: string }; res: PlaySetOutcome }
  'playsets:mods-on': { req: { scanId: string }; res: PlaySetOutcome }
  // ── v0.10.0 townie fixer (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.3). Undo stays journal:undo.
  'towniefix:state': { req: void; res: TownieState }
  'towniefix:preview': { req: { snapshotId: string; packageIds?: string[] }; res: TownieAnswer<TowniePreview> }
  'towniefix:apply': { req: { snapshotId: string; previewId: string }; res: TownieOutcome }
  'towniefix:cancel': { req: void; res: { status: 'not-ready' | 'cancelled' | 'nothing-running' } }
  // ── v0.11.0 Patch Day (docs/plan/v0.11.0-patch-day.md). Every channel answers not-ready while PATCH_DAY_READY is false.
  // No channel takes a path, folder or URL. Steps 1, 3, 4, 5 use existing channels (savecopies:make, fix:apply
  // clear-caches, patchguard:play, the Waiting-on list and autofix:undo-run); Undo of step 2 is autofix:undo-run.
  // The whole-update note rides on PatchDayState.note (no separate channel).
  'patchday:state': { req: void; res: PatchDayState } // reads only
  'patchday:ack': { req: { ack: PatchDayAck }; res: PatchDayAnswer<PatchDayState> } // app-data state, reason 'state'
  'patchday:set-aside-preview': { req: { scanId: string }; res: PatchDayAnswer<PatchDaySetAsidePreview> } // holds a plan in memory; no write
  'patchday:set-aside': { req: { scanId: string; planId: string; stepIds: string[] }; res: PatchDaySetAsideOutcome }
  'patchday:open-page': { req: PatchDayOpenPage; res: PatchDayOpenResult }
}

export interface IpcEvents {
  progress: Progress
}

export const INVOKE_CHANNELS = [
  'settings:get',
  'settings:update',
  'locate:run',
  'scan:run',
  'game:check',
  'report:build',
  'report:reveal',
  'backup:status',
  'backup:summary',
  'backup:prune',
  'fix:apply',
  'journal:list',
  'journal:recovery',
  'journal:undo',
  'groups:disabled',
  'fifty:get',
  'fifty:start',
  'fifty:begin-round',
  'fifty:answer',
  'fifty:stop',
  'fifty:finish',
  'assist:plan',
  'assist:status',
  'assist:preview',
  'assist:send',
  'assist:set-key',
  'assist:clear-key',
  'update:get',
  'update:check',
  'update:download',
  'update:install',
  'share:get',
  'share:set-role',
  'share:find-folder',
  'share:check',
  'share:settings',
  'share:local-saves',
  'share:send',
  'share:receive',
  'share:keep',
  'share:old-saves',
  'share:restore',
  'share:stop',
  'share:mod-link',
  'share:open-link',
  'share:find-preview',
  'share:find-send',
  'savecopies:list',
  'savecopies:make',
  'savecopies:put-back',
  'patchguard:watch',
  'patchguard:seen',
  'patchguard:play',
  'patchguard:waiting',
  'patchguard:clear-holding',
  'requests:folder',
  'requests:pick-folder',
  'requests:send',
  'requests:list',
  'requests:install',
  'maker:status',
  'maker:list',
  'maker:preview',
  'maker:build',
  'maker:install',
  'maker:fix-preview',
  'maker:fix',
  'autofix:preview',
  'autofix:run',
  'autofix:undo-run',
  'modstatus:check',
  'modstatus:open-link',
  'studio3d:pc-status',
  'studio3d:pc-check',
  'studio3d:addon-status',
  'studio3d:addon-install',
  'studio3d:addon-cancel',
  'studio3d:addon-remove',
  'studio3d:projects',
  'studio3d:preview-mesh',
  'studio3d:pick-image',
  'studio3d:create-preview',
  'studio3d:create',
  'studio3d:local-picture',
  'studio3d:job-cancel',
  'studio3d:qa-sheet',
  'studio3d:install',
  'studio3d:delete-project',
  'themepack:status',
  'themepack:list',
  'themepack:preview',
  'themepack:plan',
  'themepack:cancel',
  'themepack:install',
  'themepack:delete',
  'themepack:build',
  'ccinspector:status',
  'ccinspector:build',
  'ccinspector:cancel',
  'ccinspector:items',
  'ccinspector:tray',
  'ccinspector:thumbnail',
  'savesafety:settings',
  'savesafety:set-before-play',
  'playsets:state',
  'playsets:preview',
  'playsets:save',
  'playsets:rename',
  'playsets:delete',
  'playsets:switch',
  'playsets:restore-all',
  'playsets:mods-off',
  'playsets:mods-on',
  'towniefix:state',
  'towniefix:preview',
  'towniefix:apply',
  'towniefix:cancel',
  'patchday:state',
  'patchday:ack',
  'patchday:set-aside-preview',
  'patchday:set-aside',
  'patchday:open-page'
] as const satisfies readonly (keyof IpcInvoke)[]

export type Handlers<K extends keyof IpcInvoke> = {
  [C in K]: (req: IpcInvoke[C]['req']) => Promise<IpcInvoke[C]['res']>
}

export interface SimsHelperApi {
  invoke<K extends keyof IpcInvoke>(
    channel: K,
    ...req: IpcInvoke[K]['req'] extends void ? [] : [IpcInvoke[K]['req']]
  ): Promise<IpcInvoke[K]['res']>
  onProgress(listener: (progress: Progress) => void): () => void
}
