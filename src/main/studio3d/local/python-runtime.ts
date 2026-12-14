// Embeddable Python 3.11.9 runtime configuration, K4-verified cp311 wheel pins, offline env,
// python311._pth validator, and Python audit hook source (Spike K4 findings #1, #2, #3, #4, #6).
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Sha256 } from '../../../shared/model.ts'

export interface PythonEmbedPin {
  version: '3.11.9'
  filename: string
  url: string
  bytes: number
  sha256: Sha256
  license: 'PSF-2.0'
  pthFilename: 'python311._pth'
  exeRelPath: 'python.exe'
  dllRelPath: 'python311.dll'
  stdlibZipRelPath: 'python311.zip'
  sitePackagesRelPath: 'Lib/site-packages'
}

/** Live-verified on clean Windows 10 VM in Spike K4 (zero Visual Studio, zero pip, zero system Python). */
export const PYTHON_EMBED_PIN: PythonEmbedPin = {
  version: '3.11.9',
  filename: 'python-3.11.9-embed-amd64.zip',
  url: 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip',
  bytes: 11_249_023,
  sha256: '009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b',
  license: 'PSF-2.0',
  pthFilename: 'python311._pth',
  exeRelPath: 'python.exe',
  dllRelPath: 'python311.dll',
  stdlibZipRelPath: 'python311.zip',
  sitePackagesRelPath: 'Lib/site-packages'
}

export interface PythonPackagePin {
  name: string
  version: string
  archiveKind: 'wheel' | 'zip'
  tag: string
  license: string
  /** Exact verified upstream size in bytes. */
  bytes: number
  /** Exact verified upstream SHA-256. */
  sha256: Sha256
  /** True for multi-GB ZIP64 wheels (torch) that must always use the streaming ZIP64 extractor. */
  streamingZip64: boolean
  note: string
}

/**
 * Exact verified cp311 Win x64 wheel closure for TripoSR (zero compiler, zero pip, zero sdist repacking).
 * Mirrors ADDON_MANIFEST's `python` component wheel list 1:1.
 * Dropped packages (never installed):
 * - torchmcubes (no Windows wheel; replaced by PyMCubes==0.1.6)
 * - rembg & onnxruntime 1.32.0 (bypassed via --no-remove-bg; onnxruntime 1.32.0 crashed 0xC0000005 on msvcp140 14.34)
 * - moderngl / xatlas / glcontext baking path (bypassed; no --bake-texture; Portable Blender handles UV/texture baking)
 * - omegaconf / antlr4-python3-runtime (sdist-only on PyPI; replaced by yaml.safe_load-backed shim in triposr_harness.py)
 * - mv-adapter / nvdiffrast / pymeshlab (dropped by owner decision, non-commercial / GPL)
 */
