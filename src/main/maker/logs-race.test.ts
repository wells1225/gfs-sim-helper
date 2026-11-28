// @vitest-environment node
// A log the game writes again between the folder listing and the read: the scan's hint for it no longer counts.
import { mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LogReport } from '../../shared/model.ts'
import { makeRedactor } from '../redact.ts'
import { findRelevantExceptionLog, type MakerLogProject } from './logs.ts'

const hooks = vi.hoisted(() => ({ beforeOpen: null as ((file: string) => Promise<void>) | null }))

vi.mock('../fs-read.ts', async (importActual) => {
  const actual = await importActual<typeof import('../fs-read.ts')>()
  return {
    ...actual,
    openForRead: async (file: string) => {
      const hook = hooks.beforeOpen
      if (hook !== null) await hook(file)
      return await actual.openForRead(file)
    }
  }
})

const redact = makeRedactor({ USERNAME: 'Lila', USERPROFILE: 'C:\\Users\\Lila' })
const PROJECT: MakerLogProject = {
  slug: 'fast_homework',
  installedFolder: 'Mods/Sims Helper - Fast Homework',
  files: [{ name: 'sims_helper_fast_homework.ts4script' }]
}

const roots: string[] = []
afterEach(async () => {
  hooks.beforeOpen = null
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function log(message: string): string {
  return `<root><report><desyncdata>Traceback (most recent call last):\n  File "T:\\InGame\\Gameplay\\Scripts\\Server\\careers\\career_base.py", line 99, in on_homework\n${message}</desyncdata></report></root>`
}

async function put(file: string, text: string, minutesAgo: number): Promise<void> {
  await writeFile(file, text)
  const when = new Date(Date.now() - minutesAgo * 60_000)
  await utimes(file, when, when)
}

describe('findRelevantExceptionLog scan hints', () => {
  it('drops a hint for a log the game wrote again after the listing, judged by the date read with the file', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-logs-race-')))
    roots.push(base)
    const root = join(base, 'The Sims 4')
    await mkdir(join(root, 'Mods'), { recursive: true })
    const newer = join(root, 'lastException.txt')
    const older = join(root, 'lastException_old.txt')
    await put(newer, log('KeyError: newer'), 1)
    await put(older, log('KeyError: older'), 30)
    // The scan saw the older log as it is now, and it named the mod then.
    const hint: LogReport = {
      file: 'lastException_old.txt',
      kind: 'exception',
      fileModifiedAt: (await stat(older)).mtime.toISOString(),
      createdLocal: null,
      gameVersion: null,
      categoryId: null,
      message: null,
      count: 1,
      frames: [],
      modHints: ['mods/sims helper - fast homework/sims_helper_fast_homework'],
      completeness: 'complete'
    }

    // While the newer log is read, the game writes the older one again, about something else.
    let rewritten = false
    hooks.beforeOpen = async (file) => {
      if (rewritten || !file.endsWith('lastException.txt')) return
      rewritten = true
      await put(older, log('KeyError: rewritten, not about the mod'), 0)
    }

    const match = await findRelevantExceptionLog({ simsFolderPath: root, scanLogs: [hint], project: PROJECT, redact })
    expect(rewritten).toBe(true)
    expect(match?.logFile).toBe('lastException.txt')
  })
})
