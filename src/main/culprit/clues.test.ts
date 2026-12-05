// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import { fnv32, fnv32HighBit, fnv64, fnv64HighBit } from '../maker/pack.ts'
import { collectClues, extractClues, type FoundClue, type LogText, MAX_CLUE_TEXT_CHARS, MAX_NAMES_PER_LOG } from './clues.ts'

function kinds(clues: FoundClue[], kind: FoundClue['target']['kind']): FoundClue[] {
  return clues.filter((c) => c.target.kind === kind)
}

// Real-shaped: a lastException <desyncdata> as clue-text.ts hands it over (entities decoded, line breaks real).
const TUNING_LOG = `[maxisdev] Caught exception loading reference. RefName: 136725 Manager: InstanceManager_interaction.
 TunableReference is set to a value that is not allowed by its class restriction. (ValueError: ...)
Traceback (most recent call last):
  File "T:\\InGame\\Gameplay\\Scripts\\Core\\sims4\\tuning\\instance_manager.py", line 433, in load_data_into_class_instances
  File "T:\\InGame\\Gameplay\\Scripts\\Core\\sims4\\tuning\\tunable.py", line 2138, in load_etree_node
ValueError: TunableReference is set to a value that is not allowed by its class restriction.`

describe('E1 file names', () => {
  it('reads a .ts4script out of a mod frame path, keeping only the base name', () => {
    const text =
      '  File "C:\\Users\\Player\\Documents\\Electronic Arts\\The Sims 4\\Mods\\Wicked Stuff\\wicked_wardrobe.ts4script\\wicked_wardrobe\\outfit_picker.py", line 142, in apply_outfit'
    const names = kinds(extractClues(text), 'file-name')
    expect(names).toHaveLength(1)
    expect(names[0]!.text).toBe('wicked_wardrobe.ts4script')
    expect(names[0]!.target).toEqual({ kind: 'file-name', names: ['wicked_wardrobe.ts4script'] })
    expect(names[0]!.text).not.toContain('Player') // never her user name
  })

  it('keeps spaces inside a name that follows a path separator', () => {
    const names = kinds(extractClues('Mods\\Hair\\Long Wavy Hair.package failed'), 'file-name')
    expect(names[0]!.target).toEqual({ kind: 'file-name', names: ['long wavy hair.package'] })
  })

  it('offers each word-suffix as a candidate when the name is in prose', () => {
    const names = kinds(extractClues('Possible Cause (Confidence: 90%): remove Cozy Sofa.package now'), 'file-name')
    expect(names[0]!.target).toEqual({
      kind: 'file-name',
      names: ['remove cozy sofa.package', 'cozy sofa.package', 'sofa.package']
    })
  })

  it('reads Better Exceptions text after tags were stripped, but never its mod list', () => {
    // clue-text.ts strips tags, so the hidden beDebugData list sits in the same text as the summary.
    const text = [
      'Better Exceptions v3.17',
      'Possible Cause (Confidence: 90%): long_hair.package',
      'sample_cozy_sofa.package*11/15/2026|WickedWardrobe\\wicked_wardrobe.ts4script*11/15/2026|a.package*1/2/2026'
    ].join('\n')
    const names = kinds(extractClues(text), 'file-name').map((c) => c.text)
    expect(names).toEqual(['long_hair.package'])
  })

  it('drops every name from a log that lists more than MAX_NAMES_PER_LOG files', () => {
    const lines = Array.from({ length: MAX_NAMES_PER_LOG + 1 }, (_, i) => `Duplicate: Mods\\dupe_${i}.package`)
    expect(kinds(extractClues(lines.join('\n')), 'file-name')).toEqual([])
    expect(kinds(extractClues(lines.slice(0, MAX_NAMES_PER_LOG).join('\n')), 'file-name')).toHaveLength(MAX_NAMES_PER_LOG)
  })

  it('ignores look-alikes such as .packages and .package2', () => {
    expect(kinds(extractClues('see my.packages and my.package2'), 'file-name')).toEqual([])
  })
})

describe('E2 tuning names', () => {
  it('hashes the class name after sims4.tuning.instances. four ways', () => {
    const text = "AttributeError: <class 'sims4.tuning.instances.frankk_LMS:Loot_Remove_Buff'> has no attribute 'x'"
    const clues = kinds(extractClues(text), 'tuning-name')
    expect(clues).toHaveLength(1)
    const name = 'frankk_LMS:Loot_Remove_Buff'
    expect(clues[0]!.text).toBe(`sims4.tuning.instances.${name}`)
    expect(clues[0]!.target).toEqual({
      kind: 'tuning-name',
      instances: [...new Set([fnv64(name), fnv64HighBit(name), BigInt(fnv32(name)), BigInt(fnv32HighBit(name))])]
    })
    const other = 'creator:LowBitName'
    const all = [fnv64(other), fnv64HighBit(other), BigInt(fnv32(other)), BigInt(fnv32HighBit(other))]
    const [found] = kinds(extractClues(`sims4.tuning.instances.${other}`), 'tuning-name')
    expect(found!.target).toEqual({ kind: 'tuning-name', instances: [...new Set(all)] })
    for (const hash of all) expect((found!.target as { instances: bigint[] }).instances).toContain(hash)
  })
})

