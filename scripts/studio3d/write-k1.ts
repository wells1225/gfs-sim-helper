// Owner-run helper (outside src/ so it may write a .package file directly to disk):
//   node scripts/studio3d/write-k1.ts <output.package> --donor <measured-donor.json> [--glb <mesh.glb>] [--title "..."] [--price 50]
//   node scripts/studio3d/write-k1.ts <output.package> --allow-placeholder   (dry-run only; not for live game)
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  buildGoldenCubeTexture,
  compileObjectPackage,
  createGoldenCubeInput,
  decodePackage,
  K1_DECOR_DONOR_PROFILE,
  parseDonorProfileJson,
  parseGlb,
  type CompileObjectInput,
  type DonorProfile
} from '../../src/main/studio3d/package/index.ts'

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let outputPath: string | undefined
  let glbPath: string | undefined
  let donorPath: string | undefined
  let title: string | undefined
  let price: number | undefined
  let allowPlaceholder = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--glb') {
      const next = argv[++i]
      if (!next || next.startsWith('-')) throw new Error('--glb requires a file path')
      glbPath = next
    } else if (arg === '--donor') {
      const next = argv[++i]
      if (!next || next.startsWith('-')) throw new Error('--donor requires a JSON file path')
      donorPath = next
    } else if (arg === '--title') {
      const next = argv[++i]
      if (!next) throw new Error('--title requires a string')
      title = next
    } else if (arg === '--price') {
      const next = argv[++i]
      if (!next || !/^\d+$/.test(next)) throw new Error('--price requires a non-negative integer')
      price = Number(next)
    } else if (arg === '--allow-placeholder') {
      allowPlaceholder = true
    } else if (!arg.startsWith('-') && outputPath === undefined) {
      outputPath = arg
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!outputPath) {
    console.error(
      'Usage: node scripts/studio3d/write-k1.ts <output.package> --donor <measured-donor.json> [--glb <mesh.glb>] [--allow-placeholder]'
    )
    process.exitCode = 1
    return
  }

  let donor: DonorProfile = K1_DECOR_DONOR_PROFILE
  if (donorPath !== undefined) {
    donor = parseDonorProfileJson(await readFile(resolve(donorPath), 'utf8'), donor)
  }

  let input: CompileObjectInput
  if (glbPath !== undefined) {
    const parsed = parseGlb(new Uint8Array(await readFile(resolve(glbPath))))
    input = {
      projectId: 'studio3d-glb',
      title: title ?? 'Custom 3D Object',
      description: 'Compiled with Sims Helper Studio 3D.',
      price: price ?? 50,
      lods: [
        {
          lod: 0,
          name: 'studio3d_glb_lod0',
          positions: parsed.positions,
          normals: parsed.normals,
          uvs: parsed.uvs,
          indices: parsed.indices
        }
      ],
      swatches: [
        {
          name: 'default',
          colorArgb: 0xffcccccc,
          diffuse: parsed.texture ?? buildGoldenCubeTexture(128),
          sortPriority: 0
        }
      ],
      donor,
      allowPlaceholderDonor: allowPlaceholder
    }
  } else {
    input = { ...createGoldenCubeInput({ donor, title, price }), allowPlaceholderDonor: allowPlaceholder }
  }

  const compiled = compileObjectPackage(input)
  if (!compiled.ok) {
    console.error(`Compile failed (${compiled.why}):`)
    for (const reason of compiled.reasons) console.error(`  - ${reason}`)
    process.exitCode = 1
    return
  }

  const decoded = decodePackage(compiled.bytes)
  const decodeErrors: string[] = []
  for (const res of decoded.resources) {
    if (res.decoded.kind === 'error') {
      decodeErrors.push(res.decoded.message)
    } else if (res.decoded.kind === 'MLOD') {
      for (const mesh of res.decoded.value.lod.meshes) {
        decodeErrors.push(...mesh.problems)
        for (const [field, rule] of Object.entries(mesh.refRules)) {
          if (rule !== 'both') decodeErrors.push(`${field} ref resolved via "${rule}" instead of "both"`)
        }
      }
    }
  }
  if (decodeErrors.length > 0) {
    console.error('Independent decoder failed verification:')
    for (const err of decodeErrors) console.error(`  - ${err}`)
    process.exitCode = 1
    return
  }

  const dest = resolve(outputPath)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, compiled.bytes)
  console.log(
    `Wrote ${dest} (${compiled.stats.packageBytes} bytes, ${compiled.stats.resourceCount} resources, sha256=${compiled.sha256})`
  )
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
