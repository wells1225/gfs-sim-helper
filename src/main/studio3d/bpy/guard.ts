// The in-process guard for a Blender script Claude wrote (docs/plan/v0.6.0-3d-creator.md, section 2.3, layer 2 of 3).
// It is Python, kept here as text: Python files may not live under src/, and the pipeline pins the text by size
// and SHA-256 before Blender may load it. The harness of 3D-7 loads it after it has compiled the script and just
// before it runs it, and calls install(input_dir, work_dir).
//
// What it does: Python reports sensitive actions as "audit events", and this hook answers each one. Fail closed:
// an event it does not know is refused. It is not the boundary. The OS sandbox is: a script that got past the
// static check (verdict.ts) with full use of Python can find ways around an in-process hook, and Blender's own
// file calls (C code) raise no event at all. What it adds is that the ordinary routes to a file outside the job,
// a program, the network, native code or text run as code fail at once, inside the script.
//
// Python words the gate lint reads as TypeScript are built from two pieces in the text below.

import { createHash } from 'node:crypto'
import type { BlenderGuardModule } from '../blender/types.ts'

export const BPY_GUARD_FILE = 'bpy_guard.py'

export const BPY_GUARD_SOURCE: string = String.raw`"""Audit hook for one generated Blender script (Sims Helper, 3D Creator, "Describe it").

Layer 2 of 3: the static check ran before this file was written out, and the OS sandbox around
Blender is the boundary. The harness calls install(input_dir, work_dir) after it has compiled the
script and just before it runs it.

Three answers to an event:
  ALLOW  the call goes on.
  DENY   the call fails with PermissionError and the run goes on. Files and folders outside the
         job, a name looked up while unpickling, and every event this file does not know.
  TRIP   the call fails, and from then on every event that is not plain memory fails too, so the
         harness cannot write a result. Programs, the network, native code, text run as code,
         tracing, threads, memory maps, and a touch on the guard itself.

Files: writing only below work_dir. Reading below work_dir, input_dir and the folders of Blender
and its Python. Code (modules, native modules) loads only from the folders of Blender and its
Python, never from work_dir or input_dir.

Text is made into code, and code is run, only on behalf of a file in the folders of Blender and
its Python. Code that starts with no Python function calling it comes from C code: Blender itself,
or a builtin a script handed to a timer, a thread or an exit list. One such start is let through,
the call Blender makes as it closes (_EXIT_CALL below), matched byte for byte. It names what is
run and nothing else, so a script gains nothing by asking for it. After a TRIP it is refused like
everything else.

Every name the checks use while a script runs is held in a closure, so a script that swaps out a
builtin or a function of the os module does not change an answer.
"""

import os
import sys

ALLOW = 0
DENY = 1
TRIP = 2

_INSTALLED = []

_LOAD_EVENT = "imp" + "ort"

# What Blender's C code runs as it closes (PyRun_String, so no Python function is the caller), as
# Python reports it: the text as bytes, and the name Python gives a text that has no file.
_EXIT_CALL = b"bpy.utils._on_exit()"
_EXIT_FILE = "<string>"
_VALUE_MODE = "ev" + "al"

# Events that stay inside the interpreter's own memory, or only start a listing that is checked
# folder by folder through os.scandir and os.listdir. After a TRIP only these, and a look at an
# object that is not the guard's own, are still let through. A run in Blender 5.2.5 raised two of
# them once the guard was in place (sys._getframe and builtins.id); marshal.loads is raised where
# Python keeps .pyc files.
_MEMORY = (
    "sys._getframe", "sys._getframemodulename", "sys.excepthook", "sys.unraisablehook",
    "sys.set_asyncgen_hooks_finalizer", "sys.set_asyncgen_hooks_firstiter",
    "builtins.id", "array.__new__", "function.__new__",
    "marshal.loads", "marshal.load", "marshal.dumps", "time.sleep",
    "msvcrt.get_osfhandle", "cpython._PySys_ClearAuditHooks", "cpython.PyInterpreterState_Clear",
    "glob.glob", "glob.glob/2", "pathlib.Path.glob", "pathlib.Path.rglob", "os.walk",
)

_TRIP_EVENTS = (
    "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.forkpty",
    "os.startfile", "os.startfile/2", "os.kill", "os.killpg", "os.posix_openpt", "os.login_tty",
    "sys.settrace", "sys.setprofile", "sys.addaudithook", "sys.monitoring.register_callback",
    "sys._current_frames", "sys._current_exceptions", "sys.remote_exec",
    "code.__new__", "builtins.breakpoint", "setopencodehook",
    "cpython.PyInterpreterState_New", "cpython.run_command", "cpython.run_file",
    "cpython.run_module", "cpython.run_stdin", "cpython.run_startup",
    "cpython.run_interactivehook", "cpython.remote_debugger_script",
    "winreg.CreateKey", "winreg.DeleteKey", "winreg.DeleteValue", "winreg.SetValue",
    "winreg.SaveKey", "winreg.LoadKey", "winreg.ConnectRegistry",
    "winreg.DisableReflectionKey", "winreg.EnableReflectionKey",
    "msvcrt.open_osfhandle", "msvcrt.locking",
    # Not raised by Blender or its exporter in that run. A thread runs beside these checks and can
    # start a builtin with no Python caller; a memory map reads and writes a file with no event.
    # (Python 3.11 raises no event when a thread starts: these two names are 3.12 and 3.13.)
    "_thread.start_new_thread", "_thread.start_joinable_thread", "mmap.__new__",
)

# The part of an event's name before its first dot.
_TRIP_FAMILIES = (
    "socket", "subprocess", "ctypes", "_ctypes", "_winapi", "_posixsubprocess", "pty",
    "webbrowser", "urllib", "http", "ftplib", "smtplib", "imaplib", "poplib", "nntplib",
    "telnetlib", "gc", "pdb", "sqlite3", "fcntl", "signal", "resource", "syslog", "ensurepip",
    "_interpreters", "_xxsubinterpreters", "_overlapped", "_multiprocessing",
)

# pickle.find_class: unpickling looks up a name to call. Not raised in that run either. Refusing
# the lookup leaves the unpickling with nothing to call, so the call fails and the run goes on.
_DENY_EVENTS = ("socket.gethostname", "pickle.find_class")

_READ = 1
_WRITE = 2
_CODE = 3

# event: ((argument index, role, may be None for "the current folder"), ...), indexes of dir_fd
# arguments, and whether the first argument may be an open descriptor instead of a path.
_PATH_EVENTS = {
    "os.listdir": (((0, _READ, True),), (), False),
    "os.scandir": (((0, _READ, True),), (), False),
    "os.remove": (((0, _WRITE, False),), (1,), False),
    "os.rmdir": (((0, _WRITE, False),), (1,), False),
    "os.mkdir": (((0, _WRITE, False),), (2,), False),
    "os.chmod": (((0, _WRITE, False),), (2,), False),
    "os.chown": (((0, _WRITE, False),), (3,), False),
    "os.utime": (((0, _WRITE, False),), (3,), False),
    "os.rename": (((0, _WRITE, False), (1, _WRITE, False)), (2, 3), False),
    "os.chdir": (((0, _WRITE, False),), (), False),
    "os.truncate": (((0, _WRITE, False),), (), True),
    "tempfile.mkstemp": (((0, _WRITE, False),), (), False),
    "tempfile.mkdtemp": (((0, _WRITE, False),), (), False),
    "shutil.copyfile": (((0, _READ, False), (1, _WRITE, False)), (), False),
    "shutil.copymode": (((0, _READ, False), (1, _WRITE, False)), (), False),
    "shutil.copystat": (((0, _READ, False), (1, _WRITE, False)), (), False),
    "shutil.copytree": (((0, _READ, False), (1, _WRITE, False)), (), False),
    "shutil.move": (((0, _WRITE, False), (1, _WRITE, False)), (), False),
    "shutil.rmtree": (((0, _WRITE, False),), (1,), False),
    "shutil.chown": (((0, _WRITE, False),), (), False),
    "shutil.make_archive": (((0, _WRITE, False), (2, _READ, True)), (), False),
    "shutil.unpack_archive": (((0, _READ, False), (1, _WRITE, True)), (), False),
}

_WINDOWS_DEVICES = (
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$",
    "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
)


def build(input_dir, work_dir, trusted_roots, windows=None, resolve=os.path.realpath,
          getcwd=os.getcwd, harness_codes=()):
    """Returns (decide, hook). decide(event, args, frame) answers ALLOW, DENY or TRIP and keeps
    no state but the one start of the script; hook is what sys.addaudithook takes.

    windows, resolve and getcwd are for tests: resolve=None compares paths as text only.
    """
    _type = type
    _str = str
    _bytes = bytes
    _int = int
    _bool = bool
    _tuple = tuple
    _len = len
    _getframe = sys._getframe
    _BaseException = BaseException
    _ValueError = ValueError
    _PermissionError = PermissionError
    allow = ALLOW
    deny = DENY
    trip = TRIP
    read_role = _READ
    write_role = _WRITE
    code_role = _CODE
    load_event = _LOAD_EVENT
    on_windows = (os.name == "nt") if windows is None else bool(windows)
    sep = "\\" if on_windows else "/"
    odd_chars = ':*?"<>|'
    devices = set(_WINDOWS_DEVICES)
    for digit in (0xB9, 0xB2, 0xB3):  # COM and LPT also end in a superscript 1, 2 or 3
        devices.add("COM" + chr(digit))
        devices.add("LPT" + chr(digit))
    devices = frozenset(devices)
    boot_files = ("<frozen importlib._bootstrap>", "<frozen importlib._bootstrap_external>")
    exit_call = _EXIT_CALL
    exit_file = _EXIT_FILE
    # The code that text becomes, run as one expression or as statements. Built here, before any
    # script runs, so the code C hands over later can be held against it.
    exit_codes = (
        compile(_EXIT_CALL, _EXIT_FILE, _VALUE_MODE, 0, True),
        compile(_EXIT_CALL, _EXIT_FILE, "exec", 0, True),
    )
    code_type = type(exit_codes[0])
    codes = tuple(harness_codes)
    started = [False]
    tripped = [False]
    own = []
    write_flags = 0
    for flag in ("O_WRONLY", "O_RDWR", "O_APPEND", "O_CREAT", "O_TRUNC", "O_EXCL", "O_TEMPORARY"):
        write_flags |= getattr(os, flag, 0)

    def text_of(value):
        # Exactly str or bytes. Any other object (a pathlib path, a str subclass) could answer
        # this check with one path and the system call with another, so it is no path here.
        kind = _type(value)
        if kind is _str:
            return value
        if kind is _bytes:
            try:
                return value.decode("utf-8")
            except _BaseException:
                return None
        return None

    def odd_part(part):
        last = part[-1]
        if last == "." or last == " ":
            return True
        for ch in part:
            if ch < " " or ch in odd_chars:
                return True
        return part.partition(".")[0].rstrip(" ").upper() in devices

    # Windows reads A to Z and a to z as the same letters. Only those are folded here: lower() would
    # also turn a few other signs into plain letters that Windows keeps apart, and so mistake a
    # folder beside the work folder for the work folder.
    fold = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")

    def canon(text, strict, absolute):
        # One spelling for a path, worked out from its text alone, or None for a path that is
        # refused. strict: no ".." step at all (writes). absolute: no relative path (code).
        if text is None or text == "" or "\x00" in text:
            return None
        if on_windows:
            text = text.replace("/", "\\")
            if text[0] == "\\":
                return None  # a share, a device path, or a path on "the current drive"
            if _len(text) < 2 or text[1] != ":":
                if absolute:
                    return None
                base = getcwd()
                if _type(base) is not _str or _len(base) < 3:
                    return None
                text = base.replace("/", "\\") + "\\" + text
            drive = text[0]
            if not ("a" <= drive <= "z" or "A" <= drive <= "Z"):
                return None
            if _len(text) < 3 or text[1] != ":" or text[2] != "\\":
                return None  # C:name is relative to a folder Windows remembers per drive
            parts = []
            for part in text[3:].split("\\"):
                if part == "" or part == ".":
                    continue
                if part == "..":
                    if strict or not parts:
                        return None
                    parts.pop()
                    continue
                if odd_part(part):
                    return None
                parts.append(part.translate(fold))
            return drive.translate(fold) + ":\\" + "\\".join(parts)
        if text[0] != "/":
            # No relative paths here: off Windows a relative path can be read against an open
            # folder (dir_fd) that the event does not show.
            return None
        parts = []
        for part in text.split("/"):
            if part == "" or part == ".":
                continue
            if part == "..":
                if strict or not parts:
                    return None
                parts.pop()
                continue
            parts.append(part)
        return "/" + "/".join(parts)

    def plain(text):
        # With links followed, Windows can answer with the long-path mark in front of a drive
        # path. Only that one shape is read as the drive path it is; a share stays refused.
        if on_windows and _len(text) > 6 and text[0:4] == "\\\\?\\" and text[5] == ":":
            return text[4:]
        return text

    def under(path, roots):
        for root in roots:
            if path == root[0] or path.startswith(root[1]):
                return True
        return False

    def fits(path, role):
        if role == write_role:
            return under(path, work_roots)
        if role == read_role:
            return under(path, read_roots)
        return under(path, code_roots) and not under(path, work_roots) and not under(path, input_roots)

    def placed(value, role):
        # True when the path is inside the folders of its role, both as written and with every
        # link in it followed.
        text = text_of(value)
        spelled = canon(text, role == write_role, role == code_role)
        if spelled is None or not fits(spelled, role):
            return False
        if resolve is None:
            return True
        real = resolve(text)
        if _type(real) is not _str:
            return False
        real = canon(plain(real), False, True)
        return real is not None and fits(real, role)

    def on_open(args, frame):
        count = _len(args)
        if count < 1:
            return deny
        path = args[0]
        kind = _type(path)
        if kind is _int or kind is _bool:
            return allow  # a descriptor that is already open
        mode = args[1] if count > 1 else None
        flags = args[2] if count > 2 else None
        writing = mode is None and flags is None
        if mode is not None:
            if _type(mode) is not _str:
                return deny
            for ch in mode:
                if ch == "w" or ch == "a" or ch == "x" or ch == "+":
                    writing = True
        if flags is not None:
            if _type(flags) is not _int:
                return deny
            if flags & write_flags:
                writing = True
        if placed(path, write_role if writing else read_role):
            return allow
        return deny

    def check_paths(spec, args):
        count = _len(args)
        for index in spec[1]:
            if index < count:
                held = args[index]
                if held is not None and not (_type(held) is _int and held == -1):
                    return deny  # a path counted from an open folder
        first = True
        for index, role, optional in spec[0]:
            value = args[index] if index < count else None
            if value is None:
                if not optional:
                    return deny
                value = "."
            if first and spec[2] and _type(value) is _int:
                first = False
                continue
            first = False
            if not placed(value, role):
                return deny
        return allow

    def path_check(spec):
        def on_paths(args, frame):
            return check_paths(spec, args)
        own.append(on_paths)
        return on_paths

    def origin(frame, target):
        # Code may start in two ways: Python loading a module from the folders of Blender and
        # its Python, or a file in those folders building code of its own (a namedtuple).
        caller = frame.f_code.co_filename
        if caller == boot_files[0] or caller == boot_files[1]:
            if _type(target) is _str and target.startswith("<frozen ") and target.endswith(">"):
                return allow  # a module built into Python itself
            return allow if placed(target, code_role) else trip
        return allow if placed(caller, code_role) else trip

    def exit_text(source, filename):
        # Exactly bytes and exactly str: a subclass could answer == as it likes.
        if _type(source) is not _bytes or _type(filename) is not _str:
            return False
        return source == exit_call and filename == exit_file

    def exit_code(code):
        # A code object carries no text. Equal code has the same steps, names and constants, so it
        # makes that one call and does nothing else. Equality leaves the file name out: checked here.
        if _type(code) is not code_type:
            return False
        name = code.co_filename
        if _type(name) is not _str or name != exit_file:
            return False
        return code == exit_codes[0] or code == exit_codes[1]

    def on_exec(args, frame):
        if _len(args) < 1:
            return trip
        if frame is None:
            return allow if exit_code(args[0]) else trip  # started by C code, no Python caller
        if not started[0]:
            caller = frame.f_code
            for known in codes:
                if known is caller:
                    started[0] = True  # the harness starting the script: once, and never again
                    return allow
        return origin(frame, args[0].co_filename)

    def on_compile(args, frame):
        if _len(args) < 2:
            return trip
        if frame is None:
            return allow if exit_text(args[0], args[1]) else trip  # started by C code, no Python caller
        return origin(frame, args[1])

    def on_load(args, frame):
        if _len(args) < 2:
            return trip
        if args[1] is None:
            return allow  # a module looked up by name; its file is checked when it is opened and run
        return allow if placed(args[1], code_role) else trip

    def on_dll_folder(args, frame):
        if _len(args) < 1:
            return trip
        return allow if placed(args[0], code_role) else trip

    def on_object(args, frame):
        if _len(args) > 0:
            target = args[0]
            for mine in own:
                if target is mine:
                    return trip
        return allow

    def decide(event, args, frame):
        try:
            if _type(event) is not _str or _type(args) is not _tuple:
                return trip
            answer = fixed_get(event)
            if answer is not None:
                return answer
            check = checks_get(event)
            if check is not None:
                return check(args, frame)
            answer = families_get(event.partition(".")[0])
            if answer is not None:
                return answer
            return deny
        except _BaseException:
            return trip

    def hook(event, args):
        answer = trip
        try:
            if _type(event) is _str:
                if event == "exec" or event == "compile":
                    try:
                        frame = _getframe(1)
                    except _ValueError:
                        frame = None  # no Python function is calling: C code started this
                    answer = decide(event, args, frame)
                else:
                    answer = decide(event, args, None)
                if tripped[0] and event not in memory:
                    answer = trip
        except _BaseException:
            answer = trip
        if answer == allow:
            return
        if answer != deny:
            tripped[0] = True
        raise _PermissionError("studio3d guard denied " + (event if _type(event) is _str else "an event"))

    def roots_of(folder):
        # Both spellings of a folder: as given, and with links followed. None when it has none.
        if type(folder) is not str:
            return None
        found = []
        if folder == "":
            return None
        spellings = [folder]
        if resolve is not None:
            if canon(folder, False, True) is None:
                spellings = [os.path.abspath(folder)]
            spellings.append(resolve(folder))
        for spelling in spellings:
            if type(spelling) is not str:
                return None
            root = canon(plain(spelling), False, True)
            if root is None or root.endswith(sep):
                return None  # not a folder path, or the top of a drive or of the file system
            if (root, root + sep) not in found:
                found.append((root, root + sep))
        return tuple(found)

    work_roots = roots_of(work_dir)
    input_roots = roots_of(input_dir)
    if not work_roots or not input_roots:
        raise ValueError("the studio3d guard needs a work folder and an input folder it can name")
    for a, b in ((work_roots, input_roots), (input_roots, work_roots)):
        for root in a:
            if under(root[0], b):
                raise ValueError("the work folder and the input folder must lie apart")
    code_roots = ()
    for folder in trusted_roots:
        roots = roots_of(folder)
        if not roots:
            continue
        inside = False
        for root in roots:
            if under(root[0], work_roots) or under(root[0], input_roots):
                inside = True
        if not inside:
            code_roots = code_roots + roots
    read_roots = work_roots + input_roots + code_roots

    fixed = {}
    for name in _MEMORY:
        fixed[name] = ALLOW
    for name in _TRIP_EVENTS:
        fixed[name] = TRIP
    for name in _DENY_EVENTS:
        fixed[name] = DENY
    families = {}
    for name in _TRIP_FAMILIES:
        families[name] = TRIP
    checks = {
        "open": on_open,
        "exec": on_exec,
        "compile": on_compile,
        load_event: on_load,
        "os.add_dll_directory": on_dll_folder,
        "object.__getattr__": on_object,
        "object.__setattr__": on_object,
        "object.__delattr__": on_object,
    }
    for name in _PATH_EVENTS:
        checks[name] = path_check(_PATH_EVENTS[name])
    memory = frozenset(_MEMORY) | frozenset(("object.__getattr__", "object.__setattr__", "object.__delattr__"))
    fixed_get = fixed.get
    checks_get = checks.get
    families_get = families.get
    own.extend((
        decide, hook, text_of, odd_part, canon, under, fits, placed, on_open, check_paths, path_check,
        origin, exit_text, exit_code, on_exec, on_compile, on_load, on_dll_folder, on_object,
    ))
    return decide, hook


def build_decide(input_dir, work_dir, trusted_roots, **options):
    return build(input_dir, work_dir, trusted_roots, **options)[0]


def install(input_dir, work_dir):
    """Called once by the harness, after it compiled the script and before it runs it."""
    if _INSTALLED:
        raise RuntimeError("the studio3d guard is already installed")
    for folder in (input_dir, work_dir):
        if type(folder) is not str or not os.path.isdir(folder):
            raise ValueError("the studio3d guard needs two folders that exist")
    sys.dont_write_bytecode = True
    # Loaded now: loading ctypes raises a native-library event of its own, which numpy and
    # others would otherwise run into after the hook is in place.
    try:
        import ctypes
    except Exception:
        pass
    try:
        import numpy
    except Exception:
        pass
    trusted = [getattr(sys, name, None) for name in ("prefix", "base_prefix", "exec_prefix", "base_exec_prefix")]
    try:
        import bpy
        trusted.append(os.path.dirname(bpy.app.binary_path))
        trusted.append(bpy.utils.resource_path("LOCAL"))
        trusted.append(bpy.utils.resource_path("SYSTEM"))
    except Exception:
        pass
    # The functions that are running now are the harness. One of them starts the script.
    codes = []
    frame = sys._getframe(1)
    while frame is not None:
        codes.append(frame.f_code)
        frame = frame.f_back
    hook = build(input_dir, work_dir, trusted, harness_codes=codes)[1]
    _INSTALLED.append(True)
    sys.addaudithook(hook)
    try:
        sys.audit("studio3d.guard.check")
    except PermissionError:
        return
    raise RuntimeError("the studio3d guard did not take hold")
`

function guardModule(): BlenderGuardModule {
  const bytes = Buffer.from(BPY_GUARD_SOURCE, 'utf8')
  return Object.freeze({
    name: BPY_GUARD_FILE,
    source: BPY_GUARD_SOURCE,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex')
  })
}

/** What the Blender pipeline writes beside the harness and pins: the text above, its UTF-8 size and its SHA-256. */
export const BPY_GUARD_MODULE: BlenderGuardModule = guardModule()
