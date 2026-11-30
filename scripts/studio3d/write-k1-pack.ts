// Owner-run helper for Tyler's live-game K1 check (docs/research/v070-spikes.md §1.5): writes four test packages,
// built with the live ClientDeltaBuild0 donors, into a folder of his choosing, plus a README with the checklist.
//
//   node scripts/studio3d/write-k1-pack.ts <outDir> --for-live-k1
//
// The shipped donors stay placeholders (the app refuses them); --for-live-k1 is the one explicit override that lets
// this script compile them anyway. It never writes into a Sims 4 game folder: Tyler copies the files himself into a
// test Mods folder on a disposable save.
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultDesign, modularTexture, type ModularDesign } from '../../src/renderer/studio3d/builder/kit.ts'
import { checkModularFit, modularCompileInput, modularLods } from '../../src/main/studio3d/modular/templates.ts'
import { admitPackage } from '../../src/main/studio3d/package/admit.ts'
import { compileObjectPackage, type CompileObjectResult } from '../../src/main/studio3d/package/compile.ts'
import { decodePackage } from '../../src/main/studio3d/package/decode.ts'
import { createGoldenCubeInput } from '../../src/main/studio3d/package/k1-cube.ts'
import { compileSwatchPackage, planSwatches, tintTexture, withSwatches } from '../../src/main/studio3d/package/swatch.ts'
import { DONOR_GAME_VERSION, shippedDonorProfile } from '../../src/main/studio3d/package/templates/donors-1128.ts'
import type { AdmitMeshStats, AdmitTextureStats, CompileObjectInput, RgbaImage } from '../../src/main/studio3d/package/types.ts'
import { collectDonorKeys } from '../../src/main/studio3d/package/validate.ts'
import { pictureCompileInput, fitTexture } from '../../src/main/studio3d/projects/templates.ts'

/** What the four files are called in the catalog; a search for this finds all four. */
export const K1_SEARCH_NAME = 'Sims Helper Test'

export interface K1PackFile {
  fileName: string
  title: string
  donor: string
  bytes: Uint8Array
  sha256: string
}

type Built = { fileName: string; input: CompileObjectInput; compiled: CompileObjectResult }

const swatch = (diffuse: RgbaImage, colorArgb: number) => ({ name: 'original', colorArgb, diffuse, diffuseFormat: 'DST1' as const, sortPriority: 0 })

/** A bright test picture: diagonal rainbow bands, a white frame and a white top-left marker, so orientation shows. */
export function testPaintingArt(width = 256, height = 128): RgbaImage {
  const rgba = new Uint8Array(width * height * 4)
  const bands: [number, number, number][] = [
    [230, 57, 70],
    [244, 162, 97],
    [233, 196, 106],
    [42, 157, 143],
    [69, 123, 157],
    [131, 56, 236]
  ]
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4
      const frame = x < 6 || y < 6 || x >= width - 6 || y >= height - 6
      const marker = x >= 12 && x < 40 && y >= 12 && y < 40
      const [r, g, b] = frame || marker ? [255, 255, 255] : bands[Math.floor((x + y) / 24) % bands.length]!
      rgba.set([r, g, b, 255], o)
    }
  }
  return { width, height, rgba }
}

function modular(fileName: string, title: string, design: ModularDesign, diffuse: RgbaImage, colorArgb: number): CompileObjectInput {
  const lods = modularLods(design)
  const fit = checkModularFit(design.archetype, lods)
  if (!fit.ok) throw new Error(`${fileName}: ${fit.message} (${fit.detail})`)
  return {
    ...modularCompileInput({ projectId: `k1-pack-${design.archetype}`, title, archetype: design.archetype, lods, swatch: swatch(diffuse, colorArgb) }),
    allowPlaceholderDonor: true
  }
}

