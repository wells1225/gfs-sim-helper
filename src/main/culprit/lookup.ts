// Package index lookup for Crash-to-Culprit v2 (docs/plan/v0.9.0-core-bundle.md §5.1.2).
// Reads each package's index only (never a resource body), keeps only the probes that matched, and gives up cleanly
// on the time cap. Opens files read-only through the CC Inspector reader; writes nothing, not even a cache file.
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { IsoTime, RelPath, Sha256 } from '../../shared/model.ts'
import { mapWithReaderLimit, scanPackageIndexFromHandle, withPackageFile } from '../ccinspector/package/reader.ts'

/** One thing to look for: an instance, optionally only under one resource type. `id` names the clue it came from. */
export interface Probe {
  id: string
  instance: bigint
  type: number | null
}

export interface LookupPackage {
  relPath: RelPath
  bytes: number
  modifiedAt: IsoTime
  sha256?: Sha256
}

export interface LookupInput {
  modsDir: string
  packages: readonly LookupPackage[]
  probes: readonly Probe[]
}

export interface LookupOptions {
  now?: () => number
  startedAt?: number // when the time budget began; defaults to now() at the call
  concurrency?: number
}

/**
 * - `done`: every package was read or skipped. `matches` holds only packages where some probe matched.
 * - `out-of-time`: the cap was hit, so nothing can be proved "exactly one" and no match is returned.
 * - `uncertain`: packages the game may still load but that were not read (too many entries, could not be opened).
 *   A key held by one of them would make a match ambiguous, so the pipeline treats them as unknown holders.
 */
export type LookupResult =
  | {
      status: 'done'
      matches: Map<RelPath, Set<string>>
      packagesRead: number
      packagesSkipped: number
      uncertain: number
    }
  | { status: 'out-of-time'; packagesRead: number; packagesSkipped: number }

type PackageOutcome = { kind: 'read'; matched: Set<string> } | { kind: 'skipped'; uncertain: boolean }

const MAX_CACHE_ENTRIES = 50_000
/** Session-only memo of match results, keyed by probe set, path, size and date. Never written to disk. */
const sessionCache = new Map<string, PackageOutcome>()

export function clearLookupCache(): void {
  sessionCache.clear()
}

function probeSignature(probes: readonly Probe[]): string {
  const canonical = probes
    .map((p) => `${p.id}=${p.type ?? '*'}/${p.instance}`)
    .sort()
    .join(',')
  return createHash('sha256').update(canonical).digest('hex')
}

function normalizeRootKey(modsDir: string): string {
  const resolved = resolve(modsDir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function cacheKey(signatureHash: string, modsDirKey: string, pkg: LookupPackage): string {
  return `${signatureHash}\n${modsDirKey}\n${pkg.relPath.toLowerCase()}|${pkg.bytes}|${pkg.modifiedAt}|${pkg.sha256 ?? ''}`
}

function remember(key: string, outcome: PackageOutcome): void {
  if (sessionCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sessionCache.keys().next()
    if (!oldest.done) sessionCache.delete(oldest.value)
  }
  sessionCache.set(key, outcome)
}

const MAX_UINT64 = 0xffffffffffffffffn

interface IndexedProbe {
  id: string
  instHigh: number
  type: number | null
}

async function readOne(
  fullPath: string,
  byInstLow: ReadonlyMap<number, readonly IndexedProbe[]>
): Promise<PackageOutcome> {
  const opened = await withPackageFile(fullPath, async (fh) => {
    const matched = new Set<string>()
    const index = await scanPackageIndexFromHandle(
      fh,
      (type, _group, instHigh, instLow) => {
        const candidates = byInstLow.get(instLow)
        if (!candidates) return
        for (const probe of candidates) {
          if (probe.instHigh === instHigh && (probe.type === null || probe.type === type)) {
            matched.add(probe.id)
          }
        }
      },
      CORE_CAPS.maxIndexEntries
    )
    if (index.status !== 'ok') {
      // A broken or wrong-game package does not load in the game, so it holds nothing. One with too many entries
      // or that could not be read may still load: its contents are unknown.
      return { kind: 'skipped', uncertain: index.status === 'too-big' || index.status === 'unreadable' } as const
    }
    return { kind: 'read', matched } as const
  })
  return opened.ok ? opened.value : { kind: 'skipped', uncertain: true }
}

/** Looks the probes up in every package's index, within CORE_CAPS.maxLookupMs. */
export async function lookUpProbes(input: LookupInput, options: LookupOptions = {}): Promise<LookupResult> {
  const now = options.now ?? Date.now
  const startedAt = options.startedAt ?? now()
  const outOfTime = (): boolean => now() - startedAt > CORE_CAPS.maxLookupMs

  const byInstLow = new Map<number, IndexedProbe[]>()
  for (const probe of input.probes) {
    if (probe.instance < 0n || probe.instance > MAX_UINT64) continue
    const instLow = Number(probe.instance & 0xffffffffn)
    const instHigh = Number((probe.instance >> 32n) & 0xffffffffn)
    const entry: IndexedProbe = { id: probe.id, instHigh, type: probe.type }
    const list = byInstLow.get(instLow)
    if (list) list.push(entry)
    else byInstLow.set(instLow, [entry])
  }
  const signature = probeSignature(input.probes)
  const modsDirKey = normalizeRootKey(input.modsDir)

  const stop = new AbortController()
  let timedOut = false
  const outcomes = await mapWithReaderLimit(
    input.packages,
    async (pkg) => {
      if (outOfTime()) {
        timedOut = true
        stop.abort()
        return undefined
      }
      const key = cacheKey(signature, modsDirKey, pkg)
      const cached = sessionCache.get(key)
      if (cached) return cached
      const outcome = await readOne(join(input.modsDir, ...pkg.relPath.split('/')), byInstLow)
      if (outOfTime()) {
        timedOut = true
        stop.abort()
        return undefined
      }
      if (!(outcome.kind === 'skipped' && outcome.uncertain)) {
        remember(key, outcome)
      }
      return outcome
    },
    { signal: stop.signal, ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}) }
  )

  let packagesRead = 0
  let packagesSkipped = 0
  let uncertain = 0
  const matches = new Map<RelPath, Set<string>>()
  outcomes.forEach((outcome, i) => {
    if (!outcome) return
    if (outcome.kind === 'skipped') {
      packagesSkipped += 1
      if (outcome.uncertain) uncertain += 1
      return
    }
    packagesRead += 1
    if (outcome.matched.size > 0) matches.set(input.packages[i]!.relPath, outcome.matched)
  })

  if (timedOut || outcomes.some((o) => o === undefined)) {
    return { status: 'out-of-time', packagesRead, packagesSkipped }
  }
  return { status: 'done', matches, packagesRead, packagesSkipped, uncertain }
}