export const TRIPOSR_K4_PACKAGE_PINS: readonly PythonPackagePin[] = [
  {
    name: 'torch',
    version: '2.11.0+cu128',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 2_753_148_611,
    sha256: '90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5',
    streamingZip64: true,
    note: '2.75 GB ZIP64 wheel unpacking to 4.37 GB; sm_120 Blackwell kernels confirmed in torch_cuda.dll; requires system msvcp140.dll >= 14.40'
  },
  {
    name: 'torchvision',
    version: '0.26.0+cu128',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 9_313_819,
    sha256: 'd26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3',
    streamingZip64: false,
    note: 'Paired with torch 2.11.0+cu128'
  },
  {
    name: 'certifi',
    version: '2026.11.20',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MPL-2.0',
    bytes: 127_913,
    sha256: '7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f',
    streamingZip64: false,
    note: 'Transitive dependency of requests'
  },
  {
    name: 'charset-normalizer',
    version: '3.5.3',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'MIT',
    bytes: 212_879,
    sha256: 'cd5422fd4f8a7859846c9289e310dd95c0d1890c31819667942753e510f88f69',
    streamingZip64: false,
    note: 'Transitive dependency of requests'
  },
  {
    name: 'colorama',
    version: '0.4.6',
    archiveKind: 'wheel',
    tag: 'py2.py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 25_335,
    sha256: '4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6',
    streamingZip64: false,
    note: 'Windows transitive dependency of tqdm'
  },
  {
    name: 'einops',
    version: '0.7.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: 44_599,
    sha256: '0f3096f26b914f465f6ff3c66f5478f9a5e380bb367ffc6493a68143fbbf1fd1',
    streamingZip64: false,
    note: 'TripoSR upstream pin'
  },
  {
    name: 'filelock',
    version: '4.5.3',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: 249_744,
    sha256: '06886998a31a109eba424856c325ba935bc3a3d4c78e902b64a0179780f33ea9',
    streamingZip64: false,
    note: 'Transitive dependency of torch, transformers, huggingface-hub'
  },
  {
    name: 'fsspec',
    version: '2026.9.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 221_738,
    sha256: '8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f',
    streamingZip64: false,
    note: 'Transitive dependency of torch and huggingface-hub'
  },
  {
    name: 'huggingface-hub',
    version: '0.26.5',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'Apache-2.0',
    bytes: 447_766,
    sha256: 'fb7386090bbe892072e64b85f7c4479fd2d65eea5f2543327c970d5169e83924',
    streamingZip64: false,
    note: 'Pinned: satisfies transformers==4.35.0 <1.0 bound'
  },
  {
    name: 'idna',
    version: '3.22',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 70_668,
    sha256: '31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4',
    streamingZip64: false,
    note: 'Transitive dependency of requests'
  },
  {
    name: 'jinja2',
    version: '3.1.6',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 134_899,
    sha256: '85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67',
    streamingZip64: false,
    note: 'Transitive dependency of torch'
  },
  {
    name: 'markupsafe',
    version: '3.0.4',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 14_328,
    sha256: 'fdb4ca07ab75ffadab4a8b135ad59cdbb3156b99310f3d565370da74a15d6bd3',
    streamingZip64: false,
    note: 'Transitive dependency of jinja2'
  },
  {
    name: 'mpmath',
    version: '1.3.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 536_198,
    sha256: 'a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c',
    streamingZip64: false,
    note: 'Pinned: sympy 1.14.0 requires mpmath<1.4,>=1.1.0'
  },
  {
    name: 'networkx',
    version: '3.6.1',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 2_068_504,
    sha256: 'd47fbf302e7d9cbbb9e2555a0d267983d2aa476bac30e90dfbe5669bd57f3762',
    streamingZip64: false,
    note: 'Pinned: networkx>=3.7 dropped Python 3.11 support; required by torch'
  },
  {
    name: 'numpy',
    version: '2.4.6',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 12_608_406,
    sha256: '1e254a00cdf42b1e4d5b3d68d33af63268d41340d8885df2ab6470f2e1500147',
    streamingZip64: false,
    note: 'Pinned: numpy>=2.5 dropped cp311 wheels'
  },
  {
    name: 'packaging',
    version: '26.4',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'Apache-2.0 OR BSD-2-Clause',
    bytes: 140_049,
    sha256: '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2',
    streamingZip64: false,
    note: 'Transitive dependency of transformers and huggingface-hub'
  },
  {
    name: 'Pillow',
    version: '10.1.0',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'HPND',
    bytes: 2_609_067,
    sha256: '0f7c276c05a9767e877a0b4c5050c8bee6a6d960d7f0c11ebda6b99746068c2a',
    streamingZip64: false,
    note: 'TripoSR upstream pin'
  },
  {
    name: 'PyMCubes',
    version: '0.1.6',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 50_006,
    sha256: '4e326cba1471047567e016c39fa2b4934dd451e9f1feec63a35e23bbcab1d34c',
    streamingZip64: false,
    note: '50 KB cp311 wheel replacing torchmcubes; live-passed on 32^3 sphere (watertight=True) with un-negated density and no [2,1,0] axis flip'
  },
  {
    name: 'PyYAML',
    version: '6.0.4',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'MIT',
    bytes: 161_819,
    sha256: '0db75f402e99c25239003a499c214a61947b4ef5312af34711d4c63e5c179318',
    streamingZip64: false,
    note: 'Required by transformers, huggingface-hub, and our yaml.safe_load-backed omegaconf shim'
  },
  {
    name: 'regex',
    version: '2026.12.10',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'Apache-2.0',
    bytes: 285_667,
    sha256: '91ce8cbb0180e1a15bdeffa13e5161c1fdffb776c1de7c9e58e681d013816b02',
    streamingZip64: false,
    note: 'Transitive dependency of transformers'
  },
  {
    name: 'requests',
    version: '2.34.2',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'Apache-2.0',
    bytes: 73_075,
    sha256: '2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0',
    streamingZip64: false,
    note: 'Transitive dependency of transformers and huggingface-hub (offline at runtime)'
  },
  {
    name: 'safetensors',
    version: '0.8.0',
    archiveKind: 'wheel',
    tag: 'cp310-abi3-win_amd64',
    license: 'Apache-2.0',
    bytes: 355_540,
    sha256: '096ec1a98435df7beb08853bb5aa9081a84f23d0adc67ed1a0a10550f608373f',
    streamingZip64: false,
    note: 'Transitive dependency of transformers'
  },
  {
    name: 'scipy',
    version: '1.17.1',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: 36_607_512,
    sha256: 'd30e57c72013c2a4fe441c2fcb8e77b14e152ad48b5464858e07e2ad9fbfceff',
    streamingZip64: false,
    note: 'Pinned: scipy>=1.18 dropped cp311 wheels; required by PyMCubes'
  },
  {
    name: 'setuptools',
    version: '81.0.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: 1_062_021,
    sha256: 'fdd925d5c5d9f62e4b74b30d6dd7828ce236fd6ed998a08d81de62ce5a6310d6',
    streamingZip64: false,
    note: 'Pinned <82 as required by torch 2.11.0+cu128 metadata'
  },
  {
    name: 'sympy',
    version: '1.14.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 6_299_353,
    sha256: 'e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5',
    streamingZip64: false,
    note: 'Transitive dependency of torch'
  },
  {
    name: 'tokenizers',
    version: '0.14.1',
    archiveKind: 'wheel',
    tag: 'cp311-none-win_amd64',
    license: 'Apache-2.0',
    bytes: 2_195_953,
    sha256: 'c65d76052561c60e17cb4fa289885ed00a9995d59e97019fac2138bd45142057',
    streamingZip64: false,
    note: 'cp311 Rust wheel matching transformers==4.35.0'
  },
  {
    name: 'tqdm',
    version: '4.70.1',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MPL-2.0 AND MIT',
    bytes: 80_199,
    sha256: 'c293e525e6fef9c20e8728fd4612df02a0aa31bb5fe91ecd93e123b1b7bffa73',
    streamingZip64: false,
    note: 'Transitive dependency of transformers and huggingface-hub'
  },
  {
    name: 'transformers',
    version: '4.35.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'Apache-2.0',
    bytes: 7_920_519,
    sha256: '45aa9370d7d9ba1c43e6bfa04d7f8b61238497d4b646e573fd95e597fe4040ff',
    streamingZip64: false,
    note: 'TripoSR upstream pin'
  },
  {
    name: 'trimesh',
    version: '5.2.2',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: 755_355,
    sha256: '579ab2cf8e4eef32d15b2915843f16dac87c8142530c833309c28c3e54dee7c9',
    streamingZip64: false,
    note: 'Pinned: trimesh==4.0.5 fails on NumPy 2'
  },
  {
    name: 'typing-extensions',
    version: '4.16.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'PSF-2.0',
    bytes: 45_571,
    sha256: '481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8',
    streamingZip64: false,
    note: 'Transitive dependency of torch and huggingface-hub'
  },
  {
    name: 'urllib3',
    version: '2.8.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: 135_717,
    sha256: '0cf3cae568d36aa9576b28dfb35f11328f1cb974ca7647d9475ebb86c75ac6e3',
    streamingZip64: false,
    note: 'Transitive dependency of requests'
  }
]

