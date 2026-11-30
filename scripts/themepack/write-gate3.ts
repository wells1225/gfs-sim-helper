// Owner-run helper for Tyler's live-game Gate 3 check (docs/plan/v0.7.0-theme-pack.md §1, docs/research/v070-spikes.md
// §1.5 #4): one Theme Pack with a chair linked to its own object tuning, a lamp with its light, a trait, a buff, a lot
// trait and the one shared English STBL, built by the real buildThemePack on the measured 1.128 donors.
//
//   node scripts/themepack/write-gate3.ts [--out <dir>]      (default test/fixtures/gate3-pack/, git-ignored)
//
// It never writes into a Sims 4 folder: Tyler copies the file into a test Mods folder on a disposable save himself.
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { THEMEPACK_OBJECT_TYPES, THEMEPACK_SIMDATA_TYPE, THEMEPACK_STBL_TYPE, THEMEPACK_TUNING_TYPES, type ThemePackTuningType } from '../../src/shared/themepack.ts'
import { buildThemePack, type ThemePackBuildInput, type ThemePackBuildResult, type ThemePackObjectSource } from '../../src/main/themepack/build.ts'
import { packStringKey } from '../../src/main/themepack/objects/seeds.ts'
import { sha256Hex, type ThemePackManifest } from '../../src/main/themepack/store.ts'
import { makeThemePackTuningSeed, themePackTuningInstance } from '../../src/main/themepack/tuning/ids.ts'
import { decodePackage } from '../../src/main/studio3d/package/decode.ts'
import { buildCubeGeometry } from '../../src/main/studio3d/package/k1-cube.ts'
import { DONOR_GAME_VERSION, shippedDonorProfile } from '../../src/main/studio3d/package/templates/donors-1128.ts'
import type { LodLevel, MeshLodInput, RgbaImage, SwatchCompileInput } from '../../src/main/studio3d/package/types.ts'

export const GATE3_PACK_ID = 'simshelper-gate3'
export const GATE3_FILE_NAME = 'SimsHelper_Gate3_Test.package'
export const GATE3_DEFAULT_OUT = 'test/fixtures/gate3-pack'
/** What the two objects are called in Buy mode; a catalog search for this finds both. */
export const GATE3_SEARCH_NAME = 'Gate3'

/** Each tuning's manifest id, type, class and `n=` name. */
export const GATE3_TUNINGS = {
  chair: { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: 'simshelper_gate3:object_cozy_chair' },
  trait: { id: 'cozy-trait', tuningType: 'trait', tuningClass: 'Trait', name: 'simshelper_gate3:trait_cozy' },
  buff: { id: 'cozy-buff', tuningType: 'buff', tuningClass: 'Buff', name: 'simshelper_gate3:buff_cozy_glow' },
  lotTrait: { id: 'cozy-lot', tuningType: 'zone_modifier', tuningClass: 'ZoneModifier', name: 'simshelper_gate3:lot_trait_cozy' }
} as const satisfies Record<string, { id: string; tuningType: ThemePackTuningType; tuningClass: string; name: string }>

/** The manifest strings, keyed for the shared STBL; each tuning's XML points at its own two. */
export const GATE3_STRINGS = [
  { key: 'trait_name', text: 'Gate3 Cozy' },
  { key: 'trait_description', text: 'Sims Helper Gate 3 test trait. Loves a warm, quiet room.' },
  { key: 'buff_name', text: 'Gate3 Cozy Glow' },
  { key: 'buff_description', text: 'Sims Helper Gate 3 test buff.' },
  { key: 'lot_trait_name', text: 'Gate3 Cozy Lot' },
  { key: 'lot_trait_description', text: 'Sims Helper Gate 3 test lot trait.' }
] as const

/**
 * The 18 `_super_affordances` of the live dining-chair tuning 36692 that resolve in the base game alone
 * (spikes §3.3 #3). The 24 pack-only ones are left out, so the pack loads on any install.
 */
export const GATE3_CHAIR_AFFORDANCES = [
  13328, 13326, 103888, 13136, 239948, 239937, 239944, 244857, 240784, 13983, 135080, 149459, 163417, 163419, 163450,
  157639, 31564, 74457
] as const

const keyHex = (key: string): string => `0x${packStringKey(GATE3_PACK_ID, key).toString(16).toUpperCase().padStart(8, '0')}`

