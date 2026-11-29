import { createHash } from 'node:crypto'
import { link, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileFacts } from './facts.ts'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'facts-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('readFileFacts', () => {
  it('gives size, SHA-256 and one link for a plain file', async () => {
    const file = join(dir, 'tool.exe')
    await writeFile(file, 'hello')
    expect(await readFileFacts(file)).toEqual({
      isFile: true,
      links: 1,
      bytes: 5,
      sha256: createHash('sha256').update('hello').digest('hex')
    })
  })

  it('is null for a missing file', async () => {
    expect(await readFileFacts(join(dir, 'missing.exe'))).toBeNull()
  })

  it('says a folder is not a file', async () => {
    await mkdir(join(dir, 'sub'))
    expect((await readFileFacts(join(dir, 'sub')))?.isFile).toBe(false)
  })

  it('counts hard links', async () => {
    const file = join(dir, 'a.exe')
    await writeFile(file, 'x')
    await link(file, join(dir, 'b.exe'))
    expect((await readFileFacts(file))?.links).toBe(2)
  })

  it.skipIf(process.platform === 'win32')('sees a link at the file itself and does not follow it', async () => {
    const target = join(dir, 'real.exe')
    await writeFile(target, 'x')
    await symlink(target, join(dir, 'link.exe'))
    const facts = await readFileFacts(join(dir, 'link.exe'))
    expect(facts?.isFile).toBe(false)
    expect(facts?.sha256).toBe('')
  })
})
