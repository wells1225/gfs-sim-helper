import type {
  AssistProvider,
  Studio3dAddonStatus,
  Studio3dPcCheckResult,
  Studio3dTier
} from '../../shared/model.ts'
import { TIER_GUIDE } from '../setup/model-catalog.ts'
import { formatSize } from '../studio3d/setup/words.ts'

export type LocalGpuTier = Exclude<Studio3dTier, 'procedural-only'>

export interface TailoredToolItem {
  id: string
  name: string
  sizeLabel: string
  bytes: number
}

export interface CreateRoutingSummary {
  surface: 'furniture' | 'mod'
  route: 'local-gpu' | 'frontier-cloud'
  capableGpu: boolean
  tier: Studio3dTier | null
  localToolsInstalled: boolean
  activeCloudProvider: AssistProvider | null
  badgeLabel: string
  headline: string
  detail: string
  disclaimer: string
  canInstallLocal: boolean
  installLabel?: string
  needsCloudSetup: boolean
}

/** Plain-English, jargon-free quality note shown wherever local rendering and online AI helpers are compared. */
export const QUALITY_DISCLAIMER =
  'Local 3D rendering on your PC is free and great for organic 3D shapes and photos. An online helper like ChatGPT or Claude may follow complex or detailed text prompts more accurately, and is required for gameplay mods.'

export function isLocalGpuCapableTier(tier: Studio3dTier | null | undefined): tier is LocalGpuTier {
  return tier === 'high-local' || tier === 'mid-local' || tier === 'tight-local'
}

export function areLocal3dToolsInstalled(addon: Studio3dAddonStatus | null): boolean {
  if (!addon || !addon.ready || !isLocalGpuCapableTier(addon.tier)) return false
  if (addon.interrupted) return false
  if (addon.totalDownloadBytes > 0) return false
  const anyInstalled = addon.components.some((item) => item.installedVersion !== null)
  const anyNeedsUpdate = addon.components.some((item) => item.state === 'needs-update')
  return anyInstalled && !anyNeedsUpdate
}

export function shouldOfferLocal3dPopup(input: {
  pcCheck: Studio3dPcCheckResult | null
  addon: Studio3dAddonStatus | null
  dismissed: boolean
}): boolean {
  const { pcCheck, addon, dismissed } = input
  if (dismissed) return false
  if (!pcCheck || !isLocalGpuCapableTier(pcCheck.tier)) return false
  if (!addon || !addon.ready || !isLocalGpuCapableTier(addon.tier)) return false
  if (addon.busy || addon.interrupted) return false
  // Only offer the first-time download popup when at least one offered tool is not yet installed
  // (never when everything is already installed and only waiting on an optional update).
  return addon.components.some(
    (item) => item.id !== 'sd-turbo' && item.state === 'not-installed' && item.downloadBytes > 0
  )
}

export function tailoredPopupTools(
  tier: LocalGpuTier,
  addon: Studio3dAddonStatus | null
): { items: TailoredToolItem[]; totalBytes: number; totalSizeLabel: string } {
  if (addon && addon.ready && addon.tier === tier) {
    const remaining = addon.components
      .filter((item) => item.id !== 'sd-turbo' && item.downloadBytes > 0 && item.state !== 'installed')
      .map((item) => ({
        id: item.id,
        name: item.name,
        sizeLabel: formatSize(item.downloadBytes),
        bytes: item.downloadBytes
      }))
    if (remaining.length > 0) {
      const totalBytes = addon.totalDownloadBytes > 0
        ? addon.totalDownloadBytes
        : remaining.reduce((sum, item) => sum + item.bytes, 0)
      return { items: remaining, totalBytes, totalSizeLabel: formatSize(totalBytes) }
    }
  }

  const guide = TIER_GUIDE[tier]
  const items = guide.componentSummary.map((item) => ({
    id: item.id,
    name: item.label,
    sizeLabel: formatSize(item.bytes),
    bytes: item.bytes
  }))
  return {
    items,
    totalBytes: guide.stackDownloadBytes,
    totalSizeLabel: formatSize(guide.stackDownloadBytes)
  }
}

export function resolveActiveCloudProvider(input: {
  chatgptReady: boolean
  claudeKeyReady: boolean
  preferred?: AssistProvider | null
}): AssistProvider | null {
  const { chatgptReady, claudeKeyReady, preferred } = input
  if (preferred === 'chatgpt' && chatgptReady) return 'chatgpt'
  if (preferred === 'claude' && claudeKeyReady) return 'claude'
  if (chatgptReady) return 'chatgpt'
  if (claudeKeyReady) return 'claude'
  return null
}

function cloudProviderName(provider: AssistProvider | null): string {
  if (provider === 'chatgpt') return 'ChatGPT subscription'
  if (provider === 'claude') return 'Claude API key'
  return 'ChatGPT or Claude'
}

