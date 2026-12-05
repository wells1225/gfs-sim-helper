// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { Gate } from '../ports.ts'
import {
  parsePlaySetsFile,
  playSetsFilePath,
  readPlaySetsFile,
  serializePlaySetsFile,
  writePlaySetsFile,
  type PlaySetsFile
} from './store.ts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-playsets-store-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function sampleFile(overrides: Partial<PlaySetsFile> = {}): PlaySetsFile {
  return {
    v: 1,
    folderPath: '/fake/Sims 4',
    sets: [
      {
        id: 'set-1',
        name: 'Cozy Build',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-02T10:00:00.000Z'),
        on: [{ groupId: 'cf:100', label: 'MCCC' }],
        off: [{ groupId: 'dir:hair', label: 'Hair' }]
      }
    ],
    activeSetId: 'set-1',
    modsOff: null,
    pending: null,
    ...overrides
  }
}

describe('parsePlaySetsFile & serializePlaySetsFile', () => {
  it('round-trips a valid PlaySetsFile', () => {
    const file = sampleFile({
      modsOff: { at: '2026-12-03T08:00:00.000Z', entryId: 'entry-1' },
      pending: { switchId: 'sw-1', setId: 'set-1', startedAt: '2026-12-03T09:00:00.000Z' }
    })
    const raw = serializePlaySetsFile(file)
    expect(parsePlaySetsFile(raw)).toEqual(file)
  })

  it('rejects malformed JSON, wrong version, duplicate ids, bad names, and cap violations', () => {
    expect(parsePlaySetsFile('{bad json')).toBeNull()
    expect(parsePlaySetsFile('[]')).toBeNull()

    const base = JSON.parse(serializePlaySetsFile(sampleFile())) as Record<string, unknown>
    expect(parsePlaySetsFile(JSON.stringify({ ...base, v: 2 }))).toBeNull()
    expect(parsePlaySetsFile(JSON.stringify({ ...base, folderPath: '' }))).toBeNull()
    expect(parsePlaySetsFile(JSON.stringify({ ...base, activeSetId: '../evil' }))).toBeNull()

    // Duplicate set ids
    const sets = base.sets as Record<string, unknown>[]
    expect(parsePlaySetsFile(JSON.stringify({ ...base, sets: [sets[0], sets[0]] }))).toBeNull()

    // Bad set name (path separator)
    expect(parsePlaySetsFile(JSON.stringify({ ...base, sets: [{ ...sets[0], name: 'bad/name' }] }))).toBeNull()

    // Over maxPlaySets
    const tooMany = Array.from({ length: CORE_CAPS.maxPlaySets + 1 }, (_, i) => ({
      ...sets[0],
      id: `set-${i}`
    }))
    expect(parsePlaySetsFile(JSON.stringify({ ...base, sets: tooMany }))).toBeNull()

    // Bad modsOff / pending
    expect(parsePlaySetsFile(JSON.stringify({ ...base, modsOff: { at: 'not-a-date', entryId: 'e1' } }))).toBeNull()
    expect(parsePlaySetsFile(JSON.stringify({ ...base, pending: { switchId: '../bad', setId: null, startedAt: '2026-12-01T00:00:00.000Z' } }))).toBeNull()
  })
})

describe('readPlaySetsFile & writePlaySetsFile', () => {
  it('returns missing when playsets.json does not exist and unreadable when corrupt', async () => {
    const dir = await makeTempDir()
    expect(await readPlaySetsFile(dir)).toEqual({ status: 'missing' })

    await writeFile(playSetsFilePath(dir), 'not json!', 'utf8')
    expect(await readPlaySetsFile(dir)).toEqual({ status: 'unreadable' })
  })

  it('moves an unreadable file aside to playsets.unreadable-<id>.json instead of overwriting it', async () => {
    const dir = await makeTempDir()
    await mkdir(dir, { recursive: true })
    const target = playSetsFilePath(dir)
    await writeFile(target, '{corrupt', 'utf8')

    const seenOps: Parameters<Gate['run']>[0]['ops'][] = []
    const gate: Gate = {
      async run(req) {
        seenOps.push(req.ops)
        expect(req.reason).toBe('state')
        expect(req.folderPath).toBeNull()
        return { status: 'done' }
      }
    }

    const read = await readPlaySetsFile(dir)
    expect(read).toEqual({ status: 'unreadable' })

    const res = await writePlaySetsFile({ gate, stateDir: dir, newId: () => 'backup-1' }, sampleFile(), read)
    expect(res).toEqual({ status: 'done' })
    expect(seenOps).toHaveLength(1)
    expect(seenOps[0]).toEqual([
      { op: 'mkdir', path: dir },
      { op: 'move', from: target, to: join(dir, 'playsets.unreadable-backup-1.json') },
      { op: 'write', path: target, data: serializePlaySetsFile(sampleFile()), mode: 'create' }
    ])
  })

  it('uses mode replace when updating the same folder and moves aside when switching Sims folders', async () => {
    const dir = await makeTempDir()
    const fileA = sampleFile({ folderPath: '/sims/FolderA' })
    const fileB = sampleFile({ folderPath: '/sims/FolderB' })
    const target = playSetsFilePath(dir)
    await writeFile(target, serializePlaySetsFile(fileA), 'utf8')

    const read = await readPlaySetsFile(dir)
    expect(read.status).toBe('ok')

    const opsLog: Parameters<Gate['run']>[0]['ops'][] = []
    const gate: Gate = {
      async run(req) {
        opsLog.push(req.ops)
        return { status: 'done' }
      }
    }

    await writePlaySetsFile({ gate, stateDir: dir, newId: () => 'id-1' }, fileA, read)
    expect(opsLog[0]).toEqual([
      { op: 'mkdir', path: dir },
      { op: 'write', path: target, data: serializePlaySetsFile(fileA), mode: 'replace' }
    ])

    await writePlaySetsFile({ gate, stateDir: dir, newId: () => 'id-2' }, fileB, read)
    expect(opsLog[1]).toEqual([
      { op: 'mkdir', path: dir },
      { op: 'move', from: target, to: join(dir, 'playsets.unreadable-id-2.json') },
      { op: 'write', path: target, data: serializePlaySetsFile(fileB), mode: 'create' }
    ])

    // Verify original unreadable check didn't mutate dir on read
    const files = await readdir(dir)
    expect(files).toContain('playsets.json')
    expect(await readFile(target, 'utf8')).toContain('FolderA')
  })
})
