// v0.10.0 townie fixer card (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.8). Contract stub: renders nothing.
// PR-3 owns src/renderer/towniefixer/** and builds the card here; CcInspectorScreen.tsx mounts it and is not edited
// again, so these props are the whole seam. While TOWNIE_FIXER_READY is false the card does not render.
import type { CcSnapshotSummary } from '../../shared/ccinspector.ts'

export interface TownieFixerCardProps {
  /** The current snapshot, or null once a change to Mods has cleared it (the card stays mounted to show Done/Undo). */
  summary: CcSnapshotSummary | null
  /** After a change or an undo: the screen reloads its snapshot and the list. */
  onChanged(): Promise<void>
}

export function TownieFixerCard(_props: TownieFixerCardProps): null {
  return null
}
