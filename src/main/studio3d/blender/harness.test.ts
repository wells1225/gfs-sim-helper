// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  collectPyHarnessFiles,
  computeBundleSha256,
  GENERATED_HARNESS_PATH,
  PY_HARNESS_DIR,
  renderHarnessModule
} from '../../../../scripts/studio3d/py/generate-harness.ts'
import {
  HARNESS_BUNDLE_SHA256,
  HARNESS_ENTRY,
  HARNESS_FILES,
  harnessOutboxFiles,
  harnessPinnedFiles
} from './harness.generated.ts'

describe('Blender Python harness generation (freshness & pins)', () => {
  it('harness.generated.ts is up to date with scripts/studio3d/py/*.py', async () => {
    const sources = await collectPyHarnessFiles(PY_HARNESS_DIR)
    const expected = renderHarnessModule(sources)
    const actual = (await readFile(GENERATED_HARNESS_PATH, 'utf8')).replaceAll('\r\n', '\n')
    expect(
      actual,
      'src/main/studio3d/blender/harness.generated.ts is stale! Run: node scripts/studio3d/py/generate-harness.ts'
    ).toBe(expected)
  })

  it('pins every embedded Python file with accurate UTF-8 byte count and SHA-256', () => {
    expect(HARNESS_FILES.length).toBeGreaterThanOrEqual(5)
    expect(HARNESS_FILES.some((file) => file.name === HARNESS_ENTRY)).toBe(true)

    for (const file of HARNESS_FILES) {
      expect(file.source.includes('\r')).toBe(false)
      expect(Buffer.byteLength(file.source, 'utf8')).toBe(file.bytes)
      expect(createHash('sha256').update(file.source, 'utf8').digest('hex')).toBe(file.sha256)
    }

    expect(HARNESS_BUNDLE_SHA256).toBe(computeBundleSha256(HARNESS_FILES))
  })

  it('harnessOutboxFiles and harnessPinnedFiles stay in 1:1 sync', () => {
    const outbox = harnessOutboxFiles()
    const pinned = harnessPinnedFiles()
    expect(outbox.map((item) => item.name)).toEqual(pinned.map((item) => item.name))
    for (let i = 0; i < outbox.length; i += 1) {
      const data = outbox[i]!.data
      expect(typeof data).toBe('string')
      expect(Buffer.byteLength(data as string, 'utf8')).toBe(pinned[i]!.bytes)
    }
  })

  it('harness.py fails closed on real Python when guardModule is missing, empty, or not a plain filename', () => {
    const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' })
    if (probe.status !== 0) return

    const harness = HARNESS_FILES.find((file) => file.name === HARNESS_ENTRY)!
    // Extract _install_guard from harness.py and run it directly without requiring bpy.
    const start = harness.source.indexOf('def _install_guard(')
    const end = harness.source.indexOf('\ndef _run_bpy_script(', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const snippet = harness.source.slice(start, end)
    const script = [
      'import importlib.util, os',
      snippet,
      'for bad in (None, "", "../guard.py", "sub/guard.py"):',
      '    try:',
      '        _install_guard("/tmp", bad, "/tmp")',
      '        raise AssertionError(f"expected RuntimeError for {bad!r}")',
      '    except RuntimeError as exc:',
      '        assert "guardModule" in str(exc), str(exc)',
      'print("ok")'
    ].join('\n')
    const run = spawnSync('python3', ['-c', script], { encoding: 'utf8' })
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout.trim()).toBe('ok')
  })
})
