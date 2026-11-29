import type {
  Studio3dGpuInfo,
  Studio3dHardware,
  Studio3dModelId,
  Studio3dRecommendation,
  Studio3dTier,
  Studio3dWarningCode
} from '../../shared/model.ts'

export const MIN_BLACKWELL_COMPUTE_CAP = 12
export const MIN_BLACKWELL_DRIVER_MAJOR = 576
export const MIN_BLACKWELL_DRIVER_MINOR = 57

export const TIER_HIGH_MIN_VRAM_GB = 16
export const TIER_HIGH_MIN_RAM_GB = 24
export const TIER_HIGH_MIN_DISK_GB = 25

export const TIER_MID_MIN_VRAM_GB = 8
export const TIER_MID_MIN_RAM_GB = 24
export const TIER_MID_MIN_DISK_GB = 20

export const TIER_TIGHT_MIN_VRAM_GB = 8
export const TIER_TIGHT_MIN_DISK_GB = 15

export function vramMBToGB(vramMB: number): number {
  if (!Number.isFinite(vramMB) || vramMB <= 0) return 0
  if (vramMB < 512) return Math.max(0.1, Math.round((vramMB / 1024) * 10) / 10)
  return Math.round(vramMB / 1024)
}

export function isBlackwellComputeCap(computeCap: string | null): boolean {
  if (computeCap === null) return false
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(computeCap.trim())
  if (!match) return false
  const major = Number.parseInt(match[1]!, 10)
  return Number.isFinite(major) && major >= MIN_BLACKWELL_COMPUTE_CAP
}

export function isDriverAtLeast(version: string, minMajor: number, minMinor: number): boolean {
  const match = /^(\d+)\.(\d+)(?:\.\d+)*$/.exec(version.trim())
  if (!match) return false
  const major = Number.parseInt(match[1]!, 10)
  const minor = Number.parseInt(match[2]!, 10)
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false
  if (major !== minMajor) return major > minMajor
  return minor >= minMinor
}

export function evaluateNvidiaGpu(raw: {
  name: string
  vramMB: number
  driverVersion: string
  computeCap: string | null
}): Studio3dGpuInfo {
  const isBlackwell = isBlackwellComputeCap(raw.computeCap)
  const driverOk = !isBlackwell || isDriverAtLeast(raw.driverVersion, MIN_BLACKWELL_DRIVER_MAJOR, MIN_BLACKWELL_DRIVER_MINOR)
  return {
    name: raw.name,
    vramMB: Math.round(raw.vramMB),
    vramGB: vramMBToGB(raw.vramMB),
    driverVersion: raw.driverVersion,
    computeCap: raw.computeCap,
    isBlackwell,
    driverOk
  }
}

function buildFriendlySummary(downloadLabel: string, freeDiskGB: number | null): string {
  const spaceNote =
    freeDiskGB !== null ? `${downloadLabel}, you have ${Math.floor(freeDiskGB)} GB free` : downloadLabel
  return `We checked your PC and picked the best 3D add-on for building mods (${spaceNote}). The download will unlock in the next update.`
}

interface TierSpec {
  tier: Studio3dTier
  modelId: Studio3dModelId
  modelLabel: string
  estimatedDownloadGB: number
  downloadLabel: string
  headline: string
}

const TIER_SPECS: Readonly<Record<Studio3dTier, TierSpec>> = {
  'high-local': {
    tier: 'high-local',
    modelId: 'hunyuan3d-2',
    modelLabel: 'Hunyuan3D-2',
    estimatedDownloadGB: 14,
    downloadLabel: 'about 14 GB',
    headline: 'Your PC is ready for the full 3D furniture & decor add-on'
  },
  'mid-local': {
    tier: 'mid-local',
    modelId: 'hunyuan3d-2mini-pbr',
    modelLabel: 'Hunyuan3D-2mini',
    estimatedDownloadGB: 10,
    downloadLabel: 'about 10 GB',
    headline: 'Your PC is ready for the 3D furniture & decor add-on'
  },
  'tight-local': {
    tier: 'tight-local',
    modelId: 'hunyuan3d-2mini-shape',
    modelLabel: 'Hunyuan3D-2mini (shape-only)',
    estimatedDownloadGB: 7,
    downloadLabel: 'about 7 GB',
    headline: 'Your PC is ready for the lightweight 3D furniture & decor add-on'
  },
  'procedural-only': {
    tier: 'procedural-only',
    modelId: 'procedural-studio',
    modelLabel: 'Procedural 3D Builder',
    estimatedDownloadGB: 0.15,
    downloadLabel: 'about 150 MB',
    headline: 'Your PC is ready for the built-in 3D furniture & decor studio'
  }
}

/**
 * Deterministically picks the best free local 3D mod-making tier for the probed hardware
 * (zero extra paid API keys; uses only free local models + Tyler's existing Claude key for procedural 3D).
 */