function buildAll(): Built[] {
  const cube: CompileObjectInput = {
    ...createGoldenCubeInput({
      donor: shippedDonorProfile('tabletop-decor'),
      projectId: 'k1-pack-cube',
      title: `${K1_SEARCH_NAME} Cube`,
      description: 'Sims Helper live-game check K1: a golden cube.',
      sizeMeters: 0.4
    }),
    allowPlaceholderDonor: true
  }

  const art = fitTexture(testPaintingArt())
  const painting: CompileObjectInput = {
    ...pictureCompileInput({
      projectId: 'k1-pack-painting',
      title: `${K1_SEARCH_NAME} Painting`,
      archetype: 'wall-painting',
      aspect: { width: art.width, height: art.height },
      texture: art,
      donor: shippedDonorProfile('wall-painting')
    }),
    allowPlaceholderDonor: true
  }

  const chair = modular('03-test-dining-chair.package', `${K1_SEARCH_NAME} Chair`, defaultDesign('dining-chair'), modularTexture(), 0xff9c6b3f)

  const gold = '#f2c14e'
  const vaseTexture = tintTexture(modularTexture(), gold)
  const vaseDesign: ModularDesign = { ...defaultDesign('tabletop-decor'), styles: { vase: 'bulb', extra: 'flowers' } }
  const vaseOne = modular('04-test-multi-swatch-vase.package', `${K1_SEARCH_NAME} Vase`, vaseDesign, vaseTexture, 0xfff2c14e)
  const colors = planSwatches({ index: 0, name: 'Gold', colorHex: gold }, [
    { name: 'Coral', colorHex: '#e8604c' },
    { name: 'Teal', colorHex: '#2a9d8f' }
  ])
  if (colors === null) throw new Error('vase colors did not plan')
  const vase = withSwatches(vaseOne, colors, true)

  return [
    { fileName: '01-k1-golden-cube.package', input: cube, compiled: compileObjectPackage(cube) },
    { fileName: '02-test-painting.package', input: painting, compiled: compileObjectPackage(painting) },
    { fileName: '03-test-dining-chair.package', input: chair, compiled: compileObjectPackage(chair) },
    { fileName: '04-test-multi-swatch-vase.package', input: vase, compiled: compileSwatchPackage(vase, { allowUncheckedSwatches: true }) }
  ]
}

const keyOf = (k: { type: number; group: number; instance: bigint }): string => `${k.type >>> 0}:${k.group >>> 0}:${k.instance.toString(16)}`

/**
 * Reads one written package back the way the game would get it: the independent decoder over every resource, then
 * admitPackage over what it decoded. Returns every problem; an empty list means the file is clean.
 */
export function checkPackageBytes(bytes: Uint8Array, built: { input: CompileObjectInput; compiled: CompileObjectResult }): string[] {
  const { input, compiled } = built
  if (!compiled.ok) return [`compile failed (${compiled.why}): ${compiled.reasons.join('; ')}`]
  const problems: string[] = []
  const decoded = decodePackage(bytes)
  const seeds = new Map(compiled.resources.map((r) => [keyOf(r), r]))
  const lodByMlod = new Map<string, number>()
  for (const res of decoded.resources) {
    if (res.decoded.kind !== 'MODL') continue
    res.decoded.value.lods.forEach((lod, i) => {
      if (lod.target.kind === 'external') lodByMlod.set(keyOf(lod.target.key), i)
    })
  }
  const meshes: AdmitMeshStats[] = []
  const textures: AdmitTextureStats[] = []
  for (const res of decoded.resources) {
    const d = res.decoded
    if (!seeds.has(keyOf(res.entry))) problems.push(`resource ${keyOf(res.entry)} is not one the compiler made`)
    if (d.kind === 'error') problems.push(`${d.type}: ${d.message}`)
    else if (d.kind === 'COBJ' && d.value.trailingBytes !== 0) problems.push(`COBJ has ${d.value.trailingBytes} trailing bytes`)
    else if (d.kind === 'DST') {
      if (d.value.trailingBytes !== 0) problems.push(`DST has ${d.value.trailingBytes} trailing bytes`)
      textures.push({ width: d.value.header.dwWidth, height: d.value.header.dwHeight, fourCC: d.value.header.fourCC as 'DST1' | 'DST5' })
    } else if (d.kind === 'MLOD') {
      const lod = lodByMlod.get(keyOf(res.entry))
      if (lod === undefined || lod > 2) {
        problems.push(`MLOD ${keyOf(res.entry)} is not one of the MODL's LODs`)
        continue
      }
      let vertices = 0
      let triangles = 0
      for (const mesh of d.value.lod.meshes) {
        problems.push(...mesh.problems.map((p) => `LOD${lod}: ${p}`))
        for (const field of ['vertexFormat', 'vertexBuffer', 'indexBuffer', 'material'] as const) {
          if (mesh.refRules[field] !== 'both') problems.push(`LOD${lod} ${field} ref resolved via "${mesh.refRules[field] ?? 'nothing'}"`)
        }
        if (mesh.material === null) problems.push(`LOD${lod} mesh ${mesh.meshIndex} has no material`)
        vertices += mesh.vertexCount
        triangles += mesh.primitiveCount
      }
      meshes.push({ lod: lod as 0 | 1 | 2, vertices, triangles })
    }
  }
  if (decoded.resources.length !== compiled.resources.length) problems.push('the file does not hold every resource the compiler made')
  const verdict = admitPackage({
    archetypeCategory: input.donor.archetypeCategory,
    packageBytes: bytes.length,
    resources: decoded.resources.map((r) => ({ ...seeds.get(keyOf(r.entry))!, byteLength: r.entry.data.length })),
    meshes,
    textures,
    donorKeys: collectDonorKeys(input.donor)
  })
  if (!verdict.allowed) problems.push(...verdict.reasons.map((r) => `admit: ${r}`))
  return problems
}

