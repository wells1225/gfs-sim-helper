import type { Scan } from '../../shared/model.ts'

export interface Checkpoint {
  at: string
  version: string | null
  switches: string | null
  groups: [string, string, string][]
}

export async function folderKey(path: string) {
  const bytes = new TextEncoder().encode(path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase())
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return 'working-v1-' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function checkpoint(scan: Scan): Checkpoint {
  const files = new Map<string, string[]>()
  for (const file of scan.inventory.files) {
    const entries = files.get(file.groupId) ?? []
    // Scan hashes are conditional on duplicate size, so use stable metadata across scans.
    entries.push(JSON.stringify([file.relPath, file.bytes, file.modifiedAt]))
    files.set(file.groupId, entries)
  }
  const options = scan.facts.options
  return {
    at: scan.at,
    version: scan.game?.version ?? null,
    switches: options.status === 'ok' ? 'Mods ' + options.mods + ', scripts ' + options.scriptMods : null,
    groups: scan.inventory.groups.map((g) => [
      g.id,
      g.label,
      JSON.stringify([g.curseForge?.fileId, files.get(g.id)?.sort()])
    ])
  }
}

export function parseCheckpoint(raw: string): Checkpoint {
  const data = JSON.parse(raw)
  if (
    typeof data?.at !== 'string' ||
    !Number.isFinite(Date.parse(data.at)) ||
    ![data.version, data.switches].every((x) => x === null || typeof x === 'string') ||
    !Array.isArray(data.groups) ||
    !data.groups.every((g: unknown) => Array.isArray(g) && g.length === 3 && g.every((x) => typeof x === 'string')) ||
    new Set(data.groups.map((g: string[]) => g[0])).size !== data.groups.length
  ) {
    throw new Error('Unreadable checkpoint')
  }
  return data
}

export function investigate(scan: Scan, before: Checkpoint, now: Checkpoint) {
  const previous = new Map(before.groups.map(([id, label, signature]) => [id, { label, signature }]))
  const evidence = new Map<string, Set<string>>()
  function add(id: string, reason: string) {
    const reasons = evidence.get(id) ?? new Set<string>()
    reasons.add(reason)
    evidence.set(id, reasons)
  }
  for (const finding of scan.findings) {
    if (finding.severity !== 'info') for (const id of finding.groupIds) add(id, finding.title)
  }
  if (scan.culprit?.status === 'done') {
    for (const hit of scan.culprit.hits) {
      if (new Date(hit.logFileModifiedAt).getTime() > Date.parse(before.at)) {
        add(
          hit.groupId,
          hit.match === 'named-in-log' ? 'Named in a newer error log' : 'Contains an item in a newer error log'
        )
      }
    }
  }
  const changed = now.groups.flatMap(([id, label, signature]) => {
    const old = previous.get(id)
    previous.delete(id)
    if (old?.signature === signature) return []
    return [{ id, label, change: old ? 'Changed' : 'Added', reasons: [...(evidence.get(id) ?? [])] }]
  })
  changed.sort((a, b) => b.reasons.length - a.reasons.length || a.label.localeCompare(b.label))
  return { changed, removed: Array.from(previous.values(), (g) => g.label) }
}
