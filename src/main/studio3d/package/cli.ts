// npm run studio3d:compile -- [--k1 | --glb <file>] [--donor <donor.json>] [--allow-placeholder] [--title <str>] [--price <n>] [--verify] [--stdout]
// Pure read-only CLI under src/ (obeys gate-lint.test.ts): writes binary .package bytes to stdout when piped,
// or prints a verification summary. To write directly to a file path on disk, use `node scripts/studio3d/write-k1.ts`.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { compileObjectPackage } from './compile.ts'
import { decodePackage } from './decode.ts'
import { parseDonorProfileJson } from './donor-json.ts'
import { parseGlb } from './glb.ts'
import { buildGoldenCubeTexture, createGoldenCubeInput, K1_DECOR_DONOR_PROFILE } from './k1-cube.ts'
import type { CompileObjectInput, DonorProfile } from './types.ts'

interface CliArgs {
  mode: 'k1' | 'glb'
  glbPath?: string
  donorPath?: string
  projectId?: string
  title?: string
  description?: string
  price?: number
  verifyOnly: boolean
  forceStdout: boolean
  allowPlaceholder: boolean
  help: boolean
}

function parseArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = {
    mode: 'k1',
    verifyOnly: false,
    forceStdout: false,
    allowPlaceholder: false,
    help: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') {
      out.help = true
    } else if (arg === '--k1' || arg === '--cube') {
      out.mode = 'k1'
    } else if (arg === '--verify' || arg === '--json') {
      out.verifyOnly = true
    } else if (arg === '--stdout') {
      out.forceStdout = true
    } else if (arg === '--allow-placeholder') {
      out.allowPlaceholder = true
    } else if (arg === '--glb') {
      const next = argv[++i]
      if (!next || next.startsWith('-')) throw new Error('--glb requires a file path')
      out.mode = 'glb'
      out.glbPath = next
    } else if (arg === '--donor') {
      const next = argv[++i]
      if (!next || next.startsWith('-')) throw new Error('--donor requires a JSON file path')
      out.donorPath = next
    } else if (arg === '--id') {
      const next = argv[++i]
      if (!next || next.startsWith('-')) throw new Error('--id requires an ASCII project ID')
      out.projectId = next
    } else if (arg === '--title') {
      const next = argv[++i]
      if (!next) throw new Error('--title requires a string')
      out.title = next
    } else if (arg === '--description') {
      const next = argv[++i]
      if (!next) throw new Error('--description requires a string')
      out.description = next
    } else if (arg === '--price') {
      const next = argv[++i]
      if (!next || !/^\d+$/.test(next)) throw new Error('--price requires a non-negative integer')
      out.price = Number(next)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return out
}

function printUsage(): void {
  console.error(
    [
      'Usage:',
      '  npm run studio3d:compile -- --k1 --verify',
      '  npm run --silent studio3d:compile -- --k1 --donor <measured-donor.json> > golden-cube.package',
      '  npm run --silent studio3d:compile -- --k1 --allow-placeholder > golden-cube-dryrun.package',
      '  npm run --silent studio3d:compile -- --glb <mesh.glb> --donor <measured-donor.json> [--title "My Object"] [--price 50] > out.package',
      '  node scripts/studio3d/write-k1.ts <output.package> --donor <measured-donor.json> [--glb <mesh.glb>]'
    ].join('\n')
  )
}