function proceduralReason(pcCheck: Studio3dPcCheckResult | null): string {
  const tip = pcCheck?.tip?.trim()
  if (tip) return tip
  if (pcCheck && pcCheck.freeDiskGB === null) {
    return 'Sims Helper could not check free storage space on this PC, so local 3D rendering is paused for now.'
  }
  return 'This PC does not meet the requirements for local 3D rendering unless it is upgraded.'
}

export function resolveCreateRouting(input: {
  surface: 'furniture' | 'mod'
  pcCheck: Studio3dPcCheckResult | null
  addon: Studio3dAddonStatus | null
  chatgptReady: boolean
  claudeKeyReady: boolean
  preferredCloudProvider?: AssistProvider | null
}): CreateRoutingSummary {
  const tier = input.pcCheck?.tier ?? input.addon?.tier ?? null
  const capableGpu = isLocalGpuCapableTier(tier)
  const localToolsInstalled = areLocal3dToolsInstalled(input.addon)
  const blenderInstalled = Boolean(
    input.addon?.components.some((item) => item.id === 'blender' && item.installedVersion !== null)
  )
  const activeCloudProvider = resolveActiveCloudProvider({
    chatgptReady: input.chatgptReady,
    claudeKeyReady: input.claudeKeyReady,
    preferred: input.preferredCloudProvider
  })
  const providerLabel = cloudProviderName(activeCloudProvider)

  if (input.surface === 'mod') {
    return {
      surface: 'mod',
      route: 'frontier-cloud',
      capableGpu,
      tier,
      localToolsInstalled,
      activeCloudProvider,
      badgeLabel:
        activeCloudProvider === 'chatgpt'
          ? 'ChatGPT subscription'
          : activeCloudProvider === 'claude'
            ? 'Claude API key'
            : 'Online AI needed',
      headline: activeCloudProvider
        ? `Gameplay mods use your ${providerLabel}`
        : 'Gameplay mods need an online AI helper',
      detail: activeCloudProvider
        ? `No 3D download needed. Your ${providerLabel} writes gameplay tweaks and Sims Helper checks them for safety before installing.`
        : 'No 3D download needed. Connect a ChatGPT subscription or add a Claude API key to build gameplay mods. Free furniture tools still work on this PC.',
      disclaimer: QUALITY_DISCLAIMER,
      canInstallLocal: capableGpu && !localToolsInstalled,
      installLabel: 'Install 3D tools',
      needsCloudSetup: activeCloudProvider === null
    }
  }

  if (capableGpu && localToolsInstalled) {
    return {
      surface: 'furniture',
      route: 'local-gpu',
      capableGpu: true,
      tier,
      localToolsInstalled: true,
      activeCloudProvider,
      badgeLabel: 'Free local 3D ready',
      headline: 'Ready for free local 3D on this PC',
      detail:
        'Your PC has the free 3D tools installed for turning photos and local pictures into 3D items. Describe it below uses ChatGPT or Claude for detailed text ideas.',
      disclaimer: QUALITY_DISCLAIMER,
      canInstallLocal: false,
      needsCloudSetup: false
    }
  }

  if (capableGpu) {
    return {
      surface: 'furniture',
      route: 'frontier-cloud',
      capableGpu: true,
      tier,
      localToolsInstalled: false,
      activeCloudProvider,
      badgeLabel: activeCloudProvider ? `Using ${providerLabel}` : 'Local 3D available',
      headline: activeCloudProvider
        ? `Describe it uses ${providerLabel}, and free local 3D tools are available`
        : 'Your PC can run free local 3D tools, or use ChatGPT or Claude',
      detail:
        'Download the free 3D tools below anytime to turn photos and local pictures into 3D items on this PC. Describe it uses ChatGPT or Claude together with the small Portable Blender download (~406 MB). Build your own and Picture mode work right away for free.',
      disclaimer: QUALITY_DISCLAIMER,
      canInstallLocal: true,
      installLabel: 'Install 3D tools',
      needsCloudSetup: activeCloudProvider === null
    }
  }

  return {
    surface: 'furniture',
    route: 'frontier-cloud',
    capableGpu: false,
    tier,
    localToolsInstalled: false,
    activeCloudProvider,
    badgeLabel: 'Online AI helper',
    headline: 'Making 3D items from words uses an online helper on this PC',
    detail: `${proceduralReason(input.pcCheck)} Describe it uses an online helper like ChatGPT or Claude together with the small Portable Blender download (~406 MB). Build your own and Picture mode are still completely free with no download.`,
    disclaimer: QUALITY_DISCLAIMER,
    canInstallLocal: !blenderInstalled,
    installLabel: 'Install Portable Blender',
    needsCloudSetup: activeCloudProvider === null
  }
}
