// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { manifestComponent } from '../addon/manifest.ts'
import {
  buildPythonAuditHookSource,
  buildPythonPthContent,
  EXCLUDED_PYTHON_PACKAGES,
  PYTHON_EMBED_PIN,
  PYTHON_OFFLINE_ENV,
  SANDBOX_SAFE_PYTHON_ENV,
  TRIPOSR_K4_PACKAGE_PINS,
  validatePythonPthContent,
  validatePythonRuntimeLayout
} from './python-runtime.ts'
import { TRELLIS_SANDBOX_ENV } from './trellis.ts'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

async function readSecurityCsAllowedEnv(): Promise<Set<string>> {
  const src = await readFile(join(REPO_ROOT, 'native/sandbox-run/src/Security.cs'), 'utf8')
  const match = /AllowedEnvNames\s*=\s*new\s+string\[\]\s*\{([\s\S]*?)\};/.exec(src)
  if (!match) throw new Error('Could not find AllowedEnvNames in Security.cs')
  return new Set([...match[1]!.matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]!))
}

describe('embeddable Python 3.11.9 runtime & K4 pins', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('pins Python 3.11.9 embeddable with the live-verified K4 SHA-256', () => {
    expect(PYTHON_EMBED_PIN.version).toBe('3.11.9')
    expect(PYTHON_EMBED_PIN.filename).toBe('python-3.11.9-embed-amd64.zip')
    expect(PYTHON_EMBED_PIN.sha256).toBe('009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b')
    expect(PYTHON_EMBED_PIN.pthFilename).toBe('python311._pth')
  })

  it('records the complete verified cp311 wheel closure matching the add-on manifest 1:1 and excludes dropped packages', () => {
    const byName = new Map(TRIPOSR_K4_PACKAGE_PINS.map((p) => [p.name, p]))
    expect(byName.get('torch')?.version).toBe('2.11.0+cu128')
    expect(byName.get('torch')?.streamingZip64).toBe(true)
    expect(byName.get('PyMCubes')?.version).toBe('0.1.6')
    expect(byName.get('PyMCubes')?.license).toBe('BSD-3-Clause')
    expect(byName.get('numpy')?.version).toBe('2.4.6')
    expect(byName.get('scipy')?.version).toBe('1.17.1')
    expect(byName.get('trimesh')?.version).toBe('5.2.2')
    expect(byName.get('huggingface-hub')?.version).toBe('0.26.5')
    expect(byName.get('PyYAML')?.version).toBe('6.0.4')
    expect(byName.get('networkx')?.version).toBe('3.6.1')
    expect(byName.get('mpmath')?.version).toBe('1.3.0')
    expect(byName.get('setuptools')?.version).toBe('81.0.0')

    for (const pin of TRIPOSR_K4_PACKAGE_PINS) {
      expect(pin.archiveKind).toBe('wheel')
      expect(pin.bytes).toBeGreaterThan(0)
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/)
    }

    const pyManifest = manifestComponent('python')!
    const wheelFiles = pyManifest.files.filter((f) => f.name.endsWith('.whl'))
    expect(wheelFiles).toHaveLength(TRIPOSR_K4_PACKAGE_PINS.length)
    for (let i = 0; i < wheelFiles.length; i += 1) {
      expect(wheelFiles[i]!.bytes).toBe(TRIPOSR_K4_PACKAGE_PINS[i]!.bytes)
      expect(wheelFiles[i]!.sha256).toBe(TRIPOSR_K4_PACKAGE_PINS[i]!.sha256)
    }

    for (const dropped of ['torchmcubes', 'rembg', 'onnxruntime', 'moderngl', 'nvdiffrast', 'pymeshlab', 'mv-adapter']) {
      expect(byName.has(dropped)).toBe(false)
      expect(EXCLUDED_PYTHON_PACKAGES).toContain(dropped)
    }
  })

  it('builds and validates python311._pth with Lib\\site-packages and uncommented import site', () => {
    const content = buildPythonPthContent()
    expect(content).toContain('Lib\\site-packages')
    expect(content).toContain('import site')
    expect(validatePythonPthContent(content)).toEqual({
      ok: true,
      entries: ['python311.zip', '.', 'Lib\\site-packages']
    })

    // Rejects default commented #import site from upstream zip
    expect(validatePythonPthContent('python311.zip\n.\nLib\\site-packages\n#import site\n')).toMatchObject({ ok: false })
    // Rejects missing site-packages
    expect(validatePythonPthContent('python311.zip\n.\nimport site\n')).toMatchObject({ ok: false })
    // Rejects traversal and absolute paths
    expect(validatePythonPthContent('python311.zip\n..\\evil\nLib\\site-packages\nimport site\n')).toMatchObject({ ok: false })
    expect(validatePythonPthContent('C:\\evil\nLib\\site-packages\nimport site\n')).toMatchObject({ ok: false })
    expect(validatePythonPthContent('Lib\\site-packages\nimport os\nimport site\n')).toMatchObject({ ok: false })
    expect(() => buildPythonPthContent(['../escape'])).toThrow(/unsafe/)
  })

  it('validates unpacked Python 3.11.9 runtime layout and rejects missing or symlinked files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-py-layout-'))
    dirs.push(dir)

    await mkdir(join(dir, 'Lib', 'site-packages'), { recursive: true })
    await writeFile(join(dir, 'python.exe'), 'exe')
    await writeFile(join(dir, 'python311.dll'), 'dll')
    await writeFile(join(dir, 'python311.zip'), 'zip')
    await writeFile(join(dir, 'python311._pth'), buildPythonPthContent())

    expect(await validatePythonRuntimeLayout(dir)).toEqual({ ok: true })

    // Commented #import site fails
    await writeFile(join(dir, 'python311._pth'), 'python311.zip\n.\nLib\\site-packages\n#import site\n')
    expect(await validatePythonRuntimeLayout(dir)).toMatchObject({ ok: false })

    // Symlinked python.exe fails
    await writeFile(join(dir, 'python311._pth'), buildPythonPthContent())
    const badDir = await mkdtemp(join(tmpdir(), 'sims-py-sym-'))
    dirs.push(badDir)
    await mkdir(join(badDir, 'Lib', 'site-packages'), { recursive: true })
    await symlink(join(dir, 'python.exe'), join(badDir, 'python.exe'))
    await writeFile(join(badDir, 'python311.dll'), 'dll')
    await writeFile(join(badDir, 'python311.zip'), 'zip')
    await writeFile(join(badDir, 'python311._pth'), buildPythonPthContent())
    expect(await validatePythonRuntimeLayout(badDir)).toMatchObject({ ok: false })
  })

  it('keeps SANDBOX_SAFE_PYTHON_ENV and TRELLIS_SANDBOX_ENV strictly within real Security.cs allowlist', async () => {
    const allowed = await readSecurityCsAllowedEnv()
    expect(PYTHON_OFFLINE_ENV.HF_HUB_OFFLINE).toBe('1')
    expect(PYTHON_OFFLINE_ENV.TRANSFORMERS_OFFLINE).toBe('1')
    expect(PYTHON_OFFLINE_ENV.NO_PROXY).toBe('*')

    for (const key of [...Object.keys(SANDBOX_SAFE_PYTHON_ENV), ...Object.keys(TRELLIS_SANDBOX_ENV)]) {
      expect(allowed.has(key), `unexpected sandbox env key: ${key}`).toBe(true)
    }
    expect(SANDBOX_SAFE_PYTHON_ENV.HF_HUB_OFFLINE).toBe('1')
    expect(SANDBOX_SAFE_PYTHON_ENV.TRANSFORMERS_OFFLINE).toBe('1')
    expect(TRELLIS_SANDBOX_ENV).not.toHaveProperty('CUDA_VISIBLE_DEVICES')
  })

  it('generates a Python audit hook covering network, processes, links, and filesystem mutations outside work_dir', () => {
    const src = buildPythonAuditHookSource()
    expect(src).toContain('sys.addaudithook')
    expect(src).toContain('"socket.connect"')
    expect(src).toContain('"subprocess."')
    expect(src).toContain('"_winapi.CreateProcess"')
    expect(src).toContain('"os.startfile"')
    expect(src).toContain('"os.symlink"')
    expect(src).toContain('"os.link"')
    expect(src).toContain('"os.mkdir"')
    expect(src).toContain('"os.remove"')
    expect(src).toContain('"os.rename"')
    expect(src).toContain('"os.truncate"')
    expect(src).toContain('"shutil.rmtree"')
    expect(src).toContain('os.path.commonpath')
  })
})
