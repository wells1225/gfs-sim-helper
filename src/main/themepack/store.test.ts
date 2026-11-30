// @vitest-environment node
// The Theme Pack store against the real gate, in a temp app-data folder.
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import type { AppContext } from '../ports.ts'
import { createContext } from '../services.ts'
import {
  checkThemePackManifest,
  createThemePackStore,
  sha256Hex,
  type ThemePackDraftPayload,
  type ThemePackManifest,
  type ThemePackStore
} from './store.ts'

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

const DRAFT: ThemePackDraftPayload = {
  format: 1,
  packId: 'cozy-cabin',
  tunings: [{ id: 'cozy', xml: '<I c="Trait" i="trait" m="traits.traits" n="cozy_cabin:trait_cozy" s="0"></I>' }],
  objectSpecs: [
    {
      id: 'lamp',
      template: 'lamp',
      category: 'decor',
      isLamp: true,
      swatches: 1,
      title: 'Lantern Lamp',
      description: 'A warm lantern-style table lamp.',
      price: 120,
      prompt: 'A small iron lantern with a warm glow.'
    }
  ],
  spentCents: 42
}
const SCRIPTED_MANIFEST: ThemePackManifest = { ...MANIFEST, script: { file: 'cozy.ts4script' } }
const SCRIPTED_DRAFT: ThemePackDraftPayload = {
  ...DRAFT,
  script: { path: 'sims_helper_cozy/__init__.py', file: 'cozy.ts4script', source: 'GREETING = "cozy"\n' }
}

const draftPath = (stateDir: string, packId = 'cozy-cabin'): string => join(stateDir, 'themepack-artifacts', packId, 'draft', 'plan.json')

