// "May this exe start" (v0.6.0-3d-creator.md, sections 2.1, 2.4, 2.5). Every path out of here is a deny unless
// each check said yes: a throw, a missing field, an unknown kind or an odd number is never an allow.
//
// Order: (1) the request's shape, paths and arguments, which read nothing; (2) the exe and the harness against
// their pins, which reads the files; (3) for GPU kinds only, the game and then free video memory. The two live
// readings come last on purpose: hashing can take seconds, and a game check made before it would be stale by the
// time the launcher starts. The game is asked exactly once per call, fresh.
import type { AdmitDenial, AdmitDeps, AdmitRequest, AdmitVerdict, PinnedFile } from './admit-types.ts'
import { mostFreeVram } from './protocol.ts'

/** All arguments together, counting 3 extra per argument for quotes and a space. Windows allows 32,767 for the
 *  whole command line; this leaves room for the exe path and for the launcher doubling backslashes. */
export const MAX_ARGS_CHARS = 16_000

const SHA256 = /^[0-9a-f]{64}$/
const DRIVE = /^[a-z]:$/
const deny = (why: AdmitDenial): AdmitVerdict => ({ verdict: 'deny', why })

/** A path as folder names, compared the way Windows compares them (A-Z folded; other letters must match exactly,
 *  which can only deny more). Null for anything that is not a plain path: '.', '..', empty names (so UNC and
 *  \\?\ forms), a ':' outside the drive (alternate data streams), control characters, and names ending in a dot
 *  or a space (Windows drops those, so two spellings would name one file). One leading separator is let through;
 *  the launcher is the layer that insists on a fixed local drive. */
function segments(path: unknown): string[] | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) return null
  const names = path.replace(/[A-Z]/g, (letter) => letter.toLowerCase()).split(/[\\/]/)
  if (names[0] === '') names.shift()
  for (const [index, name] of names.entries()) {
    if (name === '' || name === '.' || name === '..' || /[\u0000-\u001f]/.test(name) || /[. ]$/.test(name)) return null
    if (name.includes(':') && !(index === 0 && DRIVE.test(name))) return null
  }
  return names
}

/** True when `inner` is one level or more below `outer`. */
function strictlyInside(inner: string[] | null, outer: string[] | null): boolean {
  if (inner === null || outer === null || outer.length === 0 || inner.length <= outer.length) return false
  return outer.every((name, index) => inner[index] === name)
}

async function matchesPin(pin: PinnedFile, deps: AdmitDeps): Promise<boolean> {
  if (typeof pin !== 'object' || pin === null || typeof pin.path !== 'string' || pin.path.includes('\0')) return false
  if (typeof pin.sha256 !== 'string' || !SHA256.test(pin.sha256)) return false
  if (!Number.isSafeInteger(pin.bytes) || pin.bytes < 0) return false
  try {
    const facts = await deps.fileFacts(pin.path)
    return facts != null && facts.isFile === true && facts.links === 1 && facts.bytes === pin.bytes && facts.sha256 === pin.sha256
  } catch {
    return false
  }
}

export async function admitStart(request: AdmitRequest, deps: AdmitDeps): Promise<AdmitVerdict> {
  try {
    // 1. Nothing is read yet.
    if (typeof request !== 'object' || request === null) return deny('bad-args')
    const { kind, exe, harness, args } = request
    if (kind !== 'blender' && kind !== 'gpu-tool' && kind !== 'smoke-test') return deny('bad-args')
    const usesGpu = kind !== 'blender'

    const toolDir = segments(request.toolDir)
    const exePath = segments(exe?.path)
    if (!strictlyInside(toolDir, segments(request.toolsDir)) || !strictlyInside(exePath, toolDir)) return deny('not-in-tools')
    if (!exePath?.at(-1)?.endsWith('.exe')) return deny('not-in-tools')

    if (!Array.isArray(args) || !Array.isArray(harness)) return deny('bad-args')
    let argsChars = 0
    for (const arg of args) {
      if (typeof arg !== 'string' || arg.includes('\0')) return deny('bad-args')
      argsChars += arg.length + 3
      if (argsChars > MAX_ARGS_CHARS) return deny('bad-args')
    }

    const need = request.vramBytesNeeded
    if (usesGpu && !(typeof need === 'number' && Number.isFinite(need) && need > 0)) return deny('vram-unknown')

    // 2. The files, one at a time.
    if (!(await matchesPin(exe, deps))) return deny('exe-changed')
    for (const file of harness) if (!(await matchesPin(file, deps))) return deny('harness-changed')

    // 3. The live readings, as close to the start as this function can put them.
    if (!usesGpu) return { verdict: 'allow' }
    let game: unknown
    try {
      game = await deps.gameState()
    } catch {
      return deny('game-unknown')
    }
    if (game === 'running') return deny('game-running')
    if (game !== 'not-running') return deny('game-unknown')

    let free: number | null
    try {
      free = mostFreeVram(await deps.probeVram())
    } catch {
      return deny('vram-unknown')
    }
    if (typeof free !== 'number' || !Number.isFinite(free) || free < 0) return deny('vram-unknown')
    return free >= (need as number) ? { verdict: 'allow' } : deny('vram-low')
  } catch {
    return deny('bad-args')
  }
}
