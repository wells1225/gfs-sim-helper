import { readdir, realpath, stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import type { FileHash, Inventory, IsoTime, ModFile, Progress, RelPath, Sha256 } from '../../shared/model.ts'
import { sha256File } from '../fs-read.ts'
import type { OnProgress } from '../ports.ts'
import { readCurseForge } from './curseforge.ts'
import { readDbpfIndex, readDbpfSummary } from './dbpf.ts'
import { assignGroups } from './groups.ts'
import type { UngroupedModFile } from './groups.ts'
import { readResourceCfg } from './resource-cfg.ts'
import { listScriptEntries, type ScriptCheckBudget } from './scripts.ts'

export { readCurseForge } from './curseforge.ts'
export { readDbpfIndex } from './dbpf.ts'
export { readResourceCfg } from './resource-cfg.ts'
export { listScriptEntries } from './scripts.ts'

const STAT_CONCURRENCY = 32
const MAX_CONCURRENCY = 8
const MAX_SCRIPT_CONCURRENCY = 2
export const LARGE_HASH_BYTES = 64 * 1024 * 1024
const MAX_LARGE_HASH_CONCURRENCY = 2
const MAX_SCAN_SCRIPT_CHECK_BYTES = 256 * 1024 * 1024
const PROGRESS_INTERVAL_MS = 100
const ARCHIVE_EXTENSIONS = new Set(['.zip', '.rar', '.7z'])

export interface Semaphore {
  run<T>(task: () => Promise<T>): Promise<T>
}

export function createSemaphore(maxConcurrent: number): Semaphore {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError(`maxConcurrent must be a positive integer, got ${maxConcurrent}`)
  }
  let active = 0
  const waiters: (() => void)[] = []

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active >= maxConcurrent) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve)
        })
      } else {
        active += 1
      }
      try {
        return await task()
      } finally {
        const next = waiters.shift()
        if (next) {
          next()
        } else {
          active -= 1
        }
      }
    }
  }
}

interface DiscoveredFile {
  fullPath: string
  relPath: RelPath
  depth: number
  bytes: number
  modifiedAt: IsoTime
  kind: ModFile['kind']
}

function errorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function normalizePathKey(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = normalizePathKey(targetPath)
  const normRoot = normalizePathKey(rootPath).replace(/[\\/]+$/, '')
  return normTarget === normRoot || normTarget.startsWith(normRoot + sep)
}

function classifyKind(fileName: string): ModFile['kind'] {
  const ext = extname(fileName).toLowerCase()
  if (ext === '.package') return 'package'
  if (ext === '.ts4script') return 'script'
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'archive'
  return 'other'
}

function compareRelPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export async function buildInventory(input: {
  modsDir: string
  curseForgeInstanceFile: string | null
  onProgress?: OnProgress
  largeHashBytes?: number
  hashFile?: (filePath: string) => Promise<Sha256>
}): Promise<Inventory> {
  const { modsDir, curseForgeInstanceFile, onProgress } = input
  const largeHashBytes = input.largeHashBytes ?? LARGE_HASH_BYTES
  const hashFileImpl = input.hashFile ?? sha256File

  let modsStat
  try {
    modsStat = await stat(modsDir)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        modsDir,
        modsDirState: 'missing',
        files: [],
        groups: [],
        resourceCfg: { status: 'missing' },
        curseForge: await readCurseForge(curseForgeInstanceFile),
        skipped: []
      }
    }
    return {
      modsDir,
      modsDirState: 'present',
      files: [],
      groups: [],
      resourceCfg: { status: 'unreadable', detail: formatError(err) },
      curseForge: await readCurseForge(curseForgeInstanceFile),
      skipped: [{ relPath: '', detail: formatError(err) }]
    }
  }

  if (!modsStat.isDirectory()) {
    return {
      modsDir,
      modsDirState: 'missing',
      files: [],
      groups: [],
      resourceCfg: { status: 'missing' },
      curseForge: await readCurseForge(curseForgeInstanceFile),
      skipped: []
    }
  }

  const [resourceCfg, curseForge, modsRealRoot] = await Promise.all([
    readResourceCfg(modsDir),
    readCurseForge(curseForgeInstanceFile),
    realpath(modsDir).catch(() => resolve(modsDir))
  ])

  let lastProgressAt = -Infinity
  const emitProgress = (progress: Progress, force = false): void => {
    if (!onProgress) return
    const now = performance.now()
    if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return
    lastProgressAt = now
    onProgress(progress)
  }

  const discovered: DiscoveredFile[] = []
  const skipped: { relPath: RelPath; detail: string }[] = []
  const visitedDirs = new Set<string>([normalizePathKey(modsRealRoot)])

  emitProgress({ task: 'scan', stage: 'counting', done: 0, total: null }, true)

  const pendingLinks: { fullPath: string; relPath: RelPath; depth: number }[] = []

  async function visitLink(fullPath: string, relPath: RelPath, depth: number): Promise<void> {
    let targetReal: string
    try {
      targetReal = await realpath(fullPath)
    } catch (err) {
      skipped.push({ relPath, detail: formatError(err) })
      return
    }

    if (!isInsideRoot(targetReal, modsRealRoot)) {
      skipped.push({ relPath, detail: 'Link points outside Mods folder' })
      return
    }

    let info
    try {
      info = await stat(fullPath)
    } catch (err) {
      skipped.push({ relPath, detail: formatError(err) })
      return
    }

    if (info.isDirectory()) {
      const dirKey = normalizePathKey(targetReal)
      if (visitedDirs.has(dirKey)) return
      visitedDirs.add(dirKey)
      await walk(fullPath, relPath, depth + 1)
    } else if (info.isFile()) {
      discovered.push({
        fullPath,
        relPath,
        depth,
        bytes: info.size,
        modifiedAt: info.mtime.toISOString(),
        kind: classifyKind(fullPath)
      })
      emitProgress({ task: 'scan', stage: 'counting', done: discovered.length, total: null })
    }
  }

  async function walk(dirPath: string, relDir: string, depth: number): Promise<void> {
    let entries
    try {
      entries = await readdir(dirPath, { withFileTypes: true })
    } catch (err) {
      skipped.push({ relPath: relDir, detail: formatError(err) })
      return
    }

    const fileEntries: { fullPath: string; relPath: RelPath; name: string }[] = []
    const nonFileEntries: { fullPath: string; relPath: RelPath; isSymbolicLink: boolean }[] = []

    for (const entry of entries) {
      if (depth === 0 && entry.name.toLowerCase() === 'resource.cfg') {
        continue
      }

      const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`
      const fullPath = join(dirPath, entry.name)

      if (entry.isSymbolicLink()) {
        nonFileEntries.push({ fullPath, relPath, isSymbolicLink: true })
      } else if (entry.isDirectory()) {
        nonFileEntries.push({ fullPath, relPath, isSymbolicLink: false })
      } else if (entry.isFile()) {
        fileEntries.push({ fullPath, relPath, name: entry.name })
      }
    }

    for (let i = 0; i < fileEntries.length; i += STAT_CONCURRENCY) {
      const batch = fileEntries.slice(i, i + STAT_CONCURRENCY)
      const results = await Promise.allSettled(batch.map((file) => stat(file.fullPath)))
      for (let j = 0; j < batch.length; j += 1) {
        const file = batch[j]!
        const result = results[j]!
        if (result.status === 'rejected') {
          skipped.push({ relPath: file.relPath, detail: formatError(result.reason) })
          continue
        }
        const info = result.value
        if (!info.isFile()) {
          continue
        }

        discovered.push({
          fullPath: file.fullPath,
          relPath: file.relPath,
          depth,
          bytes: info.size,
          modifiedAt: info.mtime.toISOString(),
          kind: classifyKind(file.name)
        })
        emitProgress({ task: 'scan', stage: 'counting', done: discovered.length, total: null })
      }
    }

    for (const entry of nonFileEntries) {
      if (entry.isSymbolicLink) {
        // Links wait until the whole real tree is walked, so a file is listed under its real path.
        pendingLinks.push({ fullPath: entry.fullPath, relPath: entry.relPath, depth })
        continue
      }

      let targetReal: string
      try {
        targetReal = await realpath(entry.fullPath)
      } catch (err) {
        skipped.push({ relPath: entry.relPath, detail: formatError(err) })
        continue
      }

      if (!isInsideRoot(targetReal, modsRealRoot)) {
        skipped.push({ relPath: entry.relPath, detail: 'Folder resolves outside Mods folder' })
        continue
      }

      const dirKey = normalizePathKey(targetReal)
      if (visitedDirs.has(dirKey)) continue
      visitedDirs.add(dirKey)
      await walk(entry.fullPath, entry.relPath, depth + 1)
    }
  }

  await walk(modsDir, '', 0)
  for (let i = 0; i < pendingLinks.length; i += 1) {
    const link = pendingLinks[i]!
    await visitLink(link.fullPath, link.relPath, link.depth)
  }

  discovered.sort((a, b) => compareRelPath(a.relPath, b.relPath))
  skipped.sort((a, b) => compareRelPath(a.relPath, b.relPath))

  const sizeCounts = new Map<number, number>()
  for (const item of discovered) {
    sizeCounts.set(item.bytes, (sizeCounts.get(item.bytes) ?? 0) + 1)
  }

  const total = discovered.length
  const ungrouped: UngroupedModFile[] = new Array(total)
  let nextIndex = 0
  let doneCount = 0
  let emittedModsStage = false

  const emitModsProgress = (force = false): void => {
    if (!onProgress) return
    const now = performance.now()
    if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return
    lastProgressAt = now
    emittedModsStage = true
    onProgress({ task: 'scan', stage: 'mods', done: doneCount, total })
  }

  const scriptCrcBudget: ScriptCheckBudget = {
    remainingOutputBytes: MAX_SCAN_SCRIPT_CHECK_BYTES,
    remainingInputBytes: MAX_SCAN_SCRIPT_CHECK_BYTES
  }
  const scriptSemaphore = createSemaphore(MAX_SCRIPT_CONCURRENCY)
  const largeHashSemaphore = createSemaphore(MAX_LARGE_HASH_CONCURRENCY)

  const workerCount = Math.min(MAX_CONCURRENCY, total)
  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex
      if (idx >= total) return
      nextIndex = idx + 1

      const item = discovered[idx]!
      const needsHash = (sizeCounts.get(item.bytes) ?? 0) > 1
      const hashItem = () =>
        maybeHash(item.fullPath, item.bytes, needsHash, largeHashBytes, largeHashSemaphore, hashFileImpl)

      let base: UngroupedModFile
      if (item.kind === 'package') {
        const dbpf = await readDbpfSummary(item.fullPath)
        const hash = await hashItem()
        base = {
          relPath: item.relPath,
          bytes: item.bytes,
          modifiedAt: item.modifiedAt,
          hash,
          depth: item.depth,
          kind: 'package',
          dbpf
        }
      } else if (item.kind === 'script') {
        const script = await scriptSemaphore.run(() =>
          listScriptEntries(item.fullPath, { crcBudget: scriptCrcBudget })
        )
        const hash = await hashItem()
        base = {
          relPath: item.relPath,
          bytes: item.bytes,
          modifiedAt: item.modifiedAt,
          hash,
          depth: item.depth,
          kind: 'script',
          script
        }
      } else if (item.kind === 'archive') {
        const hash = await hashItem()
        base = {
          relPath: item.relPath,
          bytes: item.bytes,
          modifiedAt: item.modifiedAt,
          hash,
          depth: item.depth,
          kind: 'archive'
        }
      } else {
        const hash = await hashItem()
        base = {
          relPath: item.relPath,
          bytes: item.bytes,
          modifiedAt: item.modifiedAt,
          hash,
          depth: item.depth,
          kind: 'other'
        }
      }

      ungrouped[idx] = base
      doneCount += 1
      emitModsProgress(false)
    }
  }

  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  }

  if (!emittedModsStage || doneCount === total) {
    emitModsProgress(true)
  }

  const { files, groups } = assignGroups(ungrouped, curseForge)

  return {
    modsDir,
    modsDirState: 'present',
    files,
    groups,
    resourceCfg,
    curseForge,
    skipped
  }
}

async function maybeHash(
  filePath: string,
  bytes: number,
  needed: boolean,
  largeHashBytes: number,
  largeHashSemaphore: Semaphore,
  hashFileImpl: (filePath: string) => Promise<Sha256>
): Promise<FileHash> {
  if (!needed) {
    return { status: 'not-needed' }
  }
  try {
    const sha256 =
      bytes >= largeHashBytes
        ? await largeHashSemaphore.run(() => hashFileImpl(filePath))
        : await hashFileImpl(filePath)
    return { status: 'hashed', sha256 }
  } catch (err) {
    return { status: 'unreadable', detail: formatError(err) }
  }
}