/** Packages explicitly excluded by K3/K4 findings and owner decisions. */
export const EXCLUDED_PYTHON_PACKAGES: readonly string[] = [
  'torchmcubes',
  'rembg',
  'onnxruntime',
  'moderngl',
  'nvdiffrast',
  'pymeshlab',
  'mv-adapter',
  'gradio'
]

/**
 * Full offline environment variables for embeddable Python 3.11.9 (`python.exe -I`).
 * Used inside the Python harness before importing any ML library.
 */
export const PYTHON_OFFLINE_ENV: Readonly<Record<string, string>> = {
  HF_HUB_OFFLINE: '1',
  TRANSFORMERS_OFFLINE: '1',
  HF_DATASETS_OFFLINE: '1',
  HF_HUB_DISABLE_TELEMETRY: '1',
  DO_NOT_TRACK: '1',
  NO_PROXY: '*',
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUNBUFFERED: '1'
}

/**
 * Subset of PYTHON_OFFLINE_ENV strictly accepted by `native/sandbox-run/src/Security.cs` `AllowedEnvNames`.
 * Note: Security.cs rejects `NO_PROXY` on `--env` (AppContainer already blocks all networking), so the
 * Python harness also sets `os.environ["NO_PROXY"] = "*"` in-process before importing any libraries.
 */
