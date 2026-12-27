import type { IpcInvoke, SimsHelperApi } from '../../shared/ipc.ts'
import { notReadyPatchDayState } from '../../shared/patchday.ts'
import type {
  BackupSummary,
  GameVersionWatch,
  MakerBudgetSummary,
  MakerBuildPreview,
  MakerBuildResult,
  MakerFixPreview,
  MakerProject,
  MakerStatus,
  Progress,
  ShareView,
  StartupRecovery,
  Studio3dAddonStatus,
  Studio3dPcCheckResult,
  UpdateState
} from '../../shared/model.ts'

export type FakeAnswer<K extends keyof IpcInvoke> =
  | IpcInvoke[K]['res']
  | ((req: IpcInvoke[K]['req']) => IpcInvoke[K]['res'] | Promise<IpcInvoke[K]['res']>)

export type FakeApiAnswers = {
  [K in keyof IpcInvoke]?: FakeAnswer<K>
}

export interface FakeApiCall {
  channel: keyof IpcInvoke
  req: unknown
}

export interface FakeApi extends SimsHelperApi {
  readonly calls: FakeApiCall[]
  emitProgress(progress: Progress): void
}

const UPDATES_OFF: UpdateState = { state: 'off', why: 'switched-off', current: '0.2.0' }

const NOTHING_RECOVERED: StartupRecovery = { status: 'finished', touched: [] }

const NO_BACKUPS_SUMMARY: BackupSummary = {
  status: { state: 'none' },
  verifiedCount: 0,
  totalBytes: 0,
  reclaimableBytes: 0,
  reclaimableBackups: 0,
  canPrune: false
}

const SHARE_NOT_SET_UP: ShareView = {
  link: { state: 'no-role' },
  settings: { role: null, folderLabel: null, keepOld: 5, keepInDrive: 3 },
  saves: [],
  aiFind: 'hide'
}

// No game update since last time, so no patch day banner (PR 16).
const NO_GAME_UPDATE: GameVersionWatch = { current: null, lastSeen: null, changed: false, seenAt: null }

export function sampleMakerBudget(overrides: Partial<MakerBudgetSummary> = {}): MakerBudgetSummary {
  const monthlyCapCents = overrides.monthlyCapCents ?? 10_000
  const monthlySpentCents = overrides.monthlySpentCents ?? 360
  const monthlyRemainingCents =
    overrides.monthlyRemainingCents ?? Math.max(0, monthlyCapCents - monthlySpentCents)
  return {
    monthKey: '2026-11',
    monthlyCapCents,
    monthlySpentCents,
    monthlyRemainingCents,
    perModCapCents: 400,
    monthlyCapReached: monthlyRemainingCents <= 0,
    damaged: false,
    ...overrides
  }
}

export function sampleMakerStatus(overrides: Partial<MakerStatus> = {}): MakerStatus {
  const budget = overrides.budget ?? sampleMakerBudget()
  const keyStatus = overrides.keyStatus ?? 'set'
  return {
    keyStatus,
    budget,
    canBuild: keyStatus === 'set' && !budget.monthlyCapReached && !budget.damaged,
    ...overrides
  }
}

export function sampleMakerProject(overrides: Partial<MakerProject> = {}): MakerProject {
  return {
    id: 'm-20261128-140000-hw01',
    createdAt: '2026-11-28T14:00:00.000Z',
    updatedAt: '2026-11-28T14:05:00.000Z',
    title: 'Fast Homework',
    prompt: 'Make teen and child Sims finish their school homework twice as fast without losing fun.',
    summary: 'Cuts school homework time in half for teens and children while keeping fun steady.',
    kind: 'script',
    version: 1,
    status: 'ready',
    hasScript: true,
    spentCents: 34,
    perModCapReached: false,
    installedFolder: null,
    installedGroupId: null,
    lastEntryId: null,
    files: [
      {
        name: 'sims_helper_fast_homework.ts4script',
        kind: 'ts4script',
        bytes: 4_820,
        sha256: 'a'.repeat(64)
      }
    ],
    lastError: null,
    ...overrides
  }
}

export function sampleMakerBuildPreview(overrides: Partial<MakerBuildPreview> = {}): MakerBuildPreview {
  return {
    id: 'preview-maker-1',
    projectId: 'm-20261128-140000-hw01',
    text: [
      'Game version: 1.129.39.1030',
      'Packs she has: Seasons, High School Years',
      '',
      'Mod idea:',
      'Make teen and child Sims finish their school homework twice as fast without losing fun.'
    ].join('\n'),
    eligibility: { kind: 'ok' },
    estimatedMaxCents: 27,
    ...overrides
  }
}

