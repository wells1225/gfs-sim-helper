// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  capBlenderJobMemoryMb,
  capGpuJobMemoryMb,
  LOW_MEMORY_FALLBACK_JOB_MB,
  LOW_MEMORY_MAX_JOB_MB,
  LOW_MEMORY_THREAD_ENV,
  LOW_MEMORY_TRELLIS_ATLAS_SIZE,
  LOW_MEMORY_TRELLIS_RESOLUTION,
  LOW_MEMORY_TRIPOSR_CHUNK_SIZE,
  LOW_MEMORY_TRIPOSR_MC_RESOLUTION,
  LOW_MEMORY_WINDOWS_HEADROOM_MB,
  resolveStudio3dMemoryProfile
} from './memory-profile.ts'

const GIB = 1024 ** 3

describe('studio3d automatic memory profile', () => {
  it('activates low-memory mode on 15 GB usable RAM (typical 16 GB PC with iGPU reservation) and leaves >= 6 GiB for Windows', () => {
    const profile = resolveStudio3dMemoryProfile(15 * GIB)
    expect(profile.lowMemory).toBe(true)
    expect(profile.systemRamGB).toBe(15)
    expect(profile.maxGpuJobMemoryMb).toBe(9216)
    expect(profile.maxGpuJobMemoryMb).toBeLessThanOrEqual(LOW_MEMORY_MAX_JOB_MB)
    expect(profile.reservedHeadroomMb).toBeGreaterThanOrEqual(LOW_MEMORY_WINDOWS_HEADROOM_MB)
    expect(profile.triposrMcResolution).toBe(LOW_MEMORY_TRIPOSR_MC_RESOLUTION)
    expect(profile.triposrChunkSize).toBe(LOW_MEMORY_TRIPOSR_CHUNK_SIZE)
    expect(profile.trellisResolution).toBe(LOW_MEMORY_TRELLIS_RESOLUTION)
    expect(profile.trellisAtlasSize).toBe(LOW_MEMORY_TRELLIS_ATLAS_SIZE)
    expect(profile.extraEnv).toEqual(LOW_MEMORY_THREAD_ENV)
    expect(capGpuJobMemoryMb(12_288, profile)).toBe(9216)
    expect(capGpuJobMemoryMb(16_384, profile)).toBe(9216)
    expect(capBlenderJobMemoryMb(4096, profile)).toBe(4096)

    // Fractional 15.3 GiB usable RAM also preserves >= 6 GiB Windows headroom and stays <= 10 GiB.
    const fractional = resolveStudio3dMemoryProfile(Math.round(15.3 * GIB))
    expect(fractional.lowMemory).toBe(true)
    expect(fractional.maxGpuJobMemoryMb).toBe(9472)
    expect(fractional.systemRamMb - fractional.maxGpuJobMemoryMb!).toBeGreaterThanOrEqual(LOW_MEMORY_WINDOWS_HEADROOM_MB)
    expect(fractional.maxGpuJobMemoryMb!).toBeLessThanOrEqual(LOW_MEMORY_MAX_JOB_MB)
  })

  it('targets <= 10 GiB job memory and keeps 6 GiB Windows headroom on 16 GB RAM systems', () => {
    const profile = resolveStudio3dMemoryProfile(16 * GIB)
    expect(profile.lowMemory).toBe(true)
    expect(profile.systemRamGB).toBe(16)
    expect(profile.maxGpuJobMemoryMb).toBe(10_240)
    expect(profile.maxGpuJobMemoryMb).toBeLessThanOrEqual(10 * 1024)
    expect(profile.reservedHeadroomMb).toBe(6 * 1024)
    expect(capGpuJobMemoryMb(12_288, profile)).toBe(10_240)
    expect(capGpuJobMemoryMb(16_384, profile)).toBe(10_240)
    expect(capGpuJobMemoryMb(6144, profile)).toBe(6144)
    expect(capBlenderJobMemoryMb(4096, profile)).toBe(4096)

    // 15.8 GiB usable RAM rounds to 16 GB and still leaves >= 6 GiB Windows headroom.
    const almost16 = resolveStudio3dMemoryProfile(Math.round(15.8 * GIB))
    expect(almost16.lowMemory).toBe(true)
    expect(almost16.systemRamGB).toBe(16)
    expect(almost16.maxGpuJobMemoryMb).toBe(9984)
    expect(almost16.systemRamMb - almost16.maxGpuJobMemoryMb!).toBeGreaterThanOrEqual(LOW_MEMORY_WINDOWS_HEADROOM_MB)
  })

  it('preserves full larger profiles on 24 GB and 32 GB systems (including 23.6 GiB hardware-reserved 24 GB PCs)', () => {
    for (const bytes of [Math.round(23.6 * GIB), 24 * GIB, 32 * GIB]) {
      const profile = resolveStudio3dMemoryProfile(bytes)
      expect(profile.lowMemory).toBe(false)
      expect(profile.maxGpuJobMemoryMb).toBeNull()
      expect(profile.maxBlenderJobMemoryMb).toBeNull()
      expect(profile.triposrMcResolution).toBe(256)
      expect(profile.triposrChunkSize).toBe(8192)
      expect(profile.trellisResolution).toBe(1024)
      expect(profile.trellisAtlasSize).toBe(1024)
      expect(profile.extraEnv).toEqual({})
      expect(capGpuJobMemoryMb(12_288, profile)).toBe(12_288)
      expect(capGpuJobMemoryMb(16_384, profile)).toBe(16_384)
      expect(capBlenderJobMemoryMb(4096, profile)).toBe(4096)
    }
  })

  it('stays within sandbox-run bounds on smaller or unreadable RAM readings', () => {
    const eightGb = resolveStudio3dMemoryProfile(8 * GIB)
    expect(eightGb.lowMemory).toBe(true)
    expect(eightGb.maxGpuJobMemoryMb).toBe(2048)
    expect(capBlenderJobMemoryMb(4096, eightGb)).toBe(2048)

    const fourGb = resolveStudio3dMemoryProfile(4 * GIB)
    expect(fourGb.lowMemory).toBe(true)
    expect(fourGb.maxGpuJobMemoryMb).toBe(2048)
    expect(fourGb.maxGpuJobMemoryMb!).toBeGreaterThanOrEqual(64)

    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fallback = resolveStudio3dMemoryProfile(bad)
      expect(fallback.lowMemory).toBe(true)
      expect(fallback.maxGpuJobMemoryMb).toBe(LOW_MEMORY_FALLBACK_JOB_MB)
      expect(fallback.maxGpuJobMemoryMb!).toBeLessThanOrEqual(LOW_MEMORY_MAX_JOB_MB)
    }
  })
})
