// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { INSTALLED_BYTES, PURPOSE } from '../../../renderer/studio3d/setup/words.ts'
import {
  ADDON_MANIFEST,
  diskCushionBytes,
  downloadBytes,
  installedBytes,
  isOffered,
  manifestComponent,
  tierComponents
} from './manifest.ts'
import { componentFolders } from './state.ts'

const GB = 1e9
const offeredDownload = (tier: Parameters<typeof tierComponents>[0]): number =>
  tierComponents(tier)
    .filter(isOffered)
    .reduce((sum, component) => sum + (downloadBytes(component) ?? 0), 0)

describe('compiled-in add-on manifest', () => {
  it('has the verified tiers, with no MV-Adapter and Python + TripoSR offered for tight-local', () => {
    const ids = (tier: Parameters<typeof tierComponents>[0]) => tierComponents(tier).map((component) => component.id)
    expect(ids('high-local')).toEqual(['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q8'])
    expect(ids('mid-local')).toEqual(['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q4'])
    expect(ids('tight-local')).toEqual(['blender', 'blender-skills', 'autoremesher', 'python', 'triposr'])
    expect(ids('procedural-only')).toEqual(['blender', 'blender-skills'])
    expect(ADDON_MANIFEST.components.some((component) => component.id === 'mv-adapter')).toBe(false)
    expect(isOffered(manifestComponent('python')!)).toBe(true)
    expect(isOffered(manifestComponent('triposr')!)).toBe(true)
    expect(ADDON_MANIFEST.items.triposr).toEqual(['python', 'triposr'])
  })

  it('downloads about the sizes the plan names for each tier', () => {
    expect(offeredDownload('high-local') / GB).toBeCloseTo(11.1, 1)
    expect(offeredDownload('mid-local') / GB).toBeCloseTo(7.7, 1)
    expect(offeredDownload('tight-local') / GB).toBeCloseTo(5.0, 1)
    expect(Math.round(offeredDownload('procedural-only') / 1e6)).toBe(406)
  })

  it('keeps Python and TripoSR under one AppContainer tool folder with disjoint component folders and immutable URLs', () => {
    const py = manifestComponent('python')!
    const tsr = manifestComponent('triposr')!
    expect(py.launcher).toBe('triposr/python/python.exe')
    expect(componentFolders(py)).toEqual(['triposr/python'])
    expect(componentFolders(tsr)).toEqual(['triposr/tsr', 'triposr/weights'])
    for (const file of [...py.files, ...tsr.files]) {
      expect(file.url).not.toContain('codeload.github.com')
      expect(file.unpackTo.startsWith('triposr/')).toBe(true)
    }
  })

  it('never offers a tool with a file that is not pinned', () => {
    for (const component of ADDON_MANIFEST.components) {
      if (!isOffered(component)) continue
      for (const file of component.files) {
        expect(file.bytes).not.toBeNull()
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        if (file.archive === 'zip') expect(file.treeSha256).toMatch(/^[0-9a-f]{64}$/)
      }
    }
    expect(isOffered(manifestComponent('blender-skills')!)).toBe(false)
  })

  it('keeps 15 GB spare for the local tiers and 2 GB for the light one', () => {
    expect(diskCushionBytes('high-local')).toBe(15 * GB)
    expect(diskCushionBytes('procedural-only')).toBe(2 * GB)
  })

  it('matches the setup screen: a purpose line for every tool, and the installed sizes it shows', () => {
    for (const component of ADDON_MANIFEST.components) expect(PURPOSE[component.id]).toBeTruthy()
    for (const component of ADDON_MANIFEST.components.filter(isOffered)) {
      expect(INSTALLED_BYTES[component.id]).toBe(installedBytes(component))
    }
  })
})
