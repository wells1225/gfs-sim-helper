import { readdir as nodeReaddir, stat as nodeStat } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_CAPS, type CloudFiles } from '../../shared/corebundle.ts'
import type { Inventory, SimsFolder } from '../../shared/model.ts'

const SAVE_NAME = /^Slot_[0-9a-f]{8}\.save$/i
const MAX_EXAMPLES = 3

export interface CloudStatInfo {
  isFile(): boolean
  size: number
  blocks: number
}

export interface CheckCloudInput {
  folder: SimsFolder
  inventory: Inventory
  platform?: NodeJS.Platform
  stat?: (filePath: string) => Promise<CloudStatInfo>
  readdir?: (dirPath: string) => Promise<string[]>
}

/**
 * Pillar 3 online-only file check (§5.3.2).
 * Runs only on Windows when the Sims folder is inside OneDrive. Uses stat() only — never opens or reads files.
 */
export async function checkCloudFiles(input: CheckCloudInput): Promise<CloudFiles> {
  try {
    const platform = input.platform ?? process.platform
    if (platform !== 'win32') {
      return { status: 'not-checked', why: 'not-windows' }
    }
    if (!input.folder.inOneDrive) {
      return { status: 'not-checked', why: 'not-in-onedrive' }
    }

    const statFn = input.stat ?? ((p: string) => nodeStat(p))
    const readdirFn = input.readdir ?? ((p: string) => nodeReaddir(p))

    const candidates: Array<{ relPath: string; fullPath: string }> = []

    // 1. Every Slot_*.save directly inside saves/
    let saveNames: string[] = []
    try {
      saveNames = await readdirFn(join(input.folder.path, 'saves'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
        throw err
      }
    }
    for (const name of [...saveNames].sort()) {
      if (candidates.length >= CORE_CAPS.cloudSampleFiles) break
      if (!SAVE_NAME.test(name)) continue
      candidates.push({
        relPath: `saves/${name}`,
        fullPath: join(input.folder.path, 'saves', name)
      })
    }

    // 2. Mods files >= cloudMinBytes, up to cloudSampleFiles total
    for (const file of input.inventory.files) {
      if (candidates.length >= CORE_CAPS.cloudSampleFiles) break
      if (file.bytes < CORE_CAPS.cloudMinBytes) continue
      const normalizedRel = file.relPath.replaceAll('\\', '/')
      candidates.push({
        relPath: `Mods/${normalizedRel}`,
        fullPath: join(input.folder.path, 'Mods', ...normalizedRel.split('/'))
      })
    }

    let sampled = 0
    let onlineOnly = 0
    const examples: string[] = []

    for (const candidate of candidates) {
      let info: CloudStatInfo
      try {
        info = await statFn(candidate.fullPath)
      } catch {
        continue
      }
      if (!info.isFile()) continue
      sampled += 1
      if (info.size >= CORE_CAPS.cloudMinBytes && info.blocks === 0) {
        onlineOnly += 1
        if (examples.length < MAX_EXAMPLES) {
          examples.push(candidate.relPath)
        }
      }
    }

    return {
      status: 'checked',
      sampled,
      onlineOnly,
      examples
    }
  } catch {
    return { status: 'not-checked', why: 'error' }
  }
}
