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

    const saveCandidates: Array<{ relPath: string; fullPath: string }> = []
    const modCandidates: Array<{ relPath: string; fullPath: string }> = []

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
      if (saveCandidates.length >= CORE_CAPS.cloudSampleFiles) break
      if (!SAVE_NAME.test(name)) continue
      saveCandidates.push({
        relPath: `saves/${name}`,
        fullPath: join(input.folder.path, 'saves', name)
      })
    }

    // 2. Mods files >= cloudMinBytes
    for (const file of input.inventory.files) {
      if (modCandidates.length >= CORE_CAPS.cloudSampleFiles) break
      if (file.bytes < CORE_CAPS.cloudMinBytes) continue
      const normalizedRel = file.relPath.replaceAll('\\', '/')
      modCandidates.push({
        relPath: `Mods/${normalizedRel}`,
        fullPath: join(input.folder.path, 'Mods', ...normalizedRel.split('/'))
      })
    }

    // Reserve up to half of the sample cap for Mods so a large saves/ folder cannot starve Mods checks.
    const cap = CORE_CAPS.cloudSampleFiles
    const modsReserve = Math.min(modCandidates.length, Math.floor(cap / 2))
    const saveQuota = cap - modsReserve
    const pickedSaves = saveCandidates.slice(0, saveQuota)
    const pickedMods = modCandidates.slice(0, cap - pickedSaves.length)
    const candidates = [...pickedSaves, ...pickedMods]

    let sampled = 0
    let statFailures = 0
    let onlineOnly = 0
    const examples: string[] = []

    for (const candidate of candidates) {
      let info: CloudStatInfo
      try {
        info = await statFn(candidate.fullPath)
      } catch {
        statFailures += 1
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

    if (candidates.length > 0 && sampled === 0 && statFailures > 0) {
      return { status: 'not-checked', why: 'error' }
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
