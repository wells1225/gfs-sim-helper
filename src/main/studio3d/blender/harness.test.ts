// @vitest-environment node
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
})
