// Free video memory, read by sandbox-run.exe's probe mode (DXGI adapter budget + LUID-matched GPU Adapter Memory
// Dedicated Usage performance counters). launch.ts starts it like every other start, so locate/host.ts stays as it is
// (ownership.md, "Free VRAM").
import { parseVramAnswer, type SandboxLauncher, type VramReport } from './protocol.ts'

const PROBE_TIMEOUT_MS = 15_000

export async function probeVram(launcher: SandboxLauncher): Promise<VramReport> {
  try {
    const answer = await launcher.start(['probe-vram'], { signal: new AbortController().signal, timeoutMs: PROBE_TIMEOUT_MS })
    if (answer.status !== 'answered') return { status: 'unknown', reason: 'the probe did not answer' }
    return parseVramAnswer(answer.stdout)
  } catch {
    return { status: 'unknown', reason: 'the probe could not start' }
  }
}