describe('Theme Pack draft plans', () => {
  it('round-trips the paid plan, recording its exact size and SHA-256', async () => {
    const { store, stateDir } = await makeStore()
    const saved = await store.saveDraft(SCRIPTED_MANIFEST, SCRIPTED_DRAFT)
    if (!saved.ok) throw new Error(JSON.stringify(saved))
    expect(saved.stored).toMatchObject({ manifest: SCRIPTED_MANIFEST, version: 0, versionFiles: {}, installed: null })
    const bytes = new Uint8Array(await readFile(draftPath(stateDir)))
    expect(saved.stored.draft).toEqual({ bytes: bytes.byteLength, sha256: sha256Hex(bytes) })
    expect(JSON.parse(Buffer.from(bytes).toString('utf8'))).toEqual(SCRIPTED_DRAFT)

    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: true, manifest: SCRIPTED_MANIFEST, draft: SCRIPTED_DRAFT })
    const got = await store.get('cozy-cabin')
    expect(got).toEqual({ ok: true, stored: saved.stored })

    // Planned again while still a draft: the new plan replaces the old one.
    const again = await store.saveDraft(MANIFEST, { ...DRAFT, spentCents: 7 })
    if (!again.ok) throw new Error(JSON.stringify(again))
    expect(again.stored.createdAt).toBe(saved.stored.createdAt)
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: true, manifest: MANIFEST, draft: { ...DRAFT, spentCents: 7 } })
  })

  it('refuses a draft file that changed, went missing or was swapped for a link', async () => {
    const { store, stateDir } = await makeStore()
    const saved = await store.saveDraft(MANIFEST, DRAFT)
    if (!saved.ok) throw new Error(JSON.stringify(saved))
    const path = draftPath(stateDir)
    const original = await readFile(path)

    // Same size, one byte different: only the SHA-256 tells.
    const tampered = Buffer.from(original)
    tampered[tampered.indexOf('42')] = '9'.charCodeAt(0)
    expect(tampered.byteLength).toBe(original.byteLength)
    await writeFile(path, tampered)
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'tampered' })

    await writeFile(path, Buffer.concat([original, Buffer.from(' ')]))
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'tampered' })

    await rm(path)
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'missing' })

    const elsewhere = join(stateDir, 'elsewhere.json')
    await writeFile(elsewhere, original)
    await symlink(elsewhere, path)
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'tampered' })

    expect(await store.readDraft('no-such-pack')).toEqual({ ok: false, why: 'missing' })
    expect(await store.readDraft('Not An Id')).toEqual({ ok: false, why: 'missing' })
  })

  it('answers damaged for a recorded draft that no longer fits its manifest, and for a packs file it cannot trust', async () => {
    const { store, stateDir } = await makeStore()
    await store.saveDraft(MANIFEST, DRAFT)
    // A file that matches its record but is not a plan for this manifest: the record is rewritten to fit the junk.
    const junk = Buffer.from(JSON.stringify({ ...DRAFT, tunings: [{ id: 'someone-else', xml: '<I/>' }] }))
    await writeFile(draftPath(stateDir), junk)
    const packsFile = join(stateDir, 'themepacks.json')
    const packs = JSON.parse(await readFile(packsFile, 'utf8'))
    packs.packs[0].draft = { bytes: junk.byteLength, sha256: sha256Hex(junk) }
    await writeFile(packsFile, JSON.stringify(packs))
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'damaged' })

    await writeFile(packsFile, '{not json')
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'damaged' })
    expect(await store.saveDraft(MANIFEST, DRAFT)).toEqual({ ok: false, why: 'damaged' })
  })

  it('reads a packs file saved before drafts were kept, and writes it back with no draft', async () => {
    const { store, stateDir } = await makeStore()
    await mkdir(stateDir, { recursive: true })
    const older = {
      manifest: MANIFEST,
      createdAt: '2026-11-29T12:00:00.000Z',
      updatedAt: '2026-11-29T12:00:00.000Z',
      version: 0,
      versionFiles: {},
      installed: null
    }
    await writeFile(join(stateDir, 'themepacks.json'), JSON.stringify({ version: 1, packs: [older] }))
    expect(await store.list()).toEqual({ ok: true, packs: [{ ...older, draft: null }] })
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'missing' })
    const changed = await store.update('cozy-cabin', (current) => (current === null ? null : { ...current, updatedAt: '2026-11-30T12:00:00.000Z' }))
    expect(changed).toMatchObject({ ok: true, stored: { draft: null } })
    // A draft record of the wrong shape is a record the store cannot trust.
    await writeFile(join(stateDir, 'themepacks.json'), JSON.stringify({ version: 1, packs: [{ ...older, draft: { bytes: 0, sha256: 'x' } }] }))
    expect(await store.list()).toEqual({ ok: false, damaged: true })
  })

  it('refuses a draft that does not fit its manifest, and never plans over a made pack', async () => {
    const { store, stateDir } = await makeStore()
    const refusals: [ThemePackManifest, unknown][] = [
      [MANIFEST, { ...DRAFT, packId: 'other-pack' }],
      [MANIFEST, { ...DRAFT, tunings: [] }],
      [MANIFEST, { ...DRAFT, tunings: [{ id: 'cozy', xml: '' }] }],
      [MANIFEST, { ...DRAFT, objectSpecs: [{ ...DRAFT.objectSpecs[0]!, template: 'armchair' }] }],
      [MANIFEST, { ...DRAFT, objectSpecs: [{ ...DRAFT.objectSpecs[0]!, price: -1 }] }],
      [MANIFEST, { ...DRAFT, spentCents: 1.5 }],
      [MANIFEST, { ...DRAFT, extra: true }],
      [MANIFEST, SCRIPTED_DRAFT],
      [SCRIPTED_MANIFEST, DRAFT],
      [SCRIPTED_MANIFEST, { ...SCRIPTED_DRAFT, script: { ...SCRIPTED_DRAFT.script!, file: 'other.ts4script' } }],
      [{ ...MANIFEST, objects: [] }, { ...DRAFT, objectSpecs: [] }]
    ]
    for (const [manifest, draft] of refusals) {
      expect(await store.saveDraft(manifest, draft as ThemePackDraftPayload)).toEqual({ ok: false, why: 'invalid' })
    }
    expect(await store.list()).toEqual({ ok: true, packs: [] })
    await expect(readFile(draftPath(stateDir))).rejects.toThrow()

    const built = await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])
    expect(built).toMatchObject({ ok: true, stored: { version: 1, draft: null } })
    expect(await store.saveDraft(MANIFEST, DRAFT)).toEqual({ ok: false, why: 'rejected' })
    await expect(readFile(draftPath(stateDir))).rejects.toThrow()
  })

  it('drops the draft record once the pack is built, and removes the draft file with the pack', async () => {
    const { store, stateDir } = await makeStore()
    await store.saveDraft(MANIFEST, DRAFT)
    expect(await store.remove('cozy-cabin')).toBe(true)
    expect(await store.list()).toEqual({ ok: true, packs: [] })
    await expect(readFile(draftPath(stateDir))).rejects.toThrow()

    await store.saveDraft(MANIFEST, DRAFT)
    const built = await store.saveBuild(MANIFEST, [{ name: 'cozy-cabin.package', bytes: PACKAGE }])
    expect(built).toMatchObject({ ok: true, stored: { version: 1, draft: null } })
    expect(await store.readDraft('cozy-cabin')).toEqual({ ok: false, why: 'missing' })
    expect(await store.remove('cozy-cabin')).toBe(true)
    await expect(readFile(draftPath(stateDir))).rejects.toThrow()
  })
})
