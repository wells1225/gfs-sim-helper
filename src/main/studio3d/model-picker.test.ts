// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Studio3dHardware } from '../../shared/model.ts'
import {
  evaluateNvidiaGpu,
  isBlackwellComputeCap,
  isDriverAtLeast,
  pickStudio3dModel,
  vramMBToGB
} from './model-picker.ts'

const FORBIDDEN_HER_JARGON = /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|Hunyuan|PyTorch|nvidia-smi|DBPF|FNV|IPC|JSON|SHA-256|traceback)\b/i

function assertPlainLanguage(rec: ReturnType<typeof pickStudio3dModel>): void {
  const herText = [rec.headline, rec.summary, rec.tip ?? ''].join(' ')
  expect(herText).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(herText).not.toMatch(/[\u2014\u2013]/)
  expect(herText).not.toMatch(/email|tyler|drive|relay/i)
}

function makeHardware(overrides: Partial<Studio3dHardware> = {}): Studio3dHardware {
  return {
    nvidia: evaluateNvidiaGpu({
      name: 'NVIDIA GeForce RTX 5060',
      vramMB: 8151,
      driverVersion: '576.57',
      computeCap: '12.0'
    }),
    systemRamGB: 32,
    cpuModel: 'AMD Ryzen 7 7800X3D',
    freeDiskGB: 142.5,
    ...overrides
  }
}