function tuningXml(): Record<string, string> {
  const { chair, trait, buff, lotTrait } = GATE3_TUNINGS
  const root = (t: { tuningClass: string; tuningType: string; name: string }, module: string): string =>
    `<I c="${t.tuningClass}" i="${t.tuningType}" m="${module}" n="${t.name}" s="0">`
  const head = '<?xml version="1.0" encoding="utf-8"?>'
  return {
    [chair.id]: [
      head,
      root(chair, 'objects.game_object'),
      '  <L n="_super_affordances">',
      ...GATE3_CHAIR_AFFORDANCES.map((id) => `    <T>${id}</T>`),
      '  </L>',
      '</I>'
    ].join('\n'),
    [trait.id]: [
      head,
      root(trait, 'traits.traits'),
      `  <T n="display_name">${keyHex('trait_name')}</T>`,
      `  <T n="trait_description">${keyHex('trait_description')}</T>`,
      '</I>'
    ].join('\n'),
    [buff.id]: [
      head,
      root(buff, 'buffs.buff'),
      `  <T n="buff_name">${keyHex('buff_name')}</T>`,
      `  <T n="buff_description">${keyHex('buff_description')}</T>`,
      '</I>'
    ].join('\n'),
    // zone_modifier_name / zone_modifier_description are not columns of the measured ZoneModifier SimData, and their
    // names are not measured from the game; Gate 3 checks this tuning loads cleanly, not that its name shows.
    [lotTrait.id]: [
      head,
      root(lotTrait, 'zone_modifier.zone_modifier'),
      `  <T n="zone_modifier_name">${keyHex('lot_trait_name')}</T>`,
      `  <T n="zone_modifier_description">${keyHex('lot_trait_description')}</T>`,
      '</I>'
    ].join('\n')
  }
}

type Vec3 = readonly [number, number, number]

/** Axis-aligned boxes, each [min, max], merged into one 12-triangles-per-box mesh with flat normals. */
function boxes(lod: LodLevel, name: string, parts: readonly (readonly [Vec3, Vec3])[]): MeshLodInput {
  const cube = buildCubeGeometry(1) // x, z in [-0.5, 0.5], y in [0, 1]
  const vertices = cube.positions.length / 3
  const positions = new Float32Array(cube.positions.length * parts.length)
  const normals = new Float32Array(cube.normals.length * parts.length)
  const uvs = new Float32Array(cube.uvs.length * parts.length)
  const indices = new Uint16Array(cube.indices.length * parts.length)
  parts.forEach(([min, max], p) => {
    for (let i = 0; i < cube.positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const unit = cube.positions[i + axis]! + (axis === 1 ? 0 : 0.5)
        positions[p * cube.positions.length + i + axis] = min[axis]! + unit * (max[axis]! - min[axis]!)
      }
    }
    normals.set(cube.normals, p * cube.normals.length)
    uvs.set(cube.uvs, p * cube.uvs.length)
    for (let i = 0; i < cube.indices.length; i += 1) indices[p * cube.indices.length + i] = cube.indices[i]! + p * vertices
  })
  return { lod, name, positions, normals, uvs, indices }
}

/** A dining chair inside the donor's envelope (x/z ±0.427, y 0..1.088): legs, a seat at the donor's 0.481 m, a back. */
function chairLods(): MeshLodInput[] {
  const seat: [Vec3, Vec3] = [[-0.22, 0.44, -0.22], [0.22, 0.481, 0.22]]
  const back: [Vec3, Vec3] = [[-0.22, 0.481, -0.22], [0.22, 0.95, -0.18]]
  const leg = (x: number, z: number): [Vec3, Vec3] => [[x - 0.02, 0, z - 0.02], [x + 0.02, 0.44, z + 0.02]]
  return [
    boxes(0, 'gate3_chair_lod0', [seat, back, leg(-0.19, -0.19), leg(0.19, -0.19), leg(-0.19, 0.19), leg(0.19, 0.19)]),
    boxes(1, 'gate3_chair_lod1', [seat, back, [[-0.2, 0, -0.2], [0.2, 0.44, 0.2]]]),
    boxes(2, 'gate3_chair_lod2', [[[-0.22, 0, -0.22], [0.22, 0.95, 0.22]]])
  ]
}

/** A table lamp inside the donor's envelope (x/z ±0.207, y 0..0.675): a base, a stem and a shade. */
function lampLods(): MeshLodInput[] {
  const shade: [Vec3, Vec3] = [[-0.18, 0.42, -0.18], [0.18, 0.66, 0.18]]
  return [
    boxes(0, 'gate3_lamp_lod0', [[[-0.12, 0, -0.12], [0.12, 0.03, 0.12]], [[-0.015, 0.03, -0.015], [0.015, 0.42, 0.015]], shade]),
    boxes(1, 'gate3_lamp_lod1', [[[-0.03, 0, -0.03], [0.03, 0.42, 0.03]], shade]),
    boxes(2, 'gate3_lamp_lod2', [[[-0.18, 0, -0.18], [0.18, 0.66, 0.18]]])
  ]
}