function summarizeDecoded(bytes: Uint8Array, sha256: string, usingPlaceholderDonor: boolean) {
  const decoded = decodePackage(bytes)
  const errors = decoded.resources.filter((r) => r.decoded.kind === 'error')
  const meshProblems: string[] = []
  const mlods = decoded.resources
    .filter((r) => r.decoded.kind === 'MLOD')
    .map((r) => {
      if (r.decoded.kind !== 'MLOD') return null
      return {
        group: `0x${r.entry.group.toString(16).padStart(8, '0')}`,
        meshes: r.decoded.value.lod.meshes.map((m) => {
          for (const p of m.problems) meshProblems.push(p)
          for (const [field, rule] of Object.entries(m.refRules)) {
            if (rule !== 'both') meshProblems.push(`${field} ref resolved via "${rule}" instead of "both"`)
          }
          return {
            vertices: m.vertexCount,
            triangles: m.primitiveCount,
            refRules: m.refRules,
            problems: m.problems
          }
        })
      }
    })
  const textures = decoded.resources
    .filter((r) => r.decoded.kind === 'DST')
    .map((r) => {
      if (r.decoded.kind !== 'DST') return null
      return {
        fourCC: r.decoded.value.header.fourCC,
        width: r.decoded.value.header.dwWidth,
        height: r.decoded.value.header.dwHeight,
        mips: r.decoded.value.mips.length,
        trailingBytes: r.decoded.value.trailingBytes
      }
    })
  return {
    sha256,
    usingPlaceholderDonor,
    packageBytes: bytes.length,
    entryCount: decoded.dbpf.entries.length,
    decodeErrors: errors.map((e) => (e.decoded.kind === 'error' ? e.decoded.message : '')),
    meshProblems,
    resourceKinds: decoded.resources.map((r) => r.decoded.kind),
    mlods,
    textures
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printUsage()
    return
  }

  let donor: DonorProfile = K1_DECOR_DONOR_PROFILE
  if (args.donorPath !== undefined) {
    const raw = await readFile(resolve(args.donorPath), 'utf8')
    donor = parseDonorProfileJson(raw, donor)
  }

  // Dry-run `--verify` allows placeholder keys (clearly flagged in JSON); emitting a .package requires `--donor` or `--allow-placeholder`.
  const allowPlaceholderDonor = args.allowPlaceholder || (args.verifyOnly && donor.isPlaceholder === true)

  let compileInput: CompileObjectInput
  if (args.mode === 'glb') {
    const glbBytes = new Uint8Array(await readFile(resolve(args.glbPath!)))
    const parsed = parseGlb(glbBytes)
    const diffuse = parsed.texture ?? buildGoldenCubeTexture(128)
    const projectId = args.projectId ?? 'studio3d-glb'
    compileInput = {
      projectId,
      title: args.title ?? 'Custom 3D Object',
      description: args.description ?? 'Compiled with Sims Helper Studio 3D.',
      price: args.price ?? 50,
      lods: [
        {
          lod: 0,
          name: `${projectId}_lod0`,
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
          diffuse,
          sortPriority: 0
        }
      ],
      donor,
      allowPlaceholderDonor
    }
  } else {
    compileInput = {
      ...createGoldenCubeInput({
        donor,
        projectId: args.projectId,
        title: args.title,
        description: args.description,
        price: args.price
      }),
      allowPlaceholderDonor
    }
  }

  const result = compileObjectPackage(compileInput)
  if (!result.ok) {
    console.error(`Compile failed (${result.why}):`)
    for (const reason of result.reasons) {
      console.error(`  - ${reason}`)
    }
    process.exitCode = 1
    return
  }

  const summary = summarizeDecoded(result.bytes, result.sha256, donor.isPlaceholder === true)
  if (summary.decodeErrors.length > 0 || summary.meshProblems.length > 0) {
    console.error('Independent decoder reported errors:')
    for (const msg of [...summary.decodeErrors, ...summary.meshProblems]) console.error(`  - ${msg}`)
    process.exitCode = 1
    return
  }

  if (args.verifyOnly) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }

  if (process.stdout.isTTY && !args.forceStdout) {
    console.error(
      `Compiled ${result.stats.packageBytes} bytes (${result.stats.resourceCount} resources, sha256=${result.sha256.slice(0, 12)}).`
    )
    console.error('Refusing to write raw binary .package to a terminal. Redirect stdout or use write-k1.ts:')
    printUsage()
    console.log(JSON.stringify(summary, null, 2))
    return
  }

  await new Promise<void>((res, rej) => {
    process.stdout.write(result.bytes, (err) => (err ? rej(err) : res()))
  })
  console.error(
    `Wrote ${result.stats.packageBytes} bytes (${result.stats.resourceCount} resources, sha256=${result.sha256.slice(0, 12)}) to stdout.`
  )
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
