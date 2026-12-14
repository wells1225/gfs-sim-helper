import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface NvidiaGpuProbe {
  name: string
  vramMB: number
  driverVersion: string
  computeCap: string | null
}

export interface Host {
  documentsDir: string
  env: Record<string, string | undefined>
  readRegistry(key: string, value: string): Promise<string | undefined>
  /** Rejects when the process list cannot be read, so callers never mistake "could not check" for "not running". */
  listProcesses(): Promise<string[]>
  fileVersion(filePath: string): Promise<string | undefined>
  /** Read-only NVIDIA GPU query via nvidia-smi. Returns null when no NVIDIA GPU or nvidia-smi is present. */
  probeNvidiaGpu?(): Promise<NvidiaGpuProbe | null>
}

export type ExecRunner = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; env?: Record<string, string | undefined> }
) => Promise<{ stdout: string }>

// A cold PowerShell start can take several seconds on a slow PC.
const COMMAND_TIMEOUT_MS = 15_000
const NVIDIA_SMI_TIMEOUT_MS = 5_000
const NVIDIA_SMI_ARGS = [
  '--query-gpu=name,memory.total,driver_version,compute_cap',
  '--format=csv,noheader,nounits'
] as const
const NVIDIA_SMI_FALLBACK_ARGS = [
  '--query-gpu=name,memory.total,driver_version',
  '--format=csv,noheader,nounits'
] as const
const NVIDIA_SMI_DRIVER_VERSION = /^\d+(?:\.\d+){1,3}$/
const NVIDIA_SMI_CANDIDATES = [
  'C:\\Windows\\System32\\nvidia-smi.exe',
  'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
  'nvidia-smi.exe'
] as const

const defaultRunner: ExecRunner = async (file, args, options) => {
  const { stdout } = await execFileAsync(file, [...args], options)
  return { stdout }
}

export function getEnvValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const direct = env[name]
  if (typeof direct === 'string' && direct.trim() !== '') {
    return direct.trim()
  }
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.trim() !== '') {
      return v.trim()
    }
  }
  return undefined
}

function expandEnvVars(value: string, env: Record<string, string | undefined>): string {
  return value.replace(/%([^%]+)%/g, (match, name: string) => getEnvValue(env, name) ?? match)
}

