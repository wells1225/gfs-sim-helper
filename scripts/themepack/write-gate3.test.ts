// @vitest-environment node
// The Gate 3 pack, built by the real buildThemePack (nothing mocked), decoded again and checked part by part.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { THEMEPACK_OBJECT_TYPES as T, THEMEPACK_SIMDATA_TYPE, THEMEPACK_STBL_TYPE, THEMEPACK_TUNING_TYPES } from '../../src/shared/themepack.ts'
import { stblInstanceId } from '../../src/main/maker/pack.ts'
import { decodeSimData } from '../../src/main/simdata/decode.ts'
import { themePackStblSeed } from '../../src/main/themepack/build.ts'
import { packStringKey } from '../../src/main/themepack/objects/seeds.ts'
import { decodePackage, decodeStbl } from '../../src/main/studio3d/package/decode.ts'
import { shippedDonorProfile } from '../../src/main/studio3d/package/templates/donors-1128.ts'
import {
  buildGate3Pack,
  GATE3_CHAIR_AFFORDANCES,
  GATE3_FILE_NAME,
  GATE3_PACK_ID,
  GATE3_STRINGS,
  GATE3_TUNINGS,
  gate3ResourceCounts,
  gate3TuningInstances,
  refuseGate3OutDir,
  writeGate3Pack
} from './write-gate3.ts'

