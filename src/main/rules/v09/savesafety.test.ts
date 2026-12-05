// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { sampleScan } from '../../../shared/testing/sample.ts'
import { cloudOnlyFiles, eaLaunchError } from './savesafety.ts'

describe('v0.9.0 save-safety rules (§5.3.2, §5.3.4)', () => {
  it('returns [] when enabled is false', () => {
    const { findings: _f, ...base } = sampleScan()
    const scan = {
      ...base,
      saveSafety: {
        status: 'done' as const,
        cloud: { status: 'checked' as const, sampled: 5, onlineOnly: 2, examples: ['saves/Slot_00000002.save'] },
        ver: { slots: 2, slotsWithBackups: 1, newestBackupAt: null },
        eaErrors: [{ id: 'corrupt-marketplace-data' as const, code: '85262c58', logFile: 'lastException.txt' }]
      }
    }
    expect(cloudOnlyFiles(scan, { enabled: false })).toEqual([])
    expect(eaLaunchError(scan, { enabled: false })).toEqual([])
  })

  it('raises cloud-only-files warning with no fix button when onlineOnly > 0', () => {
    const { findings: _f, ...base } = sampleScan()
    const scan = {
      ...base,
      saveSafety: {
        status: 'done' as const,
        cloud: {
          status: 'checked' as const,
          sampled: 10,
          onlineOnly: 2,
          examples: ['saves/Slot_00000002.save', 'Mods/Hair/wavy.package']
        },
        ver: null,
        eaErrors: []
      }
    }
    const findings = cloudOnlyFiles(scan, { enabled: true })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('cloud-only-files')
    expect(findings[0]!.severity).toBe('warn')
    expect(findings[0]!.fixes).toEqual([])
    expect(findings[0]!.detail).toContain('Always keep on this device')
    expect(findings[0]!.evidence).toContain('Online-only: saves/Slot_00000002.save')
  })

  it('stays quiet when cloud check found 0 online-only files or was not checked', () => {
    const { findings: _f, ...base } = sampleScan()
    expect(
      cloudOnlyFiles(
        {
          ...base,
          saveSafety: {
            status: 'done',
            cloud: { status: 'checked', sampled: 5, onlineOnly: 0, examples: [] },
            ver: null,
            eaErrors: []
          }
        },
        { enabled: true }
      )
    ).toEqual([])
    expect(
      cloudOnlyFiles(
        {
          ...base,
          saveSafety: {
            status: 'done',
            cloud: { status: 'not-checked', why: 'not-in-onedrive' },
            ver: null,
            eaErrors: []
          }
        },
        { enabled: true }
      )
    ).toEqual([])
  })

  it('raises ea-launch-error info card with no fix button when sighting is present', () => {
    const { findings: _f, ...base } = sampleScan()
    const scan = {
      ...base,
      saveSafety: {
        status: 'done' as const,
        cloud: { status: 'not-checked' as const, why: 'not-in-onedrive' as const },
        ver: null,
        eaErrors: [{ id: 'corrupt-marketplace-data' as const, code: '85262c58', logFile: 'lastException.txt' }]
      }
    }
    const findings = eaLaunchError(scan, { enabled: true })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.rule).toBe('ea-launch-error')
    expect(findings[0]!.severity).toBe('info')
    expect(findings[0]!.fixes).toEqual([])
    expect(findings[0]!.detail).toContain('no mods at all')
    expect(findings[0]!.evidence).toEqual(['lastException.txt: mentions 85262c58'])
  })
})
