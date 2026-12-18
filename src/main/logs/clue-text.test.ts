// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { LogReport } from '../../shared/model.ts'
import { readClueText } from './clue-text.ts'
import { MAX_LOG_BYTES } from './read-logs.ts'

const temps: string[] = []

afterEach(async () => {
  while (temps.length > 0) {
    await rm(temps.pop()!, { recursive: true, force: true })
  }
})

async function makeTempFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-clue-text-'))
  temps.push(dir)
  return dir
}

function makeReport(overrides: Partial<LogReport>): LogReport {
  return {
    file: 'lastException_1.txt',
    kind: 'exception',
    fileModifiedAt: '2026-12-05T12:00:00.000Z',
    createdLocal: null,
    gameVersion: '1.130.60.1030',
    categoryId: 'test.py:1',
    message: 'Error',
    count: 1,
    frames: [],
    modHints: [],
    completeness: 'complete',
    ...overrides
  }
}

describe('readClueText', () => {
  it('reads and decodes XML entities from a game exception log when mtime matches', async () => {
    const dir = await makeTempFolder()
    const file = join(dir, 'lastException_1.txt')
    await writeFile(
      file,
      '<report><desyncdata>Error &lt;sims4.tuning.instances.my_buff&gt;&#13;&#10;File &quot;mod.py&quot;</desyncdata></report>',
      'utf8'
    )
    const info = await stat(file)
    const report = makeReport({ file: 'lastException_1.txt', fileModifiedAt: info.mtime.toISOString() })

    const text = await readClueText(dir, report)
    expect(text).not.toBeNull()
    expect(text).toContain('<sims4.tuning.instances.my_buff>\r\nFile "mod.py"')
  })

  it('strips HTML tags and decodes nested entities for Better Exceptions and MCCC HTML reports', async () => {
    const dir = await makeTempFolder()
    const beFile = join(dir, 'BE-ExceptionReport.html')
    await writeFile(
      beFile,
      '<html><body><style>.x{color:red}</style><p>Possible Cause: CoolMod.package</p>' +
        '<div id="beRawLEData">&lt;desyncdata&gt;Line1&amp;#13;&amp;#10;0x123456789abcdef0&lt;/desyncdata&gt;</div></body></html>',
      'utf8'
    )
    const beInfo = await stat(beFile)
    const beText = await readClueText(
      dir,
      makeReport({ file: 'BE-ExceptionReport.html', kind: 'betterExceptions', fileModifiedAt: beInfo.mtime.toISOString() })
    )
    expect(beText).toContain('Possible Cause: CoolMod.package')
    expect(beText).toContain('Line1\r\n0x123456789abcdef0')
    expect(beText).not.toContain('color:red')
    expect(beText).not.toContain('<p>')

    await mkdir(join(dir, 'Mods', 'MCCC'), { recursive: true })
    const mcccFile = join(dir, 'Mods', 'MCCC', 'mc_lastexception.html')
    await writeFile(mcccFile, '<html><body><pre>KeyError: &quot;bad_key&quot;</pre></body></html>', 'utf8')
    const mcccInfo = await stat(mcccFile)
    const mcccText = await readClueText(
      dir,
      makeReport({
        file: 'Mods/MCCC/mc_lastexception.html',
        kind: 'mccc',
        fileModifiedAt: mcccInfo.mtime.toISOString()
      })
    )
    expect(mcccText).toContain('KeyError: "bad_key"')
    expect(mcccText).not.toContain('<pre>')
  })

  it('cuts decoded text to CORE_CAPS.maxClueTextChars', async () => {
    const dir = await makeTempFolder()
    const file = join(dir, 'lastException_big.txt')
    const longText = 'A'.repeat(CORE_CAPS.maxClueTextChars + 500)
    await writeFile(file, longText, 'utf8')
    const info = await stat(file)

    const text = await readClueText(
      dir,
      makeReport({ file: 'lastException_big.txt', fileModifiedAt: info.mtime.toISOString() })
    )
    expect(text).not.toBeNull()
    expect(text!.length).toBe(CORE_CAPS.maxClueTextChars)
  })

  it('returns null when the file is missing, is a directory, traverses out, exceeds MAX_LOG_BYTES, or mtime changed', async () => {
    const dir = await makeTempFolder()
    expect(await readClueText(dir, makeReport({ file: 'missing.txt' }))).toBeNull()

    await mkdir(join(dir, 'subdir'))
    const dirInfo = await stat(join(dir, 'subdir'))
    expect(
      await readClueText(dir, makeReport({ file: 'subdir', fileModifiedAt: dirInfo.mtime.toISOString() }))
    ).toBeNull()

    expect(await readClueText(dir, makeReport({ file: '../escape.txt' }))).toBeNull()
    expect(await readClueText(dir, makeReport({ file: '/abs/path.txt' }))).toBeNull()

    // Mtime mismatch
    const file = join(dir, 'lastException_mtime.txt')
    await writeFile(file, 'hello', 'utf8')
    const oldTime = new Date('2026-11-01T00:00:00.000Z')
    await utimes(file, oldTime, oldTime)
    expect(
      await readClueText(
        dir,
        makeReport({ file: 'lastException_mtime.txt', fileModifiedAt: '2026-12-05T12:00:00.000Z' })
      )
    ).toBeNull()

    // Larger than MAX_LOG_BYTES
    const huge = join(dir, 'lastException_huge.txt')
    await writeFile(huge, Buffer.alloc(MAX_LOG_BYTES + 1, 0x41))
    const hugeInfo = await stat(huge)
    expect(
      await readClueText(
        dir,
        makeReport({ file: 'lastException_huge.txt', fileModifiedAt: hugeInfo.mtime.toISOString() })
      )
    ).toBeNull()
  })

  it('returns empty string for an empty file with matching mtime', async () => {
    const dir = await makeTempFolder()
    const file = join(dir, 'lastException_empty.txt')
    await writeFile(file, '', 'utf8')
    const info = await stat(file)
    expect(
      await readClueText(dir, makeReport({ file: 'lastException_empty.txt', fileModifiedAt: info.mtime.toISOString() }))
    ).toBe('')
  })

  it('returns null for symlinked log files or directory symlinks escaping the Sims folder (Ember #3 M5)', async () => {
    if (process.platform === 'win32') return
    const root = await realpath(await makeTempFolder())
    const simsDir = join(root, 'Sims')
    const outsideDir = join(root, 'Outside')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })

    const outsideFile = join(outsideDir, 'secret.txt')
    await writeFile(outsideFile, 'secret clue 0x123456789abcdef0', 'utf8')
    const outsideInfo = await stat(outsideFile)

    await symlink(outsideFile, join(simsDir, 'lastException_link.txt'))
    await symlink(outsideDir, join(simsDir, 'Mods', 'Escaped'), 'dir')

    expect(
      await readClueText(
        simsDir,
        makeReport({ file: 'lastException_link.txt', fileModifiedAt: outsideInfo.mtime.toISOString() })
      )
    ).toBeNull()

    expect(
      await readClueText(
        simsDir,
        makeReport({ file: 'Mods/Escaped/secret.txt', fileModifiedAt: outsideInfo.mtime.toISOString() })
      )
    ).toBeNull()
  })
})
