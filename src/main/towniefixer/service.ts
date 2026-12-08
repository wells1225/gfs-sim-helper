// v0.10.0 townie fixer service (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.5 to §5.2.7).
// This is the ONLY file under src/main/towniefixer/ that may name ctx.safety.runAction.
import { join } from 'node:path'
import {
  TOWNIE_CAPS,
  TOWNIE_FIXER_READY,
  type TownieAnswer,
  type TownieFile,
  type TownieLeftAlone,
  type TownieOutcome,
  type TowniePreview,
  type TownieSkip,
  type TownieState
} from '../../shared/ccv2.ts'
import type { FixOutcome, RelPath, Sha256 } from '../../shared/model.ts'
import { beginFolderWrite, endFolderWrite, sameFolder } from '../autofix/index.ts'
import { getCcInspectorService } from '../ccinspector/service.ts'
import { readSavedFolderPath } from '../fixes/handlers.ts'
import type { ActionPlan, AppContext, PlannedStep } from '../ports.ts'
import { copyBeforeChange } from '../savecopies/index.ts'
import { SHIPPED_TOWNIE_FLAGS } from './casp-flags.ts'
import { townieEngine } from './engine/index.ts'
import type { EaCheck, StagedReport, TownieEngine, TownieFileFacts, TownieFlagRule, TownieFlagTable } from './engine-api.ts'
import { checkModFile, freeBytesOn, patchedDirExists, readBoundedFile, sha256Bytes } from './files.ts'
import { acceptStaged, mayPatch, type TownieHeldPreview, type TownieRequests } from './guard.ts'
import {
  clearOldStaging,
  clearStagedIfAllowed,
  newestUndoableTownieEntryId,
  originalFilePath,
  removeStagedFileIfAllowed,
  stagePatchedFile,
  writePendingEntryId
} from './store.ts'

/** What towniefix:state answers while the fixer is not ready (TOWNIE_FIXER_READY false, or an empty flag table). */
export const NOT_READY_STATE: TownieState = { ready: false, busy: false, lastEntryId: null }

/** What main holds for the stale check. */
export interface TownieHeld {
  snapshotId: string | null
  preview: TownieHeldPreview | null
}

/** Kept for contract compatibility; live handlers query the service instance directly. */
export function heldForGuard(): TownieHeld {
  return { snapshotId: null, preview: null }
}

export interface TownieFixerCaps {
  maxPackagesPerRun: number
  maxPackageBytes: number
  maxRunBytes: number
}

export interface TownieFixerServiceOptions {
  /** Defaults to TOWNIE_FIXER_READY; unit tests switch the fixer on without flipping the shipped flag. */
  enabled?: boolean
  /** Defaults to townieEngine; unit tests inject a realistic test engine while PR-2 runs in parallel. */
  engine?: TownieEngine
  /** Defaults to SHIPPED_TOWNIE_FLAGS; unit tests inject a non-empty test flag table. */
  table?: TownieFlagTable
  /** Optional free-space override for deterministic unit tests (defaults to freeBytesOn). */
  freeBytes?: (dir: string) => Promise<number | null>
  /** Optional before-change save-copy override for deterministic unit tests (defaults to copyBeforeChange). */
  copyBeforeChange?: (ctx: AppContext, folderPath: string | null) => Promise<void>
  /** Optional cap overrides for fast unit tests (defaults to TOWNIE_CAPS). */
  caps?: Partial<TownieFixerCaps>
}

interface HeldPreviewFile {
  packageId: string
  relPath: RelPath
  bytes: number
  mtimeMs: number
  sha256: Sha256
}

interface HeldPreview extends TownieHeldPreview {
  files: HeldPreviewFile[]
  totalBytes: number
}

interface StagedFile {
  packageId: string
  relPath: RelPath
  modsPath: string
  origBytes: number
  origSha256: Sha256
  stagedPath: string
  stagedBytes: number
  stagedSha256: Sha256
  items: number
}