const result = buildGate3Pack()
if (!result.ok) throw new Error(`Gate 3 build refused: ${JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
const bytes = result.artifacts[0]!.bytes
const decoded = decodePackage(bytes)
const ofType = (type: number) => decoded.resources.filter((r) => r.entry.type === type)
const instanceOf = (id: string): bigint => gate3TuningInstances().find((t) => t.id === id)!.instance
const key = (name: string): number => packStringKey(GATE3_PACK_ID, name)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)

describe('buildGate3Pack', () => {
  it('builds one admitted .package with every resource decoding cleanly and no SimData warnings', () => {
    expect(result.ok).toBe(true)
    expect(result.artifacts.map((a) => a.name)).toEqual([`${GATE3_PACK_ID}.package`])
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.stats).toMatchObject({ objects: 2, tunings: 4, simData: 4, locales: 1, hasScript: false })
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(buildGate3Pack().ok && (buildGate3Pack() as typeof result).sha256).toBe(result.sha256)
  })

  it('carries the chair (2 colors, 3 LODs) and the lamp (1 color, 3 LODs, one LITE at its MODL instance)', () => {
    expect(gate3ResourceCounts(bytes)).toMatchObject({ OBJD: 3, COBJ: 3, MODL: 2, MLOD: 6, DST: 3, LITE: 1, STBL: 1, SimData: 4 })
    const lites = ofType(T.LITE)
    expect(lites).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    const lamp = shippedDonorProfile('lamp')
    const lampModl = ofType(T.MODL).find((r) => r.entry.group === lamp.rcol.groups.modl && r.entry.instance === lites[0]!.entry.instance)
    expect(lampModl).toBeDefined()
    for (const modl of ofType(T.MODL)) expect(modl.decoded.kind === 'MODL' && modl.decoded.value.lods).toHaveLength(3)
    for (const mlod of ofType(T.MLOD)) {
      if (mlod.decoded.kind !== 'MLOD') throw new Error('MLOD did not decode')
      for (const mesh of mlod.decoded.value.lod.meshes) expect(mesh.problems).toEqual([])
    }
  })

  it("links all chair OBJDs to the chair's own GameObject tuning, and the lamp to its donor's", () => {
    const { chair } = GATE3_TUNINGS
    const links = ofType(T.OBJD).map((r) => {
      if (r.decoded.kind !== 'OBJD') throw new Error('OBJD did not decode')
      const { Tuning, TuningID } = r.decoded.value.byName
      return { name: Tuning?.kind === 'string' ? Tuning.text : '', id: TuningID?.kind === 'u64' ? TuningID.value : -1n }
    })
    expect(links.filter((l) => l.name === chair.name && l.id === instanceOf(chair.id))).toHaveLength(2)
    const lamp = shippedDonorProfile('lamp')
    expect(links.filter((l) => l.name === lamp.tuningName && l.id === lamp.tuningId)).toHaveLength(1)
  })

  it('writes each tuning at its computed instance with its s=, and its SimData beside it in its group', () => {
    for (const t of Object.values(GATE3_TUNINGS)) {
      const info = THEMEPACK_TUNING_TYPES[t.tuningType]
      const instance = instanceOf(t.id)
      const tuning = ofType(info.typeId).filter((r) => r.entry.instance === instance)
      expect(tuning).toHaveLength(1)
      const xml = text(tuning[0]!.entry.data)
      expect(xml).toContain(`c="${t.tuningClass}" i="${t.tuningType}"`)
      expect(xml).toContain(`n="${t.name}" s="${instance}"`)
      const simData = ofType(THEMEPACK_SIMDATA_TYPE).filter((r) => r.entry.instance === instance)
      expect(simData).toHaveLength(1)
      expect(simData[0]!.entry.group).toBe(info.simDataGroup)
    }
    expect(instanceOf(GATE3_TUNINGS.trait.id) <= 0xffffffffn).toBe(true)
    expect(instanceOf(GATE3_TUNINGS.trait.id) >= 0x80000000n).toBe(true)
    for (const t of [GATE3_TUNINGS.chair, GATE3_TUNINGS.buff, GATE3_TUNINGS.lotTrait]) expect(instanceOf(t.id) > 0xffffffffn).toBe(true)
  })

  it('gives the chair tuning only base-game-resolved affordances', () => {
    const xml = text(ofType(THEMEPACK_TUNING_TYPES.object.typeId)[0]!.entry.data)
    expect([...xml.matchAll(/<T>(\d+)<\/T>/g)].map((m) => Number(m[1]))).toEqual([...GATE3_CHAIR_AFFORDANCES])
  })

  it('decodes all 4 SimData cleanly, the trait and buff carrying their STBL keys', () => {
    const rowOf = (id: string, schema: string): Record<string, unknown> => {
      const sd = ofType(THEMEPACK_SIMDATA_TYPE).find((r) => r.entry.instance === instanceOf(id))!
      const doc = decodeSimData(sd.entry.data)
      const t = Object.values(GATE3_TUNINGS).find((x) => x.id === id)!
      const table = doc.tables.find((tb) => tb.name === t.name)
      if (table === undefined || table.kind !== 'object') throw new Error(`${id} SimData has no row named ${t.name}`)
      expect(doc.schemas[table.schema]!.name).toBe(schema)
      return table.rows[0]!
    }
    const trait = rowOf(GATE3_TUNINGS.trait.id, 'Trait')
    expect([trait.display_name, trait.trait_description]).toEqual([key('trait_name'), key('trait_description')])
    const buff = rowOf(GATE3_TUNINGS.buff.id, 'Buff')
    expect([buff.buff_name, buff.buff_description]).toEqual([key('buff_name'), key('buff_description')])
    expect(Object.keys(rowOf(GATE3_TUNINGS.lotTrait.id, 'ZoneModifier')).sort()).toEqual(['conflicting_zone_modifiers', 'venue_requirements', 'zone_modifier_locked'])
    expect(Object.keys(rowOf(GATE3_TUNINGS.chair.id, 'GameObject'))).toEqual(['_components'])
  })

  it('puts every catalog name and every trait, buff and lot trait string in the one shared English STBL', () => {
    const stbls = ofType(THEMEPACK_STBL_TYPE)
    expect(stbls).toHaveLength(1)
    expect(stbls[0]!.entry.group).toBe(0x80000000)
    expect(stbls[0]!.entry.instance).toBe(stblInstanceId(themePackStblSeed(GATE3_PACK_ID), 0x00))
    const texts = new Map(decodeStbl(stbls[0]!.entry.data).entries.map((e) => [e.key, e.text]))
    for (const s of GATE3_STRINGS) expect(texts.get(key(s.key))).toBe(s.text)
    expect(texts.get(key('chair:title'))).toBe('Gate3 Cozy Chair')
    expect(texts.get(key('lamp:title'))).toBe('Gate3 Cozy Lamp')
    expect(texts.has(key('chair:description')) && texts.has(key('lamp:description'))).toBe(true)
    expect(texts.size).toBe(GATE3_STRINGS.length + 4)
    // Each tuning XML points at the keys the STBL holds.
    const xmlOf = (type: number): string => text(ofType(type)[0]!.entry.data)
    const hexOf = (name: string): string => `0x${key(name).toString(16).toUpperCase().padStart(8, '0')}`
    expect(xmlOf(THEMEPACK_TUNING_TYPES.trait.typeId)).toContain(`<T n="display_name">${hexOf('trait_name')}</T>`)
    expect(xmlOf(THEMEPACK_TUNING_TYPES.buff.typeId)).toContain(`<T n="buff_name">${hexOf('buff_name')}</T>`)
    expect(xmlOf(THEMEPACK_TUNING_TYPES.zone_modifier.typeId)).toContain(`<T n="zone_modifier_name">${hexOf('lot_trait_name')}</T>`)
  })
})

describe('writeGate3Pack', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  it('writes only the package, byte for byte what the build made', async () => {
    dir = await mkdtemp(join(tmpdir(), 'gate3-'))
    const written = await writeGate3Pack(dir)
    expect(await readdir(dir)).toEqual([GATE3_FILE_NAME])
    expect(Buffer.from(await readFile(written.path)).equals(Buffer.from(bytes))).toBe(true)
    expect(written.result.sha256).toBe(result.sha256)
  })

  it('refuses any folder inside a Sims 4 folder', async () => {
    expect(refuseGate3OutDir('C:/Users/her/Documents/Electronic Arts/The Sims 4/Mods')).toMatch(/Refusing/)
    expect(refuseGate3OutDir('/tmp/the sims 4.app/x')).toMatch(/Refusing/)
    expect(refuseGate3OutDir('test/fixtures/gate3-pack')).toBeNull()
    await expect(writeGate3Pack('/tmp/The Sims 4/Mods')).rejects.toThrow(/Refusing/)
  })
})
