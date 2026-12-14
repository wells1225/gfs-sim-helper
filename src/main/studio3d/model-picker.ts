import type {
  Studio3dGpuInfo,
  Studio3dHardware,
  Studio3dModelId,
  Studio3dRecommendation,
  Studio3dRecommendedItem,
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
  installSizeLabel: string
  recommendedItems: readonly Studio3dRecommendedItem[]
  components: readonly string[]
  headline: string
}

const ITEM_PORTABLE_BLENDER_FULL: Studio3dRecommendedItem = {
  id: 'portable-blender',
  name: '3D Cleanup & Materials (Portable Blender)',
  description: 'Adds realistic wood, fabric, and stone finishes and packs items for The Sims 4.',
  sizeLabel: '1.1 GB',
  estimatedGB: 1.1
}

const ITEM_AUTO_REMESHER: Studio3dRecommendedItem = {
  id: 'auto-remesher',
  name: 'Mesh Smoother (AutoRemesher)',
  description: 'Keeps 3D shapes smooth and light so your game runs fast.',
  sizeLabel: '100 MB',
  estimatedGB: 0.1
}

const ITEM_MV_ADAPTER: Studio3dRecommendedItem = {
  id: 'mv-adapter',
  name: '3D Texture Painter (MV-Adapter)',
  description: 'Paints matching colors and patterns smoothly around every side.',
  sizeLabel: '2.1 GB',
  estimatedGB: 2.1
}

/**
 * 100% ungated MIT / Apache-2.0 / official direct-download stacks (zero Hugging Face login prompts,
 * zero extra paid API keys; uses only free local models + Tyler's existing Claude key for procedural bpy).
 */
const TIER_SPECS: Readonly<Record<Studio3dTier, TierSpec>> = {
  'high-local': {
    tier: 'high-local',
    modelId: 'trellis2-gguf-q8',
    modelLabel: 'trellis.cpp + trellis2-gguf Q8',
    estimatedDownloadGB: 11,
    downloadLabel: 'about 11 GB',
    installSizeLabel: '11 GB',
    recommendedItems: [
      {
        id: 'trellis2-q8',
        name: '3D Model Builder (trellis.cpp)',
        description: 'Turns your ideas into detailed 3D furniture and decor right on your PC.',
        sizeLabel: '9.8 GB',
        estimatedGB: 9.8
      },
      ITEM_PORTABLE_BLENDER_FULL,
      ITEM_AUTO_REMESHER
    ],
    components: [
      'trellis.cpp + trellis2-gguf Q8 (MIT, ungated)',
      'Portable Blender + blender-skills + CC0 materials',
      'AutoRemesher (MIT)'
    ],
    headline: 'Your PC is ready for the full 3D furniture & decor add-on'
  },
  'mid-local': {
    tier: 'mid-local',
    modelId: 'trellis2-gguf-q4',
    modelLabel: 'trellis.cpp + trellis2-gguf Q4 + MV-Adapter',
    estimatedDownloadGB: 7.5,
    downloadLabel: 'about 7.5 GB',
    installSizeLabel: '7.5 GB',
    recommendedItems: [
      {
        id: 'trellis2-q4',
        name: '3D Model Builder (trellis.cpp)',
        description: 'Turns your ideas into detailed 3D shapes right on your PC.',
        sizeLabel: '4.2 GB',
        estimatedGB: 4.2
      },
      ITEM_MV_ADAPTER,
      ITEM_PORTABLE_BLENDER_FULL,
      ITEM_AUTO_REMESHER
    ],
    components: [
      'trellis.cpp + trellis2-gguf Q4 (MIT, ungated)',
      'MV-Adapter SD2.1 (Apache-2.0)',
      'Portable Blender + blender-skills + CC0 materials',
      'AutoRemesher (MIT)'
    ],
    headline: 'Your PC is ready for the 3D furniture & decor add-on'
  },
  'tight-local': {
    tier: 'tight-local',
    modelId: 'triposr-mvadapter',
    modelLabel: 'TripoSR + MV-Adapter',
    estimatedDownloadGB: 5.5,
    downloadLabel: 'about 5.5 GB',
    installSizeLabel: '5.5 GB',
    recommendedItems: [
      {
        id: 'triposr',
        name: 'Lightweight 3D Builder (TripoSR)',
        description: 'Builds clean 3D furniture shapes quickly while using less memory.',
        sizeLabel: '2.2 GB',
        estimatedGB: 2.2
      },
      ITEM_MV_ADAPTER,
      ITEM_PORTABLE_BLENDER_FULL,
      ITEM_AUTO_REMESHER
    ],
    components: [
      'TripoSR (MIT, ungated)',
      'MV-Adapter SD2.1 (Apache-2.0)',
      'Portable Blender + blender-skills + CC0 materials',
      'AutoRemesher (MIT)'
    ],
    headline: 'Your PC is ready for the lightweight 3D furniture & decor add-on'
  },
  'procedural-only': {
    tier: 'procedural-only',
    modelId: 'procedural-blender',
    modelLabel: 'Portable Blender + Modular Studio',
    estimatedDownloadGB: 0.35,
    downloadLabel: 'about 350 MB',
    installSizeLabel: '350 MB',
    recommendedItems: [
      {
        id: 'portable-blender-core',
        name: '3D Cleanup & Materials (Portable Blender)',
        description: 'Builds custom furniture shapes and realistic finishes directly from your ideas.',
        sizeLabel: '300 MB',
        estimatedGB: 0.3
      },
      {
        id: 'modular-studio',
        name: 'Modular Builder & Recolor Studio',
        description: 'Lets you customize colors, swatches, and modular furniture pieces right away.',
        sizeLabel: '50 MB',
        estimatedGB: 0.05
      }
    ],
    components: [
      'Portable Blender + blender-skills + CC0 materials',
      'Modular Builder & Recolor Studio'
    ],
    headline: 'Your PC is ready for the built-in 3D furniture & decor studio'
  }
}

