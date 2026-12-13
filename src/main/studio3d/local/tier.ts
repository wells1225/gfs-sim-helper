// Tier and modelId wiring for local Photo-to-3D AI runners (PR 3D-11, Spike K4 findings #6 & #7).
// Maps Studio3dTier / Studio3dModelId -> trellis2-q8 | trellis2-q4 | triposr | procedural-only refusal.
// MV-Adapter stays dropped across all tiers (owner decision, 2026-11-28).
import type { Studio3dComponentId, Studio3dModelId, Studio3dTier } from '../../../shared/model.ts'
import { TRELLIS_MIN_DRIVER_MAJOR } from '../addon/manifest.ts'
import type { InstalledState } from '../addon/state.ts'
import { MIN_BLACKWELL_DRIVER_MAJOR } from '../model-picker.ts'
import { capGpuJobMemoryMb, resolveStudio3dMemoryProfile } from './memory-profile.ts'
import {
  TRELLIS_MEMORY_MB,
  TRELLIS_MIN_VRAM_BYTES,
  TRELLIS_RUNTIME_COMPONENT,
  TRELLIS_TIME_SEC,
  TRELLIS_WEIGHTS_COMPONENT
} from './trellis.ts'
import { TRIPOSR_MEMORY_MB, TRIPOSR_MIN_VRAM_BYTES, TRIPOSR_TIME_SEC } from './triposr.ts'
import {
  LOCAL_AI_MESSAGES,
  type LocalAiRunnerId,
  type LocalAiSelection,
  type LocalAiSpec
} from './types.ts'

export const LOCAL_AI_SPECS: Readonly<Record<Exclude<Studio3dTier, 'procedural-only'>, LocalAiSpec>> = {
  'high-local': {
    tier: 'high-local',
    modelId: 'trellis2-gguf-q8',
    runner: 'trellis2-q8',
    label: 'trellis.cpp (Q8)',
    requiredComponents: [TRELLIS_RUNTIME_COMPONENT, TRELLIS_WEIGHTS_COMPONENT.q8],
    minVramBytes: TRELLIS_MIN_VRAM_BYTES.q8,
    memoryMb: TRELLIS_MEMORY_MB.q8,
    timeSec: TRELLIS_TIME_SEC,
    minNvidiaDriverMajor: TRELLIS_MIN_DRIVER_MAJOR,
    needsVcppRuntime: true,
    vertexColoredOutput: false
  },
  'mid-local': {
    tier: 'mid-local',
    modelId: 'trellis2-gguf-q4',
    runner: 'trellis2-q4',
    label: 'trellis.cpp (Q4)',
    requiredComponents: [TRELLIS_RUNTIME_COMPONENT, TRELLIS_WEIGHTS_COMPONENT.q4],
    minVramBytes: TRELLIS_MIN_VRAM_BYTES.q4,
    memoryMb: TRELLIS_MEMORY_MB.q4,
    timeSec: TRELLIS_TIME_SEC,
    minNvidiaDriverMajor: TRELLIS_MIN_DRIVER_MAJOR,
    needsVcppRuntime: true,
    vertexColoredOutput: false
  },
  'tight-local': {
    tier: 'tight-local',
    modelId: 'triposr-mvadapter', // Phase 1 contract id; MV-Adapter is dropped, only TripoSR runs
    runner: 'triposr',
    label: 'TripoSR (Embeddable Python 3.11.9)',
    requiredComponents: ['python', 'triposr'],
    minVramBytes: TRIPOSR_MIN_VRAM_BYTES,
    memoryMb: TRIPOSR_MEMORY_MB,
    timeSec: TRIPOSR_TIME_SEC,
    minNvidiaDriverMajor: MIN_BLACKWELL_DRIVER_MAJOR,
    needsVcppRuntime: true,
    vertexColoredOutput: true
  }
}

const MODEL_ID_TO_TIER: Readonly<Record<Studio3dModelId, Studio3dTier>> = {
  'trellis2-gguf-q8': 'high-local',
  'trellis2-gguf-q4': 'mid-local',
  'triposr-mvadapter': 'tight-local',
  'procedural-blender': 'procedural-only'
}

/** Selects the local Photo-to-3D runner for a hardware tier, or returns a clean procedural-only refusal. */
export function selectLocalRunnerForTier(tier: Studio3dTier, totalRamBytes?: number): LocalAiSelection {
  if (tier === 'procedural-only') {
    return {
      supported: false,
      tier: 'procedural-only',
      modelId: 'procedural-blender',
      why: 'procedural-only',
      message: LOCAL_AI_MESSAGES['procedural-only']
    }
  }
  const base = LOCAL_AI_SPECS[tier]
  if (totalRamBytes === undefined) return { supported: true, spec: base }
  const profile = resolveStudio3dMemoryProfile(totalRamBytes)
  return {
    supported: true,
    spec: {
      ...base,
      memoryMb: capGpuJobMemoryMb(base.memoryMb, profile)
    }
  }
}

/** Selects the local Photo-to-3D runner from a Phase-1 Studio3dModelId. */
export function selectLocalRunnerForModelId(modelId: Studio3dModelId, totalRamBytes?: number): LocalAiSelection {
  return selectLocalRunnerForTier(MODEL_ID_TO_TIER[modelId], totalRamBytes)
}

/** Returns the add-on component IDs needed for a local AI runner (never includes mv-adapter). */
export function requiredComponentsForRunner(runner: LocalAiRunnerId): readonly Studio3dComponentId[] {
  switch (runner) {
    case 'trellis2-q8':
      return LOCAL_AI_SPECS['high-local'].requiredComponents
    case 'trellis2-q4':
      return LOCAL_AI_SPECS['mid-local'].requiredComponents
    case 'triposr':
      return LOCAL_AI_SPECS['tight-local'].requiredComponents
  }
}

export type LocalAiReadiness =
  | { ready: true; spec: LocalAiSpec }
  | { ready: false; why: 'procedural-only'; message: string }
  | { ready: false; why: 'missing-components'; spec: LocalAiSpec; missing: Studio3dComponentId[]; message: string }

/**
 * Checks whether the tier supports local Photo-to-3D and whether its required components exist in `installed`.
 * For `triposr`, a co-located `triposr/python/python.exe` inside the `triposr` component satisfies `'python'`.
 */
export function checkLocalRunnerReadiness(
  tier: Studio3dTier,
  installed: InstalledState
): LocalAiReadiness {
  const selection = selectLocalRunnerForTier(tier)
  if (!selection.supported) {
    return { ready: false, why: 'procedural-only', message: selection.message }
  }
  const { spec } = selection
  const hasColocatedPython =
    installed.components.triposr?.files.some((f) => f.path === 'triposr/python/python.exe') ?? false
  const missing = spec.requiredComponents.filter((id) => {
    if (id === 'python' && spec.runner === 'triposr' && hasColocatedPython) return false
    return installed.components[id] === undefined
  })
  if (missing.length > 0) {
    return {
      ready: false,
      why: 'missing-components',
      spec,
      missing,
      message: LOCAL_AI_MESSAGES['not-installed']
    }
  }
  return { ready: true, spec }
}