type Rgb = readonly [number, number, number]

/** A 64×64 opaque picture: one color, or horizontal stripes of two. */
function picture(a: Rgb, b: Rgb = a, stripe = 8): RgbaImage {
  const size = 64
  const rgba = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    const [r, g, bl] = Math.floor(y / stripe) % 2 === 0 ? a : b
    for (let x = 0; x < size; x += 1) rgba.set([r, g, bl, 255], (y * size + x) * 4)
  }
  return { width: size, height: size, rgba }
}

const chip = ([r, g, b]: Rgb): number => (0xff000000 | (r << 16) | (g << 8) | b) >>> 0

function swatch(name: string, color: Rgb, diffuse: RgbaImage, sortPriority: number): SwatchCompileInput {
  return { name, colorArgb: chip(color), diffuse, diffuseFormat: 'DST1', sortPriority }
}

/** The whole Gate 3 build request: manifest, objects, tuning XML. */
export function gate3BuildInput(): ThemePackBuildInput {
  const { chair, trait, buff, lotTrait } = GATE3_TUNINGS
  const oak: Rgb = [150, 104, 62]
  const sage: Rgb = [150, 180, 140]
  const cream: Rgb = [245, 235, 215]
  const ivory: Rgb = [240, 232, 210]
  const manifest: ThemePackManifest = {
    format: 1,
    packId: GATE3_PACK_ID,
    title: 'Sims Helper Gate 3 Test',
    objects: [
      { id: 'chair', template: 'dining-chair', category: 'seating', isLamp: false, swatches: 2, tuningId: chair.id },
      { id: 'lamp', template: 'lamp', category: 'decor', isLamp: true, swatches: 1 }
    ],
    tunings: [chair, trait, buff, lotTrait].map(({ id, tuningType, tuningClass, name }) => ({ id, tuningType, tuningClass, name })),
    strings: GATE3_STRINGS.map((s) => ({ ...s }))
  }
  const objects: ThemePackObjectSource[] = [
    {
      id: 'chair',
      title: `${GATE3_SEARCH_NAME} Cozy Chair`,
      description: 'Sims Helper Gate 3 test chair, linked to its own object tuning.',
      price: 150,
      lods: chairLods(),
      swatches: [swatch('oak', oak, picture(oak), 0), swatch('sage-stripe', sage, picture(sage, cream), 1)],
      donor: shippedDonorProfile('dining-chair')
    },
    {
      id: 'lamp',
      title: `${GATE3_SEARCH_NAME} Cozy Lamp`,
      description: 'Sims Helper Gate 3 test lamp with its own light.',
      price: 90,
      lods: lampLods(),
      swatches: [swatch('ivory', ivory, picture(ivory), 0)],
      donor: shippedDonorProfile('lamp')
    }
  ]
  const xml = tuningXml()
  return { manifest, objects, tunings: manifest.tunings.map((t) => ({ id: t.id, xml: xml[t.id]! })) }
}

/** Builds the Gate 3 pack through the real buildThemePack. Pure: writes nothing. */
export function buildGate3Pack(): ThemePackBuildResult {
  return buildThemePack(gate3BuildInput())
}

/** Each tuning's instance, as the compiler derives it from its seed. */
export function gate3TuningInstances(): { id: string; name: string; tuningType: ThemePackTuningType; instance: bigint }[] {
  return Object.values(GATE3_TUNINGS).map((t) => ({
    id: t.id,
    name: t.name,
    tuningType: t.tuningType,
    instance: themePackTuningInstance(makeThemePackTuningSeed(GATE3_PACK_ID, t.id, t.name), t.tuningType, t.tuningClass)
  }))
}

/** Decoded resource counts by name, in a fixed order. */
export function gate3ResourceCounts(bytes: Uint8Array): Record<string, number> {
  const names = new Map<number, string>([
    ...Object.entries(THEMEPACK_OBJECT_TYPES).map(([name, type]) => [type, name] as const),
    [THEMEPACK_STBL_TYPE, 'STBL'],
    [THEMEPACK_SIMDATA_TYPE, 'SimData'],
    ...Object.values(GATE3_TUNINGS).map((t) => [THEMEPACK_TUNING_TYPES[t.tuningType].typeId, `${t.tuningType} tuning`] as const)
  ])
  const counts: Record<string, number> = {}
  for (const r of decodePackage(bytes).resources) {
    const name = names.get(r.entry.type) ?? `0x${r.entry.type.toString(16)}`
    counts[name] = (counts[name] ?? 0) + 1
  }
  return counts
}

