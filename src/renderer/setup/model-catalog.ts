import type { Studio3dAddonStatus, Studio3dComponentId, Studio3dPcCheckResult, Studio3dTier } from '../../shared/model.ts'
import { formatSize } from '../studio3d/setup/words.ts'

/**
 * Exact compiled download totals matching ADDON_MANIFEST's currently offered (pinned) components per tier,
 * plus the optional local picture generator (SD-Turbo). Verified against ADDON_MANIFEST in model-catalog.test.ts.
 */
export const TIER_OFFERED_DOWNLOAD_BYTES: Readonly<Record<Studio3dTier, number>> = {
  'high-local': 11_139_457_306, // blender + autoremesher + trellis-cpp + trellis2-q8
  'mid-local': 7_688_561_018, // blender + autoremesher + trellis-cpp + trellis2-q4
  'tight-local': 4_953_842_814, // blender + autoremesher + python + triposr
  'procedural-only': 405_726_688 // blender
}

/** Optional local text-to-picture model (SD-Turbo, installed separately only on request). */
export const LOCAL_PICTURE_DOWNLOAD_BYTES = 5_247_226_934
export const LOCAL_PICTURE_INSTALLED_BYTES = 5_310_939_798

export interface TierGuideInfo {
  tier: Studio3dTier
  modelName: string
  badge: string
  headline: string
  detail: string
  supportsPhotoTo3d: boolean
  supportsLocalPictures: boolean
  stackDownloadBytes: number
  componentSummary: readonly { id: Studio3dComponentId; label: string; bytes: number }[]
}

export const TIER_GUIDE: Readonly<Record<Studio3dTier, TierGuideInfo>> = {
  'high-local': {
    tier: 'high-local',
    modelName: 'Full 3D Model Builder (TRELLIS Q8)',
    badge: 'Full local 3D',
    headline: 'Your PC can run the full local 3D builder',
    detail: 'Turns photos into detailed 3D furniture right on this PC, plus Portable Blender and Mesh Smoother.',
    supportsPhotoTo3d: true,
    supportsLocalPictures: true,
    stackDownloadBytes: TIER_OFFERED_DOWNLOAD_BYTES['high-local'],
    componentSummary: [
      { id: 'trellis2-q8', label: '3D Model Builder (Q8 weights)', bytes: 9_997_159_776 },
      { id: 'trellis-cpp', label: '3D Model Builder engine', bytes: 715_040_905 },
      { id: 'blender', label: 'Portable Blender', bytes: 405_726_688 },
      { id: 'autoremesher', label: 'Mesh Smoother', bytes: 21_529_937 }
    ]
  },
  'mid-local': {
    tier: 'mid-local',
    modelName: 'Balanced 3D Model Builder (TRELLIS Q4)',
    badge: 'Balanced local 3D',
    headline: 'Your PC fits the balanced local 3D builder',
    detail: 'Turns photos into 3D furniture on this PC in a lighter size, plus Portable Blender and Mesh Smoother.',
    supportsPhotoTo3d: true,
    supportsLocalPictures: true,
    stackDownloadBytes: TIER_OFFERED_DOWNLOAD_BYTES['mid-local'],
    componentSummary: [
      { id: 'trellis2-q4', label: '3D Model Builder (Q4 weights)', bytes: 6_546_263_488 },
      { id: 'trellis-cpp', label: '3D Model Builder engine', bytes: 715_040_905 },
      { id: 'blender', label: 'Portable Blender', bytes: 405_726_688 },
      { id: 'autoremesher', label: 'Mesh Smoother', bytes: 21_529_937 }
    ]
  },
  'tight-local': {
    tier: 'tight-local',
    modelName: 'Lightweight 3D Builder (TripoSR)',
    badge: 'Lightweight local 3D',
    headline: 'Your PC fits the lightweight local 3D builder',
    detail: 'Runs in low-memory mode on 16 GB PCs using TripoSR and the 3D Helper Runtime, plus Portable Blender.',
    supportsPhotoTo3d: true,
    supportsLocalPictures: true,
    stackDownloadBytes: TIER_OFFERED_DOWNLOAD_BYTES['tight-local'],
    componentSummary: [
      { id: 'python', label: '3D Helper Runtime', bytes: 2_849_251_853 },
      { id: 'triposr', label: 'Lightweight 3D Builder (TripoSR)', bytes: 1_677_334_336 },
      { id: 'blender', label: 'Portable Blender', bytes: 405_726_688 },
      { id: 'autoremesher', label: 'Mesh Smoother', bytes: 21_529_937 }
    ]
  },
  'procedural-only': {
    tier: 'procedural-only',
    modelName: 'Modular Builder & Picture Mode (optional Portable Blender)',
    badge: 'No-download ready',
    headline: 'Start right away with no big AI downloads',
    detail:
      'Modular furniture and wall art/rugs work right now with 0 MB to download. Portable Blender is an optional smaller add-on for custom shapes.',
    supportsPhotoTo3d: false,
    supportsLocalPictures: false,
    stackDownloadBytes: TIER_OFFERED_DOWNLOAD_BYTES['procedural-only'],
    componentSummary: [{ id: 'blender', label: 'Portable Blender (optional)', bytes: 405_726_688 }]
  }
}

