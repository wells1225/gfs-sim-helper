// @vitest-environment node
// The Theme Pack store against the real gate, in a temp app-data folder.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext } from '../ports.ts'
import { createContext } from '../services.ts'
import { checkThemePackManifest, createThemePackStore, sha256Hex, type ThemePackManifest, type ThemePackStore } from './store.ts'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

async function makeStore(): Promise<{ ctx: AppContext; store: ThemePackStore; stateDir: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-themepack-store-')))
  roots.push(root)
  const userHome = join(root, 'Users', 'Lila')
  const documentsDir = join(userHome, 'Documents')
  await mkdir(join(documentsDir, 'Electronic Arts', 'The Sims 4', 'Mods'), { recursive: true })
  const paths = appPaths({ localAppData: join(userHome, 'AppData', 'Local'), appData: join(userHome, 'AppData', 'Roaming'), desktopDir: join(userHome, 'Desktop'), env: {} })
  const host: Host = {
    documentsDir,
    env: { USERNAME: 'Lila', USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => [],
    fileVersion: async () => undefined
  }
  let seq = 0
  const ctx = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 30, 12, 0, 0)) },
    newId: () => `20261130-120000-${String(++seq).padStart(4, '0')}`,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (t) => Buffer.from(t, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null,
    pickImage: async () => null
  })
  return { ctx, store: createThemePackStore({ gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }), stateDir: paths.stateDir }
}

const MANIFEST: ThemePackManifest = {
  format: 1,
  packId: 'cozy-cabin',
  title: 'Cozy Cabin',
  objects: [{ id: 'lamp', template: 'lamp', category: 'decor', isLamp: true, swatches: 1 }],
  tunings: [{ id: 'cozy', tuningType: 'trait', tuningClass: 'Trait', name: 'cozy_cabin:trait_cozy' }],
  strings: [{ key: 'trait_name', text: 'Cozy' }]
}
const PACKAGE = new Uint8Array([0x44, 0x42, 0x50, 0x46, 1, 2, 3, 4])
const SCRIPT = new Uint8Array([0x50, 0x4b, 3, 4, 9, 9])

describe('Theme Pack manifest', () => {
  it('keeps exactly the plan §3 fields', () => {
    const checked = checkThemePackManifest({ ...MANIFEST, script: { file: 'cozy.ts4script' } })
    expect(checked).toEqual({ ok: true, manifest: { ...MANIFEST, script: { file: 'cozy.ts4script' } } })
  })
})

