// Public entry point for PR 3D-11: Local AI Photo-to-3D runners (trellis.cpp Q8/Q4, TripoSR, tier wiring).
import type { Studio3dModelId, Studio3dTier } from '../../../shared/model.ts'
import { selectLocalRunnerForModelId, selectLocalRunnerForTier } from './tier.ts'
import { runTrellis } from './trellis.ts'
import { runTripoSr } from './triposr.ts'
import type { LocalAiDeps, LocalAiInput, LocalAiOutcome } from './types.ts'

export * from './memory-profile.ts'
export * from './output.ts'
export * from './python-runtime.ts'
export * from './tier.ts'
export * from './trellis.ts'
export * from './triposr.ts'
export * from './types.ts'
export * from './vcpp.ts'
export * from './wheel.ts'

/**
 * Runs the tier-appropriate local Photo-to-3D runner (`trellis2-q8`, `trellis2-q4`, or `triposr`).
 * Refuses `procedural-only` cleanly without touching the sandbox job manager or GPU.
 */
export async function runLocalPhotoTo3d(
  tier: Studio3dTier,
  input: LocalAiInput,
  deps: LocalAiDeps
): Promise<LocalAiOutcome> {
  const selection = selectLocalRunnerForTier(tier)
  if (!selection.supported) {
    return {
      status: 'failed',
      why: 'procedural-only',
      runner: null,
      message: selection.message,
      detail: 'tier procedural-only has no local AI GPU runner'
    }
  }

  switch (selection.spec.runner) {
    case 'trellis2-q8':
      return runTrellis('q8', input, deps)
    case 'trellis2-q4':
      return runTrellis('q4', input, deps)
    case 'triposr':
      return runTripoSr(input, deps)
  }
}

/** Runs the local Photo-to-3D runner selected from a Phase-1 Studio3dModelId. */
export async function runLocalPhotoTo3dForModel(
  modelId: Studio3dModelId,
  input: LocalAiInput,
  deps: LocalAiDeps
): Promise<LocalAiOutcome> {
  const selection = selectLocalRunnerForModelId(modelId)
  if (!selection.supported) {
    return {
      status: 'failed',
      why: 'procedural-only',
      runner: null,
      message: selection.message,
      detail: `model ${modelId} has no local AI GPU runner`
    }
  }
  return runLocalPhotoTo3d(selection.spec.tier, input, deps)
}

export interface LocalAiRunner {
  runForTier(tier: Studio3dTier, input: LocalAiInput): Promise<LocalAiOutcome>
  runForModel(modelId: Studio3dModelId, input: LocalAiInput): Promise<LocalAiOutcome>
  cancel(): boolean
  running(): boolean
}

export function createLocalAiRunner(deps: LocalAiDeps): LocalAiRunner {
  return {
    runForTier: (tier, input) => runLocalPhotoTo3d(tier, input, deps),
    runForModel: (modelId, input) => runLocalPhotoTo3dForModel(modelId, input, deps),
    cancel: () => deps.jobManager.cancel(),
    running: () => deps.jobManager.running()
  }
}