describe('studio3d model-picker', () => {
  it('converts NVIDIA reported MiB cleanly so 8 GB and 16 GB cards meet their VRAM class', () => {
    expect(vramMBToGB(8151)).toBe(8)
    expect(vramMBToGB(8188)).toBe(8)
    expect(vramMBToGB(16303)).toBe(16)
    expect(vramMBToGB(6144)).toBe(6)
    expect(vramMBToGB(12282)).toBe(12)
    expect(vramMBToGB(24564)).toBe(24)
  })

  it('checks Blackwell compute capability (>= 12.0) and driver version (>= 576.57) numerically', () => {
    expect(isBlackwellComputeCap('12.0')).toBe(true)
    expect(isBlackwellComputeCap('12.1')).toBe(true)
    expect(isBlackwellComputeCap('13.0')).toBe(true)
    expect(isBlackwellComputeCap('8.9')).toBe(false)
    expect(isBlackwellComputeCap('9.0')).toBe(false)
    expect(isBlackwellComputeCap(null)).toBe(false)

    expect(isDriverAtLeast('576.57', 576, 57)).toBe(true)
    expect(isDriverAtLeast('576.80', 576, 57)).toBe(true)
    expect(isDriverAtLeast('576.100', 576, 57)).toBe(true)
    expect(isDriverAtLeast('580.1', 576, 57)).toBe(true)
    expect(isDriverAtLeast('576.56', 576, 57)).toBe(false)
    expect(isDriverAtLeast('572.83', 576, 57)).toBe(false)
    expect(isDriverAtLeast('bad', 576, 57)).toBe(false)
  })

  it('picks Tier 1 (high-local) for >= 16 GB NVIDIA, >= 24 GB RAM, >= 25 GB free disk, driver OK', () => {
    const hw = makeHardware({
      nvidia: evaluateNvidiaGpu({
        name: 'NVIDIA GeForce RTX 5060 Ti',
        vramMB: 16303,
        driverVersion: '576.80',
        computeCap: '12.0'
      }),
      systemRamGB: 24,
      freeDiskGB: 25
    })
    const rec = pickStudio3dModel(hw)
    expect(rec.tier).toBe('high-local')
    expect(rec.modelId).toBe('hunyuan3d-2')
    expect(rec.estimatedDownloadGB).toBe(14)
    expect(rec.warnings).toEqual([])
    expect(rec.tip).toBeNull()
    expect(rec.summary).toContain('about 14 GB')
    expect(rec.summary).toContain('25 GB free')
    assertPlainLanguage(rec)
  })

  it('picks Tier 2 (mid-local) for RTX 5060 8 GB (8151 MiB), 32 GB RAM, >= 20 GB free disk, driver 576.57', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 32, freeDiskGB: 20 }))
    expect(rec.tier).toBe('mid-local')
    expect(rec.modelId).toBe('hunyuan3d-2mini-pbr')
    expect(rec.estimatedDownloadGB).toBe(10)
    expect(rec.warnings).toEqual([])
    expect(rec.tip).toBeNull()
    expect(rec.summary).toContain('about 10 GB')
    assertPlainLanguage(rec)
  })

  it('falls back from high-local to mid-local with a warning when 16 GB GPU has 20-24.9 GB free disk', () => {
    const hw = makeHardware({
      nvidia: evaluateNvidiaGpu({
        name: 'NVIDIA GeForce RTX 4080',
        vramMB: 16376,
        driverVersion: '566.36',
        computeCap: '8.9'
      }),
      systemRamGB: 32,
      freeDiskGB: 22.4
    })
    const rec = pickStudio3dModel(hw)
    expect(rec.tier).toBe('mid-local')
    expect(rec.warnings.length).toBe(1)
    expect(rec.tip).not.toBeNull()
    assertPlainLanguage(rec)
  })

  it('picks Tier 3 (tight-local) for >= 8 GB NVIDIA with < 24 GB RAM and >= 15 GB free disk', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 16, freeDiskGB: 15 }))
    expect(rec.tier).toBe('tight-local')
    expect(rec.modelId).toBe('hunyuan3d-2mini-shape')
    expect(rec.estimatedDownloadGB).toBe(7)
    expect(rec.warnings.some((w) => w.includes('below 24 GB'))).toBe(true)
    expect(rec.summary).toContain('about 7 GB')
    assertPlainLanguage(rec)
  })

  it('falls back to tight-local when >= 24 GB RAM has 15-19.9 GB free disk', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 32, freeDiskGB: 18.2 }))
    expect(rec.tier).toBe('tight-local')
    expect(rec.warnings.some((w) => w.includes('below 20 GB'))).toBe(true)
    expect(rec.tip).not.toBeNull()
    assertPlainLanguage(rec)
  })

  it('picks Tier 4 (procedural-only) when Blackwell driver is below 576.57', () => {
    const hw = makeHardware({
      nvidia: evaluateNvidiaGpu({
        name: 'NVIDIA GeForce RTX 5060',
        vramMB: 8151,
        driverVersion: '572.83',
        computeCap: '12.0'
      }),
      systemRamGB: 32,
      freeDiskGB: 200
    })
    expect(hw.nvidia?.isBlackwell).toBe(true)
    expect(hw.nvidia?.driverOk).toBe(false)

    const rec = pickStudio3dModel(hw)
    expect(rec.tier).toBe('procedural-only')
    expect(rec.modelId).toBe('procedural-studio')
    expect(rec.estimatedDownloadGB).toBe(0.15)
    expect(rec.warnings.some((w) => w.includes('576.57'))).toBe(true)
    expect(rec.tip).toContain('graphics software')
    assertPlainLanguage(rec)
  })

  it('allows non-Blackwell GPU on driver < 576.57', () => {
    const hw = makeHardware({
      nvidia: evaluateNvidiaGpu({
        name: 'NVIDIA GeForce RTX 4060',
        vramMB: 8188,
        driverVersion: '566.36',
        computeCap: '8.9'
      }),
      systemRamGB: 32,
      freeDiskGB: 80
    })
    expect(hw.nvidia?.isBlackwell).toBe(false)
    expect(hw.nvidia?.driverOk).toBe(true)
    expect(pickStudio3dModel(hw).tier).toBe('mid-local')
  })

  it('picks Tier 4 (procedural-only) for < 8 GB VRAM, no NVIDIA GPU, < 15 GB disk, or unknown disk', () => {
    const lowVram = pickStudio3dModel(
      makeHardware({
        nvidia: evaluateNvidiaGpu({
          name: 'NVIDIA GeForce RTX 3050',
          vramMB: 6144,
          driverVersion: '566.36',
          computeCap: '8.6'
        })
      })
    )
    expect(lowVram.tier).toBe('procedural-only')
    assertPlainLanguage(lowVram)

    const noGpu = pickStudio3dModel(makeHardware({ nvidia: null }))
    expect(noGpu.tier).toBe('procedural-only')
    expect(noGpu.downloadLabel).toBe('about 150 MB')
    assertPlainLanguage(noGpu)

    const lowDisk = pickStudio3dModel(makeHardware({ freeDiskGB: 14.9 }))
    expect(lowDisk.tier).toBe('procedural-only')
    expect(lowDisk.warnings.some((w) => w.includes('below 15 GB'))).toBe(true)
    assertPlainLanguage(lowDisk)

    const unknownDisk = pickStudio3dModel(makeHardware({ freeDiskGB: null }))
    expect(unknownDisk.tier).toBe('procedural-only')
    expect(unknownDisk.summary).not.toContain('null')
    assertPlainLanguage(unknownDisk)
  })
})