describe('E3 instance ids', () => {
  it('reads 0x hex of 9 to 16 digits above 32 bits, and bare hex that has a letter', () => {
    const text = 'Failed to load 0x8E6A3F0C1A2B3C4D, 0x00000001F (9 digits, 32-bit value) and obj 1a2b3c4d5e'
    const clues = kinds(extractClues(text), 'instance-id')
    expect(clues.map((c) => c.target)).toEqual([
      { kind: 'instance-id', instances: [0x8e6a3f0c1a2b3c4dn] },
      { kind: 'instance-id', instances: [0x1a2b3c4d5en] }
    ])
  })

  it('reads a decimal instance above 0xFFFFFFFF', () => {
    const clues = kinds(extractClues('RefName: 17293822569102704640 Manager: InstanceManager_loot'), 'instance-id')
    expect(clues.map((c) => c.target)).toEqual([{ kind: 'instance-id', instances: [17293822569102704640n] }])
  })

  it('never looks up a 32-bit or smaller value on its own (line numbers, EA tuning ids, versions)', () => {
    const clues = extractClues(TUNING_LOG + '\nversion 1.129.39.1030 at 0xFFFFFFFF and 0x00000000DEADBEEF')
    expect(kinds(clues, 'instance-id')).toEqual([])
    expect(kinds(clues, 'resource-key')).toEqual([])
  })

  it('skips the 24-digit session id and over-long hex runs', () => {
    expect(extractClues('<sessionid>0a1b2c3d4e5f60718293a4b5</sessionid>')).toEqual([])
  })
})

describe('E4 resource keys', () => {
  it('reads type!group!instance and type:group:instance, matching on type and instance', () => {
    const a = kinds(extractClues('key 545AC67A!00000000!8E6A3F0C1A2B3C4D'), 'resource-key')
    const b = kinds(extractClues('key 0x545AC67A:0x80000000:0x8E6A3F0C1A2B3C4D'), 'resource-key')
    expect(a[0]!.target).toEqual({ kind: 'resource-key', type: 0x545ac67a, instances: [0x8e6a3f0c1a2b3c4dn] })
    expect(b[0]!.target).toEqual(a[0]!.target)
    expect(b[0]!.key).toBe(a[0]!.key) // group ignored
  })

  it('uses a small instance inside a key and does not also read the instance on its own', () => {
    const clues = extractClues('missing 0x0333406C:0x00000000:0x0000000000021615')
    expect(clues.map((c) => c.target)).toEqual([{ kind: 'resource-key', type: 0x0333406c, instances: [0x21615n] }])
  })

  it('does not read clock times as keys', () => {
    expect(kinds(extractClues('2026-11-20 19:42:07'), 'resource-key')).toEqual([])
  })
})

describe('collectClues', () => {
  const log = (logFile: string, at: string, text: string): LogText => ({
    logFile,
    logKind: 'exception',
    logFileModifiedAt: new Date(at),
    text
  })

  it('merges the same clue from two logs and ties it to the newer log', () => {
    const result = collectClues([
      log('lastException_1.txt', '2026-11-20T10:00:00.000Z', 'RefName: 17293822569102704640'),
      log('lastException_2.txt', '2026-11-21T10:00:00.000Z', 'RefName: 17293822569102704640')
    ])
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.clues).toHaveLength(1)
    expect(result.clues[0]!.clue).toEqual({
      kind: 'instance-id',
      text: '17293822569102704640',
      logFile: 'lastException_2.txt',
      logKind: 'exception'
    })
    expect(result.clues[0]!.logFileModifiedAt.toISOString()).toBe('2026-11-21T10:00:00.000Z')
  })

  it('gives too-many-clues past CORE_CAPS.maxClues distinct clues', () => {
    const ids = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => `0x${(0x100000000n + BigInt(from + i)).toString(16)}`).join(' ')
    const at = '2026-11-20T10:00:00.000Z'
    expect(collectClues([log('a.txt', at, ids(0, CORE_CAPS.maxClues))]).status).toBe('ok')
    expect(collectClues([log('a.txt', at, ids(0, CORE_CAPS.maxClues + 1))])).toEqual({ status: 'too-many-clues' })
  })

  it('caps each clue text at 120 characters', () => {
    const longName = `${'x'.repeat(150)}`
    const result = collectClues([
      log('a.txt', '2026-11-20T10:00:00.000Z', `<class 'sims4.tuning.instances.${longName}'>`)
    ])
    if (result.status !== 'ok') throw new Error('expected ok')
    expect(result.clues[0]!.clue.text.length).toBe(MAX_CLUE_TEXT_CHARS)
  })
})