export interface WizardHardwareSummary {
  guide: TierGuideInfo
  downloadSizeLabel: string
  remainingDownloadBytes: number
  alreadyInstalled: boolean
  freeDiskLabel: string | null
  enoughDisk: boolean | null
  localPictureSizeLabel: string
  localPictureInstalled: boolean
  components: readonly { id: string; label: string; sizeLabel: string; installed: boolean }[]
  tip: string | null
}

/**
 * Combines the user-triggered PC check and optional live add-on status into accurate, plain-English download sizes.
 */
export function buildHardwareSummary(
  pcCheck: Studio3dPcCheckResult,
  addon: Studio3dAddonStatus | null
): WizardHardwareSummary {
  const guide = TIER_GUIDE[pcCheck.tier]
  const addonMatches = addon !== null && addon.ready && addon.tier === pcCheck.tier

  const liveComponents = addonMatches
    ? addon.components
        .filter((c) => c.id !== 'sd-turbo' && c.downloadBytes !== null)
        .map((c) => ({
          id: c.id,
          label: c.name,
          sizeLabel: formatSize(c.downloadBytes ?? 0),
          installed: c.state === 'installed'
        }))
    : []

  const components =
    liveComponents.length > 0
      ? liveComponents
      : guide.componentSummary.map((c) => ({
          id: c.id,
          label: c.label,
          sizeLabel: formatSize(c.bytes),
          installed: false
        }))

  const remainingDownloadBytes = addonMatches ? addon.totalDownloadBytes : guide.stackDownloadBytes
  const alreadyInstalled = addonMatches && components.length > 0 && remainingDownloadBytes === 0 && components.every((c) => c.installed)

  const sdTurbo = addon?.components.find((c) => c.id === 'sd-turbo')
  const localPictureBytes = sdTurbo?.downloadBytes ?? LOCAL_PICTURE_DOWNLOAD_BYTES
  const localPictureInstalled = sdTurbo?.state === 'installed'

  const freeDiskGB =
    pcCheck.freeDiskGB !== null
      ? pcCheck.freeDiskGB
      : addon?.freeDiskBytes !== null && addon?.freeDiskBytes !== undefined
        ? Math.floor((addon.freeDiskBytes / 1_000_000_000) * 10) / 10
        : null

  return {
    guide,
    downloadSizeLabel: alreadyInstalled ? 'Already installed' : formatSize(remainingDownloadBytes),
    remainingDownloadBytes,
    alreadyInstalled,
    freeDiskLabel: freeDiskGB !== null ? `${Math.floor(freeDiskGB)} GB free` : null,
    enoughDisk: addonMatches ? addon.enoughDisk : null,
    localPictureSizeLabel: localPictureInstalled ? 'Already installed' : formatSize(localPictureBytes),
    localPictureInstalled,
    components,
    tip: pcCheck.tip
  }
}