/**
 * A reason to refuse `outDir`, or null. Refuses any folder at or inside a folder named "The Sims 4" (or
 * "The Sims 4.app"), in any case: her Documents user folder and every game install (EA app, Origin, Steam, Mac).
 * Lexical only; writeK1Pack also checks the real path, so a symlink into one is refused too.
 */
export function refuseOutDir(outDir: string): string | null {
  const segments = resolve(outDir).replaceAll('\\', '/').toLowerCase().split('/')
  if (segments.some((s) => s === 'the sims 4' || s === 'the sims 4.app')) {
    return `Refusing ${outDir}: it is inside a Sims 4 folder. Write the pack somewhere else and copy it into a test Mods folder yourself.`
  }
  return null
}

/** `outDir` with symlinks resolved, through its deepest folder that already exists. */
async function realOutDir(outDir: string): Promise<string> {
  let existing = resolve(outDir)
  const rest: string[] = []
  for (;;) {
    try {
      return join(await realpath(existing), ...rest)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return resolve(outDir)
      rest.unshift(basename(existing))
      existing = parent
    }
  }
}

function readme(files: readonly K1PackFile[]): string {
  return [
    'Sims Helper: live-game K1 test pack',
    '===================================',
    '',
    `Built for The Sims 4 ${DONOR_GAME_VERSION} with the base-game donors measured from ClientDeltaBuild0.package.`,
    'COBJ version 0x1A (common block 11, aural properties 5), the same layout as the donors.',
    '',
    'Files:',
    ...files.map((f) => `  ${f.fileName}  "${f.title}"  (${f.donor})  sha256 ${f.sha256}`),
    '',
    `In Buy mode, search the catalog for: ${K1_SEARCH_NAME}`,
    '',
    'Use a disposable test save, never her real saves.',
    '',
    '5-minute checklist:',
    ' 1. Copy the four .package files into a test Mods folder. Launch the game.',
    '    [ ] It boots, and no lastException.txt or lastUIException.txt appears.',
    ` 2. Buy mode, search "${K1_SEARCH_NAME}".`,
    '    [ ] All four show with their titles and prices. Note whether each catalog thumbnail is drawn or blank.',
    ' 3. Cube: place it on the floor and on a table.',
    '    [ ] It rotates cleanly; the gold checkerboard is right side up with the bright marker top-left.',
    '    [ ] Zoom in and out: no popping, vanishing or crash between LODs.',
    ' 4. Painting: hang it on a wall.',
    '    [ ] It hangs at wall height, rainbow bands visible, white marker top-left, no flicker.',
    ' 5. Chair: place it at a table, have a Sim sit, eat and stand up.',
    '    [ ] The Sim sits on the seat (0.481 m) without floating or sinking.',
    ' 6. Vase: open its swatches.',
    '    [ ] Three color chips (gold, coral, teal); each changes the vase in the catalog and once placed.',
    ' 7. Save, quit to the main menu, reload the lot.',
    '    [ ] Everything is still there, the vase in the color you picked.',
    ' 8. Remove the four files and load the save again.',
    '    [ ] The game warns cleanly; no lastException.txt, nothing else lost.',
    '',
    'If all of that passes, record the game version and these SHA-256 values in the repo. This pack covers 3 of the',
    '9 donors (tabletop decor, wall painting, dining chair) and the multi-swatch check. isPlaceholder and',
    'MULTI_SWATCH_LIVE_CHECKED were flipped for v0.6.0 after a live Main Menu boot (docs/research/v070-spikes.md §1.5).',
    ''
  ].join('\n')
}