const PREVIEW_CONCURRENCY = 2
const NOT_READY = { ok: false, refusal: { why: 'not-ready' } } as const

const FAILED_REPORT: StagedReport = {
  headerSame: false,
  sameEntries: false,
  untouchedIdentical: false,
  indexSame: false,
  patchedOnlyTheBit: false,
  sizeAddsUp: false,
  patched: 0,
  expected: 0
}

/** True only when `table` is a non-empty list of valid, unique-version rules (same check as guard.ts). */
export function isReadyTable(table: TownieFlagTable): boolean {
  if (!Array.isArray(table) || table.length === 0) return false
  const seen = new Set<number>()
  for (const raw of table) {
    if (raw === null || typeof raw !== 'object') return false
    const { version, flagOffsetAfterName, clearMask } = raw
    if (
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      typeof flagOffsetAfterName !== 'number' ||
      !Number.isSafeInteger(flagOffsetAfterName) ||
      flagOffsetAfterName < 0 ||
      typeof clearMask !== 'number' ||
      !Number.isSafeInteger(clearMask) ||
      clearMask < 1 ||
      clearMask > 0xff ||
      seen.has(version)
    ) {
      return false
    }
    seen.add(version)
  }
  return true
}

function countPartsToChange(facts: TownieFileFacts, table: TownieFlagTable): number {
  const byVersion = new Map<number, TownieFlagRule>()
  for (const rule of table) byVersion.set(rule.version, rule)
  let count = 0
  for (const part of facts.casp) {
    const rule = byVersion.get(part.version)
    if (rule && part.flagByte !== null && (part.flagByte & rule.clearMask) !== 0) {
      count += 1
    }
  }
  return count
}

function safeFacts(engine: TownieEngine, bytes: Uint8Array, ea: EaCheck, table: TownieFlagTable): TownieFileFacts | null {
  try {
    return engine.facts(bytes, ea, table)
  } catch {
    return null
  }
}

function safePatch(
  engine: TownieEngine,
  bytes: Uint8Array,
  table: TownieFlagTable
): { ok: true; data: Uint8Array; items: number } | { ok: false } {
  try {
    return engine.patch(bytes, table)
  } catch {
    return { ok: false }
  }
}

function safeVerify(engine: TownieEngine, original: Uint8Array, staged: Uint8Array, table: TownieFlagTable): StagedReport {
  try {
    return engine.verify(original, staged, table)
  } catch {
    return FAILED_REPORT
  }
}

function formatSummary(items: number, files: number): string {
  const itemWord = items === 1 ? 'item' : 'items'
  const fileWord = files === 1 ? 'file' : 'files'
  return `Kept ${items} ${itemWord} in ${files} ${fileWord} off townies`
}

export class TownieFixerService {
  private readonly ctx: AppContext
  readonly enabled: boolean
  readonly engine: TownieEngine
  readonly table: TownieFlagTable
  private readonly getFreeBytes: (dir: string) => Promise<number | null>
  private readonly runCopyBeforeChange: (ctx: AppContext, folderPath: string | null) => Promise<void>
  private readonly caps: TownieFixerCaps
  private held: HeldPreview | null = null
  private busy = false
  private activeCancel: AbortController | null = null

  constructor(ctx: AppContext, options: TownieFixerServiceOptions = {}) {
    this.ctx = ctx
    this.enabled = options.enabled ?? TOWNIE_FIXER_READY
    this.engine = options.engine ?? townieEngine
    this.table = options.table ?? SHIPPED_TOWNIE_FLAGS
    this.getFreeBytes = options.freeBytes ?? freeBytesOn
    this.runCopyBeforeChange = options.copyBeforeChange ?? copyBeforeChange
    this.caps = {
      maxPackagesPerRun: options.caps?.maxPackagesPerRun ?? TOWNIE_CAPS.maxPackagesPerRun,
      maxPackageBytes: options.caps?.maxPackageBytes ?? TOWNIE_CAPS.maxPackageBytes,
      maxRunBytes: options.caps?.maxRunBytes ?? TOWNIE_CAPS.maxRunBytes
    }
  }

