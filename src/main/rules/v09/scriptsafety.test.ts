// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CORE_CAPS, STRAY_PROGRAM_EXTENSIONS } from '../../../shared/corebundle.ts'
import type { ModFile, Scan } from '../../../shared/model.ts'
import { sampleScan } from '../../../shared/testing/sample.ts'
import { riskyScript, strayProgram } from './scriptsafety.ts'

function baseScan(): Omit<Scan, 'findings'> {
  const { findings: _f, ...rest } = sampleScan()
  return rest
}

describe('riskyScript rule (§5.2.4)', () => {
  it('returns [] when disabled (default SCRIPT_SAFETY_READY = false)', () => {
    const scan: Omit<Scan, 'findings'> = {
      ...baseScan(),
      scriptSafety: {
        status: 'done',
        risky: [
          {
            relPath: 'Bad/loader.ts4script',
            groupId: 'dir:bad',
            indicators: ['download-and-run'],
            entry: 'loader.py'
          }
        ],
        watch: [],
        scriptsChecked: 1,
        scriptsSkipped: 0,
        tookMs: 5
      }
    }
    expect(riskyScript(scan)).toEqual([])
  })

  it('emits one top-severity finding per risky script with set-aside-files fix', () => {
    const scan: Omit<Scan, 'findings'> = {
      ...baseScan(),
      scriptSafety: {
        status: 'done',
        risky: [
          {
            relPath: 'ZMod/z_bad.ts4script',
            groupId: 'dir:zmod',
            indicators: ['shell-launch'],
            entry: 'z_bad/run.py'
          },
          {
            relPath: 'AMod/a_bad.ts4script',
            groupId: 'dir:amod',
            indicators: ['download-and-run', 'startup-entry'],
            entry: 'a_bad/init.py'
          }
        ],
        watch: [{ relPath: 'Benign/watch.ts4script', tokens: ['ctypes'] }],
        scriptsChecked: 3,
        scriptsSkipped: 0,
        tookMs: 12
      }
    }

    const findings = riskyScript(scan, { enabled: true })
    expect(findings).toHaveLength(2)
    expect(findings[0]!.id).toBe('risky-script:AMod/a_bad.ts4script')
    expect(findings[0]!.rule).toBe('risky-script')
    expect(findings[0]!.severity).toBe('stop')
    expect(findings[0]!.certainty).toBe('likely')
    expect(findings[0]!.files).toEqual(['AMod/a_bad.ts4script'])
    expect(findings[0]!.groupIds).toEqual(['dir:amod'])
    expect(findings[0]!.fixes).toEqual([{ fix: 'set-aside-files', files: ['AMod/a_bad.ts4script'] }])
    expect(findings[0]!.evidence[0]).toContain('download-and-run, startup-entry')
    expect(findings[1]!.id).toBe('risky-script:ZMod/z_bad.ts4script')
  })

  it('caps findings at CORE_CAPS.maxRiskyShown', () => {
    const risky = Array.from({ length: CORE_CAPS.maxRiskyShown + 4 }, (_, i) => ({
      relPath: `mod_${String(i).padStart(2, '0')}.ts4script`,
      groupId: `file:mod_${i}`,
      indicators: ['hidden-program' as const],
      entry: 'payload.bin'
    }))
    const scan: Omit<Scan, 'findings'> = {
      ...baseScan(),
      scriptSafety: { status: 'done', risky, watch: [], scriptsChecked: risky.length, scriptsSkipped: 0, tookMs: 5 }
    }
    expect(riskyScript(scan, { enabled: true })).toHaveLength(CORE_CAPS.maxRiskyShown)
  })
})

describe('strayProgram rule (§5.2.4)', () => {
  it('returns [] when disabled (default SCRIPT_SAFETY_READY = false)', () => {
    const exe: ModFile = {
      relPath: 'evil.exe',
      kind: 'other',
      bytes: 100,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 0,
      groupId: 'file:evil.exe',
      hash: { status: 'not-needed' }
    }
    const base = baseScan()
    const scan: Omit<Scan, 'findings'> = {
      ...base,
      inventory: { ...base.inventory, files: [exe] }
    }
    expect(strayProgram(scan)).toEqual([])
  })

  it('flags every STRAY_PROGRAM_EXTENSIONS file with kind other and ignores normal files', () => {
    const strayFiles: ModFile[] = STRAY_PROGRAM_EXTENSIONS.map((ext, i) => ({
      relPath: `Tools/item_${i}${ext.toUpperCase()}`,
      kind: 'other',
      bytes: 100,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 1,
      groupId: 'dir:tools',
      hash: { status: 'not-needed' }
    }))
    const readme: ModFile = {
      relPath: 'Tools/readme.txt',
      kind: 'other',
      bytes: 50,
      modifiedAt: '2026-12-05T12:00:00.000Z',
      depth: 1,
      groupId: 'dir:tools',
      hash: { status: 'not-needed' }
    }

    const base = baseScan()
    const scan: Omit<Scan, 'findings'> = {
      ...base,
      inventory: { ...base.inventory, files: [...strayFiles, readme] }
    }

    const findings = strayProgram(scan, { enabled: true })
    expect(findings).toHaveLength(STRAY_PROGRAM_EXTENSIONS.length)
    for (const f of findings) {
      expect(f.rule).toBe('stray-program')
      expect(f.severity).toBe('warn')
      expect(f.certainty).toBe('file-problem')
      expect(f.fixes).toEqual([{ fix: 'set-aside-files', files: f.files }])
      expect(f.files).toHaveLength(1)
    }
  })
})
