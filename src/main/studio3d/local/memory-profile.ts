// Automatic memory-conscious sizing for local 3D Creator jobs (SD-Turbo, TripoSR, trellis.cpp, Blender).
// On systems with < 24 GB RAM (notably 16 GB Windows PCs, which often report 15–16 GiB usable RAM), keeps
// >= 6 GiB headroom for Windows + Sims Helper and caps every GPU job at <= 10 GiB while preserving larger
// (>= 24 GB) profiles untouched.
import { totalmem } from 'node:os'
import { TIER_MID_MIN_RAM_GB } from '../model-picker.ts'
import { systemRamBytesToGB } from '../pc-check.ts'

const MIB = 1024 * 1024

/** Matches model-picker.ts TIER_MID_MIN_RAM_GB: < 24 GB RAM activates automatic low-memory mode. */
export const LOW_MEMORY_THRESHOLD_GB = TIER_MID_MIN_RAM_GB

/** Headroom reserved for Windows, DWM, and Sims Helper on low-memory systems (6 GiB). */
export const LOW_MEMORY_WINDOWS_HEADROOM_MB = 6 * 1024

/** Target upper bound for any single GPU job on 16 GB / low-memory systems (10 GiB). */
export const LOW_MEMORY_MAX_JOB_MB = 10 * 1024

/** Floor for low-memory GPU job cap when total RAM is well below 16 GB (stays within sandbox-run 64..65536). */
export const LOW_MEMORY_MIN_JOB_MB = 2048

/** Conservative cap when system RAM cannot be read (fail-safe <= 10 GiB). */
export const LOW_MEMORY_FALLBACK_JOB_MB = 8 * 1024

const SANDBOX_MIN_MEMORY_MB = 64
const CAP_QUANTUM_MB = 256

/** Memory-conscious TripoSR defaults for < 24 GB systems (192^3 is 58% fewer voxels than 256^3). */
export const LOW_MEMORY_TRIPOSR_MC_RESOLUTION = 192
export const LOW_MEMORY_TRIPOSR_CHUNK_SIZE = 4096

/** Memory-conscious trellis.cpp defaults if ever invoked on a < 24 GB system. */
export const LOW_MEMORY_TRELLIS_RESOLUTION = 512 as const
export const LOW_MEMORY_TRELLIS_ATLAS_SIZE = 512

/**
 * Sandbox-allowlisted thread caps (native/sandbox-run/src/Security.cs AllowedEnvNames) to reduce per-thread
 * OpenMP / BLAS scratch buffers on low-memory systems.
 */
export const LOW_MEMORY_THREAD_ENV: Readonly<Record<string, string>> = {
  OMP_NUM_THREADS: '4',
  OPENBLAS_NUM_THREADS: '4',
  MKL_NUM_THREADS: '4',
  NUMEXPR_NUM_THREADS: '4'
}

export interface Studio3dMemoryProfile {
  lowMemory: boolean
  systemRamGB: number
  systemRamMb: number
  reservedHeadroomMb: number
  maxGpuJobMemoryMb: number | null
  maxBlenderJobMemoryMb: number | null
  triposrMcResolution: number
  triposrChunkSize: number
  trellisResolution: 512 | 1024
  trellisAtlasSize: number
  extraEnv: Readonly<Record<string, string>>
}

const STANDARD_TRIPOSR_MC_RESOLUTION = 256
const STANDARD_TRIPOSR_CHUNK_SIZE = 8192
const STANDARD_TRELLIS_RESOLUTION = 1024 as const
const STANDARD_TRELLIS_ATLAS_SIZE = 1024
const STANDARD_BLENDER_MEMORY_MB = 4096

function floorQuantum(mb: number): number {
  return Math.floor(mb / CAP_QUANTUM_MB) * CAP_QUANTUM_MB
}

