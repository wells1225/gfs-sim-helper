// @vitest-environment node
import { zipSync } from 'fflate'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Inventory, ModFile } from '../../shared/model.ts'
import { checkScripts, clearScriptSafetyCache } from './index.ts'

const tempDirs: string[] = []

async function makeTempSimsFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-scriptsafety-'))
  tempDirs.push(dir)
  await mkdir(join(dir, 'Mods'), { recursive: true })
  return dir
}

afterEach(async () => {
  clearScriptSafetyCache()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

async function writeScriptZip(
  simsFolder: string,
  relPath: string,
  entries: Record<string, Uint8Array>,
  level: 0 | 6 | 9 = 6
): Promise<ModFile> {
  const fullPath = join(simsFolder, 'Mods', relPath)
  await mkdir(dirname(fullPath), { recursive: true })
  const zipped = zipSync(entries, { level })
  await writeFile(fullPath, zipped)
  return {
    relPath,
    kind: 'script',
    bytes: zipped.byteLength,
    modifiedAt: '2026-12-05T12:00:00.000Z',
    depth: relPath.split('/').length - 1,
    groupId: `file:${relPath.toLowerCase()}`,
    hash: { status: 'not-needed' },
    script: { status: 'ok', entries: Object.keys(entries) }
  }
}

function makeInventory(files: ModFile[]): Inventory {
  return {
    modsDir: '/fake/Mods',
    modsDirState: 'present',
    resourceCfg: { status: 'ok', maxPackageDepth: 5, hasNamedSubfolders: false },
    curseForge: { status: 'not-found' },
    files,
    groups: [],
    skipped: []
  }
}

describe('checkScripts (§5.2.1, §5.2.3)', () => {
  it('returns off: not-ready when disabled', async () => {
    const folder = await makeTempSimsFolder()
    const report = await checkScripts({ folderPath: folder, inventory: makeInventory([]) }, { enabled: false })
    expect(report).toEqual({ status: 'off', why: 'not-ready' })
  })

  it('produces zero risky results on a synthetic benign corpus matching major Sims 4 script mods', async () => {
    const folder = await makeTempSimsFolder()
    const corpus: Array<{ relPath: string; entries: Record<string, Uint8Array> }> = [
      {
        relPath: 'MCCC/mc_cmd_center.ts4script',
        entries: {
          'mc_cmd_center/__init__.py': utf8('import os.path, json, threading, urllib.request\nDISCORD = "https://discord.gg/mccc"\n'),
          'mc_cmd_center/mc_logging.py': utf8('import os\nos.makedirs(os.path.join("Mods", "MCCC"), exist_ok=True)\n')
        }
      },
      {
        relPath: 'BetterExceptions/tmex-BetterExceptions.ts4script',
        entries: {
          'betterexceptions/__init__.py': utf8('import webbrowser, zipfile, json, ssl, urllib.request\nwebbrowser.open("file:///report.html")\n'),
          'betterexceptions/scanner.py': utf8('import os.path\ndef scan_packages(): return os.environ.get("USERPROFILE")\n')
        }
      },
      {
        relPath: 'WickedWhims/TURBODRIVER_WickedWhims_Scripts.ts4script',
        entries: {
          'wickedwhims/main.py': utf8('import urllib.request, http.client, json, threading\nVERSION_URL = "https://wickedwhimsmod.com/version"\n'),
          'wickedwhims/settings.py': utf8('import os.path, zipfile\n')
        }
      },
      {
        relPath: 'UI_Cheats_Extension_Scripts.ts4script',
        entries: {
          'ui_cheats/__init__.py': utf8('import sims4.commands\nimport services\ndef handle_click(): pass\n')
        }
      },
      {
        relPath: 'XmlInjector_Script_v4.ts4script',
        entries: {
          'xml_injector/__init__.py': utf8('import sims4.tuning.instance_manager\nimport json\n')
        }
      },
      {
        relPath: 'S4CL/sims4communitylib.ts4script',
        entries: {
          'sims4communitylib/utils/common_io.py': utf8('import os, os.path, json, threading, socket\nHOST = "localhost"\n')
        }
      },
      {
        relPath: 'Tmex-TOOL/Tmex-TOOL.ts4script',
        entries: {
          'tmex_tool/__init__.py': utf8('import math, json, os.path, webbrowser\n')
        }
      },
      {
        relPath: 'DevConsole/dev_console.ts4script',
        entries: {
          'dev_console/console.py': utf8(
            'import socket, subprocess\nclass Console:\n  def run(self):\n    self.cmd = "ping"\n    return subprocess.Popen(["python", "-V"])\n'
          )
        }
      }
    ]

    const files: ModFile[] = []
    for (const mod of corpus) {
      files.push(await writeScriptZip(folder, mod.relPath, mod.entries))
    }

    const report = await checkScripts({ folderPath: folder, inventory: makeInventory(files) }, { enabled: true })
    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.risky).toEqual([])
    expect(report.scriptsChecked).toBe(corpus.length)
    expect(report.scriptsSkipped).toBe(0)
  })

  it('requires all tokens of an indicator to appear in the SAME zip entry', async () => {
    const folder = await makeTempSimsFolder()
    const splitFile = await writeScriptZip(folder, 'split_tokens.ts4script', {
      'mod/dl.py': utf8('from urllib.request import urlretrieve\n'),
      'mod/exec.py': utf8('import subprocess\n'),
      'mod/names.py': utf8('TARGET = "helper.exe"\n')
    })

    const report = await checkScripts({ folderPath: folder, inventory: makeInventory([splitFile]) }, { enabled: true })
    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.risky).toEqual([])
    expect(report.watch).toEqual([{ relPath: 'split_tokens.ts4script', tokens: ['subprocess'] }])
  })

  it('flags risky scripts and truncates long entry names to 120 chars', async () => {
    const folder = await makeTempSimsFolder()
    const longEntry = `${'a'.repeat(130)}/drop.py`
    const riskyFile = await writeScriptZip(folder, 'bad.ts4script', {
      [longEntry]: utf8('urlretrieve(u, "x.exe")\nsubprocess.Popen(["x.exe"])')
    })

    const report = await checkScripts({ folderPath: folder, inventory: makeInventory([riskyFile]) }, { enabled: true })
    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.risky).toHaveLength(1)
    expect(report.risky[0]!.indicators).toEqual(['download-and-run'])
    expect(report.risky[0]!.entry).toHaveLength(120)
  })

  it('terminates a forged zip bomb early without flagging it or starving subsequent scripts', async () => {
    const folder = await makeTempSimsFolder()
    // 4 MB padded entry with a download-and-run payload placed well past the 64 KB cap.
    const bombPayload = new Uint8Array(4 * 1024 * 1024)
    bombPayload.fill(0x20)
    const tail = utf8('\nurlretrieve(u, "out.exe")\nsubprocess.Popen(["out.exe"])\n')
    bombPayload.set(tail, bombPayload.length - tail.length)
    const zipped = zipSync({ 'bomb/zeros.py': bombPayload }, { level: 9 })
    expect(zipped.byteLength).toBeLessThan(16 * 1024)

    // Forge uncompressed size in both local file header (offset 22) and central directory to claim 100 bytes
    const forged = new Uint8Array(zipped)
    const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength)
    // Local file header uncompressed size at offset 22
    view.setUint32(22, 100, true)
    // Central directory header signature 0x02014b50 -> uncompressed size at +24
    for (let i = 0; i + 46 <= forged.length; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 100, true)
      }
    }

    const fullPath = join(folder, 'Mods', 'bomb.ts4script')
    await writeFile(fullPath, forged)
    const bombFile: ModFile = {
      relPath: 'bomb.ts4script',
      kind: 'script',
      bytes: forged.byteLength,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 0,
      groupId: 'file:bomb.ts4script',
      hash: { status: 'not-needed' },
      script: { status: 'ok', entries: ['bomb/zeros.py'] }
    }
    const afterBomb = await writeScriptZip(folder, 'z_after_bomb.ts4script', {
      'mod/drop.py': utf8('urlretrieve(u, "drop.exe")\nsubprocess.Popen(["drop.exe"])')
    })

    const report = await checkScripts(
      { folderPath: folder, inventory: makeInventory([bombFile, afterBomb]) },
      { enabled: true, caps: { maxEntryBytes: 64 * 1024, maxInflatedPerFile: 128 * 1024 } }
    )
    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    // Bomb aborted early (never flagged); subsequent script still scanned and flagged cleanly.
    expect(report.risky.map((r) => r.relPath)).toEqual(['z_after_bomb.ts4script'])
  })

  it('enforces maxScriptBytes, maxScriptEntries, maxInflatedPerScan, and maxScriptPassMs', async () => {
    const folder = await makeTempSimsFolder()
    const bigFile = await writeScriptZip(folder, 'too_big.ts4script', {
      'a.py': utf8('x = 1\n'.repeat(200))
    })
    const manyEntries = await writeScriptZip(folder, 'too_many.ts4script', {
      'a.py': utf8('x = 1'),
      'b.py': utf8('x = 2'),
      'c.py': utf8('x = 3')
    })

    const skippedReport = await checkScripts(
      { folderPath: folder, inventory: makeInventory([bigFile, manyEntries]) },
      { enabled: true, caps: { maxScriptBytes: 50, maxScriptEntries: 2 } }
    )
    expect(skippedReport.status).toBe('done')
    if (skippedReport.status !== 'done') return
    expect(skippedReport.scriptsSkipped).toBe(2)
    expect(skippedReport.scriptsChecked).toBe(0)
    expect(skippedReport.risky).toEqual([])

    // Timeout -> status: 'partial'
    let clock = 1_000
    const timeoutReport = await checkScripts(
      { folderPath: folder, inventory: makeInventory([manyEntries]) },
      {
        enabled: true,
        caps: { maxScriptPassMs: 5 },
        now: () => {
          const current = clock
          clock += 10
          return current
        }
      }
    )
    expect(timeoutReport.status).toBe('partial')

    // maxInflatedPerScan -> status: 'partial'
    const scanCapFile = await writeScriptZip(
      folder,
      'scan_cap.ts4script',
      { 'a.py': utf8('x'.repeat(2_000)) },
      0
    )
    const scanCapReport = await checkScripts(
      { folderPath: folder, inventory: makeInventory([scanCapFile]) },
      { enabled: true, caps: { maxInflatedPerScan: 500 } }
    )
    expect(scanCapReport.status).toBe('partial')
  })

  it('never flags unreadable or missing script files and counts them as skipped', async () => {
    const folder = await makeTempSimsFolder()
    const missing: ModFile = {
      relPath: 'missing.ts4script',
      kind: 'script',
      bytes: 123,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 0,
      groupId: 'file:missing.ts4script',
      hash: { status: 'not-needed' },
      script: { status: 'ok', entries: ['a.py'] }
    }
    const report = await checkScripts({ folderPath: folder, inventory: makeInventory([missing]) }, { enabled: true })
    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.scriptsSkipped).toBe(1)
    expect(report.risky).toEqual([])
  })

  it('uses in-memory session cache keyed by relPath + size + mtime', async () => {
    const folder = await makeTempSimsFolder()
    const file = await writeScriptZip(folder, 'cached.ts4script', {
      'mod/__init__.py': utf8('urlretrieve(u, "a.exe")\nsubprocess.Popen(["a.exe"])')
    })

    const first = await checkScripts({ folderPath: folder, inventory: makeInventory([file]) }, { enabled: true })
    expect(first.status).toBe('done')
    if (first.status !== 'done') return
    expect(first.risky).toHaveLength(1)

    // Remove file on disk: same relPath + size + mtime hits session cache without re-reading disk
    await rm(join(folder, 'Mods', 'cached.ts4script'))
    const second = await checkScripts({ folderPath: folder, inventory: makeInventory([file]) }, { enabled: true })
    expect(second.status).toBe('done')
    if (second.status !== 'done') return
    expect(second.risky).toHaveLength(1)

    // Changing mtime invalidates cache and re-reads disk (now missing -> skipped)
    const changedMtime: ModFile = { ...file, modifiedAt: '2026-12-05T13:00:00.000Z' }
    await utimes(folder, new Date(), new Date())
    const third = await checkScripts({ folderPath: folder, inventory: makeInventory([changedMtime]) }, { enabled: true })
    expect(third.status).toBe('done')
    if (third.status !== 'done') return
    expect(third.scriptsSkipped).toBe(1)
    expect(third.risky).toEqual([])
  })

  it('marks the report partial when a script hits the per-file inflated cap instead of claiming done', async () => {
    const folder = await makeTempSimsFolder()
    const pad = new Uint8Array(50 * 1024).fill(0x20)
    const paddedFile = await writeScriptZip(folder, 'padded.ts4script', {
      'pad1.py': pad,
      'pad2.py': pad,
      'pad3.py': pad,
      'tail.py': utf8('urlretrieve(u, "x.exe")\nsubprocess.Popen(["x.exe"])')
    })
    const laterRisky = await writeScriptZip(folder, 'later.ts4script', {
      'mod/drop.py': utf8('urlretrieve(u, "y.exe")\nsubprocess.Popen(["y.exe"])')
    })

    const report = await checkScripts(
      { folderPath: folder, inventory: makeInventory([paddedFile, laterRisky]) },
      { enabled: true, caps: { maxEntryBytes: 64 * 1024, maxInflatedPerFile: 110 * 1024 } }
    )
    expect(report.status).toBe('partial')
    if (report.status !== 'partial') return
    // Padded file was truncated (not counted as cleanly checked), and later scripts were still scanned!
    expect(report.scriptsSkipped).toBe(1)
    expect(report.scriptsChecked).toBe(1)
    expect(report.risky.map((r) => r.relPath)).toEqual(['later.ts4script'])
  })
})
