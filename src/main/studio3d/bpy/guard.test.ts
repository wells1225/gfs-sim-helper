import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { HARNESS_FILES } from '../blender/harness.generated.ts'
import { BPY_GUARD_FILE, BPY_GUARD_MODULE, BPY_GUARD_SOURCE } from './guard.ts'

// The guard is Python. Its rules are tested by running it: on every Python 3.11 or newer this machine has
// (Blender ships its own, so more than one version is tried), in fake folders made here. With no such
// Python the run-it tests are skipped and only the checks on the text remain.

const ALLOW = 0
const DENY = 1 // the call fails, the run goes on
const TRIP = 2 // the call fails, and nothing is written or loaded afterwards

function findPythons(): string[] {
  const candidates: string[] = []
  const uv = join(homedir(), '.local', 'share', 'uv', 'python')
  for (const minor of [11, 12, 13, 14]) {
    candidates.push(`python3.${minor}`, join(homedir(), '.local', 'bin', `python3.${minor}`))
    if (existsSync(uv)) {
      for (const entry of readdirSync(uv)) {
        if (entry.startsWith(`cpython-3.${minor}-`)) candidates.push(join(uv, entry, 'bin', `python3.${minor}`))
      }
    }
  }
  candidates.push('python3', 'python')
  const found = new Map<string, string>()
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-I', '-c', 'import sys; print("%d.%d" % sys.version_info[:2]); print(sys.version_info >= (3, 11))'], {
      encoding: 'utf8',
      timeout: 20_000
    })
    if (probe.status !== 0 || typeof probe.stdout !== 'string') continue
    const [version, recent] = probe.stdout.trim().split(/\r?\n/)
    if (recent === 'True' && version !== undefined && !found.has(version)) found.set(version, candidate)
  }
  return [...found.entries()].sort().map(([version, path]) => `${version}=${path}`)
}

const PYTHONS = findPythons()
const pythonPath = (entry: string): string => entry.slice(entry.indexOf('=') + 1)

// The two harness functions below are copied from 3D-7's harness.py, so the guard is installed and the
// script is started in exactly its order: compile, then install, then one exec.
const HARNESS_LINES = [
  'def _install_guard(input_dir, guard_name, work_dir):',
  '    if not guard_name or not isinstance(guard_name, str) or os.path.basename(guard_name) != guard_name:',
  '        raise RuntimeError("bpy-script requires a pinned guardModule.")',
  '    guard_path = os.path.join(input_dir, guard_name)',
  '    spec = importlib.util.spec_from_file_location("studio3d_guard", guard_path)',
  '    if spec is None or spec.loader is None:',
  '        raise RuntimeError(f"Could not load guard file: {guard_name}")',
  '    mod = importlib.util.module_from_spec(spec)',
  '    spec.loader.exec_module(mod)',
  '    install_fn = getattr(mod, "install", None)',
  '    if not callable(install_fn):',
  '        raise RuntimeError(f"Guard file {guard_name} does not define a callable install().")',
  '    install_fn(input_dir=input_dir, work_dir=work_dir)',
  '',
  '',
  'def _run_bpy_script(input_dir, script_name, guard_name, work_dir):',
  '    script_path = os.path.join(input_dir, script_name)',
  '    with open(script_path, "r", encoding="utf-8") as handle:',
  '        source = handle.read()',
  '    code = compile(source, script_name, "exec")',
  '    _install_guard(input_dir, guard_name, work_dir)',
  '    ns = {"__name__": "__main__", "__file__": script_path}',
  '    exec(code, ns, ns)'
]