describe('createThemePackStore', () => {
  it('round-trips a manifest and its built files, recording the exact size and SHA-256', async () => {
    const { store } = await makeStore()
    expect(await store.list()).toEqual({ ok: true, packs: [] })
    const manifest = { ...MANIFEST, script: { file: 'cozy.ts4script' } }
    const saved = await store.saveBuild(manifest, [
      { name: 'cozy-cabin.package', bytes: PACKAGE },
      { name: 'cozy.ts4script', bytes: SCRIPT }
    ])
    if (!saved.ok) throw new Error(JSON.stringify(saved))
    expect(saved.stored.version).toBe(1)
    expect(saved.stored.manifest).toEqual(manifest)
    expect(saved.stored.versionFiles['1']).toEqual([
      { name: 'cozy-cabin.package', kind: 'package', bytes: PACKAGE.length, sha256: sha256Hex(PACKAGE) },
      { name: 'cozy.ts4script', kind: 'ts4script', bytes: SCRIPT.length, sha256: sha256Hex(SCRIPT) }
    ])
    expect(saved.stored.createdAt).toBe('2026-11-30T12:00:00.000Z')

    const got = await store.get('cozy-cabin')
    if (!got.ok || got.stored === null) throw new Error('not stored')
    expect(got.stored).toEqual(saved.stored)
    const read = await store.readArtifacts('cozy-cabin', 1, got.stored.versionFiles['1']!)
    if (!read.ok) throw new Error(read.detail)
    expect(read.files.map((f) => [f.name, [...f.data]])).toEqual([
      ['cozy-cabin.package', [...PACKAGE]],
      ['cozy.ts4script', [...SCRIPT]]
    ])

    const again = await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: new Uint8Array([9, 9, 9]) }])
    if (!again.ok) throw new Error(JSON.stringify(again))
    expect(again.stored.version).toBe(2)
    expect(Object.keys(again.stored.versionFiles).sort()).toEqual(['1', '2'])
  })

  it('catches a built file that changed on disk by its SHA-256', async () => {
    const { store, stateDir } = await makeStore()
    const saved = await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])
    if (!saved.ok) throw new Error('not saved')
    const path = join(stateDir, 'themepack-artifacts', 'cozy-cabin', 'v1', 'cozy-cabin.package')
    const tampered = new Uint8Array(PACKAGE)
    tampered[7] = 0xff
    await writeFile(path, tampered)
    const read = await store.readArtifacts('cozy-cabin', 1, saved.stored.versionFiles['1']!)
    expect(read).toEqual({ ok: false, detail: 'cozy-cabin.package is not the file that was built' })
    await rm(path)
    expect((await store.readArtifacts('cozy-cabin', 1, saved.stored.versionFiles['1']!)).ok).toBe(false)
  })

  it('answers damaged for a packs file it cannot trust and never writes over it', async () => {
    const { store, stateDir } = await makeStore()
    await mkdir(stateDir, { recursive: true })
    const file = join(stateDir, 'themepacks.json')
    for (const junk of ['{not json', JSON.stringify({ version: 1, packs: [{ manifest: { ...MANIFEST, format: 2 } }] }), JSON.stringify({ version: 9, packs: [] })]) {
      await writeFile(file, junk)
      expect(await store.list()).toEqual({ ok: false, damaged: true })
      expect(await store.get('cozy-cabin')).toEqual({ ok: false, damaged: true })
      expect(await store.update('cozy-cabin', () => null)).toEqual({ ok: false, why: 'damaged' })
      expect(await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])).toEqual({ ok: false, why: 'damaged' })
      expect((await store.writeArtifacts('cozy-cabin', 1, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])).ok).toBe(false)
      expect(await store.remove('cozy-cabin')).toBe(false)
      expect(await readFile(file, 'utf8')).toBe(junk)
    }
  })

  it('keeps a version to one .package and at most one .ts4script', async () => {
    const { store } = await makeStore()
    const pkg = { name: 'cozy-cabin.package', bytes: PACKAGE }
    const refusals = [
      [],
      [pkg, { name: 'a.ts4script', bytes: SCRIPT }, { name: 'b.ts4script', bytes: SCRIPT }],
      [pkg, { name: 'other.package', bytes: PACKAGE }],
      [{ name: 'a.ts4script', bytes: SCRIPT }],
      [pkg, { name: 'COZY-CABIN.package', bytes: PACKAGE }],
      [{ name: '../escape.package', bytes: PACKAGE }],
      [{ name: 'cozy-cabin.package', bytes: new Uint8Array(0) }]
    ]
    for (const artifacts of refusals) expect((await store.writeArtifacts('cozy-cabin', 1, artifacts)).ok).toBe(false)
    expect((await store.writeArtifacts('cozy-cabin', 1, [pkg, { name: 'a.ts4script', bytes: SCRIPT }])).ok).toBe(true)
    // A record of three files, or of two packages, is not one the store will keep.
    const spec = { name: 'cozy-cabin.package', kind: 'package' as const, bytes: PACKAGE.length, sha256: sha256Hex(PACKAGE) }
    expect((await store.readArtifacts('cozy-cabin', 1, [spec, { ...spec, name: 'x.package' }])).ok).toBe(false)
  })

  it('refuses a manifest the build would refuse, and a script file the manifest does not name', async () => {
    const { store } = await makeStore()
    expect(await store.saveBuild({ ...MANIFEST, packId: 'Bad Id' }, [{ name: 'x.package', bytes: PACKAGE }])).toEqual({ ok: false, why: 'invalid' })
    const mismatch = await store.saveBuild(MANIFEST, [
      { name: 'cozy-cabin.package', bytes: PACKAGE },
      { name: 'cozy.ts4script', bytes: SCRIPT }
    ])
    expect(mismatch).toEqual({ ok: false, why: 'invalid' })
  })

  it('removes a pack and its built files', async () => {
    const { store, stateDir } = await makeStore()
    await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])
    expect(await store.remove('cozy-cabin')).toBe(true)
    expect(await store.list()).toEqual({ ok: true, packs: [] })
    await expect(readFile(join(stateDir, 'themepack-artifacts', 'cozy-cabin', 'v1', 'cozy-cabin.package'))).rejects.toThrow()
  })
})