export const SANDBOX_SAFE_PYTHON_ENV: Readonly<Record<string, string>> = {
  HF_HUB_OFFLINE: '1',
  TRANSFORMERS_OFFLINE: '1',
  HF_DATASETS_OFFLINE: '1',
  HF_HUB_DISABLE_TELEMETRY: '1',
  DO_NOT_TRACK: '1',
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUNBUFFERED: '1'
}

const PTH_SAFE_REL = /^[A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)*$/

/**
 * Generates `python311._pth` for Windows embeddable Python 3.11.9 (Spike K4 finding #1):
 * enables `Lib\site-packages` and uncomments `import site` so `python.exe -I` discovers unpacked wheels
 * while still ignoring `PYTHONPATH` and user-site folders.
 */
export function buildPythonPthContent(extraRelPaths: readonly string[] = []): string {
  const lines = ['python311.zip', '.', 'Lib\\site-packages']
  for (const raw of extraRelPaths) {
    const cleaned = raw.trim()
    if (cleaned === '' || !PTH_SAFE_REL.test(cleaned) || cleaned.split(/[\\/]/).some((s) => s === '.' || s === '..')) {
      throw new Error(`unsafe python311._pth entry: ${raw}`)
    }
    lines.push(cleaned.replaceAll('/', '\\'))
  }
  lines.push('import site')
  return `${lines.join('\r\n')}\r\n`
}

export type PthValidationResult = { ok: true; entries: string[] } | { ok: false; detail: string }

/**
 * Verifies a `python311._pth` file enables `Lib\site-packages`, uncomments `import site`,
 * and contains no absolute paths or parent-directory traversal.
 */
