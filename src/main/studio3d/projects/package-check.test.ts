// The outside check of the packages Sims Helper makes (.github/workflows/studio3d-package.yml). An independent
// reader, infinition/sims-package2glb at a pinned commit, turns each package into a GLB, and the shapes it reads back
// must be the shapes Sims Helper built: the same vertex count, bounds and texture coordinates.
//
// Two steps, each switched on by an environment variable, so a plain `npm test` only runs the always-on part:
//   STUDIO3D_FIXTURE_OUT=<dir>  writes k1-cube, painting and rug packages plus expected.json into <dir>
//   STUDIO3D_GLB_DIR=<dir>      reads <name>/<name>.glb for each package and compares it with expected.json
// Both use folders the workflow makes under the runner's temp folder, never a game folder.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileObjectPackage } from '../package/compile.ts'
import { decodePackage } from '../package/decode.ts'
import { parseGlb } from '../package/glb.ts'
import { createGoldenCubeInput } from '../package/k1-cube.ts'
import type { CompileObjectInput, RgbaImage } from '../package/types.ts'
import { fitTexture, pictureCompileInput, shippedDonorFor } from './templates.ts'

interface ExpectedShape {
  name: string
  vertices: number
  triangles: number
  bounds: { min: number[]; max: number[] }
  positions: number[]
  uvs: number[]
}

function stripes(width: number, height: number): RgbaImage {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const warm = Math.floor((i % width) / 8) % 2 === 0
    rgba.set(warm ? [214, 140, 72, 255] : [70, 120, 170, 255], i * 4)
  }
  return { width, height, rgba }
}

function fixtureInputs(): { name: string; input: CompileObjectInput }[] {
  const picture = (archetype: 'wall-painting' | 'rug', projectId: string, title: string, aspect: { width: number; height: number }) =>
    pictureCompileInput({ projectId, title, archetype, aspect, texture: fitTexture(stripes(64, 48)), donor: shippedDonorFor(archetype) })
  return [
    { name: 'k1-cube', input: createGoldenCubeInput() },
    { name: 'painting', input: picture('wall-painting', 's3-20261129-120000-pnt1', 'Check Painting', { width: 4, height: 3 }) },
    { name: 'rug', input: picture('rug', 's3-20261129-120000-rug1', 'Check Rug', { width: 3, height: 2 }) }
  ]
}

function boundsOf(positions: ArrayLike<number>): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 1) {
    const axis = i % 3
    min[axis] = Math.min(min[axis]!, positions[i]!)
    max[axis] = Math.max(max[axis]!, positions[i]!)
  }
  return { min, max }
}

/** Compiles each fixture (placeholder donors allowed: this is a format check) and reads LOD0 back with our decoder. */
function buildFixtures(): { name: string; bytes: Uint8Array; expected: ExpectedShape }[] {
  return fixtureInputs().map(({ name, input }) => {
    const result = compileObjectPackage({ ...input, allowPlaceholderDonor: true })
    if (!result.ok) throw new Error(`${name}: ${result.reasons.join('; ')}`)
    const lod0 = decodePackage(result.bytes).resources.find(
      (r) => r.decoded.kind === 'MLOD' && r.entry.group === input.donor.rcol.groups.mlodByLod[0]
    )
    if (lod0?.decoded.kind !== 'MLOD') throw new Error(`${name}: no LOD0`)
    const mesh = lod0.decoded.value.lod.meshes[0]!
    if (mesh.positions == null || mesh.uvs == null || mesh.indices == null) throw new Error(`${name}: LOD0 did not decode`)
    const built = input.lods[0]!
    // Our own decoder must agree with what we built before an outside reader is asked.
    expect(Array.from(mesh.positions)).toEqual(Array.from(built.positions))
    return {
      name,
      bytes: result.bytes,
      expected: {
        name,
        vertices: built.positions.length / 3,
        triangles: built.indices.length / 3,
        bounds: boundsOf(built.positions),
        positions: Array.from(built.positions),
        uvs: Array.from(built.uvs)
      }
    }
  })
}

const close = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance

/** What is wrong with the outside reader's GLB, or [] when it matches. It may hold each LOD as its own mesh. */
export function glbProblems(expected: ExpectedShape, glb: { positions: ArrayLike<number>; uvs: ArrayLike<number> }): string[] {
  const problems: string[] = []
  const count = glb.positions.length / 3
  const copies = count / expected.vertices
  if (!Number.isInteger(copies) || copies < 1 || copies > 3) {
    return [`${expected.name}: ${count} vertices, expected ${expected.vertices} (or one set per LOD)`]
  }
  const bounds = boundsOf(glb.positions)
  for (let axis = 0; axis < 3; axis += 1) {
    if (!close(bounds.min[axis]!, expected.bounds.min[axis]!, 1e-4) || !close(bounds.max[axis]!, expected.bounds.max[axis]!, 1e-4)) {
      problems.push(`${expected.name}: bounds ${JSON.stringify(bounds)} differ from ${JSON.stringify(expected.bounds)}`)
      break
    }
  }
  if (glb.uvs.length !== count * 2) return [...problems, `${expected.name}: ${glb.uvs.length / 2} texture coordinates for ${count} vertices`]
  for (let v = 0; v < count && problems.length < 5; v += 1) {
    const at = v % expected.vertices
    for (let k = 0; k < 3; k += 1) {
      if (!close(glb.positions[v * 3 + k]!, expected.positions[at * 3 + k]!, 1e-4)) problems.push(`${expected.name}: vertex ${v} moved`)
    }
    for (let k = 0; k < 2; k += 1) {
      if (!close(glb.uvs[v * 2 + k]!, expected.uvs[at * 2 + k]!, 1e-3)) problems.push(`${expected.name}: texture coordinate ${v} differs`)
    }
  }
  return problems
}

describe('studio3d package check', () => {
  it('builds the three check packages, and a matching reader result passes while a wrong one fails', () => {
    const fixtures = buildFixtures()
    expect(fixtures.map((f) => f.name)).toEqual(['k1-cube', 'painting', 'rug'])
    const rug = fixtures[2]!.expected
    expect(glbProblems(rug, { positions: rug.positions, uvs: rug.uvs })).toEqual([])
    const twoLods = { positions: [...rug.positions, ...rug.positions], uvs: [...rug.uvs, ...rug.uvs] }
    expect(glbProblems(rug, twoLods)).toEqual([])
    const flippedV = rug.uvs.map((value, i) => (i % 2 === 1 ? 1 - value : value))
    expect(glbProblems(rug, { positions: rug.positions, uvs: flippedV })).not.toEqual([])
    const shifted = rug.positions.map((value, i) => (i % 3 === 1 ? value + 0.5 : value))
    expect(glbProblems(rug, { positions: shifted, uvs: rug.uvs })).not.toEqual([])
    expect(glbProblems(rug, { positions: rug.positions.slice(3), uvs: rug.uvs.slice(2) })).not.toEqual([])
  })

  const out = process.env['STUDIO3D_FIXTURE_OUT']
  it.runIf(out !== undefined && out !== '')('writes the check packages for the workflow', async () => {
    const dir = out!
    await mkdir(dir, { recursive: true })
    const expected: ExpectedShape[] = []
    for (const fixture of buildFixtures()) {
      await writeFile(join(dir, `${fixture.name}.package`), fixture.bytes)
      expected.push(fixture.expected)
    }
    await writeFile(join(dir, 'expected.json'), JSON.stringify(expected))
  })

  const glbDir = process.env['STUDIO3D_GLB_DIR']
  it.runIf(glbDir !== undefined && glbDir !== '')('the outside reader reads back the same shapes', async () => {
    const dir = glbDir!
    const expected = JSON.parse(await readFile(join(dir, 'expected.json'), 'utf8')) as ExpectedShape[]
    expect(expected).toHaveLength(3)
    const problems: string[] = []
    for (const shape of expected) {
      const glb = parseGlb(new Uint8Array(await readFile(join(dir, shape.name, `${shape.name}.glb`))))
      problems.push(...glbProblems(shape, glb))
    }
    expect(problems).toEqual([])
  })
})
