// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { studio3dPaths } from '../../app-paths.ts'
import type { Gate, WriteRequest } from '../../ports.ts'
import { encodePng } from '../package/index.ts'
import { createStudio3dStore, parseStoredProject, serializeStoredProject, sha256Hex, type StoredStudio3dProject } from './store.ts'

const ID = 's3-20261129-120000-ab12'
const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function stored(png: Uint8Array): StoredStudio3dProject {
  return {
    project: {
      id: ID,
      createdAt: '2026-11-29T12:00:00.000Z',
      updatedAt: '2026-11-29T12:00:00.000Z',
      title: 'Beach Day',
      mode: 'picture',
      archetype: 'rug',
      status: 'ready',
      swatchCount: 1,
      swatches: [{ index: 0, name: 'Original', colorHex: '#1e78dc' }],
      triangles: 12,
      spentCents: 0,
      installedFolder: null,
      installedGroupId: null,
      lastEntryId: null,
      lastError: null
    },
    archetype: 'rug',
    aspect: { width: 300, height: 200 },
    version: 1,
    textureSha256: sha256Hex(png),
    installed: null
  }
}

/** A gate that does the plain ops and records every request; the real gate is covered by install.test.ts. */
function recordingGate(requests: WriteRequest[]): Gate {
  return {
    async run(request) {
      requests.push(request)
      for (const op of request.ops) {
        if (op.op === 'mkdir') await mkdir(op.path, { recursive: true })
        else if (op.op === 'write') await writeFile(op.path, op.data)
        else if (op.op === 'remove') await rm(op.path, { recursive: true, force: true })
      }
      return { status: 'done' }
    }
  } as Gate
}

describe('studio3d project store', () => {
  it('writes project.json and texture.png through the gate as state, and reads them back', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'sims-helper-s3store-'))
    roots.push(dataDir)
    const requests: WriteRequest[] = []
    const store = createStudio3dStore({ gate: recordingGate(requests), paths: { dataDir } })
    const png = encodePng({ width: 4, height: 4, rgba: new Uint8Array(64).fill(200) })
    expect(await store.save(stored(png), png)).toBe(true)
    expect(requests.every((r) => r.reason === 'state')).toBe(true)
    expect((await store.list()).map((p) => p.project.id)).toEqual([ID])
    const got = await store.get(ID)
    if (!got.ok || got.stored === null) throw new Error('not read back')
    expect((await store.readTexture(got.stored))?.width).toBe(4)
  })

  it('never trusts, lists or writes over a damaged project file', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'sims-helper-s3store-'))
    roots.push(dataDir)
    const requests: WriteRequest[] = []
    const store = createStudio3dStore({ gate: recordingGate(requests), paths: { dataDir } })
    const dir = join(studio3dPaths({ dataDir }).projectsDir, ID)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'project.json'), '{"format":1,"project":')
    expect(await store.get(ID)).toEqual({ ok: false })
    expect(await store.list()).toEqual([])
    expect(await store.update(ID, (current) => current)).toBeNull()
    expect(requests).toEqual([])
    expect(await readFile(join(dir, 'project.json'), 'utf8')).toBe('{"format":1,"project":')
  })

  it('rejects a texture whose bytes changed since it was saved', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'sims-helper-s3store-'))
    roots.push(dataDir)
    const store = createStudio3dStore({ gate: recordingGate([]), paths: { dataDir } })
    const png = encodePng({ width: 4, height: 4, rgba: new Uint8Array(64).fill(200) })
    await store.save(stored(png), png)
    await writeFile(join(studio3dPaths({ dataDir }).projectsDir, ID, 'texture.png'), encodePng({ width: 4, height: 4, rgba: new Uint8Array(64) }))
    expect(await store.readTexture(stored(png))).toBeNull()
  })

  it('parses only whole files: a wrong id, archetype or hash is refused', () => {
    const good = serializeStoredProject(stored(new Uint8Array([1])))
    expect(parseStoredProject(good, ID)).not.toBeNull()
    expect(parseStoredProject(good, 's3-20261129-120000-zz99')).toBeNull()
    expect(parseStoredProject(good.replace('"archetype": "rug"', '"archetype": "lamp"'), ID)).toBeNull()
    expect(parseStoredProject(good.replace(/"textureSha256": "[0-9a-f]+"/, '"textureSha256": "x"'), ID)).toBeNull()
    expect(parseStoredProject(good.replace('"installed": null', '"installed": {"rel":"../x"}'), ID)).toBeNull()
  })
})