export function validatePythonPthContent(text: string): PthValidationResult {
  const entries: string[] = []
  let hasSitePackages = false
  let hasImportSite = false

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line === 'import site') {
      hasImportSite = true
      continue
    }
    if (line.startsWith('import ')) {
      return { ok: false, detail: `unexpected directive in python311._pth: ${line}` }
    }
    if (line.startsWith('/') || line.startsWith('\\') || line.includes(':')) {
      return { ok: false, detail: `absolute path disallowed in python311._pth: ${line}` }
    }
    const segs = line.split(/[\\/]/)
    if (segs.some((s) => s === '' || s === '..')) {
      return { ok: false, detail: `traversal or empty segment in python311._pth: ${line}` }
    }
    const normalized = segs.join('/').toLowerCase()
    if (normalized === 'lib/site-packages') hasSitePackages = true
    entries.push(line)
  }

  if (!hasSitePackages) {
    return { ok: false, detail: 'python311._pth is missing Lib\\site-packages' }
  }
  if (!hasImportSite) {
    return { ok: false, detail: 'python311._pth must uncomment "import site"' }
  }
  return { ok: true, entries }
}

/**
 * Read-only check verifying an unpacked embeddable Python 3.11.9 runtime folder has its core files
 * (`python.exe`, `python311.dll`, `python311.zip`, valid `python311._pth`, and `Lib/site-packages`).
 */
export async function validatePythonRuntimeLayout(
  pythonDir: string
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const requiredFiles = [
    PYTHON_EMBED_PIN.exeRelPath,
    PYTHON_EMBED_PIN.dllRelPath,
    PYTHON_EMBED_PIN.stdlibZipRelPath,
    PYTHON_EMBED_PIN.pthFilename
  ]
  for (const rel of requiredFiles) {
    try {
      const info = await lstat(join(pythonDir, rel))
      if (!info.isFile() || info.nlink !== 1 || info.size <= 0) {
        return { ok: false, detail: `${rel} is missing or not a plain file` }
      }
    } catch {
      return { ok: false, detail: `${rel} not found in Python runtime folder` }
    }
  }
  try {
    const siteInfo = await lstat(join(pythonDir, 'Lib', 'site-packages'))
    if (!siteInfo.isDirectory()) {
      return { ok: false, detail: 'Lib/site-packages is not a directory' }
    }
  } catch {
    return { ok: false, detail: 'Lib/site-packages directory not found' }
  }
  try {
    const pthText = await readFile(join(pythonDir, PYTHON_EMBED_PIN.pthFilename), 'utf8')
    const pth = validatePythonPthContent(pthText)
    if (!pth.ok) return pth
  } catch {
    return { ok: false, detail: 'could not read python311._pth' }
  }
  return { ok: true }
}

/**
 * Builds the in-process Python audit hook source installed before any model code imports (plan section 2.4,
 * Spike K4 finding #1). Blocks network connections, child-process launches (including _winapi.CreateProcess
 * and os.startfile), symlinks/hardlinks, registry access, and filesystem mutations (open, os.mkdir, os.remove,
 * os.rmdir, os.rename, os.truncate, os.chmod, os.chown, os.utime, shutil.*) outside the job's work folder.
 * Note: the Windows AppContainer remains the primary OS security boundary.
 */
