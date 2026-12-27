// Checked by tsconfig.node.json. These examples only need to be assignable to their contracts.
import type { IpcInvoke } from '../src/shared/ipc.ts'
import type {
  ActionKind,
  AssistAnswer,
  BackupRefusal,
  ClearHoldingResult,
  DisabledGroup,
  FixRefusal,
  GameRunState as ModelGameRunState,
  GameVersionWatch,
  GateRefusal,
  JournalOrigin,
  KeySetResult,
  MakerBudgetSummary,
  MakerBuildPreview,
  MakerBuildResult,
  MakerFixPreview,
  MakerProject,
  MakerStatus,
  ModFolderState,
  ModRequest,
  ModRequestSent,
  PlayAnswer,
  Progress,
  SaveCopy,
  SaveCopyMade,
  SavePutBack,
  ShareRefusal,
  ShareView,
  Studio3dManifestComponent,
  Studio3dPreviewMesh,
  Studio3dProject,
  WaitingOnMod
} from '../src/shared/model.ts'
import type { GameRunState as LocateGameRunState } from '../src/main/locate/process.ts'
import type { ActionPlan, AssistReply, KeyStore, PlanFixAt, PlannedStep, WriteRequest } from '../src/main/ports.ts'

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
const GAME_RUN_STATE_MATCHES: AssertEqual<ModelGameRunState, LocateGameRunState> = true

type ExpectedWriteReason =
  | 'backup'
  | 'journal'
  | 'state'
  | 'report'
  | 'key'
  | 'fix'
  | 'undo'
  | 'share'
  | 'share-save'
  | 'save-copy'
  | `save-put-${'back'}`
  | 'mod-request'
  | 'mod-install'
  | 'pc-report'
  | 'addon'
const WRITE_REASON_UNCHANGED: AssertEqual<WriteRequest['reason'], ExpectedWriteReason> = true

const gateRefusal: GateRefusal = { reason: 'check-failed', path: 'C:\\Sims\\Mods\\a.package' }

const reason: BackupRefusal = 'backup-folder-in-sims-folder'

const plan: ActionPlan = {
  entryId: 'entry-1',
  action: 'disable-group',
  summary: 'Set aside one mod',
  origin: { by: 'fix' },
  folderPath: 'C:\\Sims',
  groupId: 'g1',
  groupLabel: 'Group one',
  hasScript: false,
  steps: []
}

const fixRefusal: FixRefusal = { why: 'not-started' }

const edit: PlannedStep = { kind: 'edit', path: 'C:\\Sims\\Options.ini', newText: 'a', beforeSha256: 'b'.repeat(64) }

const planInput: PlanFixAt = {
  holdingDir: 'C:\\Data\\holding',
  entryId: 'entry-3',
  optionsText: '[options]\n',
  existingCaches: ['localthumbcache.package'],
  existingModPaths: ['Scripts/a.ts4script']
}
const barePlan: PlanFixAt = { holdingDir: 'C:\\Data\\holding', entryId: 'entry-3' }

const req: IpcInvoke['fifty:answer']['req'] = { answer: 'worked', round: 2 }

const groups: DisabledGroup[] = [
  { groupId: 'dir:hair', label: 'Hair', entryId: 'e1', at: '2026-11-24T12:00:00.000Z', origin: 'fix' },
  { groupId: 'cf:1', label: 'Zed', entryId: 'e2', at: '2026-11-24T12:01:00.000Z', origin: 'fifty-fifty' }
]

const kinds: ActionKind[] = ['disable-group', 'share-receive', 'share-restore', 'install-mod']
const origins: JournalOrigin[] = [
  { by: 'share', shareId: 's1', seq: 3 },
  { by: 'share', shareId: 's1', seq: null }
]
const progress: Progress[] = [
  { task: 'share', stage: 'sending', done: 0, total: null },
  { task: 'share', stage: 'getting', done: 1, total: 2 }
]

const view: ShareView = {
  link: { state: 'no-role' },
  settings: { role: null, folderLabel: null, keepOld: 5, keepInDrive: 3 },
  saves: [],
  aiFind: 'hide'
}
const refusals: ShareRefusal[] = [
  { why: 'game-running' },
  { why: 'not-ready', state: 'arriving' },
  { why: 'game-older', theirs: '1.110.2', ours: '1.109.4' },
  { why: 'out-of-date', detail: 'no-free-slot' }
]

const move: PlannedStep = { kind: 'move', from: 'a', to: 'b', expect: { bytes: 10, sha256: 'c'.repeat(64) } }
const bareMove: PlannedStep = { kind: 'move', from: 'a', to: 'b' }