  isReady(): boolean {
    return this.enabled === true && isReadyTable(this.table)
  }

  /** Held preview metadata for guard.ts without touching any port on ctx. */
  heldPreview(): TownieHeldPreview | null {
    if (!this.held) return null
    return {
      previewId: this.held.previewId,
      snapshotId: this.held.snapshotId,
      scanId: this.held.scanId,
      madeAtMs: this.held.madeAtMs
    }
  }

  /** Current CC Inspector snapshot id, asked lazily inside the guard's stale check. */
  currentSnapshotId(request: unknown): string | null {
    const svc = getCcInspectorService(this.ctx)
    if (svc) {
      const st = svc.status()
      return st.status === 'ok' ? (st.snapshot?.snapshotId ?? null) : null
    }
    const port = this.ctx.ccInspector
    if (!port) return null
    const reqSnap =
      request && typeof request === 'object' && typeof (request as { snapshotId?: unknown }).snapshotId === 'string'
        ? (request as { snapshotId: string }).snapshotId
        : null
    const candidate = reqSnap ?? this.held?.snapshotId ?? null
    if (!candidate) return null
    return port.casPackages(candidate) !== null ? candidate : null
  }

  async state(): Promise<TownieState> {
    if (!this.isReady()) return NOT_READY_STATE
    await this.ctx.startupRecovery().catch(() => undefined)
    const lastEntryId = await newestUndoableTownieEntryId(this.ctx)
    return { ready: true, busy: this.busy, lastEntryId }
  }

  cancel(): { status: 'not-ready' | 'cancelled' | 'nothing-running' } {
    if (!this.isReady()) return { status: 'not-ready' }
    if (!this.activeCancel || this.activeCancel.signal.aborted) {
      return { status: 'nothing-running' }
    }
    this.activeCancel.abort()
    return { status: 'cancelled' }
  }

