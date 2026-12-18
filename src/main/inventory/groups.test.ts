// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { assignGroups } from './groups.ts'
import type { UngroupedModFile } from './groups.ts'

function loose(relPath: string, bytes: number): UngroupedModFile {
  return { relPath, bytes, modifiedAt: '2026-11-20T18:00:00.000Z', hash: { status: 'not-needed' }, depth: 0, kind: 'other' }
}

describe('assignGroups', () => {
  it('keeps both loose files whose names differ only in letter case in one group', () => {
    const { files, groups } = assignGroups([loose('Foo.txt', 3), loose('foo.txt', 5)], { status: 'not-found' })
    expect(files.map((f) => f.groupId)).toEqual(['file:foo.txt', 'file:foo.txt'])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ id: 'file:foo.txt', files: ['Foo.txt', 'foo.txt'], bytes: 8 })
  })

  it('drops ambiguous CurseForge basenames shared by multiple addons and prefers fileNameOnDisk over module names (Ember #2 L2)', () => {
    const cf = {
      status: 'found' as const,
      file: 'C:\\CF\\AddonGameInstance.json',
      addons: [
        {
          addonId: 1,
          fileId: 11,
          name: 'Addon One',
          fileNameOnDisk: 'One/one_main.package',
          fileDate: '2026-11-20T00:00:00.000Z',
          moduleNames: ['shared_module.package', 'preferred.package']
        },
        {
          addonId: 2,
          fileId: 22,
          name: 'Addon Two',
          fileNameOnDisk: 'Two/preferred.package',
          fileDate: '2026-11-20T00:00:00.000Z',
          moduleNames: ['shared_module.package']
        }
      ]
    }
    const { files } = assignGroups(
      [loose('Loose/shared_module.package', 10), loose('Loose/preferred.package', 20)],
      cf
    )
    // shared_module.package is in both addons' moduleNames -> ambiguous, falls back to folder group
    expect(files.find((f) => f.relPath === 'Loose/shared_module.package')?.groupId).toBe('dir:loose')
    // preferred.package is Addon Two's fileNameOnDisk vs Addon One's moduleName -> fileNameOnDisk wins
    expect(files.find((f) => f.relPath === 'Loose/preferred.package')?.groupId).toBe('cf:2')
  })
})
