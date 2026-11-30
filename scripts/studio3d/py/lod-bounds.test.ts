// @vitest-environment node
// Runs the bpy-free Python tests (test_lod_bounds.py, test_fit_math.py) with the machine's Python 3, so the LOD1/LOD2
// post-decimation fit fix and the photo scale step are checked on every `npm test`, not only on a PC with Blender.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const PY_DIR = dirname(fileURLToPath(import.meta.url))

function findPython(): string | null {
  for (const candidate of ['python3', 'python', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' })
    if (probe.status === 0 && probe.stdout.trim() === '3') return candidate
  }
  return null
}

const python = findPython()

describe('LOD bounds correction (Python, no Blender)', () => {
  it.skipIf(python === null).each(['test_lod_bounds.py', 'test_fit_math.py'])('%s passes', (file) => {
    const run = spawnSync(python!, ['-B', join(PY_DIR, file)], { cwd: PY_DIR, encoding: 'utf8' })
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
  })

  it('finds a Python 3 on CI', () => {
    if (process.env.CI) expect(python, 'no python3/python/py on PATH').not.toBeNull()
  })
})