  /** Read-only preview (§5.2.5): concurrency 2, cancellable, writes nothing and runs no cleanup. */
  async preview(req: TownieRequests['towniefix:preview']): Promise<TownieAnswer<TowniePreview>> {
    if (!this.isReady()) return NOT_READY
    if (this.busy) return { ok: false, refusal: { why: 'busy' } }

    // Claim the lock and the cancel handle before the first await, so a concurrent apply or preview sees busy.
    const controller = new AbortController()
    this.busy = true
    this.activeCancel = controller
    try {
      let recovered = false
      try {
        recovered = (await this.ctx.startupRecovery()).status === 'finished'
      } catch {
        recovered = false
      }
      if (controller.signal.aborted) return { ok: false, refusal: { why: 'cancelled' } }
      if (!recovered) return { ok: false, refusal: { why: 'recovering' } }

      const scan = this.ctx.session.scan
      const savedFolder = await readSavedFolderPath(this.ctx.paths.stateDir)
      if (controller.signal.aborted) return { ok: false, refusal: { why: 'cancelled' } }
      if (!scan || !savedFolder || !sameFolder(scan.folder.path, savedFolder)) {
        return { ok: false, refusal: { why: 'stale' } }
      }
      const ccPort = this.ctx.ccInspector
      if (!ccPort) return { ok: false, refusal: { why: 'stale' } }

      const pkgs = ccPort.casPackages(req.snapshotId, req.packageIds)
      if (pkgs === null) return { ok: false, refusal: { why: 'stale' } }
      const ea = ccPort.eaIndex(req.snapshotId)

      const modsDir = join(scan.folder.path, 'Mods')
      type ItemOutcome =
        | { kind: 'change'; file: TownieFile; held: HeldPreviewFile }
        | { kind: 'skip'; packageId: string; relPath: RelPath; why: TownieSkip }

      const outcomes: Array<ItemOutcome | undefined> = new Array(pkgs.length)
      let cursor = 0
      let eligibleCount = 0
      let eligibleBytes = 0
      let capReached = false

      const worker = async (): Promise<void> => {
        for (;;) {
          if (controller.signal.aborted || capReached) return
          const idx = cursor
          if (idx >= pkgs.length) return
          cursor += 1
          const pkg = pkgs[idx]!
          const evaluated = await this.evaluateForPreview(modsDir, pkg, ea)
          if (controller.signal.aborted) return
          outcomes[idx] = evaluated
          if (evaluated.kind === 'change') {
            eligibleCount += 1
            eligibleBytes += evaluated.file.bytes
            if (eligibleCount >= this.caps.maxPackagesPerRun || eligibleBytes >= this.caps.maxRunBytes) {
              capReached = true
            }
          }
        }
      }

      const workers = Math.min(PREVIEW_CONCURRENCY, pkgs.length)
      await Promise.all(Array.from({ length: workers }, () => worker()))

      if (controller.signal.aborted) {
        return { ok: false, refusal: { why: 'cancelled' } }
      }
      // Verify the scan and snapshot did not move while preview read files.
      if (this.ctx.session.scan?.id !== scan.id || ccPort.casPackages(req.snapshotId) === null) {
        return { ok: false, refusal: { why: 'stale' } }
      }

      const files: TownieFile[] = []
      const heldFiles: HeldPreviewFile[] = []
      const leftAlone: TownieLeftAlone[] = []
      let totalBytes = 0
      let more = false

      for (let i = 0; i < pkgs.length; i += 1) {
        const res = outcomes[i]
        if (!res) {
          more = true
          break
        }
        if (res.kind === 'skip') {
          if (res.why !== 'not-cas') {
            leftAlone.push({ packageId: res.packageId, relPath: res.relPath, why: res.why })
          }
          continue
        }
        const wouldExceedCount = files.length >= this.caps.maxPackagesPerRun
        const wouldExceedBytes =
          (files.length > 0 && totalBytes + res.file.bytes > this.caps.maxRunBytes) ||
          res.file.bytes > this.caps.maxRunBytes
        if (wouldExceedCount || wouldExceedBytes) {
          more = true
          break
        }
        files.push(res.file)
        heldFiles.push(res.held)
        totalBytes += res.file.bytes
      }

      const previewId = this.ctx.newId()
      const madeAtMs = this.ctx.clock.now().getTime()
      this.held = {
        previewId,
        snapshotId: req.snapshotId,
        scanId: scan.id,
        madeAtMs,
        files: heldFiles,
        totalBytes
      }

      return {
        ok: true,
        value: {
          previewId,
          snapshotId: req.snapshotId,
          files,
          leftAlone,
          more,
          bytes: totalBytes
        }
      }
    } finally {
      // Release only what this call still owns.
      if (this.activeCancel === controller) {
        this.activeCancel = null
        this.busy = false
      }
    }
  }