/** Builds the four packages and checks each one's bytes. Throws, naming every problem, if any is not clean. */
function buildChecked(): { file: K1PackFile; built: Built }[] {
  const out: { file: K1PackFile; built: Built }[] = []
  const failures: string[] = []
  for (const built of buildAll()) {
    const problems = built.compiled.ok ? checkPackageBytes(built.compiled.bytes, built) : checkPackageBytes(new Uint8Array(), built)
    if (problems.length > 0) failures.push(...problems.map((p) => `${built.fileName}: ${p}`))
    if (!built.compiled.ok) continue
    out.push({
      built,
      file: { fileName: built.fileName, title: built.input.title, donor: built.input.donor.id, bytes: built.compiled.bytes, sha256: built.compiled.sha256 }
    })
  }
  if (failures.length > 0) throw new Error(`K1 pack is not clean:\n  - ${failures.join('\n  - ')}`)
  return out
}

export function buildK1Pack(): K1PackFile[] {
  return buildChecked().map((c) => c.file)
}

/** Writes the pack and README into `outDir`, then reads each file back and checks it again. */
export async function writeK1Pack(outDir: string): Promise<{ files: K1PackFile[]; readmePath: string }> {
  const refused = refuseOutDir(outDir) ?? refuseOutDir(await realOutDir(outDir))
  if (refused !== null) throw new Error(refused)
  const dir = resolve(outDir)
  const checked = buildChecked()
  await mkdir(dir, { recursive: true })
  for (const { file, built } of checked) {
    const path = join(dir, file.fileName)
    await writeFile(path, file.bytes)
    const back = new Uint8Array(await readFile(path))
    if (createHash('sha256').update(back).digest('hex') !== file.sha256) throw new Error(`${file.fileName} did not read back the same`)
    const problems = checkPackageBytes(back, built)
    if (problems.length > 0) throw new Error(`${file.fileName} is not clean on disk:\n  - ${problems.join('\n  - ')}`)
  }
  const files = checked.map((c) => c.file)
  const readmePath = join(dir, 'README.txt')
  await writeFile(readmePath, readme(files), 'utf8')
  return { files, readmePath }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const outDir = argv.find((a) => !a.startsWith('-'))
  const unknown = argv.filter((a) => a.startsWith('-') && a !== '--for-live-k1')
  if (outDir === undefined || unknown.length > 0 || !argv.includes('--for-live-k1')) {
    console.error('Usage: node scripts/studio3d/write-k1-pack.ts <outDir> --for-live-k1')
    console.error('  --for-live-k1 compiles with the measured placeholder donors, for Tyler’s live-game check only.')
    process.exitCode = 1
    return
  }
  const { files, readmePath } = await writeK1Pack(outDir)
  for (const f of files) console.log(`Wrote ${f.fileName} (${f.bytes.length} bytes, sha256=${f.sha256})`)
  console.log(`Wrote ${readmePath}`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
