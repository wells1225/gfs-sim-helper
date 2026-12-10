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
  /** Known upstream size in bytes when recorded in K3/K4, or null when CI pins it. */
  bytes: number | null
  /** Known upstream SHA-256 when recorded in K3/K4, or null when CI pins it. */
  sha256: Sha256 | null
  /** True for multi-GB ZIP64 wheels (torch) that must always use the streaming ZIP64 extractor. */
  streamingZip64: boolean
  note: string
}

/**
 * Exact Spike K4 verified cp311 package pins for TripoSR on Windows x64 (zero compiler, zero pip).
 * Dropped packages (never installed):
 * - torchmcubes (no Windows wheel; replaced by PyMCubes==0.1.6)
 * - rembg & onnxruntime 1.32.0 (bypassed via --no-remove-bg; onnxruntime 1.32.0 crashed 0xC0000005 on msvcp140 14.34)
 * - moderngl / xatlas baking path (bypassed; no --bake-texture; Portable Blender handles UV/texture baking)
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
    note: '2.75 GB ZIP64 wheel unpacking to 4.37 GB; requires streaming ZIP64 extraction and system msvcp140.dll >= 14.40'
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
    name: 'PyMCubes',
    version: '0.1.6',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: '50 KB cp311 wheel replacing torchmcubes; live-passed on 32^3 sphere (watertight=True) with un-negated density and no [2,1,0] axis flip'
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
    name: 'scipy',
    version: '1.17.1',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'BSD-3-Clause',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: 'Pinned: scipy>=1.18 dropped cp311 wheels'
  },
  {
    name: 'trimesh',
    version: '5.2.2',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'MIT',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: 'Pinned: trimesh==4.0.5 fails on NumPy 2'
  },
  {
    name: 'huggingface-hub',
    version: '0.26.5',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'Apache-2.0',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: 'Pinned: satisfies transformers==4.35.0 <1.0 bound'
  },
  {
    name: 'glcontext',
    version: '2.5.0',
    archiveKind: 'wheel',
    tag: 'cp311-cp311-win_amd64',
    license: 'MIT',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: 'Pinned cp311 wheel; moderngl texture baking stays disabled in sandbox'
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
    name: 'omegaconf',
    version: '2.3.0',
    archiveKind: 'wheel',
    tag: 'py3-none-any',
    license: 'BSD-3-Clause',
    bytes: 79_500,
    sha256: '7b4df175cdb08ba400f45cae3bdcae7ba8365db4d165fc65fd04b050ab63b46b',
    streamingZip64: false,
    note: 'Depends on antlr4-python3-runtime==4.9.3'
  },
  {
    name: 'antlr4-python3-runtime',
    version: '4.9.3',
    archiveKind: 'zip',
    tag: 'pure-python-repacked',
    license: 'BSD-3-Clause',
    bytes: null,
    sha256: null,
    streamingZip64: false,
    note: 'Pure-Python sdist-only on PyPI; repacked to .zip in CI with zero compiler'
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
