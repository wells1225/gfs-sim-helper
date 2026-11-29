// The only file under src/ that starts a program for the 3D Creator (gate-lint.test.ts, launchProblems). It starts
// sandbox-run.exe from the app's resources folder and nothing else; every tool runs inside that launcher.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import type { LaunchAnswer, SandboxLauncher } from './protocol.ts'

const LAUNCHER_PATH = join(process.resourcesPath, 'sandbox-run.exe')

// The launcher prints one JSON line; a tool's own output goes to log.txt in its work folder, not here.
const MAX_ANSWER_BYTES = 64 * 1024

export const sandboxLauncher: SandboxLauncher = {
  start(args, options) {
    return new Promise<LaunchAnswer>((resolve) => {
      execFile(
        LAUNCHER_PATH,
        [...args],
        {
          windowsHide: true,
          timeout: options.timeoutMs,
          signal: options.signal,
          maxBuffer: MAX_ANSWER_BYTES,
          encoding: 'utf8'
        },
        (error, stdout) => {
          // Any exit code but 0 means the launcher itself broke (Program.cs), whatever it printed.
          if (options.signal.aborted) resolve({ status: 'stopped' })
          else if (error !== null) resolve({ status: 'broke', detail: error.message })
          else resolve({ status: 'answered', stdout })
        }
      )
    })
  }
}