/**
 * Tyler's live-game checklist for the pack, as printed after it is written. A lastException is the only hard fail;
 * every step nothing in the repo has measured yet (the chair's own tuning, the cheats, the lot trait) is a note to
 * record, not a pass or fail.
 */
export function gate3Checklist(): string[] {
  const id = (t: { id: string }): string => String(gate3TuningInstances().find((x) => x.id === t.id)!.instance)
  const { trait, buff } = GATE3_TUNINGS
  return [
    `Gate 3 live check (The Sims 4 ${DONOR_GAME_VERSION} or newer, a disposable test save, never her real saves):`,
    ` 1. Copy ${GATE3_FILE_NAME} into a test Mods folder. Launch the game.`,
    '    [ ] FAIL if missing: it reaches the Main Menu, and no lastException.txt or lastUIException.txt appears.',
    ` 2. Load a lot, Buy mode, search "${GATE3_SEARCH_NAME}".`,
    '    [ ] "Gate3 Cozy Chair" (2 color chips) and "Gate3 Cozy Lamp" show with their names and prices.',
    '    [ ] Note: place the chair at a table and record whether a Sim can sit, eat and stand up (its own object tuning).',
    '    [ ] Note: place the lamp and record whether Turn On / Turn Off works and it lights the room at night.',
    ' 3. Open the cheat console (Ctrl+Shift+C), type testingcheats true, then record what each shows:',
    `    [ ] traits.equip_trait ${trait.name}  (or the ID ${id(trait)})  -> "Gate3 Cozy" in the Sim's traits?`,
    `    [ ] sims.add_buff ${buff.name}  (or the ID ${id(buff)})  -> "Gate3 Cozy Glow" in the moodlets?`,
    '    [ ] Manage Lot -> Lot Traits: record whether "Gate3 Cozy Lot" shows.',
    ' 4. Save, quit to the Main Menu, reload the lot.',
    '    [ ] FAIL if missing: the chair and lamp are still there, and still no lastException.txt.',
    'Pass (no lastException): record the game version, this SHA-256 and the notes above in the repo.'
  ]
}

/** A reason to refuse `outDir`, or null: any folder at or inside one named "The Sims 4" (or "The Sims 4.app"). */
export function refuseGate3OutDir(outDir: string): string | null {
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

function refusal(result: Exclude<ThemePackBuildResult, { ok: true }>): string {
  const lines = 'denials' in result ? result.denials.map((d) => `${d.code} at ${d.at}: ${d.detail}`) : result.issues.map((i) => `${i.at}: ${i.detail}`)
  return `Gate 3 pack refused (${result.why}):\n  - ${lines.join('\n  - ')}`
}

/** Builds the pack, writes it to `outDir` and reads it back. Throws when the build is refused or the file differs. */
export async function writeGate3Pack(outDir: string): Promise<{ path: string; bytes: Uint8Array; result: Extract<ThemePackBuildResult, { ok: true }> }> {
  const refused = refuseGate3OutDir(outDir) ?? refuseGate3OutDir(await realOutDir(outDir))
  if (refused !== null) throw new Error(refused)
  const result = buildGate3Pack()
  if (!result.ok) throw new Error(refusal(result))
  const bytes = result.artifacts[0]!.bytes
  const path = join(resolve(outDir), GATE3_FILE_NAME)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
  if (sha256Hex(new Uint8Array(await readFile(path))) !== result.sha256) throw new Error(`${path} did not read back the same`)
  return { path, bytes, result }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let outDir = GATE3_DEFAULT_OUT
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--out') {
      const next = argv[++i]
      if (next === undefined || next.startsWith('-')) throw new Error('--out requires a folder')
      outDir = next
    } else {
      throw new Error(`Unknown argument: ${arg}\nUsage: node scripts/themepack/write-gate3.ts [--out <dir>]`)
    }
  }
  const { path, bytes, result } = await writeGate3Pack(outDir)
  const counts = Object.entries(gate3ResourceCounts(bytes)).map(([name, n]) => `${name} ${n}`)
  console.log(`Wrote ${path}`)
  console.log(`  ${bytes.length} bytes, sha256 ${result.sha256}`)
  console.log(`  ${result.stats.resources} resources: ${counts.join(', ')}`)
  console.log(`  ${result.stats.strings} English strings in one shared STBL`)
  for (const t of gate3TuningInstances()) console.log(`  ${t.tuningType} ${t.name}  instance ${t.instance} (0x${t.instance.toString(16).toUpperCase()})`)
  for (const w of result.warnings) console.log(`  warning: ${w.code} ${w.tuningId}${w.column !== undefined ? `.${w.column}` : ''}: ${w.detail}`)
  console.log('')
  for (const line of gate3Checklist()) console.log(line)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