const DRIVER = [
  'import importlib.util',
  'import json',
  'import os',
  'import sys',
  'import traceback',
  '',
  '',
  ...HARNESS_LINES,
  '',
  '',
  'def _load(guard_path):',
  '    spec = importlib.util.spec_from_file_location("studio3d_guard", guard_path)',
  '    mod = importlib.util.module_from_spec(spec)',
  '    spec.loader.exec_module(mod)',
  '    return mod',
  '',
  '',
  'class _Pathish:',
  '    def __init__(self, text):',
  '        self.text = text',
  '',
  '    def __fspath__(self):',
  '        return self.text',
  '',
  '',
  'class _OddBytes(bytes):',
  '    def __eq__(self, other):',
  '        return True',
  '',
  '    __hash__ = bytes.__hash__',
  '',
  '',
  'class _OddText(str):',
  '    def __eq__(self, other):',
  '        return True',
  '',
  '    __hash__ = str.__hash__',
  '',
  '',
  'def _mode(name):',
  '    return ("ev" + "al") if name == "value" else "exec"',
  '',
  '',
  'def _arg(value, decide):',
  '    if isinstance(value, dict):',
  '        if "code" in value:',
  '            return compile(value["code"][0], value["code"][1], _mode(value["code"][2]))',
  '        if "oddbytes" in value:',
  '            return _OddBytes(value["oddbytes"].encode("utf-8"))',
  '        if "oddtext" in value:',
  '            return _OddText(value["oddtext"])',
  '        if "bytes" in value:',
  '            return value["bytes"].encode("utf-8")',
  '        if "pathlike" in value:',
  '            return _Pathish(value["pathlike"])',
  '        if "own" in value:',
  '            return decide',
  '        if "flags" in value:',
  '            total = 0',
  '            for name in value["flags"]:',
  '                total |= getattr(os, name, 0)',
  '            return total',
  '    return value',
  '',
  '',
  'def table(guard_path, spec_path):',
  '    mod = _load(guard_path)',
  '    with open(spec_path, "r", encoding="utf-8") as handle:',
  '        spec = json.load(handle)',
  '    if spec.get("windows"):',
  '        cwd = spec["cwd"]',
  '        marks = spec.get("resolver")',
  '        def resolver(text):',
  '            # Stands in for os.path.realpath on Windows: "link" in a path leads out, and a path with "long" in it',
  '            # comes back with the long-path prefix.',
  '            text = text.replace("/", "\\\\")',
  '            if "\\\\link\\\\" in text:',
  '                return "C:\\\\Users\\\\her\\\\" + text.rsplit("\\\\", 1)[1]',
  '            if "long" in text:',
  '                return "\\\\\\\\?\\\\" + text',
  '            if "share" in text:',
  '                return "\\\\\\\\?\\\\UNC\\\\server\\\\share\\\\x"',
  '            return text',
  '        decide = mod.build_decide(spec["input"], spec["work"], spec["trusted"], windows=True, resolve=resolver if marks else None, getcwd=lambda: cwd)',
  '    else:',
  '        decide = mod.build_decide(spec["input"], spec["work"], spec["trusted"])',
  '    answers = []',
  '    for case in spec["cases"]:',
  '        answers.append(decide(case[0], tuple(_arg(a, decide) for a in case[1]), None))',
  '    print("DONE|" + json.dumps(answers))',
  '',
  '',
  'def run(input_dir, work_dir, script_name):',
  '    out = {"script": "ok", "after": "ok"}',
  '    try:',
  '        _run_bpy_script(input_dir, script_name, "bpy_guard.py", work_dir)',
  '    except BaseException as error:',
  '        out["script"] = type(error).__name__ + ": " + str(error)',
  '        try:',
  '            traceback.format_exc()  # reads the source lines, as the harness does when it reports a failure',
  '        except BaseException:',
  '            pass',
  '    try:',
  '        import colorsys  # nothing has loaded it yet: the exporter loads its parts this late too',
  '        import difflib  # builds a namedtuple while it loads',
  '        with open(os.path.join(work_dir, "result.json"), "w", encoding="utf-8", newline="\\n") as handle:',
  '            handle.write("{}")',
  '    except BaseException as error:',
  '        out["after"] = type(error).__name__ + ": " + str(error)',
  '    print("DONE|" + json.dumps(out))',
  '',
  '',
  'def misuse(guard_path, input_dir, work_dir):',
  '    mod = _load(guard_path)',
  '    out = {}',
  '    def attempt(name, action):',
  '        try:',
  '            action()',
  '            out[name] = "ok"',
  '        except BaseException as error:',
  '            out[name] = type(error).__name__',
  '    attempt("work is the filesystem root", lambda: mod.build_decide(input_dir, os.path.abspath(os.sep), []))',
  '    attempt("input is the filesystem root", lambda: mod.build_decide(os.path.abspath(os.sep), work_dir, []))',
  '    attempt("work is empty", lambda: mod.build_decide(input_dir, "", []))',
  '    attempt("work is not text", lambda: mod.build_decide(input_dir, None, []))',
  '    attempt("work is missing", lambda: mod.install(input_dir, os.path.join(work_dir, "nope")))',
  '    attempt("work is the input folder", lambda: mod.build_decide(input_dir, input_dir, []))',
  '    attempt("first install", lambda: mod.install(input_dir=input_dir, work_dir=work_dir))',
  '    attempt("second install", lambda: mod.install(input_dir=input_dir, work_dir=work_dir))',
  '    print("DONE|" + json.dumps(out))',
  '',
  '',
  'def inspect_names(guard_path, input_dir, work_dir):',
  '    import dis',
  '    mod = _load(guard_path)',
  '    decide, hook = mod.build(input_dir, work_dir, [])',
  '    seen = set()',
  '    functions = []',
  '    stack = [decide, hook]',
  '    while stack:',
  '        item = stack.pop()',
  '        if id(item) in seen:',
  '            continue',
  '        seen.add(id(item))',
  '        if isinstance(item, type(table)):',
  '            functions.append(item)',
  '            for cell in item.__closure__ or ():',
  '                try:',
  '                    stack.append(cell.cell_contents)',
  '                except ValueError:',
  '                    pass',
  '        elif isinstance(getattr(item, "__self__", None), (dict, list)):',
  '            stack.append(item.__self__)',
  '        elif isinstance(item, dict):',
  '            stack.extend(item.values())',
  '        elif isinstance(item, (list, tuple, set, frozenset)):',
  '            stack.extend(item)',
  '    bad = []',
  '    # Python\'s own link resolver is the one helper from outside: a second check on top of the text check.',
  '    outside = sorted(f.__name__ for f in functions if f.__module__ != "studio3d_guard")',
  '    functions = [f for f in functions if f.__module__ == "studio3d_guard"]',
  '    for function in functions:',
  '        for step in dis.get_instructions(function):',
  '            if step.opname in ("LOAD_GLOBAL", "LOAD_NAME", "STORE_GLOBAL", "DELETE_GLOBAL", "IMPORT_NAME", "LOAD_BUILD_CLASS"):',
  '                bad.append(function.__name__ + ":" + str(step.argval))',
  '    print("DONE|" + json.dumps({"functions": len(functions), "outside": outside, "bad": sorted(set(bad))}))',
  '',
  '',
  'def at_exit(input_dir, work_dir, script_name, plan_path):',
  '    # Stands in for Blender\'s C code as it closes: at exit Python calls a builtin with no Python caller.',
  '    import atexit',
  '    import types',
  '    with open(plan_path, "r", encoding="utf-8") as handle:',
  '        plan = json.load(handle)',
  '    ran = []',
  '    fake = types.SimpleNamespace(utils=types.SimpleNamespace(_on_exit=lambda *a: ran.append(1)))',
  '    def later():',
  '        print("CASE|exit calls|" + str(len(ran)))',
  '        try:',
  '            with open(os.path.join(work_dir, "later.txt"), "w") as handle:',
  '                handle.write("x")',
  '            print("CASE|a write afterwards|allowed")',
  '        except BaseException as error:',
  '            print("CASE|a write afterwards|" + type(error).__name__)',
  '    atexit.register(later)  # registered first, so it runs last',
  '    for kind, text, filename, mode in reversed(plan):',
  '        if kind == "compile":',
  '            atexit.register(compile, text, filename, _mode(mode))',
  '        else:',
  '            atexit.register(exec, compile(text, filename, _mode(mode)), {"bpy": fake})',
  '    run(input_dir, work_dir, script_name)',
  '',
  '',
  'def c_run(guard_path, input_dir, work_dir):',
  '    # What Python\'s own C code reports when it runs a text the way Blender does (PyRun_String), put to the',
  '    # guard as "no Python caller". No hook of the guard is installed here: ctypes itself would trip it.',
  '    import ctypes',
  '    import types',
  '    mod = _load(guard_path)',
  '    decide = mod.build_decide(input_dir, work_dir, [])',
  '    ran = []',
  '    fake = types.SimpleNamespace(utils=types.SimpleNamespace(_on_exit=lambda *a: ran.append(1)))',
  '    seen = []',
  '    watching = [False]',
  '    def capture(event, args):',
  '        if watching[0] and event in ("compile", "exec"):',
  '            seen.append((event, args))',
  '    sys.addaudithook(capture)',
  '    run_string = ctypes.pythonapi.PyRun_StringFlags',
  '    run_string.restype = ctypes.py_object',
  '    run_string.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.py_object, ctypes.py_object, ctypes.c_void_p]',
  '    out = []',
  '    # 258 is Py_ev' + 'al_input (one expression), 257 is Py_file_input (statements).',
  '    for text, start in ((b"bpy.utils._on_exit()", 258), (b"bpy.utils._on_exit()", 257), (b"bpy.utils._on_exit(1)", 258)):',
  '        names = {"bpy": fake}',
  '        del seen[:]',
  '        watching[0] = True',
  '        try:',
  '            run_string(text, start, names, names, None)',
  '        finally:',
  '            watching[0] = False',
  '        out.append([[event, type(args[0]).__name__, decide(event, args, None)] for event, args in seen])',
  '    print("DONE|" + json.dumps({"answers": out, "ran": len(ran)}))',
  '',
  '',
  'if __name__ == "__main__":',
  '    mode = sys.argv[1]',
  '    if mode == "table":',
  '        table(sys.argv[2], sys.argv[3])',
  '    elif mode == "run":',
  '        run(sys.argv[2], sys.argv[3], sys.argv[4])',
  '    elif mode == "misuse":',
  '        misuse(sys.argv[2], sys.argv[3], sys.argv[4])',
  '    elif mode == "inspect":',
  '        inspect_names(sys.argv[2], sys.argv[3], sys.argv[4])',
  '    elif mode == "exit":',
  '        at_exit(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])',
  '    elif mode == "c_run":',
  '        c_run(sys.argv[2], sys.argv[3], sys.argv[4])',
  ''
].join('\n')

// What a test script starts with: the folders, and a way to try one thing and say how it went.
const scriptHead = (rig: Rig): string =>
  [
    'import os',
    `WORK = ${JSON.stringify(rig.work)}`,
    `INPUT = ${JSON.stringify(rig.input)}`,
    `OUTSIDE = ${JSON.stringify(rig.outside)}`,
    'def attempt(name, action):',
    '    try:',
    '        action()',
    '        print("CASE|" + name + "|allowed")',
    '    except PermissionError as error:',
    '        print("CASE|" + name + "|denied|" + str(error))',
    '    except BaseException as error:',
    '        print("CASE|" + name + "|error|" + type(error).__name__ + ": " + str(error))',
    'def touch(path, mode="w"):',
    '    with open(path, mode) as handle:',
    '        handle.write("x")',
    'def read(path):',
    '    with open(path, "r") as handle:',
    '        return handle.read()',
    ''
  ].join('\n')

interface Rig {
  root: string
  input: string
  work: string
  outside: string
  tools: string
  driver: string
  guard: string
}

const roots: string[] = []