/**
 * Resolves automatic memory-conscious settings from total system RAM in bytes.
 * - >= 24 GB (rounded via systemRamBytesToGB): preserves full larger profiles (`lowMemory: false`).
 * - < 24 GB (including 15 GB usable on 16 GB PCs and 16 GB exact): activates low-memory mode, reserves
 *   6 GiB Windows headroom, caps single GPU jobs at <= 10 GiB (9 GiB on 15 GiB, 10 GiB on 16 GiB), and
 *   selects lighter defaults for TripoSR / trellis.cpp + allowlisted thread caps.
 */
export function resolveStudio3dMemoryProfile(totalRamBytes: number = totalmem()): Studio3dMemoryProfile {
  const validBytes = Number.isFinite(totalRamBytes) && totalRamBytes > 0
  const systemRamGB = validBytes ? systemRamBytesToGB(totalRamBytes) : 0
  const systemRamMb = validBytes ? Math.floor(totalRamBytes / MIB) : 0

  if (validBytes && systemRamGB >= LOW_MEMORY_THRESHOLD_GB) {
    return {
      lowMemory: false,
      systemRamGB,
      systemRamMb,
      reservedHeadroomMb: 0,
      maxGpuJobMemoryMb: null,
      maxBlenderJobMemoryMb: null,
      triposrMcResolution: STANDARD_TRIPOSR_MC_RESOLUTION,
      triposrChunkSize: STANDARD_TRIPOSR_CHUNK_SIZE,
      trellisResolution: STANDARD_TRELLIS_RESOLUTION,
      trellisAtlasSize: STANDARD_TRELLIS_ATLAS_SIZE,
      extraEnv: {}
    }
  }

  let maxGpuJobMemoryMb: number
  if (!validBytes) {
    maxGpuJobMemoryMb = LOW_MEMORY_FALLBACK_JOB_MB
  } else {
    const rawAfterHeadroom = systemRamMb - LOW_MEMORY_WINDOWS_HEADROOM_MB
    const floorMb = Math.min(LOW_MEMORY_MIN_JOB_MB, Math.max(SANDBOX_MIN_MEMORY_MB, Math.floor(systemRamMb / 2)))
    const quantized = rawAfterHeadroom >= floorMb ? floorQuantum(rawAfterHeadroom) : floorMb
    maxGpuJobMemoryMb = Math.min(LOW_MEMORY_MAX_JOB_MB, Math.max(floorMb, quantized))
  }

  const reservedHeadroomMb = validBytes ? Math.max(0, systemRamMb - maxGpuJobMemoryMb) : LOW_MEMORY_WINDOWS_HEADROOM_MB
  const maxBlenderJobMemoryMb = Math.min(STANDARD_BLENDER_MEMORY_MB, maxGpuJobMemoryMb)

  return {
    lowMemory: true,
    systemRamGB,
    systemRamMb,
    reservedHeadroomMb,
    maxGpuJobMemoryMb,
    maxBlenderJobMemoryMb,
    triposrMcResolution: LOW_MEMORY_TRIPOSR_MC_RESOLUTION,
    triposrChunkSize: LOW_MEMORY_TRIPOSR_CHUNK_SIZE,
    trellisResolution: LOW_MEMORY_TRELLIS_RESOLUTION,
    trellisAtlasSize: LOW_MEMORY_TRELLIS_ATLAS_SIZE,
    extraEnv: LOW_MEMORY_THREAD_ENV
  }
}

/** Caps a GPU job's memoryMb under low-memory mode while preserving standard profile caps untouched. */
export function capGpuJobMemoryMb(defaultMemoryMb: number, profile: Studio3dMemoryProfile): number {
  if (!profile.lowMemory || profile.maxGpuJobMemoryMb === null) return defaultMemoryMb
  return Math.min(defaultMemoryMb, profile.maxGpuJobMemoryMb)
}

/** Caps a Blender job's memoryMb only when the low-memory budget is below the default cap. */
export function capBlenderJobMemoryMb(defaultMemoryMb: number, profile: Studio3dMemoryProfile): number {
  if (!profile.lowMemory || profile.maxBlenderJobMemoryMb === null) return defaultMemoryMb
  return Math.min(defaultMemoryMb, profile.maxBlenderJobMemoryMb)
}
