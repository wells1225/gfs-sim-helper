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

const FORBIDDEN_HER_JARGON =
  /\b(?:VRAM|CUDA|sm_120|Blackwell|MiB|PyTorch|nvidia-smi|SF3D|GGUF|DBPF|FNV|IPC|JSON|SHA-256|traceback)\b/i

function assertPlainLanguage(rec: ReturnType<typeof pickStudio3dModel>): void {
  const herText = [
    rec.headline,
    rec.summary,
    rec.tip ?? '',
    ...rec.recommendedItems.flatMap((i) => [i.name, i.description, i.sizeLabel])
  ].join(' ')
  expect(rec.summary).toContain('Make furniture')
  expect(rec.summary).toMatch(/optional/i)
  expect(rec.summary).not.toMatch(/coming soon|next update/i)
  expect(herText).not.toMatch(FORBIDDEN_HER_JARGON)
  expect(herText).not.toMatch(/[\u2014\u2013]/)
  expect(herText).not.toMatch(/email|tyler|drive|relay/i)
  expect(rec.recommendedItems.length).toBeGreaterThan(0)
  expect(rec.components.length).toBeGreaterThan(0)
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

  it('picks Tier 1 (high-local) ungated trellis.cpp Q8 stack for >= 16 GB NVIDIA, >= 24 GB RAM, >= 25 GB free disk', () => {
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
    expect(rec.modelId).toBe('trellis2-gguf-q8')
    expect(rec.estimatedDownloadGB).toBe(11)
    expect(rec.installSizeLabel).toBe('11 GB')
    expect(rec.recommendedItems.map((i) => i.id)).toEqual(['trellis2-q8', 'portable-blender', 'auto-remesher'])
    expect(rec.components.some((c) => c.includes('trellis2-gguf Q8'))).toBe(true)
    expect(rec.warnings).toEqual([])
    expect(rec.tip).toBeNull()
    expect(rec.summary).toContain('about 11 GB')
    expect(rec.summary).toContain('25 GB free')
    assertPlainLanguage(rec)
  })

  it('picks Tier 2 (mid-local) ungated trellis.cpp Q4 + MV-Adapter stack for RTX 5060 8 GB, 32 GB RAM, >= 20 GB disk', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 32, freeDiskGB: 20 }))
    expect(rec.tier).toBe('mid-local')
    expect(rec.modelId).toBe('trellis2-gguf-q4')
    expect(rec.estimatedDownloadGB).toBe(7.5)
    expect(rec.installSizeLabel).toBe('7.5 GB')
    expect(rec.recommendedItems.map((i) => i.id)).toEqual([
      'trellis2-q4',
      'mv-adapter',
      'portable-blender',
      'auto-remesher'
    ])
    expect(rec.components.some((c) => c.includes('trellis2-gguf Q4'))).toBe(true)
    expect(rec.components.some((c) => c.includes('MV-Adapter'))).toBe(true)
    expect(rec.warnings).toEqual([])
    expect(rec.tip).toBeNull()
    expect(rec.summary).toContain('about 7.5 GB')
    expect(rec.recommendedItems.map((item) => item.name)).toEqual([
      '3D Model Builder (trellis.cpp)',
      '3D Texture Painter (MV-Adapter)',
      '3D Cleanup & Materials (Portable Blender)',
      'Mesh Smoother (AutoRemesher)'
    ])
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
    expect(rec.warningCodes).toEqual(['disk-below-high'])
    expect(rec.warnings.length).toBe(1)
    expect(rec.tip).not.toBeNull()
    assertPlainLanguage(rec)
  })

  it('picks Tier 3 (tight-local) ungated TripoSR + MV-Adapter stack for >= 8 GB NVIDIA with < 24 GB RAM and >= 15 GB disk', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 16, freeDiskGB: 15 }))
    expect(rec.tier).toBe('tight-local')
    expect(rec.modelId).toBe('triposr-mvadapter')
    expect(rec.estimatedDownloadGB).toBe(5.5)
    expect(rec.installSizeLabel).toBe('5.5 GB')
    expect(rec.recommendedItems.map((i) => i.id)).toEqual([
      'triposr',
      'mv-adapter',
      'portable-blender',
      'auto-remesher'
    ])
    expect(rec.components.some((c) => c.includes('TripoSR'))).toBe(true)
    expect(rec.warnings.some((w) => w.includes('below 24 GB'))).toBe(true)
    expect(rec.tip).toContain('memory-friendly')
    expect(rec.tip).toContain('Save and close The Sims 4')
    expect(rec.summary).toContain('about 5.5 GB')
    assertPlainLanguage(rec)

    // 15 GB usable RAM (16 GB PC with iGPU reservation) also picks tight-local with the memory-friendly tip; 24 GB picks mid-local.
    const rec15 = pickStudio3dModel(makeHardware({ systemRamGB: 15, freeDiskGB: 50 }))
    expect(rec15.tier).toBe('tight-local')
    expect(rec15.warningCodes).toEqual(['ram-below-mid'])
    expect(rec15.tip).toContain('Save and close The Sims 4')
    assertPlainLanguage(rec15)

    const rec24 = pickStudio3dModel(makeHardware({ systemRamGB: 24, freeDiskGB: 50 }))
    expect(rec24.tier).toBe('mid-local')
    expect(rec24.tip).toBeNull()
    assertPlainLanguage(rec24)
  })

  it('falls back to tight-local when >= 24 GB RAM has 15-19.9 GB free disk', () => {
    const rec = pickStudio3dModel(makeHardware({ systemRamGB: 32, freeDiskGB: 18.2 }))
    expect(rec.tier).toBe('tight-local')
    expect(rec.warningCodes).toEqual(['disk-below-mid'])
    expect(rec.warnings.some((w) => w.includes('below 20 GB'))).toBe(true)
    expect(rec.tip).not.toBeNull()
    assertPlainLanguage(rec)
  })

  it('picks Tier 4 (procedural-only) Portable Blender + Modular Studio when Blackwell driver is below 576.57', () => {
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
    expect(rec.modelId).toBe('procedural-blender')
    expect(rec.estimatedDownloadGB).toBe(0.35)
    expect(rec.installSizeLabel).toBe('350 MB')
    expect(rec.recommendedItems.map((i) => i.id)).toEqual(['portable-blender-core', 'modular-studio'])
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
    expect(noGpu.downloadLabel).toBe('about 350 MB')
    expect(noGpu.installSizeLabel).toBe('350 MB')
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
