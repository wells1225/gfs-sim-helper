// @vitest-environment node
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModFile, Scan } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { appPaths } from '../app-paths.ts'
import { planFix } from '../fixes/index.ts'
import type { Host } from '../locate/host.ts'
import { strayProgram } from '../rules/v09/scriptsafety.ts'
import { createContext } from '../services.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makeHost(): Host {
  return {
    documentsDir: '/fake/Documents',
    env: { USERNAME: 'Lila' },
    async readRegistry() {
      return undefined
    },
    async listProcesses() {
      return []
    },
    async fileVersion() {
      return undefined
    }
  }
}

describe('gate-level integration: set-aside-files on stray evil.exe (§2.2, §7 PR-2)', () => {
  it('moves evil.exe out of Mods through the real gate + backup + journal and restores it on Undo', async () => {
    const root = await makeTempDir('sims-gate-exe-')
    const simsDir = join(root, 'The Sims 4')
    await mkdir(join(simsDir, 'Mods'), { recursive: true })
    await mkdir(join(simsDir, 'saves'), { recursive: true })
    await mkdir(join(simsDir, 'Tray'), { recursive: true })
    await writeFile(join(simsDir, 'Mods', 'Resource.cfg'), 'Priority 500\n', 'utf8')
    await writeFile(join(simsDir, 'GameVersion.txt'), '1.130.60.1030', 'utf8')
    await writeFile(join(simsDir, 'Options.ini'), '[options]\nmodsdisabled = 0\n', 'utf8')

    const evilBytes = Buffer.from('MZ-synthetic-test-bytes-not-a-real-program')
    const evilPath = join(simsDir, 'Mods', 'evil.exe')
    await writeFile(evilPath, evilBytes)

    const paths = appPaths({
      localAppData: join(root, 'LocalAppData'),
      appData: join(root, 'Roaming'),
      desktopDir: join(root, 'Desktop'),
      env: {}
    })

    const ctx = createContext({
      host: makeHost(),
      paths,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: (t) => Buffer.from(t, 'utf8'),
        decryptString: (d) => Buffer.from(d).toString('utf8')
      },
      emit: () => {},
      reveal: () => {}
    })

    const sha256 = createHash('sha256').update(evilBytes).digest('hex')
    const evilFile: ModFile = {
      relPath: 'evil.exe',
      kind: 'other',
      bytes: evilBytes.byteLength,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 0,
      groupId: 'file:evil.exe',
      hash: { status: 'hashed', sha256 }
    }

    const base = sampleScan()
    const scanWithoutFindings: Omit<Scan, 'findings'> = {
      ...base,
      folder: { ...base.folder, path: simsDir, inOneDrive: false },
      inventory: {
        ...base.inventory,
        modsDir: join(simsDir, 'Mods'),
        files: [evilFile],
        groups: [
          {
            id: 'file:evil.exe',
            label: 'evil.exe',
            source: 'loose',
            files: ['evil.exe'],
            bytes: evilBytes.byteLength,
            hasScript: false,
            curseForge: null
          }
        ]
      }
    }

    const findings = strayProgram(scanWithoutFindings, { enabled: true })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('stray-program')
    expect(findings[0]!.fixes).toEqual([{ fix: 'set-aside-files', files: ['evil.exe'] }])

    const fullScan: Scan = { ...scanWithoutFindings, findings }

    // Create a real verified backup first (gate requires a verified backup for Mods moves)
    const backup = await ctx.safety.createBackup(simsDir)
    expect(backup.status).toBe('verified')

    const planned = planFix(
      fullScan,
      findings[0]!.fixes[0]!,
      { holdingDir: paths.holdingDir, entryId: ctx.newId() }
    )
    expect(planned.status).toBe('planned')
    if (planned.status !== 'planned') return

    const outcome = await ctx.safety.runAction(planned.plan)
    expect(outcome.status, JSON.stringify(outcome)).toBe('done')
    if (outcome.status !== 'done') return

    // evil.exe is gone from Mods/
    await expect(access(evilPath)).rejects.toThrow()

    // Undo restores evil.exe back to Mods/ byte-for-byte
    const undone = await ctx.safety.undo(outcome.entry.id)
    expect(undone.status).toBe('done')
    const restored = await readFile(evilPath)
    expect(restored.equals(evilBytes)).toBe(true)
  })
})
