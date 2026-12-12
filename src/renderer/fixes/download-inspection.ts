import type { ModFile } from '../../shared/model.ts'

const MAX_ENTRIES = 1000
const MAX_DIRECTORY = 1024 * 1024
const MAX_NAME = 1024
const EOCD = 22

export interface DownloadInspection {
  name: string
  summary: string
  notes: string[]
  names: string[]
}

const leaf = (name: string) => name.replaceAll('\\', '/').split('/').at(-1)!.toLowerCase()
const display = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, '�').slice(0, MAX_NAME)

export function installedNames(files: ModFile[]): Set<string> {
  return new Set(files.map((file) => leaf(file.relPath)))
}

async function readPart(file: Blob, offset: number, size: number): Promise<DataView> {
  const bytes = await file.slice(offset, offset + size).arrayBuffer()
  if (bytes.byteLength !== size) throw new Error()
  return new DataView(bytes)
}

// Read only ZIP32 directory metadata. Never inflate, follow an entry path or run embedded code.
async function directory(file: Blob): Promise<{ names: string[]; notes: string[] }> {
  const tailSize = Math.min(file.size, 65535 + EOCD)
  const offset = file.size - tailSize
  const tail = await readPart(file, offset, tailSize)
  let end = tailSize - EOCD
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 || end + EOCD + tail.getUint16(end + 20, true) !== tailSize)
  )
    end--
  if (end < 0) throw new Error()
  const count = tail.getUint16(end + 10, true)
  const bytes = tail.getUint32(end + 12, true)
  const start = tail.getUint32(end + 16, true)
  if (
    tail.getUint32(end + 4, true) !== 0 ||
    tail.getUint16(end + 8, true) !== count ||
    count > MAX_ENTRIES ||
    bytes > MAX_DIRECTORY ||
    start + bytes !== offset + end
  )
    throw new Error()
  const data = await readPart(file, start, bytes)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const names: string[] = []
  const notes = new Set<string>()
  const seen = new Set<string>()
  let position = 0
  let expanded = 0
  for (let i = 0; i < count; i++) {
    if (position + 46 > bytes || data.getUint32(position, true) !== 0x02014b50) throw new Error()
    const length = data.getUint16(position + 28, true)
    const next = position + 46 + length + data.getUint16(position + 30, true) + data.getUint16(position + 32, true)
    if (next > bytes || !length || length > MAX_NAME) throw new Error()
    const name = decoder.decode(new Uint8Array(data.buffer, position + 46, length)).replaceAll('\\', '/')
    if (name.startsWith('/') || /[:\p{Cc}\p{Cf}]/u.test(name) || name.split('/').includes('..')) {
      notes.add('Unusual file paths or hidden characters. Check with the creator before opening.')
    }
    if ((data.getUint16(position + 8, true) & 1) !== 0) notes.add('Some files are encrypted.')
    if (data.getUint32(position + 38, true) >>> 28 === 10) notes.add('This archive lists a symbolic link.')
    expanded += data.getUint32(position + 24, true)
    if (expanded > 1024 ** 3) notes.add('This archive reports over 1 GB unpacked.')
    position = next
    if (name.endsWith('/')) continue
    if (seen.has(name.toLowerCase())) notes.add('Some entries share the same path.')
    seen.add(name.toLowerCase())
    if (/\.ts4script$/i.test(name)) {
      notes.add('Contains script mods. Check that you trust the creator.')
      if (name.split('/').length > 2) notes.add('A script may be too deep if unpacked as listed.')
    } else if (!/\.package$/i.test(name)) {
      notes.add('Includes files other than Sims packages or script mods.')
    }
    if (/\.(exe|msi|bat|cmd|ps1|vbs|js|lnk|scr|dll|com|hta)$/i.test(name.trimEnd())) {
      notes.add('Contains a program or shortcut. Do not run it.')
    }
    names.push(name)
  }
  if (position !== bytes) throw new Error()
  return { names, notes: [...notes] }
}

export async function inspectDownload(file: File, installed: Set<string> | null): Promise<DownloadInspection> {
  const name = display(file.name)
  try {
    let summary: string
    let names: string[]
    let notes: string[] = []
    if (/\.package$/i.test(file.name)) {
      const header = await readPart(file, 0, 96)
      summary =
        header.getUint32(0) === 0x44425046 && header.getUint32(4, true) === 2 && header.getUint32(8, true) === 1
          ? 'Matches a Sims 4 package header.'
          : 'The header does not match a Sims 4 package.'
      names = [file.name]
    } else if (/\.zip$/i.test(file.name)) {
      const listing = await directory(file)
      names = listing.names
      notes = listing.notes
      summary = `ZIP lists ${names.length} file${names.length === 1 ? '' : 's'}.`
    } else {
      return { name, summary: 'Choose a .package or .zip file.', names: [], notes: [] }
    }
    if (installed) {
      const matches = names.filter((item) => installed.has(leaf(item)))
      if (matches.length)
        notes.push(
          `Same name in your last check-up: ${matches.slice(0, 3).map(display).join(', ')}${matches.length > 3 ? '…' : ''}. The contents may differ.`
        )
    }
    return { name, summary, notes, names: names.slice(0, 30).map(display) }
  } catch {
    return {
      name,
      summary: 'Could not inspect this file. It may be damaged, too large or in an unsupported format.',
      notes: [],
      names: []
    }
  }
}
