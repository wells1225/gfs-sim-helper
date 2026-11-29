// The question admit.ts answers before every start: may this exe start, now, with these files?
import type { GameRunState, Sha256 } from '../../../shared/model.ts'
import type { VramReport } from './protocol.ts'

// blender: geometry on the CPU (Blender needs no GPU in the sandbox), including Blender's own post-install smoke
// test. gpu-tool: a pinned local AI binary on her GPU. smoke-test: the post-install check of a GPU tool. Plan
// section 2.4: GPU tools and their smoke tests start only when the game is not running and enough video memory is
// free, so a Blender-only PC never needs a GPU reading.
export type JobKind = 'blender' | 'gpu-tool' | 'smoke-test'

/** One file whose bytes were pinned (the add-on manifest for tools, the app itself for our harness). */
export interface PinnedFile {
  path: string
  bytes: number
  sha256: Sha256
}

export interface AdmitRequest {
  kind: JobKind
  toolsDir: string // studio3dPaths().toolsDir
  toolDir: string // <toolsDir>\<componentId>
  exe: PinnedFile // the program the launcher will start, inside toolDir
  harness: readonly PinnedFile[] // our harness files in the job's outbox folder
  args: readonly string[] // the tool's own arguments
  vramBytesNeeded: number | null // how much free video memory the job needs; null for a job that uses no GPU
}

/** What the disk says about one file, read without following a link at the file itself. */
export interface FileFacts {
  isFile: boolean // a plain file: not a folder, not a link
  links: number // hard links to the same bytes
  bytes: number
  sha256: Sha256
}

export interface AdmitDeps {
  gameState(): Promise<GameRunState> // asked fresh, never cached
  fileFacts(path: string): Promise<FileFacts | null> // null when it is missing or cannot be read
  probeVram(): Promise<VramReport>
}

export type AdmitDenial =
  | 'not-in-tools' // toolDir or the exe is not where the add-on keeps its tools
  | 'exe-changed' // the exe is missing, a link, or its size or SHA-256 differs from the pin
  | 'harness-changed' // a harness file is missing, a link, or differs from the pin
  | 'bad-args' // an argument the launcher should never pass on
  | 'game-running'
  | 'game-unknown' // the game check could not say: fail closed
  | 'vram-unknown' // no reading: fail closed
  | 'vram-low'

export type AdmitVerdict = { verdict: 'allow' } | { verdict: 'deny'; why: AdmitDenial }