export function sampleMakerFixPreview(overrides: Partial<MakerFixPreview> = {}): MakerFixPreview {
  return {
    id: 'fix-preview-1',
    projectId: 'm-20261128-140000-hw01',
    logFile: 'lastException_63887259912.txt',
    text: [
      'Game version: 1.129.39.1030',
      'Error log: lastException_63887259912.txt',
      'AttributeError: NoneType object has no attribute homework_speed',
      '  at sims_helper_fast_homework/main.py:24'
    ].join('\n'),
    eligibility: { kind: 'ok' },
    estimatedMaxCents: 32,
    ...overrides
  }
}

const MAKER_NOT_READY: MakerStatus = {
  keyStatus: 'not-set',
  budget: {
    monthKey: '2026-11',
    monthlyCapCents: 10_000,
    monthlySpentCents: 0,
    monthlyRemainingCents: 10_000,
    perModCapCents: 400,
    monthlyCapReached: false,
    damaged: false
  },
  canBuild: false
}

const DEFAULT_BUILD_RESULT: MakerBuildResult = {
  status: 'ready',
  project: sampleMakerProject(),
  budget: sampleMakerBudget()
}

export function sampleStudio3dPcCheck(overrides: Partial<Studio3dPcCheckResult> = {}): Studio3dPcCheckResult {
  return {
    checkedAt: '2026-11-28T18:00:00.000Z',
    tier: 'mid-local',
    downloadLabel: 'about 7.5 GB',
    installSizeLabel: '7.5 GB',
    estimatedDownloadGB: 7.5,
    freeDiskGB: 142.5,
    recommendedItems: [
      {
        id: 'trellis2-q4',
        name: '3D Model Builder (trellis.cpp)',
        description: 'Turns your ideas into detailed 3D shapes right on your PC.',
        sizeLabel: '4.2 GB',
        estimatedGB: 4.2
      },
      {
        id: 'mv-adapter',
        name: '3D Texture Painter (MV-Adapter)',
        description: 'Paints matching colors and patterns smoothly around every side.',
        sizeLabel: '2.1 GB',
        estimatedGB: 2.1
      },
      {
        id: 'portable-blender',
        name: '3D Cleanup & Materials (Portable Blender)',
        description: 'Adds realistic wood, fabric, and stone finishes and packs items for The Sims 4.',
        sizeLabel: '1.1 GB',
        estimatedGB: 1.1
      },
      {
        id: 'auto-remesher',
        name: 'Mesh Smoother (AutoRemesher)',
        description: 'Keeps 3D shapes smooth and light so your game runs fast.',
        sizeLabel: '100 MB',
        estimatedGB: 0.1
      }
    ],
    headline: 'Your PC is ready for the 3D furniture & decor add-on',
    summary:
      'We checked your PC and picked the best 3D add-on for building mods (about 7.5 GB, you have 142 GB free). The download will unlock in the next update.',
    tip: null,
    ...overrides
  }
}

/**
 * Every test gets these unless it passes its own: no update banner, and the About row shows the version and a note
 * saying why updates are off; a start-up recovery that touched nothing; no safety copies yet; Share saves not set up,
 * with empty lists; no save copies; no game update and nothing waiting; no Sims Helper Mods folder and no requests.
 */
const STUDIO3D_NOT_READY_MESSAGE = 'The 3D tools are not available in this version yet.'

export const STUDIO3D_ADDON_NOT_READY: Studio3dAddonStatus = {
  ready: false,
  tier: null,
  components: [],
  totalDownloadBytes: 0,
  freeDiskBytes: null,
  enoughDisk: false,
  interrupted: false,
  busy: false
}