export function buildPythonAuditHookSource(): string {
  return [
    'def _install_simshelper_audit_hook(allowed_write_dir):',
    '    import os',
    '    import sys',
    '    _type = type',
    '    _int = int',
    '    _str = str',
    '    _bytes = bytes',
    '    _len = len',
    '    _fsdecode = os.fsdecode',
    '    _abspath = os.path.abspath',
    '    _realpath = os.path.realpath',
    '    _normcase = os.path.normcase',
    '    _commonpath = os.path.commonpath',
    '    _PermissionError = PermissionError',
    '    _getframe = getattr(sys, "_getframe", None)',
    '    write_root = _normcase(_realpath(_abspath(allowed_write_dir)))',
    '    boot_files = ("<frozen importlib._bootstrap>", "<frozen importlib._bootstrap_external>")',
    '    blocked_exact = frozenset({',
    '        "socket.connect",',
    '        "socket.bind",',
    '        "socket.getaddrinfo",',
    '        "socket.getnameinfo",',
    '        "socket.sendmsg",',
    '        "socket.sendto",',
    '        "socket.sethostname",',
    '        "os.system",',
    '        "os.popen",',
    '        "os.startfile",',
    '        "os.startfile/2",',
    '        "os.posix_spawn",',
    '        "os.kill",',
    '        "os.killpg",',
    '        "os.symlink",',
    '        "os.link",',
    '        "_winapi.CreateProcess",',
    '        "mmap.__new__",',
    '        "sys.addaudithook",',
    '        "sys.remote_exec",',
    '        "cpython._PySys_ClearAuditHooks",',
    '        "cpython.run_command",',
    '        "cpython.run_file",',
    '        "cpython.run_module",',
    '        "cpython.run_stdin",',
    '        "msvcrt.open_osfhandle",',
    '    })',
    '    blocked_prefixes = (',
    '        "urllib.",',
    '        "http.client.",',
    '        "ftplib.",',
    '        "smtplib.",',
    '        "poplib.",',
    '        "imaplib.",',
    '        "telnetlib.",',
    '        "webbrowser.",',
    '        "subprocess.",',
    '        "os.spawn",',
    '        "os.exec",',
    '        "os.fork",',
    '        "winreg.",',
    '        "ctypes.",',
    '        "_ctypes.",',
    '        "_winapi.",',
    '        "_posixsubprocess.",',
    '        "pty.",',
    '    )',
    '    blocked_pickle_modules = frozenset({',
    '        "os", "posix", "nt", "subprocess", "builtins", "__builtin__",',
    '        "ctypes", "_ctypes", "shutil", "sys", "importlib", "marshal",',
    '        "webbrowser", "socket", "http", "urllib", "winreg", "_winapi",',
    '    })',
    '    # Maps event -> tuple of dir_fd arg indexes that must be None or -1',
    '    single_path_writes = {',
    '        "os.mkdir": (2,),',
    '        "os.remove": (1,),',
    '        "os.rmdir": (1,),',
    '        "os.truncate": (),',
    '        "os.chmod": (2,),',
    '        "os.chown": (3,),',
    '        "os.utime": (3,),',
    '        "os.chflags": (),',
    '        "shutil.rmtree": (1,),',
    '        "shutil.chown": (),',
    '        "shutil.make_archive": (),',
    '        "tempfile.mkstemp": (),',
    '        "tempfile.mkdtemp": (),',
    '    }',
    '    two_path_writes = {',
    '        "os.rename": (2, 3),',
    '        "os.replace": (2, 3),',
    '        "shutil.move": (),',
    '    }',
    '    dest_path_writes = frozenset({',
    '        "shutil.copyfile",',
    '        "shutil.copy2",',
    '        "shutil.copymode",',
    '        "shutil.copystat",',
    '        "shutil.copytree",',
    '        "shutil.unpack_archive",',
    '    })',
    '    write_flags = (',
    '        getattr(os, "O_WRONLY", 1)',
    '        | getattr(os, "O_RDWR", 2)',
    '        | getattr(os, "O_CREAT", 0)',
    '        | getattr(os, "O_TRUNC", 0)',
    '        | getattr(os, "O_APPEND", 0)',
    '        | getattr(os, "O_EXCL", 0)',
    '        | getattr(os, "O_TEMPORARY", 0)',
    '    )',
    '    def _inside_write_root(raw_path):',
    '        # Never trust bare integer fds, bools, None, or custom __fspath__ objects.',
    '        kind = _type(raw_path)',
    '        if kind is not _str and kind is not _bytes:',
    '            return False',
    '        try:',
    '            text = _fsdecode(raw_path)',
    '            resolved = _normcase(_realpath(_abspath(text)))',
    '            return _commonpath([resolved, write_root]) == write_root',
    '        except Exception:',
    '            return False',
    '    def _dir_fds_ok(args, indexes):',
    '        n = _len(args)',
    '        for idx in indexes:',
    '            if idx < n:',
    '                val = args[idx]',
    '                if val is not None and not (_type(val) is _int and val == -1):',
    '                    return False',
    '        return True',
    '    def _is_trusted_code_path(path_text):',
    '        if _type(path_text) is not _str or not path_text:',
    '            return False',
    '        if path_text.startswith("<frozen ") and path_text.endswith(">"):',
    '            return True',
    '        if path_text.startswith("<") and path_text.endswith(">"):',
    '            return False',
    '        return not _inside_write_root(path_text)',
    '    def _check_code_origin(target):',
    '        if _getframe is None:',
    '            raise _PermissionError("Sims Helper sandbox blocked dynamic code execution")',
    '        try:',
    '            frame = _getframe(1)',
    '        except ValueError:',
    '            frame = None',
    '        if frame is None:',
    '            raise _PermissionError("Sims Helper sandbox blocked native dynamic code execution")',
    '        caller = frame.f_code.co_filename',
    '        if caller in boot_files:',
    '            if not _is_trusted_code_path(target):',
    '                raise _PermissionError("Sims Helper sandbox blocked untrusted module execution")',
    '            return',
    '        if not _is_trusted_code_path(caller) or not _is_trusted_code_path(target):',
    '            raise _PermissionError("Sims Helper sandbox blocked dynamic code execution")',
    '    def _hook(event, args):',
    '        if event in blocked_exact or event.startswith(blocked_prefixes):',
    '            raise _PermissionError("Sims Helper sandbox blocked event: " + event)',
    '        if event == "pickle.find_class":',
    '            if _len(args) < 1 or args[0] in blocked_pickle_modules:',
    '                raise _PermissionError("Sims Helper sandbox blocked unsafe pickle class lookup")',
    '            return',
    '        if event == "exec":',
    '            target = args[0].co_filename if _len(args) >= 1 and hasattr(args[0], "co_filename") else ""',
    '            _check_code_origin(target)',
    '            return',
    '        if event == "compile":',
    '            target = args[1] if _len(args) >= 2 else ""',
    '            _check_code_origin(target)',
    '            return',
    '        if event == "open":',
    '            n = _len(args)',
    '            if n < 1:',
    '                raise _PermissionError("Sims Helper sandbox blocked malformed open")',
    '            path = args[0]',
    '            arg1 = args[1] if n >= 2 else None',
    '            arg2 = args[2] if n >= 3 else None',
    '            # Inspect both mode and flags without shadowing; fail closed on missing or odd types.',
    '            is_write = (arg1 is None and arg2 is None)',
    '            for meta in (arg1, arg2):',
    '                if meta is None:',
    '                    continue',
    '                mt = _type(meta)',
    '                if mt is _str:',
    '                    if any(ch in meta for ch in ("w", "a", "x", "+")):',
    '                        is_write = True',
    '                elif mt is _int:',
    '                    if (meta & write_flags) != 0:',
    '                        is_write = True',
    '                else:',
    '                    is_write = True',
    '            if is_write and not _inside_write_root(path):',
    '                raise _PermissionError("Sims Helper sandbox blocked write outside work folder")',
    '            return',
    '        if event in single_path_writes:',
    '            if _len(args) < 1 or not _dir_fds_ok(args, single_path_writes[event]) or not _inside_write_root(args[0]):',
    '                raise _PermissionError("Sims Helper sandbox blocked mutation outside work folder: " + event)',
    '            return',
    '        if event in two_path_writes:',
    '            if _len(args) < 2 or not _dir_fds_ok(args, two_path_writes[event]) or not _inside_write_root(args[0]) or not _inside_write_root(args[1]):',
    '                raise _PermissionError("Sims Helper sandbox blocked move/rename outside work folder: " + event)',
    '            return',
    '        if event in dest_path_writes:',
    '            if _len(args) < 2 or not _inside_write_root(args[1]):',
    '                raise _PermissionError("Sims Helper sandbox blocked shutil write outside work folder: " + event)',
    '    sys.addaudithook(_hook)',
    ''
  ].join('\n')
}