const copy: SaveCopy = {
  id: 'c1',
  at: '2026-11-26T12:00:00.000Z',
  reason: 'game-updated',
  gameVersion: '1.130.1',
  saves: [{ name: 'Slot_00000002.save', bytes: 10, sha256: 'a'.repeat(64), savedAt: '2026-11-26T11:00:00.000Z' }],
  trayFiles: 3,
  bytes: 30,
  status: 'checked'
}
const made: SaveCopyMade[] = [{ kind: 'done', copy }, { kind: 'refused', why: 'disk-full' }]
const putBack: SavePutBack[] = [{ kind: 'done', newSlot: 'Slot_0000000b.save' }, { kind: 'refused', why: 'no-free-slot' }]
const watch: GameVersionWatch = { current: '1.130', lastSeen: '1.129', changed: true, seenAt: null }
const play: PlayAnswer[] = [{ kind: 'started' }, { kind: 'stopped', why: 'game-updated', watch }, { kind: 'refused', why: 'no-install' }]
const waiting: WaitingOnMod = {
  groupId: 'cf:1',
  label: 'MCCC',
  entryId: 'e1',
  setAsideAt: '2026-11-26T12:00:00.000Z',
  state: 'back-in-mods',
  updatedAt: null
}
const request: ModRequest = { id: 'r-20261126-101500-a1b2', at: '2026-11-26T10:15:00.000Z', text: 'x', status: 'sent', delivery: null }
const sent: ModRequestSent[] = [{ kind: 'sent', request }, { kind: 'refused', why: 'too-long' }]
const folders: ModFolderState[] = [{ kind: 'not-set' }, { kind: 'set', path: 'G:\\Sims Helper Mods' }, { kind: 'in-sims-folder', path: 'x' }]
const cleared: ClearHoldingResult[] = [{ kind: 'done' }, { kind: 'refused', why: 'not-back-in-mods' }]

const reasons: WriteRequest['reason'][] = ['save-copy', 'mod-request', 'mod-install']

const reply: AssistReply = { status: 'failed', why: 'key-rejected' }
const answer: AssistAnswer = { status: 'no-answer', why: 'key-rejected' }

const setResults: KeySetResult[] = ['set', 'not-set', 'encryption-unavailable', 'not-saved']
const setResponse: IpcInvoke['assist:set-key']['res'] = 'not-saved'
const setKey: KeyStore['set'] = async () => 'not-saved'

const budget: MakerBudgetSummary = {
  monthKey: '2026-11',
  monthlyCapCents: 10_000,
  monthlySpentCents: 150,
  monthlyRemainingCents: 9_850,
  perModCapCents: 400,
  monthlyCapReached: false,
  damaged: false
}
const status: MakerStatus = { keyStatus: 'set', budget, canBuild: true }
const preview: MakerBuildPreview = {
  id: 'p1',
  projectId: 'm-20261128-120000-ab12',
  text: 'Make homework faster',
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 45
}
const project: MakerProject = {
  id: 'm-20261128-120000-ab12',
  createdAt: '2026-11-28T12:00:00.000Z',
  updatedAt: '2026-11-28T12:00:00.000Z',
  title: 'Faster Homework',
  prompt: 'Make homework twice as fast',
  summary: 'Speeds up child and teen homework.',
  kind: 'tuning',
  version: 1,
  status: 'ready',
  hasScript: false,
  spentCents: 12,
  perModCapReached: false,
  installedFolder: null,
  installedGroupId: null,
  lastEntryId: null,
  files: [{ name: 'faster_homework.package', kind: 'package', bytes: 512, sha256: 'a'.repeat(64) }],
  lastError: null
}
const results: MakerBuildResult[] = [
  { status: 'ready', project, budget },
  { status: 'ask-tyler', projectId: project.id, why: 'monthly-cap-reached', message: 'Monthly limit reached.', budget },
  { status: 'failed', projectId: project.id, why: 'safety-blocked', detail: 'Blocked unsafe Python import.', budget }
]
const fixPreview: MakerFixPreview = {
  id: 'fp1',
  projectId: project.id,
  logFile: 'lastException.txt',
  text: 'Traceback...',
  eligibility: { kind: 'ok' },
  estimatedMaxCents: 35
}

const append: WriteRequest = {
  reason: 'addon',
  folderPath: null,
  ops: [{ op: 'append', path: '/fake/x.part', data: new Uint8Array(1), at: 0 }]
}
const mesh: Studio3dPreviewMesh = {
  projectId: 's3-20261128-120000-ab12',
  lod: 0,
  positions: new Float32Array(9),
  normals: new Float32Array(9),
  uvs: new Float32Array(6),
  indices: new Uint32Array([0, 1, 2]),
  texture: { width: 1, height: 1, rgba: new Uint8Array(4) },
  bounds: { min: [0, 0, 0], max: [1, 1, 0] }
}
const studioProject: Studio3dProject = {
  id: mesh.projectId,
  createdAt: '2026-11-28T12:00:00.000Z',
  updatedAt: '2026-11-28T12:00:00.000Z',
  title: 'Sunset painting',
  mode: 'picture',
  archetype: 'wall-painting',
  status: 'ready',
  swatchCount: 1,
  swatches: [{ index: 0, name: 'Original', colorHex: '#c08040' }],
  triangles: 12,
  spentCents: 0,
  installedFolder: null,
  installedGroupId: null,
  lastEntryId: null,
  lastError: null
}
const component: Studio3dManifestComponent = {
  id: 'blender',
  version: '0.0.0',
  license: 'GPL-3.0-or-later',
  files: [
    {
      url: 'https://example.invalid/blender.zip',
      mirrorUrl: null,
      bytes: 1,
      sha256: '0'.repeat(64),
      archive: 'zip',
      unpackTo: 'blender',
      entries: 1,
      unpackedBytes: 1,
      treeSha256: '0'.repeat(64)
    }
  ],
  peakInstallBytes: 2,
  launcher: 'blender/blender.exe'
}
