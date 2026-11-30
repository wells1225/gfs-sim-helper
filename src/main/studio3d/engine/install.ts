// Describe it into her game (v0.6.1): the same way in as a Photo creation. Its three saved LODs, checked against their
// recorded hashes, pass the donor's fit rules, then compile with her colors; the compiler's admission verdict and the
// shared install (backup, History, Undo) do the rest.
import type { InstallSource } from '../install/install.ts'
import { checkModularFit, modularCompileInput } from '../modular/templates.ts'
import { compileSwatchPackage, parseSwatchHex, withSwatches } from '../package/swatch.ts'
import type { DonorProfile, MeshLodInput, RgbaImage } from '../package/types.ts'
import type { DescribeStore, StoredDescribeProject } from './store.ts'
import type { DescribeArchetype } from './templates.ts'

/** What she reads on a Describe it creation while its kind's donor is still being checked. */
export const DESCRIBE_NOT_INSTALLABLE_YET =
  'Things made from your words can’t go into your game just yet. Tyler is checking them first, and then you’ll be able to add them.'

/** What she reads on a creation made before sizes followed the game's own object, when it turns out too big. */
export const DESCRIBE_TOO_BIG_FOR_GAME =
  'This one came out a little too big to go into your game. Describe it again and Sims Helper will make a new one in a size that fits.'

const DESCRIPTION = 'Made from your words with Sims Helper.'

type DonorForDescribe = (archetype: DescribeArchetype) => DonorProfile

/** LOD0..2 and the texture of a saved creation, or null when Sims Helper's own copy changed. */
async function readBuild(store: DescribeStore, stored: StoredDescribeProject): Promise<{ lods: MeshLodInput[]; texture: RgbaImage } | null> {
  const lods: MeshLodInput[] = []
  let texture: RgbaImage | null = null
  for (const lod of [0, 1, 2] as const) {
    const read = await store.readMesh(stored, lod)
    if (read === null) return null
    const { positions, normals, uvs, indices } = read.mesh
    lods.push({ lod, name: `describe_lod${lod}`, positions, normals, uvs, indices })
    texture ??= read.texture
  }
  return texture === null ? null : { lods, texture }
}

export function describeInstallSource(store: DescribeStore, donorFor: DonorForDescribe): InstallSource<StoredDescribeProject> {
  return {
    store,
    installable: (stored) => donorFor(stored.archetype).isPlaceholder !== true,
    async compile(stored) {
      const donor = donorFor(stored.archetype)
      if (donor.isPlaceholder === true) return 'not-installable'
      const build = await readBuild(store, stored)
      if (build === null) return 'file-changed'
      const fit = checkModularFit(stored.archetype, build.lods)
      if (!fit.ok) return { ok: false, why: 'validation-failed', reasons: [fit.detail] }
      const input = modularCompileInput({
        projectId: stored.project.id,
        title: stored.project.title,
        archetype: stored.archetype,
        lods: build.lods,
        swatch: {
          name: 'original',
          colorArgb: parseSwatchHex(stored.project.swatches[0]?.colorHex) ?? 0xff808080,
          diffuse: build.texture,
          sortPriority: 0
        },
        donor,
        description: DESCRIPTION
      })
      return compileSwatchPackage(withSwatches(input, stored.project.swatches))
    }
  }
}

/**
 * The note on a Describe creation, or null when it can go into her game. Builds made since v0.6.1 were fitted to the
 * donor by Blender; an older build is checked against the donor's fit rules here, so she is never offered to add one
 * that install would refuse. Files that changed say nothing here: install answers that itself.
 */
export async function describeInstallNote(store: DescribeStore, stored: StoredDescribeProject, donorFor: DonorForDescribe): Promise<string | null> {
  if (donorFor(stored.archetype).isPlaceholder === true) return DESCRIBE_NOT_INSTALLABLE_YET
  if (stored.sizedForGame) return null
  const build = await readBuild(store, stored)
  if (build === null) return null
  return checkModularFit(stored.archetype, build.lods).ok ? null : DESCRIBE_TOO_BIG_FOR_GAME
}
