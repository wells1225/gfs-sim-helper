import type { AutoFixPlanPreview } from '../model.ts'
import { PATCH_DAY_STEPS, type PatchDaySetAsidePreview, type PatchDayState } from '../patchday.ts'

export function samplePatchDayState(overrides: Partial<PatchDayState> = {}): PatchDayState {
  return {
    ready: true,
    gameVersion: '1.131.15.1020',
    catalogCheckedFor: '1.131.15.1020',
    episode: {
      fromVersion: '1.130.60.1030',
      toVersion: '1.131.15.1020',
      noticedAt: '2026-12-08T10:00:00.000Z',
      closedAt: null
    },
    steps: PATCH_DAY_STEPS.map((id) => ({
      id,
      state: id === 'saves-copied' ? 'done' : 'not-yet',
      at: id === 'saves-copied' ? '2026-12-08T10:05:00.000Z' : null,
      runId: null,
      blockedBy: null
    })),
    note: null,
    ...overrides
  }
}

export function samplePatchDayPreview(scanId: string): PatchDaySetAsidePreview {
  const plan: AutoFixPlanPreview = {
    planId: 'plan-v011-1',
    issue: 'after-update',
    headline: 'Ready to set aside the mods you picked',
    summary: '',
    steps: [
      {
        id: 'step-ui',
        fix: 'disable-group',
        label: 'Set aside UI Cheats Extension',
        detail: '',
        undoable: true,
        source: 'deterministic',
        findingId: null,
        groupId: 'cf:901234'
      }
    ],
    advisories: [],
    canOfferAi: false,
    aiPreviewText: null,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }
  return {
    planId: plan.planId,
    scanId,
    plan,
    rows: [
      {
        stepId: 'step-ui',
        groupId: 'cf:901234',
        label: 'UI Cheats Extension',
        reason: 'broken-for-this-version',
        preTicked: true,
        removalRisk: {
          note: 'Check custom UI settings before saving over your main household.',
          hasSource: true
        },
        canOpen: ['catalog', 'curseforge', 'removal-source']
      }
    ]
  }
}
