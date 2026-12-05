// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  KNOWN_BAD,
  hasPeHeader,
  isStrayProgramName,
  scanEntryBytes,
  scanEntryName,
  type KnownBadEntry
} from './indicators.ts'

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function makePeBytes(peOffset = 0x40): Uint8Array {
  const buf = new Uint8Array(peOffset + 16)
  buf[0] = 0x4d // 'M'
  buf[1] = 0x5a // 'Z'
  buf[0x3c] = peOffset & 0xff
  buf[0x3d] = (peOffset >> 8) & 0xff
  buf[0x3e] = (peOffset >> 16) & 0xff
  buf[0x3f] = (peOffset >> 24) & 0xff
  buf[peOffset] = 0x50 // 'P'
  buf[peOffset + 1] = 0x45 // 'E'
  buf[peOffset + 2] = 0x00
  buf[peOffset + 3] = 0x00
  return buf
}

describe('scriptsafety indicators (§5.2.2)', () => {
  it('keeps KNOWN_BAD free of unverified strings by default', () => {
    expect(KNOWN_BAD).toEqual([])
  })

  it('raises known-bad when a configured KNOWN_BAD token appears in an entry', () => {
    const table: KnownBadEntry[] = [
      { token: 'TEST_KNOWN_BAD_LOADER_TOKEN', source: 'docs/research/test.md', note: 'unit test' }
    ]
    const hit = scanEntryBytes('mod/init.py', utf8('x = "TEST_KNOWN_BAD_LOADER_TOKEN"'), table)
    expect(hit.indicators).toContain('known-bad')

    const miss = scanEntryBytes('mod/init.py', utf8('x = "harmless"'), table)
    expect(miss.indicators).not.toContain('known-bad')
  })

  it('raises download-and-run only when download + execute + program literal all appear in the same entry', () => {
    const hit = scanEntryBytes(
      'mod/drop.py',
      utf8('urllib.request.urlretrieve(url, "%TEMP%/out.exe")\nsubprocess.Popen(["out.exe"])')
    )
    expect(hit.indicators).toContain('download-and-run')

    // Missing program literal
    const noProgram = scanEntryBytes(
      'mod/no_prog.py',
      utf8('urllib.request.urlopen(url)\nsubprocess.Popen(["python", "-V"])')
    )
    expect(noProgram.indicators).not.toContain('download-and-run')

    // Missing execute token
    const noExec = scanEntryBytes(
      'mod/no_exec.py',
      utf8('requests.get("https://example.invalid/info.exe")')
    )
    expect(noExec.indicators).not.toContain('download-and-run')

    // Missing download token
    const noDownload = scanEntryBytes(
      'mod/no_dl.py',
      utf8('os.startfile("readme.exe")')
    )
    expect(noDownload.indicators).not.toContain('download-and-run')

    // .script / .execute must not false-positive as .scr / .exe
    const falseSuffix = scanEntryBytes(
      'mod/benign_suffix.py',
      utf8('urlopen(url)\nsubprocess.Popen(args)\nname = "foo.script"\nfn = obj.execute()')
    )
    expect(falseSuffix.indicators).not.toContain('download-and-run')

    // Python attribute access like self.cmd (even alongside socket + subprocess + strings) must NOT false-positive
    const attrAccess = scanEntryBytes(
      'mod/console.py',
      utf8('import socket\nimport subprocess\nclass Console:\n  def run(self):\n    a = "hello"\n    self.cmd = self.bat\n    b = "world"\n    return subprocess.Popen(["python", "-V"])')
    )
    expect(attrAccess.indicators).not.toContain('download-and-run')
    expect(attrAccess.watchTokens).toContain('subprocess')
  })

  it('raises shell-launch only when an execute token and shell launcher appear together', () => {
    const hit = scanEntryBytes(
      'mod/shell.py',
      utf8('subprocess.Popen(["powershell", "-EncodedCommand", "AAA"])')
    )
    expect(hit.indicators).toContain('shell-launch')

    const cmdHit = scanEntryBytes('mod/cmd.py', utf8('os.system("cmd.exe /c whoami")'))
    expect(cmdHit.indicators).toContain('shell-launch')

    // Shell word without execute token does not raise
    const noExec = scanEntryBytes('mod/docs.py', utf8('HELP = "Do not run powershell or certutil here"'))
    expect(noExec.indicators).not.toContain('shell-launch')
  })

  it('raises startup-entry only when winreg appears with CurrentVersion\\Run or \\Startup\\', () => {
    const regHit = scanEntryBytes(
      'mod/persist.py',
      utf8('import winreg\nKEY = r"Software\\Microsoft\\Windows\\CurrentVersion\\Run"')
    )
    expect(regHit.indicators).toContain('startup-entry')

    const folderHit = scanEntryBytes(
      'mod/persist2.py',
      utf8('import winreg\nPATH = r"C:\\Users\\x\\Startup\\mod.lnk"')
    )
    expect(folderHit.indicators).toContain('startup-entry')

    // winreg alone is watch-only, not risky
    const loneWinreg = scanEntryBytes('mod/reg_read.py', utf8('import winreg\nwinreg.OpenKey(0, "SOFTWARE\\Maxis")'))
    expect(loneWinreg.indicators).toEqual([])
    expect(loneWinreg.watchTokens).toEqual(['winreg'])
  })

  it('raises reads-logins only when two distinct credential markers appear in the same entry', () => {
    const hit = scanEntryBytes(
      'mod/steal.py',
      utf8('a = r"\\User Data\\Default\\Login Data"\nb = "Local State"')
    )
    expect(hit.indicators).toContain('reads-logins')

    // Only one marker does not raise
    const oneMarker = scanEntryBytes('mod/one.py', utf8('state_file = "Local State"'))
    expect(oneMarker.indicators).not.toContain('reads-logins')

    // Benign Discord support link never counts as a login marker
    const discordInvite = scanEntryBytes(
      'mod/support.py',
      utf8('URL = "https://discord.gg/sims4mods"\nPATH = "Local State"')
    )
    expect(discordInvite.indicators).not.toContain('reads-logins')
  })

  it('raises program-inside for STRAY_PROGRAM_EXTENSIONS entry names without inflation', () => {
    expect(scanEntryName('mod/payload.exe').indicators).toEqual(['program-inside'])
    expect(scanEntryName('mod/helper.DLL').indicators).toEqual(['program-inside'])
    expect(scanEntryName('mod/run.ps1').indicators).toEqual(['program-inside'])
    expect(scanEntryName('mod/init.py').indicators).toEqual([])
    expect(isStrayProgramName('mods/tool.bat')).toBe(true)
    expect(isStrayProgramName('mods/tool.ts4script')).toBe(false)
  })

  it('raises hidden-program only for valid MZ + PE\\0\\0 headers via e_lfanew (and keeps .pyd watch-only)', () => {
    const validPe = makePeBytes(0x80)
    expect(hasPeHeader(validPe)).toBe(true)
    expect(scanEntryBytes('mod/data.bin', validPe).indicators).toContain('hidden-program')

    // A real .pyd Python extension has an MZ + PE\0\0 header; per §5.2.2 it must stay watch-only and never raise a card.
    const pydResult = scanEntryBytes('mod/native_helper.pyd', validPe)
    expect(pydResult.indicators).toEqual([])
    expect(pydResult.watchTokens).toContain('.pyd')

    // Random bytes starting with 'MZ' without valid PE\0\0 at e_lfanew must NOT false-positive
    const randomMz = new Uint8Array(128)
    randomMz[0] = 0x4d
    randomMz[1] = 0x5a
    randomMz[0x3c] = 0x40
    randomMz[0x40] = 0x50
    randomMz[0x41] = 0x45
    randomMz[0x42] = 0x01 // not \0
    randomMz[0x43] = 0x00
    expect(hasPeHeader(randomMz)).toBe(false)
    expect(scanEntryBytes('mod/data.bin', randomMz).indicators).not.toContain('hidden-program')

    // Too-short buffer with MZ must not throw or match
    expect(hasPeHeader(new Uint8Array([0x4d, 0x5a]))).toBe(false)
  })

  it('scans .pyc as raw bytes without unmarshalling', () => {
    // Simulated CPython 3.7 .pyc header (16 bytes) + raw marshal-like length-prefixed ASCII strings
    const header = new Uint8Array([0x42, 0x0d, 0x0d, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    const body = new TextEncoder().encode('\xda\x0burlretrieve\xda\x0asubprocess\xda\x07out.exe\xda\x06ctypes')
    const pyc = new Uint8Array(header.length + body.length)
    pyc.set(header, 0)
    pyc.set(body, header.length)

    const result = scanEntryBytes('mod/compiled.pyc', pyc)
    expect(result.indicators).toContain('download-and-run')
    expect(result.watchTokens).toContain('subprocess')
    expect(result.watchTokens).toContain('ctypes')
  })

  it('records watch-only tokens without raising any danger indicator', () => {
    const textHit = scanEntryBytes(
      'mod/watch_only.py',
      utf8('import subprocess\nimport ctypes\nfrom ctypes import WinDLL\nimport winreg\n# os.system note')
    )
    expect(textHit.indicators).toEqual([])
    expect(textHit.watchTokens).toEqual(['subprocess', 'os.system', 'ctypes', 'WinDLL', 'winreg'])

    const pydHit = scanEntryName('mod/native_ext.pyd')
    expect(pydHit.indicators).toEqual([])
    expect(pydHit.watchTokens).toEqual(['.pyd'])
  })

  it('never triggers risky or watch on benign Python stdlib tokens', () => {
    const benign = scanEntryBytes(
      'mod/benign.py',
      utf8(
        [
          'import urllib.request',
          'import requests',
          'import http.client',
          'import ssl',
          'import socket',
          'import webbrowser',
          'import os.path',
          'import os',
          'import zipfile',
          'import json',
          'import threading',
          'os.makedirs(os.path.join(os.environ.get("HOME", ""), "logs"), exist_ok=True)',
          'webbrowser.open("https://example.invalid/update")'
        ].join('\n')
      )
    )
    expect(benign.indicators).toEqual([])
    expect(benign.watchTokens).toEqual([])
  })
})