const DEFAULT_ANSWERS: FakeApiAnswers = {
  'update:get': UPDATES_OFF,
  'update:check': UPDATES_OFF,
  'journal:recovery': NOTHING_RECOVERED,
  'backup:summary': NO_BACKUPS_SUMMARY,
  'share:get': SHARE_NOT_SET_UP,
  'share:local-saves': [],
  'share:old-saves': [],
  'savecopies:list': [],
  'patchguard:watch': NO_GAME_UPDATE,
  'patchguard:waiting': [],
  'requests:folder': { kind: 'not-set' },
  'requests:list': [],
  'maker:status': MAKER_NOT_READY,
  'maker:list': [],
  'maker:preview': (req) =>
    sampleMakerBuildPreview({
      projectId: req.projectId ?? 'm-20261128-140000-hw01',
      text: `Game version: 1.129.39.1030\n\nMod idea:\n${req.prompt}`
    }),
  'maker:build': DEFAULT_BUILD_RESULT,
  'maker:fix-preview': null,
  'maker:fix': DEFAULT_BUILD_RESULT,
  'autofix:preview': (req) => ({
    planId: 'fake-plan',
    issue: req?.issue ?? 'other',
    headline: 'No automatic fixes are needed right now',
    summary: 'Nothing in your Mods folder matched an automatic fix.',
    steps: [],
    advisories: [],
    canOfferAi: false,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }),
  'modstatus:check': {
    checkedAt: '2026-11-28T00:00:00.000Z',
    gameVersion: null,
    source: 'local-only',
    onlineStatus: 'idle',
    entries: [],
    unknownCount: 0,
    updateNote: null,
    catalogCheckedFor: null
  },
  'modstatus:open-link': 'opened',
  'studio3d:pc-status': { lastCheck: null },
  'studio3d:pc-check': sampleStudio3dPcCheck(),
  // v0.6.0 3D Creator: the same not-ready answers main's stubs give while STUDIO3D_READY is false
  'studio3d:addon-status': STUDIO3D_ADDON_NOT_READY,
  'studio3d:addon-install': { status: 'refused', why: 'not-ready', message: STUDIO3D_NOT_READY_MESSAGE, addon: STUDIO3D_ADDON_NOT_READY },
  'studio3d:addon-cancel': { status: 'nothing-running', addon: STUDIO3D_ADDON_NOT_READY },
  'studio3d:addon-remove': { status: 'refused', why: 'not-ready', message: STUDIO3D_NOT_READY_MESSAGE, addon: STUDIO3D_ADDON_NOT_READY },
  'studio3d:projects': [],
  'studio3d:preview-mesh': null,
  'studio3d:pick-image': { status: 'refused', why: 'not-ready' },
  'studio3d:create-preview': (req) => ({
    id: '',
    projectId: req.projectId ?? '',
    text: '',
    sendsToClaude: false,
    eligibility: { kind: 'not-ready' },
    estimatedMaxCents: 0
  }),
  'studio3d:create': { status: 'not-ready' },
  'studio3d:local-picture': { status: 'needs-setup' },
  'studio3d:job-cancel': { status: 'nothing-running' },
  'studio3d:qa-sheet': { status: 'not-ready' },
  'studio3d:install': { status: 'refused', refusal: { why: 'not-started' } },
  'studio3d:delete-project': { status: 'refused', refusal: { why: 'not-started' } },
  // v0.8.0 CC Inspector: not-ready answers while CC_INSPECTOR_READY is false
  'ccinspector:status': { status: 'not-ready' },
  'ccinspector:build': { status: 'not-ready' },
  'ccinspector:cancel': { status: 'not-ready' },
  'ccinspector:items': { status: 'not-ready' },
  'ccinspector:tray': { status: 'not-ready' },
  'ccinspector:thumbnail': { status: 'not-ready' },
  // v0.9.0 Core Bundle: not-ready answers while pillar flags are false
  'savesafety:settings': { beforePlayCopy: 'off', last: null },
  'savesafety:set-before-play': { beforePlayCopy: 'off', last: null },
  'playsets:state': {
    ready: false,
    folderPath: null,
    sets: [],
    activeSetId: null,
    matchesActive: false,
    modsOff: null,
    interrupted: null,
    heldByPlaySets: 0
  },
  'playsets:preview': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:save': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:rename': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:delete': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:switch': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:restore-all': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:mods-off': { ok: false, refusal: { why: 'not-ready' } },
  'playsets:mods-on': { ok: false, refusal: { why: 'not-ready' } },
  'towniefix:state': { ready: false, busy: false, lastEntryId: null },
  'towniefix:preview': { ok: false, refusal: { why: 'not-ready' } },
  'towniefix:apply': { ok: false, refusal: { why: 'not-ready' } },
  'towniefix:cancel': { status: 'not-ready' },
  // v0.11.0 Patch Day: not-ready answers while PATCH_DAY_READY is false
  'patchday:state': notReadyPatchDayState(),
  'patchday:ack': { ok: false, refusal: { why: 'not-ready' } },
  'patchday:set-aside-preview': { ok: false, refusal: { why: 'not-ready' } },
  'patchday:set-aside': { ok: false, refusal: { why: 'not-ready' } },
  'patchday:open-page': 'not-ready'
}

export function fakeApi(given: FakeApiAnswers = {}): FakeApi {
  const answers: FakeApiAnswers = { ...DEFAULT_ANSWERS, ...given }
  const calls: FakeApiCall[] = []
  const listeners = new Set<(progress: Progress) => void>()

  return {
    calls,

    async invoke<K extends keyof IpcInvoke>(
      channel: K,
      ...req: IpcInvoke[K]['req'] extends void ? [] : [IpcInvoke[K]['req']]
    ): Promise<IpcInvoke[K]['res']> {
      const arg = req[0] as IpcInvoke[K]['req']
      calls.push({ channel, req: arg })

      if (!(channel in answers)) {
        throw new Error(`fakeApi: no answer configured for channel "${String(channel)}"`)
      }

      const answer: unknown = answers[channel]
      if (typeof answer === 'function') {
        const fn = answer as (r: unknown) => unknown
        return (await fn(arg)) as IpcInvoke[K]['res']
      }
      return answer as IpcInvoke[K]['res']
    },

    onProgress(listener: (progress: Progress) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    emitProgress(progress: Progress): void {
      for (const listener of listeners) {
        listener(progress)
      }
    }
  }
}
