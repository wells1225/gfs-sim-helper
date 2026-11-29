// The disk facts admit.ts decides on, read once per start: lstat (so a link at the file itself is seen as a link,
// not followed) and a streamed SHA-256.
import { lstat } from 'node:fs/promises'
import { sha256File } from '../../fs-read.ts'
import type { FileFacts } from './admit-types.ts'

export async function readFileFacts(path: string): Promise<FileFacts | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile()) return { isFile: false, links: info.nlink, bytes: info.size, sha256: '' }
    const sha256 = await sha256File(path)
    const after = await lstat(path)
    if (!after.isFile() || after.size !== info.size || after.mtimeMs !== info.mtimeMs) return null
    return { isFile: true, links: info.nlink, bytes: info.size, sha256 }
  } catch {
    return null
  }
}
