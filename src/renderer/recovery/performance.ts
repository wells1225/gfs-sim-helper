import type { ModFile, Scan } from '../../shared/model.ts'

const MAX_FILES = 50_000
export const MAX_LIST_BYTES = 8 * 1024 * 1024
const FORMAT = 'sims-helper-mod-list-v1'

export function storageFacts(scan: Scan) {
  const duplicates = new Set(
    scan.findings
      .filter((issue) => issue.rule === 'duplicate-files')
      .flatMap((issue) => issue.fixes.flatMap((fix) => (fix.fix === 'set-aside-files' ? fix.files : [])))
  )
  const largest: ModFile[] = []
  let mods = 0,
    bytes = 0,
    duplicateBytes = 0,
    archiveBytes = 0
  for (const file of scan.inventory.files) {
    if (file.kind === 'archive') archiveBytes += file.bytes
    if (file.kind !== 'package' && file.kind !== 'script') continue
    mods++
    bytes += file.bytes
    if (duplicates.has(file.relPath)) duplicateBytes += file.bytes
    if (largest.length < 5 || file.bytes > largest[4]!.bytes) {
      largest.push(file)
      largest.sort((a, b) => b.bytes - a.bytes)
      if (largest.length > 5) largest.pop()
    }
  }
  return { mods, bytes, largest, duplicateBytes, archiveBytes }
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 1024 &&
    /\.(ts4script|package)$/i.test(value) &&
    !/[\\:\x00-\x1f]/.test(value) &&
    value.split('/').every((part) => part && part !== '..' && part !== '.')
  )
}

type Row = [string, number, string | null]
function inventoryRows(scan: Scan) {
  const rows: Row[] = []
  let size = 0
  const seen = new Set<string>()
  for (const file of scan.inventory.files) {
    if (file.kind !== 'package' && file.kind !== 'script') continue
    const path = file.relPath
    size += path.length
    if (rows.length >= MAX_FILES || size > MAX_LIST_BYTES || !validName(path) || seen.has(path.toLowerCase())) {
      throw new Error('This collection is too large or has unsupported file names.')
    }
    seen.add(path.toLowerCase())
    rows.push([path, file.bytes, file.hash.status === 'hashed' ? file.hash.sha256 : null])
  }
  return rows
}

export function exportModList(scan: Scan) {
  const list = JSON.stringify({
    format: FORMAT,
    incomplete: scan.inventory.skipped.length > 0,
    files: inventoryRows(scan)
  })
  if (new TextEncoder().encode(list).length > MAX_LIST_BYTES) throw new Error('List is too large')
  return list
}

export function compareModList(scan: Scan, text: string) {
  if (text.length > MAX_LIST_BYTES || new TextEncoder().encode(text).length > MAX_LIST_BYTES)
    throw new Error('List is too large')
  const raw = JSON.parse(text)
  if (
    raw?.format !== FORMAT ||
    typeof raw.incomplete !== 'boolean' ||
    !Array.isArray(raw.files) ||
    raw.files.length > MAX_FILES
  )
    throw new Error('Unrecognized mod list')
  const current = new Map(inventoryRows(scan).map((row) => [row[0].toLowerCase(), row]))
  const seen = new Set<string>()
  const missing: string[] = []
  const changed: string[] = []
  for (const row of raw.files) {
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      !validName(row[0]) ||
      !Number.isSafeInteger(row[1]) ||
      row[1] < 0 ||
      (row[2] !== null && (typeof row[2] !== 'string' || !/^[0-9a-f]{64}$/i.test(row[2])))
    ) {
      throw new Error('Malformed file record')
    }
    const name = row[0].toLowerCase()
    if (seen.has(name)) throw new Error('Duplicate file name')
    seen.add(name)
    const here = current.get(name)
    if (!here) missing.push(row[0])
    else if (here[1] !== row[1] || (here[2] && row[2] && here[2].toLowerCase() !== row[2].toLowerCase()))
      changed.push(row[0])
    current.delete(name)
  }
  return {
    missing,
    changed,
    added: [...current.values()].map((row) => row[0]),
    incomplete: raw.incomplete || scan.inventory.skipped.length > 0
  }
}
