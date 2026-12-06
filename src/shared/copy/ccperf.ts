// The words she reads for the CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.6). Contract
// stub: PR-1 owns this file and writes the chip, badge and detail words. Plain words only, and a heavy file is never
// called broken or bad: it is only slower to load.

/** The progress line while the build measures files (progress stage 'measuring'). */
export function measuringLabel(done: number, total: number | null): string {
  return total !== null
    ? `Checking how heavy your custom content is (${done.toLocaleString()} of ${total.toLocaleString()} files)...`
    : 'Checking how heavy your custom content is...'
}
