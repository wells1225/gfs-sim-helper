import { describe, expect, it } from 'vitest'
import {
  ADDON_MANIFEST,
  downloadBytes,
  installedBytes,
  isOffered,
  manifestComponent,
  tierComponents
} from '../../main/studio3d/addon/manifest.ts'
import type { Studio3dAddonStatus, Studio3dTier } from '../../shared/model.ts'
import { sampleStudio3dPcCheck } from '../testing/fake-api.ts'
import {
  buildHardwareSummary,
  LOCAL_PICTURE_DOWNLOAD_BYTES,
  LOCAL_PICTURE_INSTALLED_BYTES,
  TIER_GUIDE,
  TIER_OFFERED_DOWNLOAD_BYTES
} from './model-catalog.ts'

describe('setup wizard model catalog', () => {
  const tiers: Studio3dTier[] = ['high-local', 'mid-local', 'tight-local', 'procedural-only']

  it('matches ADDON_MANIFEST offered download totals byte-for-byte for every tier and SD-Turbo', () => {
    for (const tier of tiers) {
      const offered = tierComponents(tier, ADDON_MANIFEST).filter(isOffered)
      const manifestTotal = offered.reduce((sum, component) => sum + (downloadBytes(component) ?? 0), 0)
      expect(TIER_OFFERED_DOWNLOAD_BYTES[tier]).toBe(manifestTotal)
      expect(TIER_GUIDE[tier].stackDownloadBytes).toBe(manifestTotal)
      const summarySum = TIER_GUIDE[tier].componentSummary.reduce((sum, item) => sum + item.bytes, 0)
      expect(summarySum).toBe(manifestTotal)
    }

    const sdTurbo = manifestComponent('sd-turbo')
    expect(sdTurbo).toBeDefined()
    expect(isOffered(sdTurbo!)).toBe(true)
    expect(LOCAL_PICTURE_DOWNLOAD_BYTES).toBe(downloadBytes(sdTurbo!))
    expect(LOCAL_PICTURE_INSTALLED_BYTES).toBe(installedBytes(sdTurbo!))
  })

  it.each(tiers)('shows an installed %s tier even when the installer lists unavailable tools', (tier) => {
    const pc = sampleStudio3dPcCheck({ tier })
    const tools = tierComponents(tier)
    // The status channel includes unpinned tools with a zero byte count. Install all skips them.
    const addon: Studio3dAddonStatus = {
      ready: true,
      tier,
      components: tools.map((tool) => ({
        id: tool.id,
        name: tool.name,
        version: tool.version,
        installedVersion: isOffered(tool) ? tool.version : null,
        state: isOffered(tool) ? 'installed' : 'not-installed',
        downloadBytes: downloadBytes(tool) ?? 0,
        detail: null
      })),
      totalDownloadBytes: 0,
      freeDiskBytes: null,
      enoughDisk: true,
      interrupted: false,
      busy: false
    }

    const summary = buildHardwareSummary(pc, addon)
    expect(summary.downloadSizeLabel).toBe('Already installed')
    expect(summary.alreadyInstalled).toBe(true)
    expect(summary.components.map((c) => c.id).sort()).toEqual(tools.filter(isOffered).map((c) => c.id).sort())
  })

  it('uses live addon status sizes and flags already-installed components accurately', () => {
    const pc = sampleStudio3dPcCheck({ tier: 'tight-local', freeDiskGB: 95 })
    const addon: Studio3dAddonStatus = {
      ready: true,
      tier: 'tight-local',
      components: [
        { id: 'blender', name: 'Portable Blender', version: '5.2.5', installedVersion: '5.2.5', state: 'installed', downloadBytes: 405_726_688, detail: null },
        { id: 'autoremesher', name: 'Mesh Smoother', version: '1.2.0', installedVersion: '1.2.0', state: 'installed', downloadBytes: 21_529_937, detail: null },
        { id: 'python', name: '3D Helper Runtime', version: '3.11.9', installedVersion: '3.11.9', state: 'installed', downloadBytes: 2_849_251_853, detail: null },
        { id: 'triposr', name: 'Lightweight 3D Builder', version: '1', installedVersion: '1', state: 'installed', downloadBytes: 1_677_334_336, detail: null },
        { id: 'sd-turbo', name: 'Local Picture Maker', version: '1', installedVersion: null, state: 'not-installed', downloadBytes: 5_247_226_934, detail: null }
      ],
      totalDownloadBytes: 0,
      freeDiskBytes: 95_000_000_000,
      enoughDisk: true,
      interrupted: false,
      busy: false
    }

    const summary = buildHardwareSummary(pc, addon)
    expect(summary.alreadyInstalled).toBe(true)
    expect(summary.downloadSizeLabel).toBe('Already installed')
    expect(summary.localPictureInstalled).toBe(false)
    expect(summary.localPictureSizeLabel).toBe('5.2 GB')
    expect(summary.freeDiskLabel).toBe('95 GB free')
  })

  it('falls back cleanly to manifest sizes when addon status is not ready', () => {
    const pc = sampleStudio3dPcCheck({ tier: 'high-local', freeDiskGB: 200 })
    const summary = buildHardwareSummary(pc, null)
    expect(summary.alreadyInstalled).toBe(false)
    expect(summary.downloadSizeLabel).toBe('11.1 GB')
    expect(summary.localPictureSizeLabel).toBe('5.2 GB')
    expect(summary.components.map((c) => c.id)).toContain('trellis2-q8')
  })
})