/**
 * Deterministically picks the best ungated free local 3D mod-making tier for the probed hardware
 * (zero Hugging Face login prompts, zero extra paid API keys; uses only free local models + Claude procedural bpy).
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
      reason = `${gpu.vramGB} GB NVIDIA GPU, ${ram} GB RAM, and ${disk} GB free disk meet high-local requirements for ungated trellis.cpp Q8`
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
      reason = `${gpu.vramGB} GB NVIDIA GPU, ${ram} GB RAM, and ${disk} GB free disk meet mid-local requirements for ungated trellis.cpp Q4 + MV-Adapter`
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
        warnings.push(`System RAM (${ram} GB) is below ${TIER_MID_MIN_RAM_GB} GB; picked lightweight TripoSR + MV-Adapter tier`)
        tip =
          'Sims Helper uses memory-friendly settings on this PC. Save and close The Sims 4 and other heavy apps before making pictures or 3D items.'
      }
      reason = `${gpu.vramGB} GB NVIDIA GPU with ${ram} GB RAM and ${disk} GB free disk fits tight-local ungated TripoSR + MV-Adapter`
    } else if (gpu.vramGB < TIER_TIGHT_MIN_VRAM_GB) {
      reason = `NVIDIA GPU has ${gpu.vramGB} GB VRAM (below ${TIER_TIGHT_MIN_VRAM_GB} GB minimum for local 3D models); using Portable Blender + Modular Studio`
    } else if (disk === null) {
      warningCodes.push('disk-unknown')
      warnings.push('Could not verify free disk space on the app drive; defaulted to procedural-only')
      reason = 'Free disk space could not be verified; defaulted to Portable Blender + Modular Studio'
    } else {
      warningCodes.push('disk-below-tight')
      warnings.push(`Free disk (${disk} GB) is below ${TIER_TIGHT_MIN_DISK_GB} GB minimum for local 3D models`)
      tip = 'Freeing up a little more storage space later can unlock even more detailed 3D items.'
      reason = `Free disk (${disk} GB) is below ${TIER_TIGHT_MIN_DISK_GB} GB minimum for local 3D models; using Portable Blender + Modular Studio`
    }
  } else if (gpu === null) {
    reason = 'No NVIDIA GPU detected; using Portable Blender, Claude procedural bpy, and Modular Studio'
  } else {
    tip = "Updating your PC's graphics software later may unlock even higher 3D quality."
    reason = `Blackwell GPU driver ${gpu.driverVersion} is below ${MIN_BLACKWELL_DRIVER_MAJOR}.${MIN_BLACKWELL_DRIVER_MINOR}; using Portable Blender + Modular Studio until updated`
  }

  const spec = TIER_SPECS[tier]
  return {
    tier: spec.tier,
    modelId: spec.modelId,
    modelLabel: spec.modelLabel,
    estimatedDownloadGB: spec.estimatedDownloadGB,
    downloadLabel: spec.downloadLabel,
    installSizeLabel: spec.installSizeLabel,
    recommendedItems: spec.recommendedItems.map((item) => ({ ...item })),
    components: [...spec.components],
    headline: spec.headline,
    summary: buildFriendlySummary(spec.downloadLabel, disk),
    tip,
    reason,
    warnings,
    warningCodes
  }
}
