// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { editOptionsIni, planOptionsEdit, readOptionsSnapshot } from './options-ini.ts'

const temps: string[] = []
afterEach(async () => {
  while (temps.length > 0) {
    await rm(temps.pop()!, { recursive: true, force: true })
  }
})

describe('editOptionsIni keeps every other byte', () => {
  const cases: { name: string; before: string; after: string }[] = [
    {
      name: 'a byte order mark before [options]',
      before: '﻿[options]\r\nmodsdisabled=1\r\nscriptmodsenabled=0\r\n',
      after: '﻿[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\n'
    },
    {
      name: 'no [options] section: one is added at the end with the file line ending',
      before: '[graphics]\r\nedge=2',
      after: '[graphics]\r\nedge=2\r\n[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\n'
    },
    {
      name: 'duplicate keys and a duplicate [options] section are all set',
      before: '[options]\nmodsdisabled=1\nmodsdisabled=1\nscriptmodsenabled=0\n[x]\na=1\n[Options]\nmodsdisabled=1\n',
      after: '[options]\nmodsdisabled=0\nmodsdisabled=0\nscriptmodsenabled=1\n[x]\na=1\n[Options]\nmodsdisabled=0\n'
    },
    {
      name: 'no trailing line ending: a missing key is added without inventing one at the end',
      before: '[options]\r\nmodsdisabled=1',
      after: '[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1'
    },
    {
      name: 'a key outside [options] is left alone',
      before: 'modsdisabled=1\r\n[options]\r\nmodsdisabled=1\r\nscriptmodsenabled=0\r\n',
      after: 'modsdisabled=1\r\n[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\n'
    },
    {
      name: 'spaces around = and the key letter case stay',
      before: '[options]\r\n  ModsDisabled = 1\r\nscriptmodsenabled =0\r\n',
      after: '[options]\r\n  ModsDisabled = 0\r\nscriptmodsenabled =1\r\n'
    }
  ]

  for (const c of cases) {
    it(c.name, () => {
      expect(editOptionsIni(c.before)).toBe(c.after)
    })
  }

  it('changes nothing when both keys are already on', () => {
    const text = '[options]\r\nmodsdisabled = 0\r\nscriptmodsenabled = 1\r\nother=x\r\n'
    expect(editOptionsIni(text)).toBe(text)
    expect(editOptionsIni(text, 'on')).toBe(text)
  })
})

describe('editOptionsIni target "off" and planOptionsEdit', () => {
  it('switches modsdisabled=1 and scriptmodsenabled=0 while preserving all other bytes, BOM, spacing, and EOL', () => {
    const before = '\uFEFF[options]\r\n  ModsDisabled = 0\r\nscriptmodsenabled =1\r\nother=keep\r\n'
    const after = '\uFEFF[options]\r\n  ModsDisabled = 1\r\nscriptmodsenabled =0\r\nother=keep\r\n'
    expect(editOptionsIni(before, 'off')).toBe(after)
    expect(editOptionsIni(after, 'off')).toBe(after)

    // Missing section adds [options] with off values
    expect(editOptionsIni('[graphics]\nedge=2', 'off')).toBe(
      '[graphics]\nedge=2\n[options]\nmodsdisabled=1\nscriptmodsenabled=0\n'
    )
  })

  it('plans turn-mods-on and turn-mods-off for UTF-8 and UTF-16LE with BOM', () => {
    const utf8On = '[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\n'
    const utf8Off = '[options]\r\nmodsdisabled=1\r\nscriptmodsenabled=0\r\n'

    const plannedOff = planOptionsEdit(
      {
        folderPath: 'C:\\Sims',
        entryId: 'e-off-1',
        origin: { by: 'play-set', setId: null, switchId: 'sw-1' },
        optionsText: utf8On
      },
      'off'
    )
    expect(plannedOff.status).toBe('planned')
    if (plannedOff.status === 'planned') {
      expect(plannedOff.plan.action).toBe('turn-mods-off')
      expect(plannedOff.plan.origin).toEqual({ by: 'play-set', setId: null, switchId: 'sw-1' })
      expect(plannedOff.plan.steps).toEqual([
        {
          kind: 'edit',
          path: join('C:\\Sims', 'Options.ini'),
          newText: utf8Off,
          beforeSha256: createHash('sha256').update(utf8On, 'utf8').digest('hex')
        }
      ])
    }

    // UTF-16LE with BOM preserves BOM + UTF-16LE bytes and raw beforeSha256
    const rawBefore = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf8On, 'utf16le')])
    const rawSha = createHash('sha256').update(rawBefore).digest('hex')
    const plannedUtf16 = planOptionsEdit(
      {
        folderPath: 'C:\\Sims',
        entryId: 'e-off-2',
        optionsText: utf8On,
        optionsEncoding: 'utf16le-bom',
        optionsBeforeSha256: rawSha
      },
      'off'
    )
    expect(plannedUtf16.status).toBe('planned')
    if (plannedUtf16.status === 'planned') {
      const step = plannedUtf16.plan.steps[0]!
      expect(step.kind).toBe('edit')
      if (step.kind === 'edit') {
        expect(step.beforeSha256).toBe(rawSha)
        expect(step.newText).toBe(utf8Off)
        const expectedBytes = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf8Off, 'utf16le')]))
        expect(step.newBytes).toEqual(expectedBytes)
      }
    }

    // Already off -> nothing-to-do; missing text -> file-changed
    expect(planOptionsEdit({ folderPath: 'C:\\Sims', entryId: 'e-3', optionsText: utf8Off }, 'off')).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })
    expect(planOptionsEdit({ folderPath: 'C:\\Sims', entryId: 'e-4' }, 'off')).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' }
    })
    expect(
      planOptionsEdit(
        { folderPath: 'C:\\Sims', entryId: 'e-5', optionsText: utf8On, optionsEncoding: 'utf16le-bom' },
        'off'
      )
    ).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' }
    })
  })

  it('readOptionsSnapshot reads UTF-8 and UTF-16LE with BOM accurately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-opt-snap-'))
    temps.push(dir)

    expect(await readOptionsSnapshot(dir)).toBeNull()

    const text = '[options]\r\nmodsdisabled=0\r\nscriptmodsenabled=1\r\n'
    await writeFile(join(dir, 'Options.ini'), text, 'utf8')
    expect(await readOptionsSnapshot(dir)).toEqual({ optionsText: text })

    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    await writeFile(join(dir, 'Options.ini'), utf16)
    expect(await readOptionsSnapshot(dir)).toEqual({
      optionsText: text,
      optionsEncoding: 'utf16le-bom',
      optionsBeforeSha256: createHash('sha256').update(utf16).digest('hex')
    })

    // Non-UTF-8 bytes fail round-trip and return null
    await writeFile(join(dir, 'Options.ini'), Buffer.from([0x80, 0x81, 0xff]))
    expect(await readOptionsSnapshot(dir)).toBeNull()

    // Oversized Options.ini (> 1 MB) returns null (Ember #3 M3)
    await writeFile(join(dir, 'Options.ini'), '[options]\nmodsdisabled=1\n' + 'a'.repeat(1024 * 1024 + 64), 'utf8')
    expect(await readOptionsSnapshot(dir)).toBeNull()
  })
})