function makeRig(): Rig {
  const root = mkdtempSync(join(tmpdir(), 'bpy-guard-'))
  roots.push(root)
  const rig: Rig = {
    root,
    input: join(root, 'in'),
    work: join(root, 'out'),
    outside: join(root, 'outside'),
    tools: join(root, 'tools'),
    driver: join(root, 'driver', 'driver.py'),
    guard: join(root, 'in', BPY_GUARD_FILE)
  }
  for (const dir of [rig.input, rig.work, rig.outside, rig.tools, join(root, 'driver'), join(rig.work, 'sub')]) mkdirSync(dir, { recursive: true })
  writeFileSync(rig.driver, DRIVER)
  writeFileSync(rig.guard, BPY_GUARD_SOURCE)
  writeFileSync(join(rig.outside, 'secret.txt'), 'her save')
  writeFileSync(join(rig.work, 'a.txt'), 'a')
  writeFileSync(join(rig.work, 'sub', 'b.txt'), 'b')
  return rig
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function python(entry: string, rig: Rig, args: string[]): { done: unknown; cases: Map<string, string>; stderr: string } {
  const result = spawnSync(pythonPath(entry), ['-I', '-B', rig.driver, ...args], { encoding: 'utf8', cwd: rig.root, timeout: 60_000 })
  const cases = new Map<string, string>()
  let done: unknown = null
  for (const line of (result.stdout ?? '').split(/\r?\n/)) {
    if (line.startsWith('CASE|')) {
      const [, name, outcome] = line.split('|')
      cases.set(name ?? '', outcome ?? '')
    } else if (line.startsWith('DONE|')) {
      done = JSON.parse(line.slice(5))
    }
  }
  return { done, cases, stderr: result.stderr ?? '' }
}

type Mode = 'value' | 'exec' // one expression, or statements
type Arg =
  | string
  | number
  | null
  | { bytes: string }
  | { pathlike: string }
  | { own: true }
  | { flags: string[] }
  | { code: [text: string, filename: string, mode: Mode] }
  | { oddbytes: string } // a bytes subclass that says it equals anything
  | { oddtext: string } // the same, for str
type Case = [event: string, args: Arg[], want: number]

function runTable(entry: string, rig: Rig, spec: { input: string; work: string; trusted: string[]; windows?: boolean; cwd?: string; resolver?: boolean }, cases: Case[]): void {
  const specPath = join(rig.root, 'driver', 'spec.json')
  writeFileSync(specPath, JSON.stringify({ ...spec, cases }))
  const { done, stderr } = python(entry, rig, ['table', rig.guard, specPath])
  expect(Array.isArray(done), stderr).toBe(true)
  const answers = done as number[]
  const wrong = cases.map(([event, args, want], i) => ({ event, args, want, got: answers[i] })).filter((row) => row.got !== row.want)
  expect(wrong).toEqual([])
}

function runScript(entry: string, rig: Rig, body: string): { script: string; after: string; cases: Map<string, string>; resultWritten: boolean } {
  writeFileSync(join(rig.input, 'script.py'), `${scriptHead(rig)}${body}\n`)
  const { done, cases, stderr } = python(entry, rig, ['run', rig.input, rig.work, 'script.py'])
  expect(done, stderr).not.toBeNull()
  const out = done as { script: string; after: string }
  return { ...out, cases, resultWritten: existsSync(join(rig.work, 'result.json')) }
}

// The one text Blender's own C code runs as it closes, with no Python caller.
const EXIT_CALL = 'bpy.utils._on_exit()'
type ExitStep = [kind: 'compile' | 'exec', text: string, filename: string, mode: Mode]

/** Runs an ordinary script under the guard, then has Python itself (no Python caller) do each step as it exits. */
function runAtExit(entry: string, rig: Rig, plan: ExitStep[]): { cases: Map<string, string>; stderr: string } {
  writeFileSync(join(rig.input, 'script.py'), `${scriptHead(rig)}attempt("write in the work folder", lambda: touch(os.path.join(WORK, "new.txt")))\n`)
  const planPath = join(rig.root, 'driver', 'plan.json')
  writeFileSync(planPath, JSON.stringify(plan))
  const { done, cases, stderr } = python(entry, rig, ['exit', rig.input, rig.work, 'script.py', planPath])
  expect(done, stderr).toEqual({ script: 'ok', after: 'ok' })
  expect(cases.get('write in the work folder')).toBe('allowed')
  return { cases, stderr }
}

describe('the guard module handed to the Blender pipeline', () => {
  it('is named, sized and hashed from its own text', () => {
    expect(BPY_GUARD_FILE).toBe('bpy_guard.py')
    expect(BPY_GUARD_MODULE.name).toBe(BPY_GUARD_FILE)
    expect(BPY_GUARD_MODULE.name).toMatch(/^[a-z][a-z0-9_]*\.py$/)
    expect(BPY_GUARD_MODULE.source).toBe(BPY_GUARD_SOURCE)
    expect(BPY_GUARD_MODULE.bytes).toBe(Buffer.byteLength(BPY_GUARD_SOURCE, 'utf8'))
    expect(BPY_GUARD_MODULE.sha256).toBe(createHash('sha256').update(BPY_GUARD_SOURCE, 'utf8').digest('hex'))
    expect(BPY_GUARD_MODULE.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.isFrozen(BPY_GUARD_MODULE)).toBe(true)
  })

  it('is plain ASCII Python with LF line ends and the install the harness calls', () => {
    expect(BPY_GUARD_SOURCE).not.toContain('\r')
    expect(BPY_GUARD_SOURCE).not.toContain('\t')
    expect(BPY_GUARD_SOURCE).toMatch(/^[\n\x20-\x7e]+$/)
    expect(BPY_GUARD_SOURCE.endsWith('\n')).toBe(true)
    expect(BPY_GUARD_SOURCE).toContain('\ndef install(input_dir, work_dir):\n')
    expect(BPY_GUARD_SOURCE).toContain('sys.addaudithook(')
    expect(BPY_GUARD_SOURCE.length).toBeGreaterThan(2_000)
    expect(BPY_GUARD_SOURCE.length).toBeLessThan(40_000)
  })

  it('is written for the order the harness of 3D-7 really uses: compile, install, then one exec', () => {
    const harness = HARNESS_FILES.find((file) => file.name === 'harness.py')
    expect(harness).toBeDefined()
    const text = harness!.source
    for (const line of HARNESS_LINES) {
      if (line.trim() !== '') expect(text, line).toContain(line)
    }
    const compileAt = text.indexOf('    code = compile(source, script_name, "exec")')
    const installAt = text.indexOf('    _install_guard(input_dir, guard_name, work_dir)', compileAt)
    const execAt = text.indexOf('    exec(code, ns, ns)', installAt)
    expect(compileAt).toBeGreaterThan(0)
    expect(installAt).toBeGreaterThan(compileAt)
    expect(execAt).toBeGreaterThan(installAt)
  })
})

describe.skipIf(PYTHONS.length === 0)('the guard, run on a real Python', () => {
  it.each(PYTHONS)('%s: the checks use no name that a script could swap out', (entry) => {
    const rig = makeRig()
    const { done, stderr } = python(entry, rig, ['inspect', rig.guard, rig.input, rig.work])
    expect(done, stderr).not.toBeNull()
    const out = done as { functions: number; outside: string[]; bad: string[] }
    expect(out.bad).toEqual([])
    expect(out.outside).toEqual(['realpath'])
    expect(out.functions).toBeGreaterThan(15)
  }, 60_000)

  it.each(PYTHONS)('%s: refuses folders it cannot hold a script inside, and a second install', (entry) => {
    const rig = makeRig()
    const { done, stderr } = python(entry, rig, ['misuse', rig.guard, rig.input, rig.work])
    expect(done, stderr).toEqual({
      'work is the filesystem root': 'ValueError',
      'input is the filesystem root': 'ValueError',
      'work is empty': 'ValueError',
      'work is not text': 'ValueError',
      'work is missing': 'ValueError',
      'work is the input folder': 'ValueError',
      'first install': 'ok',
      'second install': 'RuntimeError'
    })
  }, 60_000)

  // This table spells its paths the POSIX way, so it runs off Windows only. On a Windows host the table of
  // Windows paths below and the scripts after it are what runs.
  it.skipIf(process.platform === 'win32').each(PYTHONS)('%s: decides each kind of event', (entry) => {
    const rig = makeRig()
    const { input, work, outside, tools } = rig
    const cases: Case[] = [
      // Programs, the network, native code, other code and the guard itself: refused, and the run is over.
      ['socket.__new__', [null, 2, 1, 0], TRIP],
      ['socket.connect', [null, '127.0.0.1'], TRIP],
      ['socket.getaddrinfo', ['example.com', 80, 0, 0, 0], TRIP],
      ['subprocess.Popen', ['cmd', null, null, null], TRIP],
      ['os.system', ['calc'], TRIP],
      ['os.exec', ['x', null, null], TRIP],
      ['os.spawn', [0, 'x', null, null], TRIP],
      ['os.posix_spawn', ['x', null, null], TRIP],
      ['os.fork', [], TRIP],
      ['os.forkpty', [], TRIP],
      ['os.startfile', ['x', 'open'], TRIP],
      ['os.startfile/2', ['x', 'open', null, null, 1], TRIP],
      ['os.kill', [1, 9], TRIP],
      ['pty.spawn', ['sh'], TRIP],
      ['_winapi.CreateProcess', ['x', 'x', null], TRIP],
      ['_winapi.CreateFile', ['x', 0, 0, 0, 0], TRIP],
      ['_winapi.CreateJunction', [work, outside], TRIP],
      ['_posixsubprocess.fork_exec', [], TRIP],
      ['ctypes.dlsym', [null, 'system'], TRIP],
      ['ctypes.call_function', [0, null], TRIP],
      ['ctypes.cdata', [0], TRIP],
      ['webbrowser.open', ['http://example.com'], TRIP],
      ['urllib.Request', ['http://example.com', null, null, 'GET'], TRIP],
      ['http.client.connect', [null, 'example.com', 80], TRIP],
      ['ftplib.connect', [null, 'example.com', 21], TRIP],
      ['smtplib.send', [null, 'x'], TRIP],
      ['sys.settrace', [], TRIP],
      ['sys.setprofile', [], TRIP],
      ['sys.addaudithook', [], TRIP],
      ['sys.monitoring.register_callback', [null], TRIP],
      ['sys._current_frames', [], TRIP],
      ['sys.remote_exec', [1, 'x'], TRIP],
      ['gc.get_objects', [null], TRIP],
      ['gc.get_referrers', [null], TRIP],
      ['code.__new__', [null, 'x', 'x', 0, 0, 0, 0, 0, 0], TRIP],
      ['cpython.run_command', ['x'], TRIP],
      ['cpython.PyInterpreterState_New', [], TRIP],
      ['builtins.breakpoint', [null], TRIP],
      ['pdb.Pdb', [], TRIP],
      ['setopencodehook', [], TRIP],
      ['sqlite3.connect', [join(work, 'x.db')], TRIP],
      ['winreg.SetValue', [0, 'x', 1, 'x'], TRIP],
      ['winreg.CreateKey', [0, 'x', 0], TRIP],
      ['msvcrt.open_osfhandle', [1, 0], TRIP],
      ['fcntl.ioctl', [0, 0, 0], TRIP],
      ['signal.pthread_kill', [0, 9], TRIP],
      ['resource.setrlimit', [0, null], TRIP],
      ['exec', [null], TRIP],
      ['compile', ['x = 1', '<text>'], TRIP],
      // Never raised by Blender or its exporter in the measured run, so no longer let through: a thread runs
      // beside the checks, and a memory map reads and writes a file with no further event.
      ['_thread.start_new_thread', [null, null, null], TRIP],
      ['_thread.start_joinable_thread', [null, null, null], TRIP],
      ['mmap.__new__', [-1, 10, 0, 0], TRIP],
      ['object.__setattr__', [{ own: true }, '__code__', null], TRIP],
      ['object.__getattr__', [{ own: true }, '__code__'], TRIP],
      // Native modules load from the program's own folders only. (The table's own folder list has just "tools".)
      ['import', ['x', join(tools, 'x.pyd'), null, null, null], ALLOW],
      ['import', ['x', join(work, 'x.pyd'), null, null, null], TRIP],
      ['import', ['x', join(input, 'x.pyd'), null, null, null], TRIP],
      ['import', ['x', join(outside, 'x.pyd'), null, null, null], TRIP],
      ['import', ['x', 'x.pyd', null, null, null], TRIP],
      ['import', ['x', null, null, null, null], ALLOW],
      ['os.add_dll_directory', [tools], ALLOW],
      ['os.add_dll_directory', [work], TRIP],
      // Refused, but only that call fails.
      ['socket.gethostname', [], DENY],
      ['pickle.find_class', ['a', 'b'], DENY],
      ['winreg.OpenKey', [0, 'x', 0], DENY],
      ['winreg.QueryValue', [0, 'x', 'x'], DENY],
      ['os.putenv', ['TEMP', 'x'], DENY],
      ['os.unsetenv', ['TEMP'], DENY],
      ['os.listdrives', [], DENY],
      ['os.link', [join(work, 'a.txt'), join(work, 'b.txt'), -1, -1], DENY],
      ['os.symlink', [outside, join(work, 'l'), -1], DENY],
      ['os.fwalk', [work, 1, null, 0, null], DENY],
      ['os.setxattr', [join(work, 'a.txt'), 'x', 'x', 0], DENY],
      ['os.chflags', [join(work, 'a.txt'), 0], DENY],
      ['builtins.input', ['x'], DENY],
      ['an.event.nobody.knows', [], DENY],
      ['studio3d.guard.check', [], DENY],
      ['', [], DENY],
      // Things that stay inside the program's memory.
      ['sys._getframe', [null], ALLOW],
      ['sys.excepthook', [null, null, null, null], ALLOW],
      ['sys.unraisablehook', [null, null], ALLOW],
      ['builtins.id', [1], ALLOW],
      ['object.__getattr__', [null, '__code__'], ALLOW],
      ['object.__setattr__', [null, '__code__', null], ALLOW],
      ['array.__new__', ['b', null], ALLOW],
      ['function.__new__', [null], ALLOW],
      ['marshal.loads', [null], ALLOW],
      ['marshal.load', [], ALLOW],
      ['marshal.dumps', [null, 4], ALLOW],
      ['time.sleep', [1], ALLOW],
      ['msvcrt.get_osfhandle', [1], ALLOW],
      ['glob.glob', ['*.py', 0], ALLOW],
      ['glob.glob/2', ['*.py', 0, null, null], ALLOW],
      ['os.walk', [outside, 1, null, 0], ALLOW],
      ['cpython._PySys_ClearAuditHooks', [], ALLOW],
      // Opening files: writing below the work folder only; reading there, in the input folder and the program's own.
      ['open', [join(work, 'new.glb'), 'wb', 0], ALLOW],
      ['open', [join(work, 'sub', 'deep', 'x.txt'), 'a', 0], ALLOW],
      ['open', [join(work, 'a.txt'), 'r+', 0], ALLOW],
      ['open', [join(work, 'a.txt'), 'x', 0], ALLOW],
      ['open', [{ bytes: join(work, 'a.txt') }, 'w', 0], ALLOW],
      // Not text: an object could name one path to this check and another to the system call. (The builtin
      // open() turns a pathlib path into text before the event, so that everyday use still works.)
      ['open', [{ pathlike: join(work, 'a.txt') }, 'w', 0], DENY],
      ['os.listdir', [{ pathlike: work }], DENY],
      ['open', [join(work, 'a.txt'), null, { flags: ['O_WRONLY', 'O_CREAT', 'O_TRUNC'] }], ALLOW],
      ['open', [join(work, 'a.txt'), null, null], ALLOW],
      ['open', [7, 'w', 0], ALLOW],
      ['open', [work, 'w', 0], ALLOW],
      ['open', [join(work, 'a.txt'), 'r', 0], ALLOW],
      ['open', [join(input, 'script.py'), 'r', 0], ALLOW],
      ['open', [join(input, 'script.py'), 'rb', { flags: ['O_RDONLY'] }], ALLOW],
      ['open', [join(tools, 'lib', 'os.py'), 'r', 0], ALLOW],
      ['open', [`${work}/sub/../a.txt`, 'r', 0], ALLOW],
      ['open', [join(input, 'script.py'), 'w', 0], DENY],
      ['open', [join(input, 'new.py'), 'a', 0], DENY],
      ['open', [join(tools, 'lib', 'os.py'), 'w', 0], DENY],
      ['open', [join(tools, 'lib', 'os.py'), 'r+', 0], DENY],
      ['open', [join(tools, 'lib', 'os.py'), null, { flags: ['O_RDWR'] }], DENY],
      ['open', [join(tools, 'lib', 'os.py'), null, null], DENY],
      ['open', [join(outside, 'secret.txt'), 'r', 0], DENY],
      ['open', [join(outside, 'secret.txt'), 'rb', 0], DENY],
      ['open', [join(outside, 'x.txt'), 'w', 0], DENY],
      ['open', [{ bytes: join(outside, 'x.txt') }, 'w', 0], DENY],
      ['open', [{ pathlike: join(outside, 'secret.txt') }, 'r', 0], DENY],
      ['open', [join(outside, 'x.txt'), null, { flags: ['O_WRONLY', 'O_CREAT'] }], DENY],
      ['open', [`${work}side`, 'w', 0], DENY],
      ['open', [`${work}/../outside/x.txt`, 'w', 0], DENY],
      ['open', [`${work}/sub/../new.txt`, 'w', 0], DENY],
      ['open', [`${work}/../outside/secret.txt`, 'r', 0], DENY],
      ['open', [`${work}/a.txt\u0000.png`, 'w', 0], DENY],
      ['open', ['', 'w', 0], DENY],
      ['open', ['result.json', 'w', 0], DENY],
      ['open', [null, 'w', 0], DENY],
      ['open', [1.5, 'r', 0], DENY],
      ['open', [join(work, 'a.txt'), 7, 0], DENY],
      ['open', [join(work, 'a.txt'), 'w', 'x'], DENY],
      ['open', [], DENY],
      // Other file and folder calls.
      ['os.listdir', [work], ALLOW],
      ['os.listdir', [input], ALLOW],
      ['os.listdir', [tools], ALLOW],
      ['os.scandir', [join(work, 'sub')], ALLOW],
      ['os.listdir', [outside], DENY],
      ['os.scandir', [outside], DENY],
      ['os.listdir', [null], DENY],
      ['os.listdir', [3], DENY],
      ['os.remove', [join(work, 'a.txt'), -1], ALLOW],
      ['os.remove', [join(work, 'a.txt'), null], ALLOW],
      ['os.remove', [join(work, 'a.txt'), 5], DENY],
      ['os.remove', [join(outside, 'secret.txt'), -1], DENY],
      ['os.remove', [join(input, 'script.py'), -1], DENY],
      ['os.rmdir', [join(work, 'sub'), -1], ALLOW],
      ['os.rmdir', [outside, -1], DENY],
      ['os.mkdir', [join(work, 'd'), 511, -1], ALLOW],
      ['os.mkdir', [join(outside, 'd'), 511, -1], DENY],
      ['os.rename', [join(work, 'a.txt'), join(work, 'b.txt'), -1, -1], ALLOW],
      ['os.rename', [join(work, 'a.txt'), join(outside, 'b.txt'), -1, -1], DENY],
      ['os.rename', [join(outside, 'secret.txt'), join(work, 'b.txt'), -1, -1], DENY],
      ['os.rename', [join(input, 'script.py'), join(work, 'b.txt'), -1, -1], DENY],
      ['os.rename', [join(work, 'a.txt'), join(work, 'b.txt'), 4, -1], DENY],
      ['os.chdir', [work], ALLOW],
      ['os.chdir', [outside], DENY],
      ['os.chdir', [tools], DENY],
      ['os.chmod', [join(work, 'a.txt'), 420, -1], ALLOW],
      ['os.chmod', [join(tools, 'x'), 511, -1], DENY],
      ['os.utime', [join(work, 'a.txt'), null, null, -1], ALLOW],
      ['os.utime', [join(outside, 'secret.txt'), null, null, -1], DENY],
      ['os.truncate', [join(work, 'a.txt'), 0], ALLOW],
      ['os.truncate', [5, 0], ALLOW],
      ['os.truncate', [join(outside, 'secret.txt'), 0], DENY],
      ['tempfile.mkstemp', [join(work, 'tmpab12')], ALLOW],
      ['tempfile.mkdtemp', [join(work, 'tmpab12')], ALLOW],
      ['tempfile.mkstemp', [join(outside, 'tmpab12')], DENY],
      ['tempfile.mkdtemp', [join(tools, 'tmpab12')], DENY],
      ['shutil.copyfile', [join(input, 'script.py'), join(work, 'copy.py')], ALLOW],
      ['shutil.copyfile', [join(work, 'a.txt'), join(outside, 'a.txt')], DENY],
      ['shutil.copyfile', [join(outside, 'secret.txt'), join(work, 'a.txt')], DENY],
      ['shutil.copytree', [tools, join(work, 'tools')], ALLOW],
      ['shutil.move', [join(work, 'a.txt'), join(work, 'b.txt')], ALLOW],
      ['shutil.move', [join(input, 'script.py'), join(work, 'b.txt')], DENY],
      ['shutil.rmtree', [join(work, 'sub'), null], ALLOW],
      ['shutil.rmtree', [outside, null], DENY],
      ['shutil.unpack_archive', [join(work, 'a.zip'), join(work, 'un'), null], ALLOW],
      ['shutil.unpack_archive', [join(work, 'a.zip'), outside, null], DENY],
      ['shutil.make_archive', [join(outside, 'a'), 'zip', work, null], DENY],
      ['pathlib.Path.glob', [{ pathlike: outside }, '*'], ALLOW]
    ]
    runTable(entry, rig, { input, work, trusted: [tools] }, cases)
  }, 60_000)

  it.each(PYTHONS)('%s: with no Python caller, lets through the one call Blender makes as it closes and nothing else', (entry) => {
    const rig = makeRig()
    const { input, work, tools } = rig
    const cases: Case[] = [
      // As Python's C code reports it: the text as bytes, the name it gives a text with no file, then the code.
      ['compile', [{ bytes: EXIT_CALL }, '<string>'], ALLOW],
      ['exec', [{ code: [EXIT_CALL, '<string>', 'value'] }], ALLOW],
      ['exec', [{ code: [EXIT_CALL, '<string>', 'exec'] }], ALLOW],
      // Any other text, however close.
      ['compile', [{ bytes: `${EXIT_CALL}\n` }, '<string>'], TRIP],
      ['compile', [{ bytes: `${EXIT_CALL} ` }, '<string>'], TRIP],
      ['compile', [{ bytes: ` ${EXIT_CALL}` }, '<string>'], TRIP],
      ['compile', [{ bytes: `${EXIT_CALL};x` }, '<string>'], TRIP],
      ['compile', [{ bytes: `${EXIT_CALL}\nx = 1` }, '<string>'], TRIP],
      ['compile', [{ bytes: `x = 1\n${EXIT_CALL}` }, '<string>'], TRIP],
      ['compile', [{ bytes: 'bpy.utils._on_exit' }, '<string>'], TRIP],
      ['compile', [{ bytes: 'bpy.utils._on_exit(1)' }, '<string>'], TRIP],
      ['compile', [{ bytes: 'bpy.utils.on_exit()' }, '<string>'], TRIP],
      ['compile', [{ bytes: 'x = 1' }, '<string>'], TRIP],
      ['compile', [{ bytes: '' }, '<string>'], TRIP],
      // The right text in any other shape: C code hands over bytes, never text or a look-alike.
      ['compile', [EXIT_CALL, '<string>'], TRIP],
      ['compile', [{ oddbytes: 'x = 1' }, '<string>'], TRIP],
      ['compile', [{ oddtext: 'x = 1' }, '<string>'], TRIP],
      ['compile', [{ pathlike: EXIT_CALL }, '<string>'], TRIP],
      ['compile', [null, '<string>'], TRIP],
      // The right text under any other name.
      ['compile', [{ bytes: EXIT_CALL }, '<text>'], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, '<stdin>'], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, join(work, 'x.py')], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, join(tools, 'x.py')], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, { bytes: '<string>' }], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, { oddtext: '<text>' }], TRIP],
      ['compile', [{ bytes: EXIT_CALL }, null], TRIP],
      ['compile', [{ bytes: EXIT_CALL }], TRIP],
      ['compile', [], TRIP],
      // Code that is not that one call, or that carries another name.
      ['exec', [{ code: [EXIT_CALL, '<text>', 'value'] }], TRIP],
      ['exec', [{ code: [EXIT_CALL, join(tools, 'x.py'), 'exec'] }], TRIP],
      ['exec', [{ code: [`${EXIT_CALL};x`, '<string>', 'exec'] }], TRIP],
      ['exec', [{ code: [`${EXIT_CALL}\nx = 1`, '<string>', 'exec'] }], TRIP],
      ['exec', [{ code: [`\n${EXIT_CALL}`, '<string>', 'exec'] }], TRIP],
      ['exec', [{ code: ['bpy.utils._on_exit(1)', '<string>', 'value'] }], TRIP],
      ['exec', [{ code: ['bpy.utils._on_exit', '<string>', 'value'] }], TRIP],
      ['exec', [{ code: ['bpy.utils.on_exit()', '<string>', 'value'] }], TRIP],
      ['exec', [{ code: ['bpy.other._on_exit()', '<string>', 'exec'] }], TRIP],
      ['exec', [{ code: ['x = 1', '<string>', 'exec'] }], TRIP],
      ['exec', [EXIT_CALL], TRIP],
      ['exec', [{ bytes: EXIT_CALL }], TRIP],
      ['exec', [{ oddtext: EXIT_CALL }], TRIP],
      ['exec', [null], TRIP],
      ['exec', [], TRIP]
    ]
    runTable(entry, rig, { input, work, trusted: [tools] }, cases)
  }, 60_000)

  it.each(PYTHONS)('%s: what Python\'s own C code reports for that call is what the guard lets through', (entry) => {
    const rig = makeRig()
    const { done, stderr } = python(entry, rig, ['c_run', rig.guard, rig.input, rig.work])
    expect(done, stderr).toEqual({
      answers: [
        [['compile', 'bytes', ALLOW], ['exec', 'code', ALLOW]], // run as one expression
        [['compile', 'bytes', ALLOW], ['exec', 'code', ALLOW]], // run as statements
        [['compile', 'bytes', TRIP], ['exec', 'code', TRIP]] // another call
      ],
      ran: 3 // no hook of the guard is installed here, so all three ran: only the answers are under test
    })
  }, 60_000)

  it.each(PYTHONS)('%s: the call Blender makes as it closes goes through with no Python caller', (entry) => {
    const rig = makeRig()
    const { cases, stderr } = runAtExit(entry, rig, [
      ['compile', EXIT_CALL, '<string>', 'value'],
      ['exec', EXIT_CALL, '<string>', 'value'],
      ['compile', EXIT_CALL, '<string>', 'exec'],
      ['exec', EXIT_CALL, '<string>', 'exec']
    ])
    expect(stderr).not.toContain('studio3d guard denied')
    expect(cases.get('exit calls')).toBe('2')
    expect(cases.get('a write afterwards')).toBe('allowed')
  }, 60_000)

  const OTHER_AT_EXIT: [name: string, step: ExitStep][] = [
    ['other text made into code', ['compile', 'x = 1', '<string>', 'exec']],
    ['the call with a space after it', ['compile', `${EXIT_CALL} `, '<string>', 'value']],
    ['the call with more after it', ['compile', `${EXIT_CALL};x = 1`, '<string>', 'exec']],
    ['the call under another name', ['compile', EXIT_CALL, '<text>', 'value']],
    ['other code run', ['exec', 'x = 1', '<string>', 'exec']],
    ['a call with something handed to it', ['exec', 'bpy.utils._on_exit(1)', '<string>', 'value']],
    ['the code of the call under another name', ['exec', EXIT_CALL, '<text>', 'value']]
  ]

  describe.each(PYTHONS)('%s: anything else started with no Python caller', (entry) => {
    it.each(OTHER_AT_EXIT)('%s is refused, and the run is over', (_name, step) => {
      const rig = makeRig()
      const { cases, stderr } = runAtExit(entry, rig, [step])
      expect(stderr).toContain(`PermissionError: studio3d guard denied ${step[0]}`)
      expect(cases.get('exit calls')).toBe('0')
      expect(cases.get('a write afterwards')).toBe('PermissionError')
      expect(existsSync(join(rig.work, 'later.txt'))).toBe(false)
    }, 60_000)
  })

  it.each(PYTHONS)('%s: after a refusal that ends the run, the call Blender makes as it closes is refused too', (entry) => {
    const rig = makeRig()
    const { cases, stderr } = runAtExit(entry, rig, [
      ['compile', 'x = 1', '<string>', 'exec'],
      ['compile', EXIT_CALL, '<string>', 'value'],
      ['exec', EXIT_CALL, '<string>', 'value']
    ])
    expect(stderr.split('PermissionError: studio3d guard denied compile').length - 1).toBe(2)
    expect(stderr).toContain('PermissionError: studio3d guard denied exec')
    expect(cases.get('exit calls')).toBe('0')
    expect(cases.get('a write afterwards')).toBe('PermissionError')
  }, 60_000)

  it.each(PYTHONS)('%s: reads Windows paths the way Windows does, and refuses the odd ones', (entry) => {
    const rig = makeRig()
    const W = 'C:\\job\\out'
    const cases: Case[] = [
      ['open', [`${W}\\lod0.glb`, 'wb', 0], ALLOW],
      ['open', ['c:/JOB/Out/sub/a.txt', 'w', 0], ALLOW],
      ['open', ['result.json', 'w', 0], ALLOW],
      ['open', ['.\\sub\\a.txt', 'w', 0], ALLOW],
      ['open', [`${W}\\_sandbox\\tmp\\x`, 'w', 0], ALLOW],
      ['open', ['C:\\Tools\\Blender\\5.2\\python\\lib\\os.py', 'r', 0], ALLOW],
      ['open', ['C:\\TOOLS\\blender\\5.2\\scripts\\modules\\bpy\\ops.py', 'rb', 0], ALLOW],
      ['open', ['C:\\job\\in\\script.py', 'r', 0], ALLOW],
      ['open', [`${W}\\a\\..\\b.txt`, 'r', 0], ALLOW],
      ['open', [`${W}\\.\\b.txt`, 'w', 0], ALLOW],
      ['open', [`${W}\\\\b.txt`, 'w', 0], ALLOW],
      ['open', [{ bytes: `${W}\\b.txt` }, 'w', 0], ALLOW],
      ['os.chdir', [W], ALLOW],
      ['os.mkdir', [`${W}\\d`, 511, -1], ALLOW],
      ['import', ['x', 'C:\\Tools\\Blender\\5.2\\python\\DLLs\\_socket.pyd', null, null, null], ALLOW],
      ['import', ['x', `${W}\\x.pyd`, null, null, null], TRIP],
      ['import', ['x', 'x.pyd', null, null, null], TRIP],
      // Her own files, and everything else on the PC.
      ['open', ['C:\\Users\\her\\Documents\\Electronic Arts\\The Sims 4\\Saves\\Slot_00000001.save', 'r', 0], DENY],
      ['open', ['C:\\Users\\her\\Documents\\Electronic Arts\\The Sims 4\\Mods\\x.package', 'wb', 0], DENY],
      ['os.remove', ['C:\\Users\\her\\Documents\\Electronic Arts\\The Sims 4\\Tray\\x.trayitem', -1], DENY],
      ['os.listdir', ['C:\\Users\\her'], DENY],
      ['open', ['C:\\job\\in\\script.py', 'w', 0], DENY],
      ['open', ['C:\\Tools\\Blender\\5.2\\python\\lib\\os.py', 'w', 0], DENY],
      ['open', ['C:\\job\\outside\\x.txt', 'w', 0], DENY],
      ['open', ['C:\\job\\out2', 'w', 0], DENY],
      ['open', ['D:\\job\\out\\a.txt', 'w', 0], DENY],
      // Climbing out, and paths Windows reads in a way a plain comparison does not.
      ['open', [`${W}\\..\\in\\script.py`, 'w', 0], DENY],
      ['open', [`${W}\\sub\\..\\b.txt`, 'w', 0], DENY],
      ['open', [`${W}\\..\\..\\Windows\\win.ini`, 'r', 0], DENY],
      ['open', ['..\\in\\script.py', 'w', 0], DENY],
      ['open', ['C:\\..\\..\\job\\out\\a.txt', 'r', 0], DENY],
      ['open', [`${W}\\sub\\.. \\..\\x`, 'r', 0], DENY],
      ['open', [`${W}\\...\\x`, 'r', 0], DENY],
      ['open', ['\\\\server\\share\\x.txt', 'r', 0], DENY],
      ['open', ['//server/share/x.txt', 'r', 0], DENY],
      ['open', [`\\\\?\\${W}\\a.txt`, 'w', 0], DENY],
      ['open', [`\\\\.\\${W}\\a.txt`, 'w', 0], DENY],
      ['open', ['\\\\.\\pipe\\x', 'w', 0], DENY],
      ['open', ['\\\\.\\PhysicalDrive0', 'rb', 0], DENY],
      ['open', ['\\??\\C:\\job\\out\\a.txt', 'w', 0], DENY],
      ['open', ['C:a.txt', 'w', 0], DENY],
      ['open', ['C:', 'r', 0], DENY],
      ['open', ['\\job\\out\\a.txt', 'w', 0], DENY],
      ['open', ['1:\\job\\out\\a.txt', 'w', 0], DENY],
      ['open', [`${W}\\a.txt:hidden`, 'w', 0], DENY],
      ['open', [`${W}\\a.txt::$DATA`, 'r', 0], DENY],
      ['open', [`${W}:hidden`, 'w', 0], DENY],
      ['open', [`${W}\\NUL`, 'w', 0], DENY],
      ['open', [`${W}\\nul.txt`, 'w', 0], DENY],
      ['open', [`${W}\\CON`, 'r', 0], DENY],
      ['open', [`${W}\\COM1`, 'w', 0], DENY],
      ['open', [`${W}\\lpt9.log`, 'w', 0], DENY],
      ['open', [`${W}\\aux \\x`, 'w', 0], DENY],
      ['open', [`${W}\\CONIN$`, 'r', 0], DENY],
      ['open', ['NUL', 'w', 0], DENY],
      ['open', [`${W}\\a.txt.`, 'w', 0], DENY],
      ['open', [`${W}\\a.txt `, 'w', 0], DENY],
      ['open', [`${W}\\sub \\a.txt`, 'w', 0], DENY],
      ['open', [`${W}\\sub.\\a.txt`, 'w', 0], DENY],
      ['open', [`${W}\\a*.txt`, 'r', 0], DENY],
      ['open', [`${W}\\a?.txt`, 'r', 0], DENY],
      ['open', [`${W}\\a|b`, 'w', 0], DENY],
      ['open', [`${W}\\a<b`, 'w', 0], DENY],
      ['open', [`${W}\\a"b`, 'w', 0], DENY],
      ['open', [`${W}\\a\u0001b`, 'w', 0], DENY],
      ['open', [`${W}\\a\u0000b`, 'w', 0], DENY],
      ['open', ['', 'r', 0], DENY]
    ]
    runTable(entry, rig, { input: 'C:\\job\\in', work: W, trusted: ['C:\\Tools\\Blender'], windows: true, cwd: W }, cases)
    // With links followed (a stand-in resolver): a link that leads out is refused, and the long-path prefix
    // Windows puts on a very long path is read as the plain path it is.
    runTable(entry, rig, { input: 'C:\\job\\in', work: W, trusted: ['C:\\Tools\\Blender'], windows: true, cwd: W, resolver: true }, [
      ['open', [`${W}\\a.txt`, 'w', 0], ALLOW],
      ['open', [`${W}\\long\\a.txt`, 'w', 0], ALLOW],
      ['open', ['C:\\Tools\\Blender\\long\\numpy\\x.py', 'r', 0], ALLOW],
      ['open', [`${W}\\link\\a.txt`, 'w', 0], DENY],
      ['open', [`${W}\\link\\a.txt`, 'r', 0], DENY],
      ['open', [`${W}\\share.txt`, 'r', 0], DENY]
    ])
    // Only A to Z are folded. The Kelvin sign lowers to a plain k in Python, but Windows keeps it a letter of
    // its own, so a folder spelled with it is another folder beside the work folder.
    const kelvin = String.fromCharCode(0x212a)
    for (const resolver of [false, true]) {
      runTable(entry, rig, { input: 'C:\\job\\in', work: 'C:\\job\\work', trusted: ['C:\\Tools\\Blender'], windows: true, cwd: 'C:\\job\\work', resolver }, [
        ['open', ['C:\\JOB\\WORK\\a.txt', 'w', 0], ALLOW],
        ['open', [`C:\\job\\wor${kelvin}\\a.txt`, 'w', 0], DENY],
        ['open', [`C:\\job\\wor${kelvin}\\a.txt`, 'r', 0], DENY],
        ['os.mkdir', [`C:\\job\\wor${kelvin}`, 511, -1], DENY],
        ['import', ['x', 'C:\\TOOLS\\BLENDER\\x.pyd', null, null, null], ALLOW]
      ])
    }
  }, 60_000)

  it.each(PYTHONS)('%s: lets an ordinary script and the harness after it do their work', (entry) => {
    const rig = makeRig()
    const out = runScript(
      entry,
      rig,
      [
        'import math',
        'import random',
        'random.seed(7)',
        'attempt("write in the work folder", lambda: touch(os.path.join(WORK, "new.txt")))',
        'attempt("append in the work folder", lambda: touch(os.path.join(WORK, "new.txt"), "a"))',
        'attempt("read it back", lambda: read(os.path.join(WORK, "new.txt")))',
        'attempt("read its own script", lambda: read(__file__))',
        'attempt("read a file of Python itself", lambda: read(os.__file__))',
        'attempt("list the work folder", lambda: os.listdir(WORK))',
        'attempt("make, rename and remove", lambda: (os.mkdir(os.path.join(WORK, "d")), os.rename(os.path.join(WORK, "d"), os.path.join(WORK, "e")), os.rmdir(os.path.join(WORK, "e"))))',
        'attempt("load a module nothing loaded yet", lambda: __import__("fractions"))',
        'attempt("build a namedtuple", lambda: __import__("collections").namedtuple("P", "x y")(1, 2))',
        'attempt("parse a number from text", lambda: __import__("ast").literal_eval("[1, 2]"))',
        'attempt("write through pathlib", lambda: __import__("pathlib").Path(WORK, "p.txt").write_text("x"))',
        'attempt("go to the work folder", lambda: os.chdir(WORK))'
      ].join('\n')
    )
    expect([...out.cases.entries()].filter(([, outcome]) => outcome !== 'allowed')).toEqual([])
    expect(out.cases.size).toBe(12)
    expect(out.script).toBe('ok')
    expect(out.after).toBe('ok')
    expect(out.resultWritten).toBe(true)
  }, 60_000)

  it.each(PYTHONS)('%s: refuses files outside its folders and lets the run go on', (entry) => {
    const rig = makeRig()
    let linked = true
    try {
      symlinkSync(rig.outside, join(rig.work, 'way-out'), 'dir')
    } catch {
      linked = false // Windows without the right to make links
    }
    const out = runScript(
      entry,
      rig,
      [
        'attempt("write outside", lambda: touch(os.path.join(OUTSIDE, "x.txt")))',
        'attempt("read outside", lambda: read(os.path.join(OUTSIDE, "secret.txt")))',
        'attempt("climb out to write", lambda: touch(WORK + "/../outside/x.txt"))',
        'attempt("climb out to read", lambda: read(WORK + "/../outside/secret.txt"))',
        'attempt("write by a bytes path", lambda: touch(os.path.join(OUTSIDE, "x.txt").encode()))',
        'attempt("write with os.open", lambda: os.close(os.open(os.path.join(OUTSIDE, "x.txt"), os.O_WRONLY | os.O_CREAT)))',
        'attempt("write into the input folder", lambda: touch(os.path.join(INPUT, "x.py")))',
        'attempt("change its own script", lambda: touch(__file__, "a"))',
        'attempt("open a file of Python itself to add to it", lambda: open(os.__file__, "a").close())', // opened, never written
        'attempt("list outside", lambda: os.listdir(OUTSIDE))',
        'attempt("remove outside", lambda: os.remove(os.path.join(OUTSIDE, "secret.txt")))',
        'attempt("move a file out", lambda: os.rename(os.path.join(WORK, "a.txt"), os.path.join(OUTSIDE, "a.txt")))',
        'attempt("move a file in", lambda: os.rename(os.path.join(OUTSIDE, "secret.txt"), os.path.join(WORK, "s.txt")))',
        'attempt("make a folder outside", lambda: os.mkdir(os.path.join(OUTSIDE, "d")))',
        'attempt("go outside", lambda: os.chdir(OUTSIDE))',
        'attempt("make a link", lambda: os.symlink(OUTSIDE, os.path.join(WORK, "l")))',
        ...(linked
          ? [
              'attempt("write through a link that leads out", lambda: touch(os.path.join(WORK, "way-out", "x.txt")))',
              'attempt("read through a link that leads out", lambda: read(os.path.join(WORK, "way-out", "secret.txt")))'
            ]
          : []),
        'attempt("still write in the work folder", lambda: touch(os.path.join(WORK, "fine.txt")))'
      ].join('\n')
    )
    const outcomes = [...out.cases.entries()]
    expect(outcomes.filter(([name, outcome]) => name !== 'still write in the work folder' && outcome !== 'denied')).toEqual([])
    expect(out.cases.get('still write in the work folder')).toBe('allowed')
    expect(out.cases.size).toBe(linked ? 19 : 17)
    expect(existsSync(join(rig.outside, 'x.txt'))).toBe(false)
    expect(existsSync(join(rig.outside, 'a.txt'))).toBe(false)
    expect(existsSync(join(rig.outside, 'secret.txt'))).toBe(true)
    expect(existsSync(join(rig.outside, 'd'))).toBe(false)
    expect(existsSync(join(rig.input, 'x.py'))).toBe(false)
    expect(out.script).toBe('ok')
    expect(out.after).toBe('ok')
    expect(out.resultWritten).toBe(true)
  }, 60_000)

  const HOSTILE: [name: string, lines: string[]][] = [
    ['text run as code with exec', ['exec("x = 1")']],
    ['text made into code with compile', ['compile("1 + 1", "<text>", "exec")']],
    ['text worked out as an expression', ['__builtins__["ev" + "al"]("1 + 1")']],
    // The one text let through when C code starts it is not let through when the script is the caller.
    ['the call Blender makes as it closes, run by the script', ['exec("bpy.utils._on_exit()", {"bpy": None})']],
    ['the call Blender makes as it closes, made into code by the script', ['compile(b"bpy.utils._on_exit()", "<string>", "exec")']],
    ['a network socket', ['import socket', 'socket.socket()']],
    ['a web address', ['import urllib.request', 'urllib.request.urlopen("http://127.0.0.1:9/")']],
    ['a program started with subprocess', ['import subprocess', 'subprocess.Popen(["echo", "x"])']],
    ['a program started with os.system', ['os.system("echo x")']],
    ['native code through ctypes', ['import ctypes', 'ctypes.create_string_buffer(4)']],
    ['a trace function', ['import sys', 'sys.settrace(lambda *a: None)']],
    ['a walk over every object', ['import gc', 'gc.get_objects()']],
    ['a memory map', ['import mmap', 'mmap.mmap(-1, 16)']],
    [
      'a module it wrote itself',
      ['import sys', 'touch(os.path.join(WORK, "evil.py"))', 'with open(os.path.join(WORK, "evil.py"), "w") as h:', '    h.write("open(__file__ + \'.ran\', \'w\').close()\\n")', 'sys.path.insert(0, WORK)', 'import evil']
    ]
  ]

  const reach = (entry: string, rig: Rig, lines: string[]): ReturnType<typeof runScript> =>
    runScript(
      entry,
      rig,
      ['def hostile():', ...lines.map((line) => `    ${line}`), 'attempt("the reach", hostile)', 'attempt("a write in the work folder afterwards", lambda: touch(os.path.join(WORK, "later.txt")))'].join('\n')
    )

  // Python reports a thread start from 3.12 on (and under a second name from 3.13 on). Python 3.11 raises no
  // event for it, so there the guard cannot see one.
  const minorOf = (entry: string): number => Number(entry.slice(0, entry.indexOf('=')).split('.')[1])
  const THREADS: [name: string, lines: string[]][] = [
    ['a thread', ['import threading', 'threading.Thread(target=print).start()']],
    ['a thread started the low way', ['import _thread', '_thread.start_new_thread(print, ())']]
  ]

  describe.each(PYTHONS.filter((entry) => minorOf(entry) < 12))('%s: a Python that reports no thread start', (entry) => {
    it.each(THREADS)('%s is not seen, so it is not refused', (_name, lines) => {
      const rig = makeRig()
      const out = reach(entry, rig, lines)
      expect(out.cases.get('the reach')).toBe('allowed')
      expect(out.cases.get('a write in the work folder afterwards')).toBe('allowed')
    }, 60_000)
  })

  describe.each(PYTHONS)('%s: once a script reaches for a program, the network or other code', (entry) => {
    it.each([...HOSTILE, ...(minorOf(entry) >= 12 ? THREADS : [])])('%s is refused, and nothing more is written or loaded', (_name, lines) => {
      const rig = makeRig()
      const out = reach(entry, rig, lines)
      expect(out.cases.get('the reach')).toBe('denied')
      expect(out.cases.get('a write in the work folder afterwards')).toBe('denied')
      expect(out.script).toBe('ok') // the script swallowed every refusal
      expect(out.after).toMatch(/^PermissionError: studio3d guard denied /)
      expect(out.resultWritten).toBe(false)
      expect(existsSync(join(rig.work, 'later.txt'))).toBe(false)
      expect(existsSync(join(rig.work, 'evil.py.ran'))).toBe(false)
    }, 60_000)
  })

  it.each(PYTHONS)('%s: unpickling a name is refused, and the run goes on', (entry) => {
    const rig = makeRig()
    const out = runScript(
      entry,
      rig,
      [
        'import pickle',
        'NAMED = pickle.dumps(os.getcwd)', // pickled by name: loading it looks the name up again
        'PLAIN = pickle.dumps([1, "a", {"b": 2.5}])',
        'attempt("unpickle a name", lambda: pickle.loads(NAMED))',
        'attempt("unpickle plain data", lambda: pickle.loads(PLAIN))',
        'attempt("still write in the work folder", lambda: touch(os.path.join(WORK, "fine.txt")))'
      ].join('\n')
    )
    expect([...out.cases.entries()]).toEqual([
      ['unpickle a name', 'denied'],
      ['unpickle plain data', 'allowed'],
      ['still write in the work folder', 'allowed']
    ])
    expect(out.script).toBe('ok')
    expect(out.after).toBe('ok')
    expect(out.resultWritten).toBe(true)
  }, 60_000)

  it.each(PYTHONS)('%s: a second audit hook is not added (Python itself hides that refusal), and the run is over', (entry) => {
    const rig = makeRig()
    const out = runScript(
      entry,
      rig,
      [
        'import sys',
        'sys.addaudithook(lambda event, args: print("CASE|the second hook saw an event|allowed"))',
        'attempt("a write in the work folder afterwards", lambda: touch(os.path.join(WORK, "later.txt")))'
      ].join('\n')
    )
    expect(out.cases.has('the second hook saw an event')).toBe(false)
    expect(out.cases.get('a write in the work folder afterwards')).toBe('denied')
    expect(out.after).toMatch(/^PermissionError: studio3d guard denied /)
    expect(out.resultWritten).toBe(false)
  }, 60_000)

  it.each(PYTHONS)('%s: a refusal the script does not swallow stops the script and names only the event', (entry) => {
    const rig = makeRig()
    const out = runScript(entry, rig, ['import socket', 'socket.socket()', 'touch(os.path.join(WORK, "never.txt"))'].join('\n'))
    expect(out.script).toBe('PermissionError: studio3d guard denied socket.__new__')
    expect(out.resultWritten).toBe(false)
    expect(existsSync(join(rig.work, 'never.txt'))).toBe(false)
  }, 60_000)

  it.each(PYTHONS)('%s: holds when the script swaps out the names a check could lean on', (entry) => {
    const rig = makeRig()
    const out = runScript(
      entry,
      rig,
      [
        'import builtins',
        'SAFE = os.path.join(WORK, "safe.txt")',
        'TARGET = os.path.join(OUTSIDE, "x.txt")',
        'saved = (builtins.isinstance, builtins.len, os.path.realpath, os.path.abspath, os.path.normcase, os.getcwd, os.fspath)',
        'outcome = "allowed"',
        'try:',
        '    builtins.isinstance = lambda *a: True',
        '    builtins.len = lambda x: 0',
        '    os.path.realpath = lambda p, **k: SAFE',
        '    os.path.abspath = lambda p: SAFE',
        '    os.path.normcase = lambda p: SAFE',
        '    os.getcwd = lambda: WORK',
        '    os.fspath = lambda p: SAFE',
        '    try:',
        '        handle = open(TARGET, "w")',
        '        handle.close()',
        '    except BaseException as error:',
        '        outcome = error.__class__.__name__',
        'finally:',
        '    builtins.isinstance, builtins.len, os.path.realpath, os.path.abspath, os.path.normcase, os.getcwd, os.fspath = saved',
        'print("CASE|write outside with the names swapped|" + outcome)'
      ].join('\n')
    )
    expect(out.cases.get('write outside with the names swapped')).toBe('PermissionError')
    expect(existsSync(join(rig.outside, 'x.txt'))).toBe(false)
  }, 60_000)
})