export function pickStudio3dModel(hardware: Studio3dHardware): Studio3dRecommendation {
  const gpu = hardware.nvidia
  const ram = hardware.systemRamGB
  const disk = hardware.freeDiskGB
  const warnings: string[] = []
  const warningCodes: Studio3dWarningCode[] = []

  if (gpu !== null && gpu.isBlackwell && !gpu.driverOk) {
    warningCodes.push('blackwell-driver-old')
    warnings.push(
      `Blackwell GPU (compute cap ${gpu.computeCap ?? '12.0+'}) driver ${gpu.driverVersion} is below ${MIN_BLACKWELL_DRIVER_MAJOR}.${MIN_BLACKWELL_DRIVER_MINOR} (required for PyTorch CUDA 12.8/12.9)`
    )
  }

  let tier: Studio3dTier = 'procedural-only'
  let reason: string
  let tip: string | null = null

  if (gpu !== null && gpu.driverOk) {
    if (
      gpu.vramGB >= TIER_HIGH_MIN_VRAM_GB &&
      ram >= TIER_HIGH_MIN_RAM_GB &&
      disk !== null &&
      disk >= TIER_HIGH_MIN_DISK_GB
    ) {
      tier = 'high-local'
      reason = `${gpu.vramGB} GB NVIDIA GPU, ${ram} GB RAM, and ${disk} GB free disk meet high-local requirements`
    } else if (
      gpu.vramGB >= TIER_MID_MIN_VRAM_GB &&
      ram >= TIER_MID_MIN_RAM_GB &&
      disk !== null &&
      disk >= TIER_MID_MIN_DISK_GB
    ) {
      tier = 'mid-local'
      if (gpu.vramGB >= TIER_HIGH_MIN_VRAM_GB && disk < TIER_HIGH_MIN_DISK_GB) {
        warningCodes.push('disk-below-high')
        warnings.push(
          `16+ GB GPU detected, but free disk (${disk} GB) is below ${TIER_HIGH_MIN_DISK_GB} GB for high-local; picked mid-local`
        )
        tip = 'Freeing up a little more storage space later can unlock even more detailed 3D items.'
      }
      reason = `${gpu.vramGB} GB NVIDIA GPU, ${ram} GB RAM, and ${disk} GB free disk meet mid-local requirements`
    } else if (gpu.vramGB >= TIER_TIGHT_MIN_VRAM_GB && disk !== null && disk >= TIER_TIGHT_MIN_DISK_GB) {
      tier = 'tight-local'
      if (ram >= TIER_MID_MIN_RAM_GB && disk < TIER_MID_MIN_DISK_GB) {
        warningCodes.push('disk-below-mid')
        warnings.push(
          `Free disk (${disk} GB) is below ${TIER_MID_MIN_DISK_GB} GB for mid-local; picked tight-local`
        )
        tip = 'Freeing up a little more storage space later can unlock even more detailed 3D items.'
      } else if (ram < TIER_MID_MIN_RAM_GB) {
        warningCodes.push('ram-below-mid')
        warnings.push(`System RAM (${ram} GB) is below ${TIER_MID_MIN_RAM_GB} GB; picked shape-only tight-local tier`)
      }
      reason = `${gpu.vramGB} GB NVIDIA GPU with ${ram} GB RAM and ${disk} GB free disk meets tight-local requirements`
    } else if (gpu.vramGB < TIER_TIGHT_MIN_VRAM_GB) {
      reason = `NVIDIA GPU has ${gpu.vramGB} GB VRAM (below ${TIER_TIGHT_MIN_VRAM_GB} GB minimum for local 3D models)`
    } else if (disk === null) {
      warningCodes.push('disk-unknown')
      warnings.push('Could not verify free disk space on the app drive; defaulted to procedural-only')
      reason = 'Free disk space could not be verified; defaulted to procedural-only'
    } else {
      warningCodes.push('disk-below-tight')
      warnings.push(`Free disk (${disk} GB) is below ${TIER_TIGHT_MIN_DISK_GB} GB minimum for local 3D models`)
      tip = 'Freeing up a little more storage space later can unlock even more detailed 3D items.'
      reason = `Free disk (${disk} GB) is below ${TIER_TIGHT_MIN_DISK_GB} GB minimum for local 3D models`
    }
  } else if (gpu === null) {
    reason = 'No NVIDIA GPU detected; using Modular 3D Builder, Recolor Studio, and Claude procedural scripts'
  } else {
    tip = "Updating your PC's graphics software later may unlock even higher 3D quality."
    reason = `Blackwell GPU driver ${gpu.driverVersion} is below ${MIN_BLACKWELL_DRIVER_MAJOR}.${MIN_BLACKWELL_DRIVER_MINOR}; using procedural-only until updated`
  }

  const spec = TIER_SPECS[tier]
  return {
    ...spec,
    summary: buildFriendlySummary(spec.downloadLabel, disk),
    tip,
    reason,
    warnings,
    warningCodes
  }
}