  private async evaluateForPreview(
    modsDir: string,
    pkg: { packageId: string; relPath: RelPath; bytes: number },
    ea: EaCheck
  ): Promise<
    | { kind: 'change'; file: TownieFile; held: HeldPreviewFile }
    | { kind: 'skip'; packageId: string; relPath: RelPath; why: TownieSkip }
  > {
    const check = await checkModFile(modsDir, pkg.relPath)
    if (check.status === 'link') {
      const why = mayPatch({ relPath: pkg.relPath, link: true, bytes: 0, file: null, table: this.table }) ?? 'link'
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why }
    }
    if (check.status === 'missing') {
      const why = mayPatch({ relPath: pkg.relPath, link: false, bytes: 0, file: null, table: this.table }) ?? 'unreadable'
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why }
    }

    // Check helper-folder and size cap before reading any bytes into memory.
    const pre = mayPatch({ relPath: pkg.relPath, link: false, bytes: check.bytes, file: null, table: this.table })
    if (pre === 'helper-folder' || pre === 'too-big') {
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why: pre }
    }
    if (check.bytes > this.caps.maxPackageBytes) {
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why: 'too-big' }
    }

    const raw = await readBoundedFile(check.fullPath, this.caps.maxPackageBytes)
    if (raw === null) {
      const why = mayPatch({ relPath: pkg.relPath, link: false, bytes: check.bytes, file: null, table: this.table }) ?? 'unreadable'
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why }
    }

    const facts = safeFacts(this.engine, raw, ea, this.table)
    const skip = mayPatch({ relPath: pkg.relPath, link: false, bytes: raw.byteLength, file: facts, table: this.table })
    if (skip !== null) {
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why: skip }
    }

    const items = facts ? countPartsToChange(facts, this.table) : 0
    if (items < 1) {
      return { kind: 'skip', packageId: pkg.packageId, relPath: pkg.relPath, why: 'already-off' }
    }

    const sha256 = sha256Bytes(raw)
    return {
      kind: 'change',
      file: { packageId: pkg.packageId, relPath: pkg.relPath, bytes: raw.byteLength, items },
      held: { packageId: pkg.packageId, relPath: pkg.relPath, bytes: raw.byteLength, mtimeMs: check.mtimeMs, sha256 }
    }
  }

  /** Clears `state/towniefix.json` and retries once on a non-done gate result so a transient failure does not stick. */
  private async clearPendingNote(): Promise<boolean> {
    const first = await writePendingEntryId(this.ctx, null)
    if (first.status === 'done') return true
    const retry = await writePendingEntryId(this.ctx, null)
    return retry.status === 'done'
  }

  /**
   * Clears this run's staged copies, then the pending note. The note stays when cleanup failed, so the next run's
   * clearOldStaging retries it instead of leaving an orphaned patched/ folder behind.
   */
  private async settleStaging(entryId: string): Promise<void> {
    const cleared = await clearStagedIfAllowed(this.ctx, entryId)
    if (cleared || !(await patchedDirExists(this.ctx.paths.holdingDir, entryId))) {
      await this.clearPendingNote()
    }
  }

  /**
   * Apply (§5.2.6): called inside oneAtATime(ctx) ONLY after refusalBeforeChange(deps) returned null.
   */
  async apply(req: TownieRequests['towniefix:apply']): Promise<TownieOutcome> {
    const held = this.held
    const scan = this.ctx.session.scan
    if (!held || !scan || held.previewId !== req.previewId || held.snapshotId !== req.snapshotId || held.scanId !== scan.id) {
      return { ok: false, refusal: { why: 'stale' } }
    }
    if (held.files.length === 0) {
      return { ok: false, refusal: { why: 'nothing-to-do' } }
    }

    // Step 1 (early read-only checks): game state, GPU job / busy.
    let game: 'running' | 'not-running' | 'unknown'
    try {
      const g = await this.ctx.gameState()
      game = g === 'running' || g === 'not-running' ? g : 'unknown'
    } catch {
      game = 'unknown'
    }
    if (game === 'running') return { ok: false, refusal: { why: 'game-running' } }
    if (game !== 'not-running') return { ok: false, refusal: { why: 'game-state-unknown' } }

    let gpuRunning = true
    try {
      gpuRunning = this.ctx.gpuJobRunning() !== false
    } catch {
      gpuRunning = true
    }
    if (gpuRunning || this.busy) {
      return { ok: false, refusal: { why: 'busy' } }
    }

    const folderPath = scan.folder.path
    const modsDir = join(folderPath, 'Mods')
    const ea = this.ctx.ccInspector ? this.ctx.ccInspector.eaIndex(held.snapshotId) : ({ state: 'unavailable' } as const)

    const controller = new AbortController()
    this.busy = true
    this.activeCancel = controller
    let folderWriteStarted = false
    let pendingEntryId: string | null = null
    let changedDisk = false
    let dropScan = false

    try {
      await beginFolderWrite(this.ctx, folderPath)
      folderWriteStarted = true

      // Step 2 (Amendment 5): reclaim space from undone runs before checking room for new staging.
      await clearOldStaging(this.ctx)
      if (controller.signal.aborted) {
        return { ok: false, refusal: { why: 'cancelled' } }
      }

      const neededBytes = TOWNIE_CAPS.spaceFactor * held.totalBytes
      const availableBytes = await this.getFreeBytes(this.ctx.paths.holdingDir)
      if (controller.signal.aborted) {
        return { ok: false, refusal: { why: 'cancelled' } }
      }
      if (availableBytes === null || availableBytes < neededBytes) {
        return { ok: false, refusal: { why: 'no-space' } }
      }

      const entryId = this.ctx.newId()
      const noted = await writePendingEntryId(this.ctx, entryId)
      if (noted.status === 'refused') {
        return { ok: false, refusal: { why: 'fix', refusal: { why: 'gate', refusal: noted.refusal } } }
      }
      if (noted.status !== 'done') {
        return { ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } }
      }
      pendingEntryId = entryId

      // Step 3: one file at a time — re-read, hash, facts, mayPatch, patch, stage, read back, verify, acceptStaged.
      const staged: StagedFile[] = []
      const leftAlone: TownieLeftAlone[] = []
      let totalItems = 0
      const total = held.files.length

      for (let i = 0; i < total; i += 1) {
        if (controller.signal.aborted) break
        const file = held.files[i]!
        this.ctx.emit({ task: 'townie-fix', stage: 'checking', done: i, total })

        const check = await checkModFile(modsDir, file.relPath)
        if (check.status === 'link') {
          const why = mayPatch({ relPath: file.relPath, link: true, bytes: 0, file: null, table: this.table }) ?? 'link'
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why })
          continue
        }
        if (check.status === 'missing') {
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }
        if (check.bytes !== file.bytes || check.mtimeMs !== file.mtimeMs) {
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }

        const origBytes = await readBoundedFile(check.fullPath, this.caps.maxPackageBytes)
        if (origBytes === null) {
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'unreadable' })
          continue
        }
        const origSha256 = sha256Bytes(origBytes)
        if (origBytes.byteLength !== file.bytes || origSha256 !== file.sha256) {
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }

        const facts = safeFacts(this.engine, origBytes, ea, this.table)
        const skip = mayPatch({
          relPath: file.relPath,
          link: false,
          bytes: origBytes.byteLength,
          file: facts,
          table: this.table
        })
        if (skip !== null) {
          if (skip !== 'not-cas') leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: skip })
          continue
        }

        if (controller.signal.aborted) break
        this.ctx.emit({ task: 'townie-fix', stage: 'copying', done: i, total })

        const patched = safePatch(this.engine, origBytes, this.table)
        if (!patched.ok) {
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }

        const put = await stagePatchedFile(this.ctx, entryId, file.relPath, patched.data)
        if (!put.ok) {
          await removeStagedFileIfAllowed(this.ctx, entryId, file.relPath)
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }

        if (controller.signal.aborted) break
        this.ctx.emit({ task: 'townie-fix', stage: 'verifying', done: i, total })

        // Read the staged copy back from disk before verifying (§5.2.4, §5.2.6 item 3).
        const stagedCap = Math.max(this.caps.maxPackageBytes, patched.data.byteLength)
        const stagedOnDisk = await readBoundedFile(put.path, stagedCap)
        if (stagedOnDisk === null) {
          await removeStagedFileIfAllowed(this.ctx, entryId, file.relPath)
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }
        const stagedSha256 = sha256Bytes(stagedOnDisk)
        const report = safeVerify(this.engine, origBytes, stagedOnDisk, this.table)
        if (!acceptStaged(report) || patched.items !== report.expected || stagedSha256 === origSha256) {
          await removeStagedFileIfAllowed(this.ctx, entryId, file.relPath)
          leftAlone.push({ packageId: file.packageId, relPath: file.relPath, why: 'changed' })
          continue
        }

        staged.push({
          packageId: file.packageId,
          relPath: file.relPath,
          modsPath: check.fullPath,
          origBytes: origBytes.byteLength,
          origSha256,
          stagedPath: put.path,
          stagedBytes: stagedOnDisk.byteLength,
          stagedSha256,
          items: patched.items
        })
        totalItems += patched.items
        this.ctx.emit({ task: 'townie-fix', stage: 'verifying', done: i + 1, total })
      }

      // Step 4: cancelled or nothing left to apply -> clean up staging & pending note.
      if (controller.signal.aborted) {
        await this.settleStaging(entryId)
        return { ok: false, refusal: { why: 'cancelled' } }
      }
      if (staged.length === 0) {
        await this.settleStaging(entryId)
        return { ok: false, refusal: { why: 'nothing-to-do' } }
      }

      // Step 5: runAction is no longer cancellable (§3.3).
      this.activeCancel = null
      await this.runCopyBeforeChange(this.ctx, folderPath)

      const steps: PlannedStep[] = []
      for (const f of staged) {
        const origDest = originalFilePath(this.ctx.paths.holdingDir, entryId, f.relPath)
        if (!origDest) {
          await this.settleStaging(entryId)
          return { ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } }
        }
        steps.push(
          { kind: 'move', from: f.modsPath, to: origDest, expect: { bytes: f.origBytes, sha256: f.origSha256 } },
          { kind: 'move', from: f.stagedPath, to: f.modsPath, expect: { bytes: f.stagedBytes, sha256: f.stagedSha256 } }
        )
      }

      const plan: ActionPlan = {
        entryId,
        action: 'townie-fix',
        summary: formatSummary(totalItems, staged.length),
        origin: { by: 'fix' },
        folderPath,
        groupId: null,
        groupLabel: null,
        hasScript: false,
        steps
      }

      let outcome: FixOutcome
      try {
        outcome = await this.ctx.safety.runAction(plan, (progress) => this.ctx.emit(progress))
      } catch {
        outcome = { status: 'refused', refusal: { why: 'not-started' } }
      }

      // Step 6: settle staging, pending note, and any partial stop.
      if (outcome.status === 'refused') {
        await this.settleStaging(entryId)
        return { ok: false, refusal: { why: 'fix', refusal: outcome.refusal } }
      }

      if (outcome.status === 'done') {
        // The journal entry now owns the holding folder; remove nothing from holding.
        await this.clearPendingNote()
        this.held = null
        changedDisk = true
        dropScan = true
        return {
          ok: true,
          status: 'done',
          entry: outcome.entry,
          files: staged.length,
          items: totalItems,
          leftAlone
        }
      }

      // stopped-part-way: undo at once (§2.1 rule 10, §5.2.6 item 6).
      changedDisk = true
      this.held = null
      let undoOutcome: FixOutcome | null = null
      try {
        undoOutcome = await this.ctx.safety.undo(entryId, (progress) => this.ctx.emit(progress))
      } catch {
        undoOutcome = null
      }

      if (undoOutcome?.status === 'done' && undoOutcome.entry.status === 'undone') {
        await this.settleStaging(entryId)
        return { ok: false, refusal: { why: 'stopped-put-back' } }
      }

      await this.clearPendingNote()
      dropScan = true
      const attentionEntry =
        undoOutcome && (undoOutcome.status === 'done' || undoOutcome.status === 'stopped-part-way')
          ? undoOutcome.entry
          : outcome.entry
      return {
        ok: true,
        status: 'needs-attention',
        entry: attentionEntry,
        files: staged.length,
        items: totalItems,
        leftAlone
      }
    } catch {
      if (pendingEntryId !== null && !changedDisk) {
        await this.settleStaging(pendingEntryId).catch(() => {})
      }
      return { ok: false, refusal: { why: 'fix', refusal: { why: 'not-started' } } }
    } finally {
      if (this.activeCancel === controller) this.activeCancel = null
      this.busy = false
      if (folderWriteStarted) {
        endFolderWrite(this.ctx, folderPath, changedDisk)
      }
      if (dropScan) {
        const current = this.ctx.session.scan
        if (current && sameFolder(current.folder.path, folderPath)) {
          this.ctx.session.scan = null
        }
      }
    }
  }
}
