// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkModFile, freeBytesOn, originalExists, readBoundedFile, sha256Bytes, splitRelPath } from './files.ts'

const roots: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-townie-files-')))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('towniefixer/files.ts', () => {
  it('splits valid forward-slash paths and rejects malformed ones', () => {
    expect(splitRelPath('CAS/Hair/wavy.package')).toEqual(['CAS', 'Hair', 'wavy.package'])
    expect(splitRelPath('single.package')).toEqual(['single.package'])
    for (const bad of ['', '/a.package', 'a//b.package', './a.package', '../a.package', 'a/../b.package', 'a\\b.package']) {
      expect(splitRelPath(bad), bad).toBeNull()
    }
  })

  it('checkModFile accepts a plain file and rejects symlinks, directories, and malformed paths', async () => {
    const root = await makeTempDir()
    const mods = join(root, 'Mods')
    const outside = join(root, 'Outside')
    await mkdir(join(mods, 'CAS', 'Hair'), { recursive: true })
    await mkdir(outside, { recursive: true })

    const plainPath = join(mods, 'CAS', 'Hair', 'good.package')
    const data = Buffer.from('DBPF-test-payload')
    await writeFile(plainPath, data)
    await writeFile(join(outside, 'secret.package'), data)

    const ok = await checkModFile(mods, 'CAS/Hair/good.package')
    expect(ok.status).toBe('ok')
    if (ok.status === 'ok') {
      expect(ok.fullPath).toBe(plainPath)
      expect(ok.bytes).toBe(data.length)
      expect(ok.mtimeMs).toBeGreaterThan(0)
    }

    // Missing file returns 'missing'
    expect((await checkModFile(mods, 'CAS/Hair/nope.package')).status).toBe('missing')

    // Symlinked file returns 'link'
    await symlink(join(outside, 'secret.package'), join(mods, 'CAS', 'Hair', 'linked.package'))
    expect((await checkModFile(mods, 'CAS/Hair/linked.package')).status).toBe('link')

    // Symlinked intermediate folder returns 'link'
    await symlink(outside, join(mods, 'LinkedDir'))
    expect((await checkModFile(mods, 'LinkedDir/secret.package')).status).toBe('link')

    // Symlinked Mods root returns 'link'
    const linkedMods = join(root, 'ModsLink')
    await symlink(mods, linkedMods)
    expect((await checkModFile(linkedMods, 'CAS/Hair/good.package')).status).toBe('link')

    // Directory at target path returns 'link'
    await mkdir(join(mods, 'CAS', 'FolderAsFile.package'))
    expect((await checkModFile(mods, 'CAS/FolderAsFile.package')).status).toBe('link')

    // Malformed path returns 'link'
    expect((await checkModFile(mods, '../Outside/secret.package')).status).toBe('link')
  })

  it('readBoundedFile reads within cap and refuses oversized, missing, or non-file targets', async () => {
    const root = await makeTempDir()
    const file = join(root, 'item.package')
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    await writeFile(file, bytes)

    const got = await readBoundedFile(file, 8)
    expect(got).toEqual(bytes)
    expect(sha256Bytes(got!)).toBe(createHash('sha256').update(bytes).digest('hex'))

    // Empty file
    const empty = join(root, 'empty.package')
    await writeFile(empty, new Uint8Array(0))
    expect(await readBoundedFile(empty, 8)).toEqual(new Uint8Array(0))

    // Over cap
    expect(await readBoundedFile(file, 7)).toBeNull()
    // Missing
    expect(await readBoundedFile(join(root, 'missing.package'), 1024)).toBeNull()
    // Directory
    expect(await readBoundedFile(root, 1024)).toBeNull()
  })

  it('originalExists returns false ONLY on ENOENT and fails closed to true on any other condition', async () => {
    const root = await makeTempDir()
    const holding = join(root, 'holding')
    await mkdir(holding, { recursive: true })

    // Missing entry folder -> ENOENT -> false
    expect(await originalExists(holding, '20261206-120000-0001')).toBe(false)

    // Entry folder exists with patched/ only, no original/ -> ENOENT -> false
    await mkdir(join(holding, '20261206-120000-0002', 'patched'), { recursive: true })
    expect(await originalExists(holding, '20261206-120000-0002')).toBe(false)

    // original/ exists as dir -> true
    await mkdir(join(holding, '20261206-120000-0003', 'original'), { recursive: true })
    expect(await originalExists(holding, '20261206-120000-0003')).toBe(true)

    // original exists as file -> true
    await mkdir(join(holding, '20261206-120000-0004'), { recursive: true })
    await writeFile(join(holding, '20261206-120000-0004', 'original'), 'x')
    expect(await originalExists(holding, '20261206-120000-0004')).toBe(true)

    // Entry path itself is a regular file -> fails closed to true. POSIX throws ENOTDIR for lstat(file/original),
    // but Windows throws ENOENT, which is why originalExists checks lstat(entryDir).isDirectory() first.
    await writeFile(join(holding, '20261206-120000-0005'), 'not-a-dir')
    expect(await originalExists(holding, '20261206-120000-0005')).toBe(true)

    // Entry path is a symlink (junction on Windows) to a folder with no original/ inside -> fails closed to true
    const elsewhere = join(root, 'elsewhere')
    await mkdir(elsewhere, { recursive: true })
    await symlink(elsewhere, join(holding, '20261206-120000-0006'), 'junction')
    expect(await originalExists(holding, '20261206-120000-0006')).toBe(true)

    // Unsafe id -> fails closed to true
    expect(await originalExists(holding, '../escape')).toBe(true)
  })

  it('freeBytesOn returns free space for a valid folder', async () => {
    const root = await makeTempDir()
    const bytes = await freeBytesOn(join(root, 'nonexistent-child'))
    expect(typeof bytes).toBe('number')
    expect(bytes!).toBeGreaterThan(0)
  })
})