export function parseRegQueryOutput(
  stdout: string,
  valueName: string,
  env?: Record<string, string | undefined>
): string | undefined {
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^\\s*${escaped}\\s+(REG_\\w+)\\s+(.*)$`, 'i')
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(pattern)
    if (match) {
      const regType = match[1]?.toUpperCase()
      const raw = match[2]?.trim()
      if (!raw) return undefined
      return regType === 'REG_EXPAND_SZ' && env ? expandEnvVars(raw, env) : raw
    }
  }
  return undefined
}

export function parseTasklistCsv(stdout: string): string[] {
  const names: string[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('"')) continue
    const match = line.match(/^"([^"]+)"/)
    if (match?.[1]) {
      names.push(match[1])
    }
  }
  return names
}

/**
 * Parses CSV lines from:
 * `nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader,nounits`
 * (or the 3-column fallback without `compute_cap` when `hasComputeCap` is false).
 * When multiple GPUs are reported, picks the one with the largest VRAM.
 */
export function parseNvidiaSmiCsv(stdout: string, hasComputeCap = true): NvidiaGpuProbe | null {
  let best: NvidiaGpuProbe | null = null
  const minCols = hasComputeCap ? 4 : 3
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split(',')
    if (parts.length < minCols) continue
    const computeRaw = hasComputeCap ? parts[parts.length - 1]!.trim() : ''
    const driverRaw = parts[parts.length - (hasComputeCap ? 2 : 1)]!.trim()
    const memRaw = parts[parts.length - (hasComputeCap ? 3 : 2)]!.trim()
    const nameRaw = parts.slice(0, parts.length - (hasComputeCap ? 3 : 2)).join(',').trim()

    if (!nameRaw || /^\[?N\/A\]?$/i.test(nameRaw)) continue
    const vramParsed = Number.parseFloat(memRaw)
    if (!Number.isFinite(vramParsed) || vramParsed <= 0) continue
    const vramMB = Math.round(vramParsed)
    if (!NVIDIA_SMI_DRIVER_VERSION.test(driverRaw)) continue
    const computeCap = hasComputeCap && /^\d{1,2}(?:\.\d{1,2})?$/.test(computeRaw) ? computeRaw : null

    if (best === null || vramMB > best.vramMB) {
      best = { name: nameRaw, vramMB, driverVersion: driverRaw, computeCap }
    }
  }
  return best
}

// Prints the version string, then the numeric parts. The caller takes the first dotted
// version, so a string such as "1, 129, 39, 1030" still yields the numeric version.
const POWERSHELL_FILE_VERSION_SCRIPT =
  '$v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:SIMS_HELPER_VERSION_PATH); ' +
  '$v.FileVersion; ' +
  'if ($v.FileMajorPart -or $v.FileMinorPart -or $v.FileBuildPart -or $v.FilePrivatePart) { ' +
  '"$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart).$($v.FilePrivatePart)" }'

export function createWindowsHost(
  documentsDir: string = join(homedir(), 'Documents'),
  env: Record<string, string | undefined> = process.env,
  run: ExecRunner = defaultRunner
): Host {
  return {
    documentsDir,
    env,
    async readRegistry(key: string, value: string): Promise<string | undefined> {
      try {
        const { stdout } = await run('reg', ['query', key, '/v', value], {
          timeout: COMMAND_TIMEOUT_MS,
          windowsHide: true
        })
        return parseRegQueryOutput(stdout, value, env)
      } catch {
        return undefined
      }
    },
    async listProcesses(): Promise<string[]> {
      const { stdout } = await run('tasklist', ['/fo', 'csv', '/nh'], {
        timeout: COMMAND_TIMEOUT_MS,
        windowsHide: true
      })
      const names = parseTasklistCsv(stdout)
      // A real Windows session always has processes; an empty list means tasklist did not work.
      if (names.length === 0) {
        throw new Error('tasklist returned no processes')
      }
      return names
    },
    async fileVersion(filePath: string): Promise<string | undefined> {
      try {
        const { stdout } = await run(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_FILE_VERSION_SCRIPT],
          {
            timeout: COMMAND_TIMEOUT_MS,
            windowsHide: true,
            env: {
              ...env,
              SIMS_HELPER_VERSION_PATH: filePath
            }
          }
        )
        const trimmed = stdout.trim()
        return trimmed || undefined
      } catch {
        return undefined
      }
    },
    async probeNvidiaGpu(): Promise<NvidiaGpuProbe | null> {
      for (const candidate of NVIDIA_SMI_CANDIDATES) {
        try {
          const { stdout } = await run(candidate, NVIDIA_SMI_ARGS, {
            timeout: NVIDIA_SMI_TIMEOUT_MS,
            windowsHide: true
          })
          return parseNvidiaSmiCsv(stdout, true)
        } catch (err) {
          const info = err as { killed?: boolean; code?: unknown } | null
          if (info?.killed === true || info?.code === 'ETIMEDOUT') {
            return null
          }
          if (info?.code === 'ENOENT') {
            continue
          }
          // Older nvidia-smi versions can reject compute_cap; retry once without it on the same binary.
          try {
            const { stdout } = await run(candidate, NVIDIA_SMI_FALLBACK_ARGS, {
              timeout: NVIDIA_SMI_TIMEOUT_MS,
              windowsHide: true
            })
            return parseNvidiaSmiCsv(stdout, false)
          } catch (fallbackErr) {
            const fallbackInfo = fallbackErr as { killed?: boolean; code?: unknown } | null
            if (fallbackInfo?.killed === true || fallbackInfo?.code === 'ETIMEDOUT') {
              return null
            }
          }
        }
      }
      return null
    }
  }
}

export async function createRealHost(): Promise<Host> {
  if (process.versions['electron']) {
    const { app } = await import('electron')
    return createWindowsHost(app.getPath('documents'), process.env)
  }
  return createWindowsHost(join(homedir(), 'Documents'), process.env)
}
