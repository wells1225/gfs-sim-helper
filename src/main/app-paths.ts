import { dirname, join } from 'node:path'
import type { AppPaths } from './ports.ts'

export interface AppPathsInput {
  localAppData: string
  appData?: string | null
  desktopDir: string
  env?: Record<string, string | undefined>
}

const ONEDRIVE_ENV_KEYS = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'] as const

function lookupEnv(env: Record<string, string | undefined>, key: string): string | undefined {
  const direct = env[key]
  if (typeof direct === 'string' && direct.trim() !== '') {
    return direct.trim()
  }
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.trim() !== '') {
      return v.trim()
    }
  }
  return undefined
}

export function appPaths({ localAppData, appData, desktopDir, env = {} }: AppPathsInput): AppPaths {
  const dataDir = join(localAppData, 'SimsHelper')

  const seen = new Set<string>()
  const oneDriveRoots: string[] = []
  for (const key of ONEDRIVE_ENV_KEYS) {
    const value = lookupEnv(env, key)
    if (!value) continue
    const normalized = value.toLowerCase()
    if (seen.has(normalized)) continue
    seen.add(normalized)
    oneDriveRoots.push(value)
  }

  const trimmedAppData = typeof appData === 'string' ? appData.trim() : ''
  const curseForgeInstanceFile = trimmedAppData
    ? join(trimmedAppData, 'CurseForge', 'agent', 'GameInstances', 'AddonGameInstance.json')
    : null

  return {
    dataDir,
    backupsDir: join(dataDir, 'backups'),
    holdingDir: join(dataDir, 'holding'),
    journalDir: join(dataDir, 'journal'),
    stateDir: join(dataDir, 'state'),
    keyFile: join(dataDir, 'assist', 'key.bin'),
    oldSavesDir: join(dataDir, 'old-saves'),
    shareDir: join(dataDir, 'share'),
    saveCopiesDir: join(dataDir, 'save-copies'),
    desktopDir,
    oneDriveRoots,
    curseForgeInstanceFile
  }
}

export interface Studio3dPaths {
  addonDir: string // <dataDir>\addons\studio3d\, written only by the gate with reason 'addon'
  downloadsDir: string // <addonDir>\downloads\<file>.part, the only place the gate's append op works
  toolsDir: string // <addonDir>\tools\<componentId>\, verified binaries that get started
  libraryDir: string // <addonDir>\library\, CC0 materials and kits
  outboxDir: string // <addonDir>\outbox\<jobId>\, one job's inputs
  installedFile: string // <addonDir>\installed.json, written last: only a component listed there is installed
  projectsDir: string // <dataDir>\studio3d\projects\<projectId>\, her creations (reason 'state'); Remove never deletes these
  workDir: string // <localAppData>\SimsHelperWork\<jobId>\, outside dataDir, written by the sandboxed tool only
}

/** v0.6.0 3D Creator folders, derived from AppPaths so no AppPaths field changes. */
export function studio3dPaths(paths: Pick<AppPaths, 'dataDir'>): Studio3dPaths {
  const addonDir = join(paths.dataDir, 'addons', 'studio3d')
  return {
    addonDir,
    downloadsDir: join(addonDir, 'downloads'),
    toolsDir: join(addonDir, 'tools'),
    libraryDir: join(addonDir, 'library'),
    outboxDir: join(addonDir, 'outbox'),
    installedFile: join(addonDir, 'installed.json'),
    projectsDir: join(paths.dataDir, 'studio3d', 'projects'),
    workDir: join(dirname(paths.dataDir), 'SimsHelperWork')
  }
}
