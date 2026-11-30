// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { compileObjectPackage } from '../../src/main/studio3d/package/compile.ts'
import { decodePackage } from '../../src/main/studio3d/package/decode.ts'
import { createGoldenCubeInput } from '../../src/main/studio3d/package/k1-cube.ts'
import { shippedDonorProfile } from '../../src/main/studio3d/package/templates/donors-1128.ts'
import { buildK1Pack, checkPackageBytes, K1_SEARCH_NAME, refuseOutDir, writeK1Pack } from './write-k1-pack.ts'

const FILES = ['01-k1-golden-cube.package', '02-test-painting.package', '03-test-dining-chair.package', '04-test-multi-swatch-vase.package']

let dir: string | null = null
afterEach(async () => {
  if (dir !== null) await rm(dir, { recursive: true, force: true })
  dir = null
})

describe('scripts/studio3d/write-k1-pack', () => {
  it('writes the four packages and a README into a temp folder, each decoding with no errors and admitted', async () => {
    dir = await mkdtemp(join(tmpdir(), 'k1-pack-'))
    const { files, readmePath } = await writeK1Pack(dir)
    expect((await readdir(dir)).sort()).toEqual([...FILES, 'README.txt'])
    expect(files.map((f) => f.title)).toEqual(['Cube', 'Painting', 'Chair', 'Vase'].map((t) => `${K1_SEARCH_NAME} ${t}`))

    for (const file of files) {
      const bytes = new Uint8Array(await readFile(join(dir, file.fileName)))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256)
      const decoded = decodePackage(bytes)
      expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
      for (const res of decoded.resources) {
        if (res.decoded.kind === 'COBJ') expect(res.decoded.value).toMatchObject({ version: 0x1a, trailingBytes: 0 })
        if (res.decoded.kind === 'MLOD') {
          for (const mesh of res.decoded.value.lod.meshes) {
            expect(mesh.problems).toEqual([])
            expect(mesh.material).not.toBeNull()
          }
        }
      }
    }

    const vase = decodePackage(new Uint8Array(await readFile(join(dir, FILES[3]!))))
    const chips = vase.resources.flatMap((r) => (r.decoded.kind === 'COBJ' ? r.decoded.value.colors : []))
    expect(new Set(chips).size).toBe(3)

    const readme = await readFile(readmePath, 'utf8')
    expect(readme).toContain(`search the catalog for: ${K1_SEARCH_NAME}`)
    for (const file of files) expect(readme).toContain(file.sha256)
  })

  it('gives every resource in the four files its own key, since they load into the game together', () => {
    const keys = buildK1Pack().flatMap((f) =>
      decodePackage(f.bytes).resources.map((r) => `${r.entry.type}:${r.entry.group}:${r.entry.instance.toString(16)}`)
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('builds the same bytes every time', () => {
    expect(buildK1Pack().map((f) => f.sha256)).toEqual(buildK1Pack().map((f) => f.sha256))
  })

  it('uses the live donors: the cube and vase on the tabletop decor, the painting on the wall painting, the chair on the dining chair', () => {
    expect(buildK1Pack().map((f) => f.donor.split('@')[0])).toEqual([
      'sculptTableFCHenBasket_01_set1',
      'paintWallQA2x1x2_01_set1',
      'sitDiningQA_01_country01',
      'sculptTableFCHenBasket_01_set1'
    ])
  })

  it('names the problem when a file holds a resource the compiler did not make', () => {
    const input = { ...createGoldenCubeInput({ donor: shippedDonorProfile('tabletop-decor'), sizeMeters: 0.4 }), allowPlaceholderDonor: true }
    const compiled = compileObjectPackage(input)
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    expect(checkPackageBytes(compiled.bytes, { input, compiled })).toEqual([])
    const missingOne = { ...compiled, resources: compiled.resources.slice(1) }
    const problems = checkPackageBytes(compiled.bytes, { input, compiled: missingOne })
    expect(problems.join(' ')).toMatch(/not one the compiler made/)
    expect(problems.some((p) => p.startsWith('admit: '))).toBe(true)
  })

  it.each([
    'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4\\Mods',
    'C:/Users/Lila/OneDrive/Documents/electronic arts/the sims 4',
    'C:\\Program Files\\EA Games\\The Sims 4\\Data',
    '/Users/x/Documents/Electronic Arts/The Sims 4/Mods/k1',
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\The Sims 4\\Mods',
    'C:\\Program Files (x86)\\Origin Games\\The Sims 4\\Data',
    '/Applications/The Sims 4.app/Contents',
    'D:\\Games\\The Sims 4'
  ])('refuses a Sims 4 folder: %s', async (path) => {
    expect(refuseOutDir(path)).toMatch(/Sims 4 folder/)
    await expect(writeK1Pack(path)).rejects.toThrow(/Sims 4 folder/)
  })

  it('refuses a folder that reaches a Sims 4 folder through a symlink', async () => {
    dir = await mkdtemp(join(tmpdir(), 'k1-pack-link-'))
    const sims = join(dir, 'Electronic Arts', 'The Sims 4', 'Mods')
    await mkdir(sims, { recursive: true })
    const link = join(dir, 'innocent')
    await symlink(sims, link, 'dir')
    expect(refuseOutDir(link)).toBeNull()
    await expect(writeK1Pack(join(link, 'k1'))).rejects.toThrow(/Sims 4 folder/)
    expect(await readdir(sims)).toEqual([])
  })

  it('allows an ordinary folder', () => {
    expect(refuseOutDir(join(tmpdir(), 'k1-pack-out'))).toBeNull()
    expect(refuseOutDir('/Users/x/Desktop/The Sims 4 tests')).toBeNull()
  })
})
