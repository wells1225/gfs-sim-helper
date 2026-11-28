// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  type SafetyCheckResult,
  type SafetyViolationCode,
  validateArchiveEntryPath,
  validatePythonModFiles,
  validateTuningXmlFiles
} from './safety-validator.ts'

const raw = String.raw

function codes(result: SafetyCheckResult): SafetyViolationCode[] {
  return result.ok ? [] : [...new Set(result.violations.map((violation) => violation.code))].sort()
}

function details(result: SafetyCheckResult): string[] {
  return result.ok ? [] : result.violations.map((violation) => violation.detail)
}

function py(source: string, path = 'lila_mod.py'): SafetyCheckResult {
  return validatePythonModFiles([{ path, source }])
}

function xml(text: string, path = 'tuning/faster_homework.xml'): SafetyCheckResult {
  return validateTuningXmlFiles([{ path, xml: text }])
}

function expectPasses(result: SafetyCheckResult): void {
  expect(result.ok ? [] : result.violations).toEqual([])
}

function expectBlocked(result: SafetyCheckResult, code: SafetyViolationCode): void {
  expect(result.ok).toBe(false)
  expect(codes(result)).toContain(code)
}

const CHEAT_MOD = `# -*- coding: utf-8 -*-
"""Adds a cheat that fills the active Sim's needs. Does not open() files or import os."""
import functools
import sims4.commands
import services
from sims4.resources import Types
from sims.sim_info import SimInfo

MOTIVES = ('motive_hunger', 'motive_energy', 'motive_fun')  # eval, exec and __import__ are only words here


@sims4.commands.Command('lila.fill_needs', command_type=sims4.commands.CommandType.Live)
def fill_needs(_connection=None):
    output = sims4.commands.CheatOutput(_connection)
    sim_info = services.active_sim_info()
    if sim_info is None:
        output('No active Sim.')
        return False
    manager = services.get_instance_manager(Types.STATISTIC)
    filled = 0
    for name in MOTIVES:
        stat = manager.get(name)
        if stat is not None:
            sim_info.commodity_tracker.set_value(stat, stat.max_value)
            filled += 1
    output(f'Filled {filled} of {len(MOTIVES)} needs for {sim_info.first_name!r:>10}.')
    return True
`

const INJECTOR_MOD = `import functools
from functools import wraps
import sims4.log
from sims4.tuning.instance_manager import InstanceManager

logger = sims4.log.Logger('LilaMod', default_owner='lila')


def injector(target_function):
    """Wraps new_function around target_function. The caller assigns the result back."""
    def _decorator(new_function):
        @functools.wraps(target_function)
        def _wrapped(*args, **kwargs):
            return new_function(target_function, *args, **kwargs)
        return _wrapped
    return _decorator


@injector(InstanceManager.load_data_into_class_instances)
def _on_tuning_loaded(original, self, *args, **kwargs):
    result = original(self, *args, **kwargs)
    try:
        for key, cls in self.types.items():
            if cls.__name__ == 'trait_Active':
                logger.info('found {}', key)
    except Exception as error:
        logger.exception('lila mod failed: {}', error)
    return result


InstanceManager.load_data_into_class_instances = _on_tuning_loaded
`

const SYNTAX_TOUR = raw`import re
import json, math as m, random
import collections.abc
from typing import (
    Dict,
    List as ListOf,
    Optional,
)
from enum import Enum
from itertools import chain

PATTERN = re.compile(r'^\d+\s*"quoted\"$')
WINDOWS = r'C:\Users\Lila\Documents' '\\' "tail\"s"
BYTES = b'\x00\xff' + Rb'\d'
BIG = 1_000_000 + 0x1F + 0b101 + 0o17 + 1e-5 + 1.5e+3 + 10j + .5 + 5.
TOTAL = BIG + \
    2
LONG = '''triple ' " quotes
import os
open('x')'''
DOC = """also "fine" \""" still inside"""


class Mood(Enum):
    HAPPY = 1
    SAD = 2


class Plan:
    name: str
    extra: Optional[Dict[str, int]] = None

    def __init__(self, name, steps=()):
        self.name = name
        self.steps = [step for step in steps if step > 0]

    def __repr__(self):
        return f"Plan({self.name!r}, {len(self.steps):>{BIG}}, {self.extra or {}})"

    def __eq__(self, other):
        return isinstance(other, Plan) and self.name == other.name


def numbers(limit):
    yield from chain(range(limit), [limit])


def parse(text):
    try:
        return json.loads(text)
    except ValueError as error:
        raise RuntimeError('bad text') from error


def pick(items, default=None):
    squares = {n: n ** 2 for n in items if n % 2 == 0}
    first = 1if items else 0
    return sorted(squares, key=lambda n: -n)[0:1] or [default], first, m.floor(random.random() * 10)
`

describe('validateArchiveEntryPath', () => {
  it.each([
    ['lila_mod.py', '.py'],
    ['lila_mod/__init__.py', '.py'],
    ['lila_mod/helpers/_util2.py', '.py'],
    ['a.py', '.py'],
    ['tuning/faster_homework.xml', '.xml'],
    ['S4_03B33DDF_00000000_D89CB9186B79ACB7.xml', '.xml'],
    ['trait-active.v2.xml', '.xml'],
    [`${'a'.repeat(125)}.py`, '.py']
  ] as const)('accepts %s', (path, ext) => {
    expect(validateArchiveEntryPath(path, ext)).toBeNull()
  })

  it.each([
    ['empty', '', '.py'],
    ['too long', `${'a'.repeat(126)}.py`, '.py'],
    ['a leading slash', '/lila_mod.py', '.py'],
    ['a trailing slash', 'lila_mod.py/', '.py'],
    ['a backslash', 'lila\\mod.py', '.py'],
    ['a parent part', '../evil.py', '.py'],
    ['a parent part in the middle', 'lila/../../evil.py', '.py'],
    ['a dot part', './lila_mod.py', '.py'],
    ['a dot part in the middle', 'lila/./mod.py', '.py'],
    ['an empty part', 'lila//mod.py', '.py'],
    ['a drive letter', 'C:/Users/evil.py', '.py'],
    ['a colon', 'lila:mod.py', '.py'],
    ['an alternate stream', 'mod.py:evil.py', '.py'],
    ['a NUL', 'mod\0.py', '.py'],
    ['a NUL before the ending', 'mod.exe\0.py', '.py'],
    ['a newline', 'mod\n.py', '.py'],
    ['a tab', 'mo\td.py', '.py'],
    ['a space', 'my mod.py', '.py'],
    ['a non-ASCII letter', 'mød.py', '.py'],
    ['a fullwidth dot', 'mod．py', '.py'],
    ['a percent escape', '%2e%2e/evil.py', '.py'],
    ['a pycache folder', '__pycache__/mod.py', '.py'],
    ['a pycache folder in capitals', 'pkg/__PYCACHE__/mod.py', '.py'],
    ['the wrong ending', 'mod.pyc', '.py'],
    ['an ending in capitals', 'mod.PY', '.py'],
    ['a second ending', 'mod.py.exe', '.py'],
    ['a pyd', 'mod.pyd', '.py'],
    ['xml asked as py', 'mod.xml', '.py'],
    ['py asked as xml', 'mod.py', '.xml'],
    ['no name', '.py', '.py'],
    ['no name in a folder', 'pkg/.py', '.py'],
    ['a name starting with a digit', '1mod.py', '.py'],
    ['a hyphen in a Python name', 'my-mod.py', '.py'],
    ['a dot in a Python name', 'my.mod.py', '.py'],
    ['a dot in a package name', 'pkg.v2/mod.py', '.py'],
    ['a keyword', 'import.py', '.py'],
    ['a keyword package', 'class/mod.py', '.py'],
    ['a reserved name', '__main__.py', '.py'],
    ['init as a folder', '__init__/mod.py', '.py'],
    ['a Windows device', 'con.py', '.py'],
    ['a Windows device folder', 'NUL/mod.py', '.py'],
    ['a Windows device with endings', 'aux.v2.xml', '.xml'],
    ['a hidden file', '.hidden.xml', '.xml'],
    ['a part starting with a hyphen', '-rf.xml', '.xml'],
    ['a folder ending in a dot', 'tuning./a.xml', '.xml'],
    ['no xml name', 'tuning/.xml', '.xml']
  ] as const)('refuses %s', (_name, path, ext) => {
    expect(validateArchiveEntryPath(path, ext)).toEqual(expect.any(String))
  })

  it('refuses a path that is not text, and an ending it does not know, without throwing', () => {
    for (const path of [null, undefined, 5, ['a.py'], {}]) {
      expect(validateArchiveEntryPath(path as unknown as string, '.py')).toEqual(expect.any(String))
    }
    expect(validateArchiveEntryPath('mod.exe', '.exe' as '.py')).toEqual(expect.any(String))
    expect(validateArchiveEntryPath('mod', '' as '.py')).toEqual(expect.any(String))
  })
})

describe('Python mods that must pass', () => {
  it('passes a cheat command mod', () => expectPasses(py(CHEAT_MOD)))
  it('passes an injector mod with functools.wraps', () => expectPasses(py(INJECTOR_MOD)))
  it('passes a tour of ordinary Python syntax', () => expectPasses(py(SYNTAX_TOUR)))

  it('passes with Windows line ends and with old Mac line ends', () => {
    expectPasses(py(CHEAT_MOD.replaceAll('\n', '\r\n')))
    expectPasses(py(INJECTOR_MOD.replaceAll('\n', '\r')))
  })

  it('passes a package whose files import each other', () => {
    expectPasses(
      validatePythonModFiles([
        { path: 'lila_mod/__init__.py', source: 'from . import commands\nfrom .helpers import math_bits\nfrom .helpers.math_bits import double\n' },
        { path: 'lila_mod/commands.py', source: 'import sims4.commands\nfrom . import helpers\nfrom .helpers import math_bits as bits\nimport lila_mod.helpers.math_bits\n' },
        { path: 'lila_mod/helpers/__init__.py', source: '' },
        { path: 'lila_mod/helpers/math_bits.py', source: 'from .. import commands\nfrom ..helpers import math_bits\nfrom lila_mod import commands as c\n\ndef double(n):\n    return n * 2\n' }
      ])
    )
  })

  it('passes two top-level files that import each other', () => {
    expectPasses(
      validatePythonModFiles([
        { path: 'lila_main.py', source: 'import lila_util\nfrom lila_util import helper\n' },
        { path: 'lila_util.py', source: 'def helper():\n    return 1\n' }
      ])
    )
  })

  it.each([
    'functools', 'itertools', 'collections', 'collections.abc', 'math', 'random', 're', 'json', 'datetime', 'time',
    'copy', 'enum', 'typing', 'weakref', 'operator', 'heapq', 'bisect', 'string', 'textwrap', 'decimal',
    'fractions', 'statistics', 'uuid', 'hashlib', 'abc', 'contextlib', 'numbers'
  ])('allows the standard module %s', (name) => {
    expectPasses(py(`import ${name}\n`))
  })

  it('refuses dataclasses, which builds methods by running text made from field names', () => {
    expectBlocked(py('import dataclasses\n'), 'import-not-allowed')
    expectBlocked(py('from dataclasses import dataclass, field\n'), 'import-not-allowed')
    expectBlocked(py('from typing import dataclass_transform\nx.asdict()\n'), 'blocked-name')
  })

  it.each([
    'sims4', 'sims4.commands', 'sims4.tuning.tunable', 'sims.sim_info', 'objects', 'interactions.base.super_interaction',
    'buffs', 'traits.traits', 'careers', 'situations', 'services', 'zone', 'clock', 'date_and_time', 'distributor',
    'ui.ui_dialog_notification', 'protocolbuffers', 'event_testing.resolver', 'statistics.commodity', 'tag', 'alarms',
    'small_business', 'sims4.log', 'sims4.resources', 'sims4.tuning.instance_manager', 'sims4.math', 'sims4.localization'
  ])('allows the game module %s', (name) => {
    expectPasses(py(`import ${name}\nfrom ${name} import something\n`))
  })

  it('passes the ordinary imports of a script mod together', () => {
    expectPasses(py('import functools\nimport services\nimport sims4.commands\nimport sims4.log\nfrom sims4.resources import Types\n'))
  })

  it('allows every special name on the allow-list', () => {
    const allowed = [
      '__init__', '__name__', '__all__', '__doc__', '__str__', '__repr__', '__eq__', '__ne__', '__lt__', '__le__',
      '__gt__', '__ge__', '__hash__', '__len__', '__iter__', '__next__', '__contains__', '__getitem__', '__setitem__',
      '__delitem__', '__call__', '__enter__', '__exit__', '__bool__', '__slots__', '__post_init__', '__wrapped__',
      '__qualname__', '__module__', '__version__'
    ]
    expectPasses(py(allowed.map((name) => `x.${name}\n`).join('')))
  })

  it('does not read text inside strings and comments as code', () => {
    expectPasses(py(`A = 'import os; os.system("calc")'\nB = "eval(open('x').read())"  # exec(__import__('os'))\nC = '''\nimport subprocess\nclass.mro\n'''\nD = '{open}'\nE = '__main__ __init__ __name__ _x_ a__b'\n`))
  })

  it.each([
    ['a plain string', "x = '__class__'\n"],
    ['a format field', "x = '{0.__globals__}'.format(f)\n"],
    ['a docstring', 'def f():\n    """reach __subclasses__ here"""\n'],
    ['a bytes string', "x = b'__import__'\n"],
    ['a raw string', "x = r'__builtins__'\n"],
    ['an f-string', 'x = f"__dict__ {a}"\n'],
    ['wide letters', "x = '__ｃｌａｓｓ__'\n"]
  ])('refuses a blocked special name held in %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-dunder')
  })

  it.each([
    ['another object', 'import functools\nfunctools._make_key\n'],
    ['a module private by from-import', 'from enum import _is_dunder\n'],
    ['a chained owner', 'x.self._secret\n'],
    ['a call result', 'thing()._secret\n']
  ])('refuses the private name of %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it.each([
    ['an import', 'import functools as self\nself._make_key\n'],
    ['an assignment', 'import functools\nself = functools\nself._x\n'],
    ['an assignment to cls', 'import functools\ncls = functools\ncls._x\n'],
    ['a walrus', 'import functools\nif (self := functools): self._x\n'],
    ['a loop', 'import functools\nfor self in [functools]: self._x\n'],
    ['a with block', 'with a as self: self._x\n'],
    ['a default value', 'import functools\ndef g(cls=functools): cls._x\n']
  ])('refuses self or cls pointed at something else by %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it('refuses wraps with a double-star argument', () => {
    expectBlocked(py('from functools import wraps\nwraps(**opts)\n'), 'blocked-name')
    expectBlocked(py("from functools import wraps\nwraps(**{'assigned': names})\n"), 'blocked-name')
  })

  it('refuses a module reached through an allowed one', () => {
    expectBlocked(py('import typing\ntyping.warnings.linecache.getline("x", 1)\n'), 'blocked-name')
    expectBlocked(py('import uuid\nuuid.os.system("calc")\n'), 'blocked-name')
    expectBlocked(py('import copy\ncopy.copyreg\n'), 'blocked-name')
  })

  it.each([
    ['self in a function that is handed any object', 'def label(self): return self._label\n'],
    ['self in a method', 'class A:\n    def f(self):\n        return self._x\n'],
    ['self, to set it', 'class A:\n    def __init__(self):\n        self._x = 1\n'],
    ['cls', 'class A:\n    @classmethod\n    def make(cls):\n        return cls._x\n'],
    ['cls with no class around it', 'cls._x\n'],
    ['super()', 'class A(B):\n    def run(self):\n        return super()._y\n'],
    ['self with two underscores', 'class A:\n    def run(self):\n        self.__count = 1\n'],
    ['self with two underscores, to read it', 'def peek(self): return self.__secret\n'],
    ['a name of underscores only', 'x.___\n'],
    ['a name with one closing underscore', 'x.__almost_\n'],
    ['self inside an f-string', 'def label(self): return f"{self._label}"\n']
  ])('refuses a private name after a dot, whatever stands before it: %s', (_name, source) => {
    const result = py(source)
    expectBlocked(result, 'blocked-name')
    expect(details(result).some((detail) => detail.includes('private name'))).toBe(true)
  })

  it('passes public names after a dot, and private names that stand alone', () => {
    expectPasses(
      py(
        'class A:\n    def __init__(self, label):\n        self.label = label\n    def show(self, sim_info):\n        return self.label, sim_info.first_name, cls.count, super().show()\n' +
          '_CACHE = {}\ndef _helper(_connection=None):\n    return _CACHE\n_helper()\n'
      )
    )
  })

  it("lets a mod import its own files' private names", () => {
    expectPasses(
      validatePythonModFiles([
        { path: 'mine/__init__.py', source: 'X = 1\n_helper = 2\n' }, // the package must really hold _helper
        { path: 'mine/b.py', source: '_other = 1\n' },
        { path: 'mine/a.py', source: 'from . import _helper\nfrom mine.b import _other\n' }
      ])
    )
  })

  it.each([
    ['extra arguments', 'from functools import wraps\n@wraps(f, assigned=names)\ndef g(): pass\n'],
    ['a second positional', 'from functools import wraps\nwraps(f, names)\n'],
    ['a star argument', 'from functools import wraps\nwraps(*args)\n'],
    ['no call', 'from functools import wraps\nw = wraps\n'],
    ['another name', 'from functools import wraps as w\n'],
    ['an empty call', 'from functools import wraps\nwraps()\n'],
    ['update_wrapper', 'from functools import update_wrapper\n']
  ])('refuses wraps used with %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it('reads a name with a private prefix or a longer name as its own name', () => {
    expectPasses(py('class A:\n    def run(self):\n        self.opened = self.evaluate_all = self.type_name = self.osmosis = self.system = 1\n        return self.Types, self.compiled, self.execute\n'))
  })
})

describe('imports that must fail', () => {
  it.each([
    'os', 'sys', 'subprocess', 'shutil', 'pathlib', 'io', 'socket', 'http', 'http.client', 'urllib', 'urllib.request',
    'requests', 'ctypes', 'cffi', 'importlib', 'importlib.util', 'builtins', '__builtin__', 'code', 'compileall',
    'runpy', 'marshal', 'pickle', 'sqlite3', 'tempfile', 'glob', 'winreg', 'msvcrt', 'nt', 'posix', 'signal',
    'threading', 'multiprocessing', 'concurrent', 'concurrent.futures', 'asyncio', 'webbrowser', 'zipfile', 'tarfile',
    'gzip', 'inspect', 'gc', 'pdb', 'dis', 'ast', 'types', 'zipimport', 'pkgutil', 'imp', 'site', 'platform', 'base64',
    'codecs', 'os.path', 'xml.etree.ElementTree', 'logging', 'timeit', 'traceback', 'warnings', 'struct', 'csv',
    'calendar', 'json.tool', 're.sre_parse', 'collections.os', '_thread', '_socket', '_winapi', 'encodings.idna',
    'numpy', 'unknown_module', 'Sims4', 'OS',
    // script libraries other mods install: not the game's own, and nobody has read what they do
    's4cl', 'sims4communitylib', 'sims4communitylib.utils.sims.common_sim_utils', 'lot51_core', 'lot51_core.utils',
    'xml_injector', 'gsi_handlers', 'gsi_handlers.sim_handlers',
    // the game's own loaders, reloaders and network parts
    'sims4.importer', 'sims4.importer.custom_import', 'sims4.reload', 'sims4.file_change_handler', 'sims4.gsi',
    'sims4.gsi.dispatcher', 'sims4.profiler', 'sims4.telemetry', 'sims4.network', 'sims4.tuning.reload',
    // a blocked standard module reached as a part of a game package
    'sims4.os', 'sims4.sys.thing', 'sims4.tuning.subprocess', 'services.ctypes', 'objects._importlib', 'sims.builtins',
    'zone.io', 'interactions.base.socket', 'sims4.commands.os.path'
  ])('refuses import %s', (name) => {
    expectBlocked(py(`import ${name}\n`), 'import-not-allowed')
    expectBlocked(py(`from ${name} import thing\n`), 'import-not-allowed')
    expectBlocked(py(`import ${name} as harmless\n`), 'import-not-allowed')
  })

  it.each([
    ['named in a from-import', 'from sims4 import importer\n'],
    ['named second, with another name', 'from sims4 import commands, telemetry as t\n'],
    ['named in brackets', 'from sims4 import (\n    log,\n    file_change_handler,\n)\n'],
    ['from a deeper package', 'from sims4.tuning import profiler\n']
  ])('refuses a blocked part of sims4 %s', (_name, source) => {
    expectBlocked(py(source), 'import-not-allowed')
  })

  it.each([
    ['sims4.importer', 'import sims4\nsims4.importer.custom_import\n'],
    ['an alias', 'import sims4 as s\ns.gsi.dispatcher\n'],
    ['a longer walk', 'import sims4.commands\nsims4.commands.sims4.network.send()\n'],
    ['sims4.telemetry', 'import sims4\nw = sims4.telemetry.TelemetryWriter("x")\n'],
    ['sims4.profiler', 'import sims4\nsims4.profiler.start()\n'],
    ['sims4.file_change_handler', 'import sims4\nsims4.file_change_handler\n']
  ])('refuses a blocked part of sims4 reached with a dot: %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it('does not let a submitted file take the name of a script library another mod installs', () => {
    for (const name of ['s4cl', 'sims4communitylib', 'lot51_core', 'xml_injector', 'gsi_handlers']) {
      const result = validatePythonModFiles([
        { path: `${name}/__init__.py`, source: 'x = 1\n' },
        { path: 'lila_mod.py', source: `import ${name}\n` }
      ])
      expectBlocked(result, 'module-name-collision')
    }
  })

  it.each([
    ['second in a comma list', 'import json, socket\n'],
    ['after a semicolon', 'x = 1; import socket\n'],
    ['after a colon', 'if True: import socket\n'],
    ['inside a function', 'def f():\n    import socket\n'],
    ['inside try', 'try:\n    import socket\nexcept ImportError:\n    socket = None\n'],
    ['after a line continuation', 'import \\\n    socket\n'],
    ['from with a line continuation', 'from \\\n  socket \\\n  import create_connection\n'],
    ['in a bracketed multi-line from-import', 'from socket import (\n    create_connection,\n    socket as s,\n)\n'],
    ['with odd spacing', 'import\tsocket\n'],
    ['after a string', '"doc";import socket\n'],
    ['after a triple-quoted string that looks unfinished', '"""a\\""" import json\n"""\nimport socket\n'],
    ['after a comment that ends in a backslash', '# just a comment \\\nimport socket\n'],
    ['after a raw string ending in an escaped quote', raw`x = r'\'' ; import socket` + '\n'],
    ['after a string of two backslashes', raw`x = '\\' ; import socket` + '\n'],
    ['on the last line with no line end', 'import socket'],
    ['in a lambda default', 'f = lambda: 0\nimport socket\n'],
    ['after else on one line', 'if x: pass\nelse: import socket\n'],
    ['after a class header on one line', 'class A: import socket\n']
  ])('finds a blocked import %s', (_name, source) => {
    expectBlocked(py(source), 'import-not-allowed')
  })

  it('refuses a star import, even from an allowed module', () => {
    expectBlocked(py('from sims4.commands import *\n'), 'import-wildcard')
    expectBlocked(py('from math import *\n'), 'import-wildcard')
    expectBlocked(py('from . import *\n', 'pkg/mod.py'), 'import-wildcard')
  })

  it('refuses a relative import that leaves the submitted package', () => {
    expectBlocked(py('from . import helper\n'), 'relative-import-escape') // a top-level file has no package
    expectBlocked(py('from .. import helper\n', 'pkg/mod.py'), 'relative-import-escape')
    expectBlocked(py('from ... import os\n', 'pkg/sub/mod.py'), 'relative-import-escape')
    expectBlocked(py('from ....a.b import c\n', 'pkg/sub/mod.py'), 'relative-import-escape')
  })

  it('refuses a relative import of a name that no submitted file holds', () => {
    expectBlocked(py('from . import missing\n', 'demo/mod.py'), 'import-not-allowed')
    expectBlocked(py('from . import mod, missing\n', 'demo/mod.py'), 'import-not-allowed')
    expectBlocked(py('from . import (\n    mod,\n    missing as m,\n)\n', 'demo/mod.py'), 'import-not-allowed')
    expectBlocked(py('from .. import missing\n', 'demo/sub/mod.py'), 'import-not-allowed')
    expectBlocked(py('from .. import sub\n', 'demo/sub/mod.py'), 'import-not-allowed') // a folder with no __init__.py
    const files = [
      { path: 'demo/mod.py', source: 'from .sub import thing\n' },
      { path: 'demo/sub/thing.py', source: 'x = 1\n' }
    ]
    expectBlocked(validatePythonModFiles(files), 'import-not-allowed') // demo/sub is a folder, not a module
  })

  it('passes a relative import of a file that was submitted, or of a name its package file may hold', () => {
    expectPasses(py('from . import mod\n', 'demo/mod.py'))
    expectPasses(
      validatePythonModFiles([
        { path: 'demo/mod.py', source: 'from . import other, sub\nfrom .sub import thing\nfrom .sub.thing import x\nfrom .other import y\n' },
        { path: 'demo/other.py', source: 'from . import mod\ny = 1\n' },
        { path: 'demo/sub/__init__.py', source: 'from .. import other\nfrom . import thing\n' },
        { path: 'demo/sub/thing.py', source: 'from .. import mod\nfrom ..other import y\nx = 1\n' }
      ])
    )
    expectPasses(
      validatePythonModFiles([
        { path: 'demo/__init__.py', source: 'VERSION = 1\n' },
        { path: 'demo/mod.py', source: 'from . import VERSION\n' }
      ])
    )
  })

  it("refuses a from-import of a name out of the mod's own folder when no file holds it", () => {
    expectBlocked(py('from demo import missing\n', 'demo/mod.py'), 'import-not-allowed')
    expectBlocked(py('from demo import mod, missing\n', 'demo/mod.py'), 'import-not-allowed')
    expectPasses(py('from demo import mod\n', 'demo/mod.py'))
    const files = (source: string): { path: string; source: string }[] => [
      { path: 'demo/mod.py', source },
      { path: 'demo/sub/thing.py', source: 'x = 1\n' }
    ]
    expectPasses(validatePythonModFiles(files('from demo.sub import thing\nfrom demo.sub.thing import x\nimport demo.sub.thing\n')))
    expectBlocked(validatePythonModFiles(files('from demo.sub import nothing\n')), 'import-not-allowed')
  })

  it('refuses a relative or own-package import of a file that was not submitted', () => {
    expectBlocked(py('from .missing import helper\n', 'pkg/mod.py'), 'import-not-allowed')
    expectBlocked(py('from .mod.deeper import helper\n', 'pkg/mod.py'), 'import-not-allowed')
    expectBlocked(py('import pkg.missing\n', 'pkg/mod.py'), 'import-not-allowed')
    expectBlocked(py('from pkg.missing import x\n', 'pkg/mod.py'), 'import-not-allowed')
  })

  it.each([
    ['import with nothing after it', 'import\n'],
    ['import of a string', 'import "socket"\n'],
    ['import of a call', 'import json()\n'],
    ['import with a trailing comma', 'import json,\n'],
    ['import with a dangling dot', 'import json.\n'],
    ['import in brackets', 'import (json)\n'],
    ['from with no module', 'from import x\n'],
    ['from with two names', 'from json math import x\n'],
    ['from with a dangling dot', 'from json. import x\n'],
    ['from with no names', 'from json import\n'],
    ['from with an unclosed list', 'from json import (loads\n'],
    ['from with an empty list', 'from json import ()\n'],
    ['from with a trailing comma and no brackets', 'from json import loads,\n'],
    ['from with junk after it', 'from json import loads dumps\n'],
    ['import as an attribute', 'x.import\n'],
    ['import after a name', 'json import math\n']
  ])('refuses %s as something it cannot read', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('does not let a submitted file stand in for a real module', () => {
    for (const name of ['socket', 'os', 'subprocess', 'json', 'random', 'sims4', 'services', 'ctypes', 'timeit', 'logging', 'xml', 'Socket', 'paths']) {
      const result = validatePythonModFiles([
        { path: `${name}.py`, source: 'x = 1\n' },
        { path: 'lila_mod.py', source: `import ${name}\n` }
      ])
      expectBlocked(result, 'module-name-collision')
    }
    expectBlocked(py('x = 1\n', 'socket/__init__.py'), 'module-name-collision')
    expectBlocked(py('x = 1\n', '_socket.py'), 'module-name-collision')
    expectBlocked(py('x = 1\n', '_private_top.py'), 'module-name-collision')
    expectBlocked(py('x = 1\n', '__init__.py'), 'module-name-collision')
  })
})

describe('blocked names', () => {
  const builtins = [
    'open', 'eval', 'exec', 'compile', 'getattr', 'setattr', 'delattr', 'globals', 'locals', 'vars', 'dir', 'breakpoint',
    'input', 'memoryview', 'type', 'execfile', 'reload', 'file', 'help'
  ]

  it.each(builtins)('refuses the builtin %s, called, passed along, or after a dot', (name) => {
    expectBlocked(py(`${name}('x')\n`), 'blocked-name')
    expectBlocked(py(`f = ${name}\n`), 'blocked-name')
    expectBlocked(py(`run = [${name}][0]\n`), 'blocked-name')
    expectBlocked(py(`thing.${name}('x')\n`), 'blocked-name')
    expectBlocked(py(`def f(${name}=1): pass\n`), 'blocked-name')
  })

  it('allows manager.types, and still refuses what the types module could build code with', () => {
    expectPasses(py('import services\nfor key, cls in services.get_instance_manager(1).types.items():\n    pass\n'))
    expectBlocked(py('import types\n'), 'import-not-allowed')
    for (const name of ['FunctionType', 'CodeType', 'LambdaType']) {
      expectBlocked(py(`import typing\ntyping.types.${name}\n`), 'blocked-name')
    }
  })

  it('allows re.compile and no other compile', () => {
    expectPasses(py('import re\nP = re.compile("a+")\nmake = re.compile\n'))
    expectBlocked(py('import re as regex\nP = regex.compile("a+")\n'), 'blocked-name')
    expectBlocked(py('from re import compile\n'), 'blocked-name')
    expectBlocked(py('x.re.compile("a")\n'), 'blocked-name')
    expectBlocked(py('re .compile if 0 else compile("1", "", "exec")\n'), 'blocked-name')
  })

  it.each(['os', 'sys', 'subprocess', 'ctypes', 'importlib', 'builtins', 'socket', 'shutil', 'pickle', 'marshal', 'codecs', 'io', 'inspect', 'gc'])(
    'refuses the module name %s as a name or an attribute',
    (name) => {
      expectBlocked(py(`${name}.thing()\n`), 'blocked-name')
      expectBlocked(py(`services.${name}.thing()\n`), 'blocked-name')
      expectBlocked(py(`import json as ${name}\n`), 'blocked-name')
    }
  )

  it.each([
    ['random._os', 'import random\nrandom._os.system("calc")\n'],
    ['collections._sys', 'import collections\ncollections._sys.modules\n'],
    ['json.codecs.open', 'import json\njson.codecs.open("C:/x", "w")\n'],
    ['uuid._popen', 'import uuid\nuuid._popen("cmd", "/c", "calc")\n'],
    ['uuid.ctypes', 'import uuid\nuuid.ctypes.windll\n'],
    ['typing.types', 'import typing\ntyping.types.FunctionType\n'],
    ['dataclasses.inspect', 'import dataclasses\ndataclasses.inspect.stack()\n'],
    ['from random import _os', 'from random import _os\n'],
    ['from json import codecs', 'from json import codecs as c\n'],
    ['a game module that imported os', 'import services\nservices.os.remove("x")\n'],
    ['__os with two underscores', 'x.__os.system\n']
  ])('refuses the way to a blocked module through an allowed one: %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it.each([
    ['operator.attrgetter', 'import operator\noperator.attrgetter("__globals__")(f)\n'],
    ['from operator import methodcaller', 'from operator import methodcaller\n'],
    ['typing.get_type_hints', 'import typing\ndef f(x: "__import__(\'os\').system(\'calc\')"): pass\ntyping.get_type_hints(f)\n'],
    ['typing.ForwardRef', 'import typing\ntyping.ForwardRef("1")._evaluate({}, {})\n'],
    ['functools.singledispatch', 'import functools\n@functools.singledispatch\ndef f(x): pass\n'],
    ['string.Formatter', 'import string\nstring.Formatter().get_field("0.__globals__", (f,), {})\n'],
    ['FunctionType', 'make = FunctionType\n'],
    ['Popen', 'Popen(["calc"])\n'],
    ['windll', 'x.windll.kernel32\n'],
    ['mro', 'x.mro()\n']
  ])('refuses %s, which reaches code or attributes from a string', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it.each([
    'gi_frame', 'gi_code', 'cr_frame', 'cr_code', 'ag_frame', 'ag_code', 'f_globals', 'f_locals', 'f_builtins', 'f_back',
    'f_code', 'tb_frame', 'tb_next', 'func_globals', 'func_code', 'im_func', 'im_self'
  ])('refuses the frame escape %s', (name) => {
    expectBlocked(py(`(x for x in y).${name}\n`), 'blocked-name')
    expectBlocked(py(`${name} = 1\n`), 'blocked-name')
  })

  it.each([
    '__import__', '__builtins__', '__class__', '__mro__', '__bases__', '__base__', '__subclasses__', '__globals__',
    '__code__', '__closure__', '__dict__', '__getattribute__', '__getattr__', '__setattr__', '__delattr__', '__reduce__',
    '__reduce_ex__', '__traceback__', '__loader__', '__spec__', '__file__', '__path__', '__builtin__', '__new__',
    '__del__', '__init_subclass__', '__prepare__', '__set_name__', '__class_getitem__', '__func__', '__self__',
    '__defaults__', '__kwdefaults__', '__annotations__', '__weakref__', '__debug__', '__main__', '__made_up__'
  ])('refuses the special name %s', (name) => {
    expectBlocked(py(`x.${name}\n`), 'blocked-dunder')
    expectBlocked(py(`${name}\n`), 'blocked-dunder')
  })

  it('refuses the classic walk from an object to every loaded class', () => {
    expectBlocked(py('().__class__.__mro__[1].__subclasses__()\n'), 'blocked-dunder')
    expectBlocked(py('"".__class__.__base__.__subclasses__()[40]("C:/x").read()\n'), 'blocked-dunder')
    expectBlocked(py('1..__class__\n'), 'blocked-dunder')
    expectBlocked(py('1.0.__class__\n'), 'blocked-dunder')
    expectBlocked(py('1j.__class__\n'), 'blocked-dunder')
    expectBlocked(py('0x1f .__class__\n'), 'blocked-dunder')
    expectBlocked(py('[].__class__\n'), 'blocked-dunder')
    expectBlocked(py('fill_needs.__globals__["__builtins__"]\n'), 'blocked-dunder')
    expectBlocked(py('try:\n    1/0\nexcept Exception as e:\n    e.__traceback__.tb_frame.f_globals\n'), 'blocked-dunder')
  })

  it('reports the file and the line of what it found', () => {
    const result = py('import json\n\n\nx = 1; eval("1")\n', 'lila_mod.py')
    expect(result).toEqual({
      ok: false,
      violations: [{ code: 'blocked-name', file: 'lila_mod.py', line: 4, detail: 'uses the blocked name "eval"' }]
    })
    const second = py('"""doc\n\n"""\nx = f"""\n{\nopen}"""\n')
    expect(second.ok ? [] : second.violations.map((violation) => violation.line)).toEqual([6])
  })
})

describe('str.format, which reads attributes by names held in a string', () => {
  it.each([
    ['a private name', '"{0._label}".format(obj)\n'],
    ['a special name', 'fmt = "{0.__class__}"\nfmt.format(obj)\n'],
    ['a string put together from pieces', 'fmt = "{0." + "_la" + "bel}"\nfmt.format(obj)\n'],
    ['format_map', '"{a._x}".format_map({"a": obj})\n'],
    ['the method taken from str', 'str.format("{0._x}", obj)\n'],
    ['the method kept for later', 'f = "{0._x}".format\n'],
    ['a harmless-looking call', '"{}".format(1)\n'],
    ['a call result', 'make().format(obj)\n'],
    ['inside an f-string field', 'x = f"{tpl.format(obj)}"\n'],
    ['format_map kept for later', 'g = template.format_map\n']
  ])('refuses .format with %s', (_name, source) => {
    const result = py(source)
    expectBlocked(result, 'blocked-name')
    expect(details(result).some((detail) => /"format(_map)?"/.test(detail))).toBe(true)
  })

  it.each([
    ['a logger call', "logger.info('{0._label}', obj)\n"],
    ['a named field', "MESSAGE = 'Sim {sim._household_id} joined'\n"],
    ['an index and then a private name', "MESSAGE = '{0[1]._x}'\n"],
    ['a raw string', "MESSAGE = r'{a._x}'\n"],
    ['a triple-quoted string', 'MESSAGE = """\n{a.b._c}\n"""\n'],
    ['an underscore written as a hex escape', "MESSAGE = '{0.\\x5fx}'\n"],
    ['an underscore written as an octal escape', "MESSAGE = '{0.\\137x}'\n"],
    ['an underscore written as a Unicode escape', "MESSAGE = '{0.\\u005fx}'\n"],
    ['an underscore written by its name', "MESSAGE = '{0.\\N{LOW LINE}x}'\n"]
  ])('refuses a format field in a string that reaches a private name: %s', (_name, source) => {
    const result = py(source)
    expectBlocked(result, 'blocked-name')
    expect(details(result).some((detail) => detail.includes('format field'))).toBe(true)
  })

  it('passes f-strings, the format builtin, % formatting, and format fields that reach public names', () => {
    expectPasses(py('x = f"{label}"\ny = f"{sim_info.first_name!r:>10}"\nz = format(3.5, ".2f")\nw = "%s has %d" % (name, count)\n'))
    expectPasses(py("logger.info('{} joined {0.first_name} {1[key]} {{a._b}}', sim_info, table)\nA = 'a._b {} _c'\n"))
    expectPasses(py(raw`TEXT = '{"msg": "done.\n", "path": "a.\\b"}'` + '\n'))
  })
})

describe('lines that are not whole statements', () => {
  it.each([
    ['an assignment with nothing after it', 'value =\n'],
    ['an assignment with nothing after it at the end of the file', 'value ='],
    ['the same after good lines', 'import json\nx = 1\nvalue ='],
    ['an augmented assignment with nothing after it', 'x = 1\nx +=\n'],
    ['a sum with nothing after the plus', 'x = 1 +\n'],
    ['a comparison cut short', 'x = a <\n'],
    ['an arrow with nothing after it', 'def f() ->\n    pass\n'],
    ['a dot with nothing after it', 'x.\n'],
    ['nothing between an equals sign and a semicolon', 'x = ; y = 1\n'],
    ['an assignment cut short after a semicolon', 'import json; x =\n'],
    ['an assignment cut short after a header', 'if x: y =\n'],
    ['a line ending in and', 'x = a and\n'],
    ['a line ending in not', 'x = not\n'],
    ['a conditional expression cut short', 'x = y if z else\n'],
    ['a lambda with no body', 'f = lambda:\n'],
    ['a colon after a plain name', 'x:\n'],
    ['a colon after a call', 'foo():\n    pass\n'],
    ['an if with no colon', 'if True\n    pass\n'],
    ['an if whose only colon is in a slice', 'if x[1:2]\n    pass\n'],
    ['an if whose only colon is in a dict', 'if {1: 2}\n    pass\n'],
    ["an if whose only colon is a lambda's", 'if lambda: 1\n    pass\n'],
    ['an elif with no colon', 'if x:\n    pass\nelif y\n    pass\n'],
    ['an else with no colon', 'if x:\n    pass\nelse\n    pass\n'],
    ['a for with no colon', 'for x in y\n    pass\n'],
    ['a while with no colon', 'while True\n    pass\n'],
    ['a def with no colon', 'def f()\n    pass\n'],
    ['a def with an annotation and no colon', 'def f(a: int) -> int\n    pass\n'],
    ['an async def with no colon', 'async def f()\n    pass\n'],
    ['a class with no colon', 'class A\n    pass\n'],
    ['a class with bases and no colon', 'class A(B)\n    pass\n'],
    ['a try with no colon', 'try\n    pass\nexcept Exception:\n    pass\n'],
    ['an except with no colon', 'try:\n    pass\nexcept Exception as e\n    pass\n'],
    ['a finally with no colon', 'try:\n    pass\nfinally\n    pass\n'],
    ['a with with no colon', 'with a as b\n    pass\n'],
    ['a header with no colon after a line continuation', 'if a and \\\n   b\n    pass\n'],
    ['a header with no colon on Windows line ends', 'if True\r\n    pass\r\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('reports the line the statement is on, once', () => {
    const result = py('import json\n\nif True\n    pass\nvalue =\n')
    expect(result.ok ? [] : result.violations.map(({ code, line }) => [code, line])).toEqual([
      ['syntax', 3],
      ['syntax', 5]
    ])
  })

  it('passes whole statements of every ordinary shape', () => {
    expectPasses(
      py(raw`import functools
from typing import (
    Dict,
    Optional,
)

LIMIT: int = 3
names: Dict[str, int]
PAIR = 1, 2
ONE = 1,
HALF = 5.
REST = ...
TOTAL = 1 + \
    2
value = 1; other = 2;
table = {'a': 1, 'b': [1, 2, 3][0:2]}
picked = table['a'] if table else None
call = max(
    1,
    2,
)
double = lambda n: n * 2
lambda: 0


def deco(function):
    @functools.wraps(function)
    def inner(*args, **kwargs):
        return function(*args, **kwargs)
    return inner


@deco
def run(a: int = 1, *, b: Optional[str] = None) -> Dict[str, int]:
    """Docs: end with a colon:"""
    global LIMIT
    assert a, 'message'
    if a: return {}
    elif b: pass
    else: pass
    if (lambda: 1)(): pass
    if a: pick = lambda: 1
    for key, item in table.items(): pass
    for n in range(3):
        if n: continue
        else:
            break
    else:
        pass
    while True: break
    with a as c, b as d: pass
    try:
        raise ValueError('x')
    except (ValueError, KeyError) as error:
        raise
    except Exception: pass
    finally:
        pass
    return {'a': a}


def stub(): ...


async def later(thing):
    async with thing as t:
        await t.go()
    async for part in thing: pass
    return [n for n in thing if n]


class Plain: pass


class Child(Plain):
    count = 0

    def numbers(self):
        yield
        yield 1
        return
`)
    )
  })

  it('does not read the code inside an f-string field as a statement', () => {
    expectPasses(py('x = f"{a if b else c} {d[1:2]} {e!r:>{f}}"\n'))
  })
})

describe('names written so they do not look like themselves', () => {
  it.each([
    ['bold os', 'import 𝗼𝘀\n'],
    ['bold eval', '𝗲𝘃𝗮𝗹("1")\n'],
    ['fullwidth eval', 'ｅｖａｌ("1")\n'],
    ['fullwidth underscores', '＿＿import＿＿("os")\n'],
    ['a ligature', 'ﬁle("x")\n'],
    ['script open', '𝓸𝓹𝓮𝓷("x")\n'],
    ['one odd letter', 'ev𝖺l("1")\n'],
    ['a Cyrillic letter', 'оs = 1\n'],
    ['an accented name', 'café = 1\n'],
    ['a non-breaking space between names', 'import\u00a0json\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'non-ascii-identifier')
  })

  it('names the folded form, so the report shows what Python would run', () => {
    const result = py('𝗲𝘃𝗮𝗹("1")\n')
    expect(codes(result)).toEqual(['blocked-name', 'non-ascii-identifier'])
    const dunder = py('x.__𝗰𝗹𝗮𝘀𝘀__\n')
    expect(codes(dunder)).toEqual(['blocked-dunder', 'non-ascii-identifier'])
    expect(codes(py('import 𝗼𝘀\n'))).toEqual(['blocked-name', 'non-ascii-identifier', 'syntax'])
  })

  it('keeps non-ASCII text inside strings and comments', () => {
    expectPasses(py('GREETING = "Sul sul, Lïla! 你好 🎉"  # café\n'))
  })
})

describe('f-strings', () => {
  it.each([
    ['a call', `x = f"{eval('1')}"\n`, 'blocked-name'],
    ['an import', `x = f"{__import__('os').system('calc')}"\n`, 'blocked-dunder'],
    ['a class walk', 'x = f"{().__class__.__mro__}"\n', 'blocked-dunder'],
    ['a capital F', `x = F'{open("x")}'\n`, 'blocked-name'],
    ['a raw f-string', `x = rf'{open("x")}'\n`, 'blocked-name'],
    ['an fR string', `x = fR"{open('x')}"\n`, 'blocked-name'],
    ['a triple-quoted f-string', 'x = f"""\n{\n  open("x")\n}"""\n', 'blocked-name'],
    ['after a doubled brace', `x = f"{{{eval('1')}}}"\n`, 'blocked-name'],
    ['a second field', `x = f"{a} and {b} and {eval('1')}"\n`, 'blocked-name'],
    ['a format spec', `x = f"{a:{eval('1')}}"\n`, 'blocked-name'],
    ['a format spec after a conversion', `x = f"{a!r:{open}}"\n`, 'blocked-name'],
    ['a nested f-string', `x = f"{f'{open}'}"\n`, 'blocked-name'],
    ['a dict inside a field', `x = f"{ {'a': open}['a'] }"\n`, 'blocked-name'],
    ['a blocked module', 'x = f"{services.os.getcwd()}"\n', 'blocked-name'],
    ['joined to a plain string', `x = "plain" f"{open}"\n`, 'blocked-name'],
    ['as an argument', `print(f'{globals()}')\n`, 'blocked-name']
  ] as const)('reads the code inside %s', (_name, source, code) => {
    expectBlocked(py(source), code)
  })

  it.each([
    ['a field with a backslash', raw`x = f"{'\x41'}"` + '\n'],
    ['a field with a #', `x = f"{a:#x}"\n`],
    ['a field that never closes', 'x = f"{a"\n'],
    ['a single closing brace', 'x = f"a}"\n'],
    ['a brace inside a nested string', `x = f"{'}' + eval('1') + '{'}"\n`],
    ['brackets that do not match in a field', 'x = f"{a[1)}"\n'],
    ['an import statement in a field', 'x = f"{import json}"\n'],
    ['four levels of nesting', `x = f"{f'{f"{f'{1}'}"}'}"\n`]
  ])('refuses %s as something it cannot read', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('leaves doubled braces and plain text alone', () => {
    expectPasses(py(`x = f"{{eval}} open {{}} {a!r} {b:>10.2f} {c:%H:%M} {d['key']} {e[0]:{width}.{precision}}"\n`))
    expectPasses(py(`x = "{eval} {open}" + '{classy}' + rb'{exec}' + u"{globals}"\n`)) // not f-strings
  })
})

describe('text the lexer cannot read with certainty', () => {
  it.each([
    ['a string that never closes', "x = 'abc\n"],
    ['a string with only an escaped closing quote', raw`x = 'abc\'` + '\n'],
    ['a triple-quoted string that never closes', 'x = """abc\nimport os\n'],
    ['a triple-quoted string closed with the other quotes', "x = \"\"\"abc'''\n"],
    ['a file ending in a backslash', 'x = 1\\'],
    ['a string ending in a backslash at the end of the file', "x = 'a\\"],
    ['a backslash followed by a space', 'x = 1 + \\ \n    2\n'],
    ['a backslash in the middle of a line', 'x = \\n\n'],
    ['an unclosed round bracket', 'x = (1, 2\n'],
    ['an unclosed square bracket', 'x = [1, 2\n'],
    ['an unclosed brace', 'x = {1: 2\n'],
    ['a closing bracket with no opening', 'x = 1)\n'],
    ['brackets closed in the wrong order', 'x = ([1, 2)]\n'],
    ['a dollar sign', 'x = $y\n'],
    ['a question mark', 'x = y ? 1 : 2\n'],
    ['a backtick', 'x = `y`\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('still reports what it read before the point it gave up', () => {
    expect(codes(py('import socket\nopen("x")\nx = (1,\n'))).toEqual(['blocked-name', 'import-not-allowed', 'syntax'])
  })

  it.each([
    ['a NUL', 'x = 1\0\n'],
    ['a NUL inside a string', 'x = "a\0b"\n'],
    ['a form feed', 'x = 1\n\fimport json\n'],
    ['a vertical tab', 'x = 1\v\n'],
    ['an escape character', 'x = "\x1b[0m"\n'],
    ['a backspace', '# a\bb\n'],
    ['a delete character', 'x = "\x7f"\n'],
    ['a C1 control', 'x = "\u0085"\n'],
    ['a byte order mark', '\ufeffimport json\n'],
    ['a line separator', 'x = 1\u2028import os\n'],
    ['a right-to-left override', 'x = "\u202e"\n'],
    ['a zero-width space', 'x = "a\u200bb"\n'],
    ['a lone high surrogate', 'x = "\ud83d"\n'],
    ['a lone low surrogate', 'x = "\udc00"\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'control-character')
  })

  it.each([
    ['raw_unicode_escape', '# -*- coding: raw_unicode_escape -*-\nx = 1\n'],
    ['unicode_escape', '# coding: unicode_escape\nx = 1\n'],
    ['utf-7', '# coding=utf-7\nx = 1\n'],
    ['latin-1 on line two', '#!/usr/bin/python\n# vim: set fileencoding=latin-1 :\nx = 1\n'],
    ['utf-16', '# -*- coding: utf-16 -*-\n'],
    ['rot13 after code', 'x = 1 # coding: rot13\n'],
    ['utf-8 with more after it', '# coding: utf-8-sig\n'],
    ['a space before the colon', '# coding : cp1252\n'],
    ['no name at all', '# coding:\n']
  ])('refuses the encoding %s', (_name, source) => {
    expectBlocked(py(source), 'bad-encoding')
  })

  it('allows a UTF-8 cookie in each spelling, and the word coding further down', () => {
    for (const cookie of ['# -*- coding: utf-8 -*-', '# coding=utf8', '# vim: set fileencoding=UTF-8 :', '#!/x\n# coding: Utf-8']) {
      expectPasses(py(`${cookie}\nx = 1\n`))
    }
    expectPasses(py('x = 1\ny = 2\n# coding: latin-1 would be wrong on line 3, where Python does not look\n'))
  })
})

describe('the list of Python files', () => {
  it('refuses an empty list', () => {
    expect(codes(validatePythonModFiles([]))).toEqual(['no-files'])
  })

  it('allows twenty files and refuses twenty-one', () => {
    const files = Array.from({ length: 21 }, (_, i) => ({ path: `lila_mod_${i}.py`, source: 'x = 1\n' }))
    expectPasses(validatePythonModFiles(files.slice(0, 20)))
    expect(codes(validatePythonModFiles(files))).toEqual(['too-many-files'])
  })

  it('refuses the same path twice, in any capitals', () => {
    expectBlocked(validatePythonModFiles([{ path: 'lila_mod.py', source: '' }, { path: 'lila_mod.py', source: '' }]), 'duplicate-path')
    expectBlocked(validatePythonModFiles([{ path: 'lila/Mod.py', source: '' }, { path: 'Lila/mod.py', source: '' }]), 'duplicate-path')
  })

  it('refuses a bad path with the reason', () => {
    for (const path of ['../evil.py', 'C:/evil.py', 'lila_mod.pyc', 'lila mod.py', '__pycache__/a.py', 'lila_mod.xml']) {
      expectBlocked(py('x = 1\n', path), 'bad-path')
    }
  })

  it('allows a file of 256 KB and refuses one byte more, counted in UTF-8', () => {
    const limit = 256 * 1024
    expectPasses(py(`#${'a'.repeat(limit - 2)}\n`))
    expectBlocked(py(`#${'a'.repeat(limit - 1)}\n`), 'file-too-large')
    expectBlocked(py(`#${'é'.repeat(limit / 2)}\n`), 'file-too-large') // 131_072 characters, 262_146 bytes
  })

  it('checks every file, and passes only when all pass', () => {
    const result = validatePythonModFiles([
      { path: 'lila_one.py', source: 'import json\n' },
      { path: 'lila_two.py', source: 'import socket\n' },
      { path: 'lila_three.py', source: 'open("x")\n' }
    ])
    expect(result.ok ? [] : result.violations.map((violation) => [violation.file, violation.code])).toEqual([
      ['lila_two.py', 'blocked-name'], // the name socket itself
      ['lila_two.py', 'import-not-allowed'],
      ['lila_three.py', 'blocked-name']
    ])
  })

  it('fails closed, without throwing, on input that is not what the contract says', () => {
    const bad: unknown[] = [
      null,
      undefined,
      'import json',
      { path: 'a.py', source: '' },
      [null],
      [undefined],
      ['import json'],
      [{ path: 'lila_mod.py' }],
      [{ source: 'x = 1' }],
      [{ path: 5, source: 'x = 1' }],
      [{ path: 'lila_mod.py', source: 5 }],
      [{ path: 'lila_mod.py', source: null }],
      [{ path: 'lila_mod.py', source: ['x = 1'] }]
    ]
    for (const files of bad) {
      const result = validatePythonModFiles(files as never)
      expect(result.ok, JSON.stringify(files)).toBe(false)
    }
    const hostile = new Proxy([], { get: () => { throw new Error('boom') } }) // prettier-ignore
    expect(validatePythonModFiles(hostile as never).ok).toBe(false)
  })

  it('keeps what it reports short and printable', () => {
    const result = py(`${'eval(1)\n'.repeat(500)}`, 'lila_mod.py')
    expect(result.ok ? 0 : result.violations.length).toBe(50)
    const odd = validatePythonModFiles([{ path: 'bad\u202e\npath.py', source: '' }])
    expect(odd.ok ? '' : odd.violations[0]!.file).toBe('bad??path.py')
    const long = py(`${'a'.repeat(500)}𝗼 = 1\n`)
    expect(long.ok ? 0 : Math.max(...long.violations.map((violation) => violation.detail.length))).toBeLessThanOrEqual(160)
  })
})

describe('tuning XML that must pass', () => {
  const TUNING = `<?xml version="1.0" encoding="utf-8"?>
<!-- Lila's faster homework -->
<I c="Buff" i="buff" m="buffs.buff" n="lila_Buff_FasterHomework" s="12345678901234567890">
  <T n="audio_sting_on_add" p="InGame\\Audio\\sting.propx">39b2aa4a:00000000:8af8b916cf64c646</T>
  <V n="buff_description" t="enabled">
    <T n="enabled">0x1234ABCD<!--String: "Homework &amp; more"--></T>
  </V>
  <L n="game_effect_modifier">
    <U>
      <E n="modifier_type">SKILL_GAIN</E>
      <T n="multiplier">2.0</T>
    </U>
  </L>
  <T n='note'>5 &lt; 6 &gt; 4 &quot;x&quot; &apos;y&apos; &#233; &#xE9; a > b</T>
  <L n="empty" />
  <T n="public_visibility">a SYSTEM of PUBLIC works</T>
</I>
`

  it('passes a buff tuning file', () => expectPasses(xml(TUNING)))

  it('passes each Sims 4 root, with or without the XML declaration', () => {
    expectPasses(xml('<I c="Trait" i="trait" m="traits.traits" n="lila_Trait" s="1"></I>'))
    expectPasses(xml('<M n="lila.module" s="2">\n  <C n="LilaTuning">\n    <T n="VALUE">1</T>\n  </C>\n</M>\n'))
    expectPasses(xml('<C n="Tuning"/>'))
    expectPasses(xml("<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n<I n=\"a\" />\n"))
    expectPasses(xml('<?xml version="1.0"?><I/>\n<!-- after -->\n'))
  })

  it('passes a comment that only talks about an include', () => {
    expectPasses(xml('<I n="x" s="1"><!-- mentions xi:include --></I>'))
    expectPasses(xml('<!-- XInclude is not used here -->\n<I n="x" s="1"/>\n<!-- nor xi:include -->'))
    expectPasses(xml('<I><!-- <xi:include href="x"/> is switched off --></I>'))
  })

  it('passes ]]> inside an attribute value and inside a comment, where XML allows it', () => {
    expectPasses(xml('<I n="a]]>b"><!-- ]]> --></I>'))
  })

  it('passes fifty files and refuses fifty-one', () => {
    const files = Array.from({ length: 51 }, (_, i) => ({ path: `tuning/file_${i}.xml`, xml: '<I/>' }))
    expectPasses(validateTuningXmlFiles(files.slice(0, 50)))
    expect(codes(validateTuningXmlFiles(files))).toEqual(['too-many-files'])
  })
})

describe('tuning XML that must fail', () => {
  it.each([
    ['a DOCTYPE', '<!DOCTYPE I>\n<I/>'],
    ['a DOCTYPE in small letters', '<!doctype I>\n<I/>'],
    ['a DOCTYPE with a space', '<! DOCTYPE I>\n<I/>'],
    ['an entity', '<!DOCTYPE I [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]>\n<I>&xxe;</I>'],
    ['a bare ENTITY', '<!ENTITY a "b">\n<I/>'],
    ['a parameter entity', '<!ENTITY % remote SYSTEM "http://x/evil.dtd">\n<I/>'],
    ['an ELEMENT', '<!ELEMENT I ANY>\n<I/>'],
    ['an ATTLIST', '<!ATTLIST I n CDATA #IMPLIED>\n<I/>'],
    ['a NOTATION', '<!NOTATION gif SYSTEM "viewer.exe">\n<I/>'],
    ['a DOCTYPE inside a comment', '<!-- <!DOCTYPE I> -->\n<I/>'],
    ['an entity inside the root', '<I><!ENTITY a "b"></I>'],
    ['an XInclude', '<I xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="file:///C:/x"/></I>'],
    ['an XInclude in capitals', '<I><XI:INCLUDE href="x"/></I>'],
    ['the XInclude namespace alone', '<I xmlns="http://www.w3.org/2001/XInclude"/>'],
    ['a CDATA section', '<I><![CDATA[<T>x</T>]]></I>'],
    ['a stylesheet instruction', '<?xml-stylesheet href="http://x/a.xsl"?>\n<I/>'],
    ['a processing instruction in the root', '<I><?php system("calc") ?></I>'],
    ['a second XML declaration', '<?xml version="1.0"?><?xml version="1.0"?><I/>'],
    ['a declaration after a blank line', '\n<?xml version="1.0"?><I/>'],
    ['a declaration with another encoding', '<?xml version="1.0" encoding="utf-16"?><I/>'],
    ['an external PUBLIC id', '<I a="1" PUBLIC "-//x" "http://x/a.dtd"/>'],
    ['some other declaration', '<!WHATEVER>\n<I/>']
  ])('refuses %s', (_name, text) => {
    expectBlocked(xml(text), 'xml-forbidden-construct')
  })

  it.each([
    ['a default namespace', '<I xmlns="urn:other"/>'],
    ['a default namespace on an inner tag', '<I><T n="a" xmlns="urn:other">1</T></I>'],
    ['a namespace in single quotes', "<I xmlns='urn:other'/>"],
    ['an empty namespace', '<I xmlns=""/>'],
    ['a namespace in capitals', '<I XMLNS="urn:other"/>'],
    ['a namespace after other attributes', '<I n="a" s="1" xmlns = "urn:other"></I>']
  ])('refuses %s', (_name, text) => {
    const result = xml(text)
    expectBlocked(result, 'xml-forbidden-construct')
    expect(details(result).some((detail) => detail.includes('namespace'))).toBe(true)
  })

  it('refuses a prefixed namespace, which no tuning file has', () => {
    expect(xml('<I xmlns:a="urn:other"/>').ok).toBe(false)
    expect(xml('<I><T xmlns:xi="urn:other"/></I>').ok).toBe(false)
  })

  it.each([
    ['an include after a comment', '<I><!-- a --><xi:include href="x"/></I>'],
    ['an include before a comment that names one', '<I><xi:include href="x"/><!-- xi:include --></I>'],
    ['an include between two comments', '<I><!-- a -->\n<xi:include href="x"/>\n<!-- b --></I>'],
    ['an include after a comment opened inside an attribute', '<I n="<!--"><xi:include href="x"/><!-- --></I>'],
    ['the include namespace in an attribute', '<I n="http://www.w3.org/2001/XInclude"><!-- a --></I>']
  ])('still refuses %s', (_name, text) => {
    expect(xml(text).ok).toBe(false)
  })

  it('reports an include on its own line when comments stand before it', () => {
    const result = xml('<I>\n<!-- one\n two -->\n<xi:include href="x"/></I>')
    expect(result.ok ? [] : result.violations.map(({ code, line }) => [code, line])).toEqual([['xml-forbidden-construct', 4]])
  })

  it.each([
    ['the end of a CDATA section alone in the text', '<I>]]></I>'],
    ['the same among other text', '<I><T n="a">1 ]]> 2</T></I>'],
    ['the same after a comment', '<I><!-- a -->]]></I>'],
    ['a comment that ends in three hyphens', '<I><!-- a ---></I>'],
    ['a comment of one hyphen', '<I><!---></I>']
  ])('refuses %s as malformed', (_name, text) => {
    expectBlocked(xml(text), 'xml-malformed')
  })

  it.each([
    ['an entity XML does not define', '<I>&xxe;</I>'],
    ['an entity in an attribute', '<I n="&xxe;"/>'],
    ['a bare ampersand', '<I>Tom & Jerry</I>'],
    ['a reference with no end', '<I>&amp</I>'],
    ['a reference to a NUL', '<I>&#0;</I>'],
    ['a reference to a control character', '<I>&#x1B;</I>'],
    ['a reference past the end of Unicode', '<I>&#x110000;</I>'],
    ['a reference to a surrogate', '<I>&#xD800;</I>'],
    ['a tag that never closes', '<I><T n="a">1</I>'],
    ['tags closed in the wrong order', '<I><L><T></L></T></I>'],
    ['a closing tag in other capitals', '<I><T>1</t></I>'],
    ['a root that never closes', '<I><T>1</T>'],
    ['a closing tag with nothing open', '</I>'],
    ['two roots', '<I/><I/>'],
    ['a second root after the first closes', '<I></I><M></M>'],
    ['text before the root', 'hello <I/>'],
    ['text after the root', '<I/> hello'],
    ['an attribute with no quotes', '<I n=abc/>'],
    ['an attribute with no value', '<I n/>'],
    ['an attribute given twice', '<I n="a" n="b"/>'],
    ['attributes with no space between', '<I a="1"b="2"/>'],
    ['an attribute value that never closes', '<I n="abc/>'],
    ['a < inside an attribute', '<I n="a<b"/>'],
    ['a tag name with a colon', '<I><ns:T/></I>'],
    ['an attribute name with a colon', '<I xml:lang="en"/>'],
    ['a tag name starting with a digit', '<I><1T/></I>'],
    ['a bare <', '<I>a < b</I>'],
    ['a tag cut off at the end', '<I><T'],
    ['a comment that never closes', '<I><!-- abc</I>'],
    ['a comment with -- inside', '<I><!-- a -- b --></I>'],
    ['a space before the tag name', '< I/>'],
    ['tags nested 65 deep', `<I>${'<L>'.repeat(64)}${'</L>'.repeat(64)}</I>`]
  ])('refuses %s as malformed', (_name, text) => {
    expectBlocked(xml(text), 'xml-malformed')
  })

  it.each([
    ['no root at all', ''],
    ['only white space', '  \n '],
    ['only a comment', '<!-- nothing -->'],
    ['only a declaration', '<?xml version="1.0"?>\n'],
    ['an html root', '<html><body/></html>'],
    ['a root in small letters', '<i/>'],
    ['a root with a longer name', '<Instance/>'],
    ['a TDESC root', '<TDESC/>'],
    ['an svg root', '<svg onload="alert(1)"/>']
  ])('refuses %s as not Sims 4 tuning', (_name, text) => {
    expectBlocked(xml(text), 'xml-bad-root')
  })

  it.each([
    ['a NUL', '<I>\0</I>'],
    ['an escape character', '<I>\x1b</I>'],
    ['a form feed', '<I>\f</I>'],
    ['a byte order mark', '\ufeff<I/>'],
    ['a lone surrogate', '<I>\ud800</I>'],
    ['a right-to-left override', '<I n="\u202e"/>']
  ])('refuses %s', (_name, text) => {
    expectBlocked(xml(text), 'control-character')
  })

  it('allows a file of 1 MB and refuses one byte more', () => {
    const limit = 1024 * 1024
    const wrap = (n: number): string => `<I>${'a'.repeat(n - 7)}</I>`
    expectPasses(xml(wrap(limit)))
    expectBlocked(xml(wrap(limit + 1)), 'file-too-large')
    expectBlocked(xml(`<I>${'é'.repeat(limit / 2)}</I>`), 'file-too-large')
  })

  it('refuses an empty list, a path twice, and a bad path', () => {
    expect(codes(validateTuningXmlFiles([]))).toEqual(['no-files'])
    expectBlocked(validateTuningXmlFiles([{ path: 'a.xml', xml: '<I/>' }, { path: 'A.xml', xml: '<I/>' }]), 'duplicate-path')
    for (const path of ['../a.xml', 'a.py', 'a.XML', 'C:/a.xml', 'a.xml.exe', 'tuning\\a.xml']) {
      expectBlocked(xml('<I/>', path), 'bad-path')
    }
  })

  it('reports the file and the line', () => {
    const result = xml('<I>\n  <T>1</T>\n  <T>&xxe;</T>\n</I>', 'tuning/a.xml')
    expect(result.ok ? [] : result.violations.map(({ file, line, code }) => [file, line, code])).toEqual([
      ['tuning/a.xml', 3, 'xml-malformed']
    ])
  })

  it('fails closed, without throwing, on input that is not what the contract says', () => {
    for (const files of [null, undefined, '<I/>', [null], [{ path: 'a.xml' }], [{ path: 'a.xml', xml: 5 }], [{ path: 'a.xml', source: '<I/>' }]]) {
      expect(validateTuningXmlFiles(files as never).ok).toBe(false)
    }
  })
})

describe('string literals that stand side by side, which Python joins into one', () => {
  it.each([
    ['on one line', "message = '{0.' '_label}'\n"],
    ['over two lines in brackets', "message = ('{0.'\n '_label}')\n"],
    ['over two lines with a backslash', "message = '{0.' \\\n    '_label}'\n"],
    ['in three pieces', "message = '{0' '.' '_label}'\n"],
    ['with the underscore alone in a piece', "message = '{0.' '_' 'label}'\n"],
    ['with a raw piece', "message = '{0.' r'_label}'\n"],
    ['with a triple-quoted piece', "message = '''{0.''' '_label}'\n"],
    ['with a comment between the pieces', "message = ('{0.'  # first\n  '_label}')\n"],
    ['as an argument', "logger.info('{0.' '_label}', obj)\n"],
    ['inside an f-string field', "x = f\"{show('{0.' '_label}')}\"\n"],
    ['behind a doubled brace that is split in two', "message = '{' '{0._label}'\n"],
    ['out of the doubled braces of two f-strings', "message = f'{{0.' f'_label}}'\n"],
    ['out of the doubled braces of an f-string and a plain piece', "message = f'{{0.' '_label}'\n"]
  ])('refuses a format field that reaches a private name, put together %s', (_name, source) => {
    const result = py(source)
    expectBlocked(result, 'blocked-name')
    expect(details(result).some((detail) => detail.includes('format field'))).toBe(true)
  })

  it.each([
    ['on one line', "s = '__sub' 'classes__'\n"],
    ['over two lines in brackets', "s = ('__sub'\n     'classes__')\n"],
    ['in three pieces', "s = '_' '_class_' '_'\n"],
    ['with a bytes piece', "s = b'__glo' b'bals__'\n"],
    ['inside an f-string field', "x = f\"{look('__bui' 'ltins__')}\"\n"]
  ])('refuses a special name put together %s', (_name, source) => {
    const result = py(source)
    expectBlocked(result, 'blocked-dunder')
    expect(details(result).some((detail) => detail.includes('side by side'))).toBe(true)
  })

  it('passes strings side by side that hold nothing private once joined', () => {
    expectPasses(py("A = 'hello ' 'world {0.name} ' 'a._b'\nB = ('__in' 'it__')\nC = 'x' f'{label}' 'y'\nD = ['{0.', '_label}']\nE = f'{a:.2f}' f'_{b}' f'{c}._d'\n"))
  })

  it('says it once when one of the pieces holds it alone', () => {
    const field = py("message = '{0._label}' ' and more'\n")
    expect(field.ok ? [] : field.violations.map(({ code, line }) => [code, line])).toEqual([['blocked-name', 1]])
    const dunder = py("s = '__subclasses__' ' and more'\n")
    expect(dunder.ok ? [] : dunder.violations.map(({ code, line }) => [code, line])).toEqual([['blocked-dunder', 1]])
  })
})

describe('special and private names after a dot', () => {
  // Decided on purpose (docs/plan/v0.4.0-mod-maker.md): the names on the allow-list are harmless facts
  // about an object, so they may stand after a dot on any receiver.
  it('allows the allow-listed special names after a dot, such as item.__name__ and fn.__doc__', () => {
    expectPasses(py('n = item.__name__\nd = fn.__doc__\nq = type_of.__qualname__\nm = cls.__module__\n'))
  })

  it.each([
    ['a single underscore', 'x = item._label\n'],
    ['a single underscore on self', 'x = self._label\n'],
    ['a single underscore on a call result', 'x = make()._label\n'],
    ['a name-mangled name', 'x = item.__label\n'],
    ['a name-mangled name on self', 'x = self.__label\n']
  ])('refuses a private name after a dot on any receiver: %s', (_name, source) => {
    expectBlocked(py(source), 'blocked-name')
  })

  it.each(['__class__', '__dict__', '__subclasses__', '__globals__', '__bases__', '__builtins__', '__code__', '__getattribute__'])(
    'refuses the special name %s, which is not on the allow-list, after a dot on any receiver',
    (name) => {
      expectBlocked(py(`x = item.${name}\n`), 'blocked-dunder')
      expectBlocked(py(`x = self.${name}\n`), 'blocked-dunder')
    }
  )
})

describe('names imported out of one of the mod\'s own files', () => {
  const pair = (init: string, mod: string, extra: { path: string; source: string }[] = []): SafetyCheckResult =>
    validatePythonModFiles([{ path: 'demo/__init__.py', source: init }, { path: 'demo/mod.py', source: mod }, ...extra])

  it('refuses a name the package file does not hold, and passes one it does', () => {
    const missing = pair('VERSION = 1\n', 'from . import missing\n')
    expectBlocked(missing, 'import-not-allowed')
    expect(details(missing).some((detail) => detail.includes('"missing"'))).toBe(true)
    expect(missing.ok ? [] : missing.violations.map(({ file, line }) => [file, line])).toEqual([['demo/mod.py', 1]])
    expectPasses(pair('VERSION = 1\n', 'from . import VERSION\n'))
  })

  it.each([
    ['from . import', 'from . import missing\n'],
    ['from the package by its name', 'from demo import missing\n'],
    ['from a module beside it', 'from .sub import missing\n'],
    ['from a module by its full name', 'from demo.sub import missing\n'],
    ['from the folder above', 'from .. import missing\n', 'demo/deep/mod.py'],
    ['among names that are there', 'from . import VERSION, missing\n'],
    ['in brackets', 'from .sub import (there,\n    missing)\n'],
    ['under another name', 'from .sub import missing as there\n']
  ])('refuses a name that is not there: %s', (_name, source, path = 'demo/mod.py') => {
    const result = validatePythonModFiles([
      { path: 'demo/__init__.py', source: 'VERSION = 1\n' },
      { path: 'demo/sub.py', source: 'def there():\n    return 1\n' },
      { path: 'demo/deep/__init__.py', source: '' },
      { path, source }
    ])
    expectBlocked(result, 'import-not-allowed')
    expect(details(result).some((detail) => detail.includes('"missing"'))).toBe(true)
  })

  it.each([
    ['a function', 'def missing():\n    return 1\n'],
    ['an async function', 'async def missing():\n    return 1\n'],
    ['a class', 'class missing:\n    pass\n'],
    ['a class with a decorator', '@decorate\nclass missing(object):\n    pass\n'],
    ['an assignment', 'missing = 1\n'],
    ['an assignment after a semicolon', 'other = 1; missing = 2\n'],
    ['a chained assignment', 'other = missing = 1\n'],
    ['an assignment to several names', 'other, missing = 1, 2\n'],
    ['an annotated assignment', 'missing: int = 1\n'],
    ['an annotated assignment with a subscript in its type', 'missing: Dict[str, int] = {}\n'],
    ['an annotated assignment whose type is a lambda', 'missing: lambda: int = 1\n'],
    ['an annotated assignment whose type is a lambda with a default', 'missing: lambda x=1: int = 2\n'],
    ['an annotated assignment whose type is a lambda in a lambda', 'missing: lambda x=1: lambda y=2: int = 3\n'],
    ['an annotated assignment whose type is a lambda with a lambda default', 'missing: lambda x=lambda: 1: int = 3\n'],
    ['an import', 'import functools as missing\n'],
    ['an import of a dotted name', 'import missing.part\n', [{ path: 'missing/__init__.py', source: '' }, { path: 'missing/part.py', source: '' }]],
    ['a from-import', 'from functools import missing\n'],
    ['a from-import under another name', 'from functools import partial as missing\n'],
    ['a from-import in brackets', 'from functools import (partial,\n    reduce as missing,\n)\n'],
    ['a file of that name in the package', 'VERSION = 1\n', [{ path: 'demo/missing.py', source: '' }]],
    ['a package of that name in the package', 'VERSION = 1\n', [{ path: 'demo/missing/__init__.py', source: '' }]]
  ])('passes a name the package file binds at its top level with %s', (_name, init, extra = []) => {
    expectPasses(pair(init, 'from . import missing\nfrom demo import missing as again\n', extra))
  })

  it.each([
    ['inside a function', 'def f():\n    missing = 1\n'],
    ['an annotation alone, which binds nothing when the file runs', 'missing: int\n'],
    ['an annotation alone with a default-like = inside brackets', 'missing: Dict[str, f(a=1)]\n'],
    ['an annotation alone before a semicolon', 'missing: int; other = 1\n'],
    ['an annotation alone whose lambda has a default', 'missing: lambda x=1: int\n'],
    ['an annotation alone whose lambdas have defaults', 'missing: lambda x=1: lambda y=2: int\n'],
    ['an annotation alone whose lambda has a lambda default', 'missing: lambda x=lambda y=2: 1: int\n'],
    ['its own import of itself with a dot', 'from . import missing\n'],
    ['its own import of itself by its name', 'from demo import missing\n'],
    ['its own import of itself in brackets', 'from . import (\n    missing,\n)\n'],
    ['its own import of itself under another name', 'from . import other as missing\n'],
    ['its own import of itself under a name that leads back to it', 'from . import missing as other\nfrom . import other as missing\n'],
    ['inside a class', 'class A:\n    missing = 1\n'],
    ['as an argument name in a call', 'value = call(missing=1)\n'],
    ['in a comparison', 'value = other == missing\nflag = other <= missing\n'],
    ['as an attribute of something else', 'other = 1\nother.missing = 1\n'],
    ['as something only read', 'value = missing\n'],
    ['in a string', "value = 'missing = 1'\n"],
    ['in a comment', '# missing = 1\nvalue = 1\n'],
    ['as a function of another name that takes it', 'def other(missing):\n    return missing\n']
  ])('refuses a name the package file only mentions: %s', (_name, init) => {
    expectBlocked(pair(init, 'from . import missing\n'), 'import-not-allowed')
  })

  it.each([
    ['with a dot', 'from . import missing\n'],
    ['by its name', 'from demo import missing\n']
  ])('refuses a package file whose only hold on a name is its own import of itself: %s', (_name, init) => {
    const result = validatePythonModFiles([{ path: 'demo/__init__.py', source: init }])
    expectBlocked(result, 'import-not-allowed')
    expect(details(result).some((detail) => detail.includes('"missing"'))).toBe(true)
  })

  it('refuses a module file whose only hold on a name is its own import of itself', () => {
    const files = [{ path: 'demo/__init__.py', source: '' }, { path: 'demo/sub.py', source: 'from .sub import missing\nfrom demo.sub import missing as again\n' }]
    expectBlocked(validatePythonModFiles(files), 'import-not-allowed')
    expectBlocked(validatePythonModFiles([...files, { path: 'demo/mod.py', source: 'from .sub import missing\n' }]), 'import-not-allowed')
  })

  it('passes a package file that imports from itself a name it really holds', () => {
    // A file of that name, and a name bound in another way, are each there whatever the import of itself says.
    expectPasses(pair('from . import missing\n', 'from . import missing\n', [{ path: 'demo/missing.py', source: '' }]))
    expectPasses(pair('missing = 1\nfrom . import missing\n', 'from . import missing\n'))
    expectPasses(pair('real = 1\nfrom . import real as missing\n', 'from . import missing\n'))
    expectPasses(pair('from . import part as missing\n', 'from . import missing\n', [{ path: 'demo/part.py', source: '' }]))
    expectPasses(pair('from .part import missing\n', 'from . import missing\n', [{ path: 'demo/part.py', source: 'missing = 1\n' }]))
  })

  it('checks a module file the same way, and never looks for files under it', () => {
    const files = [
      { path: 'demo/__init__.py', source: '' },
      { path: 'demo/sub.py', source: 'def there():\n    return 1\n' }
    ]
    expectPasses(validatePythonModFiles([...files, { path: 'demo/mod.py', source: 'from .sub import there\nfrom demo.sub import there as t\n' }]))
    expectBlocked(validatePythonModFiles([...files, { path: 'demo/mod.py', source: 'from .sub import mod\n' }]), 'import-not-allowed')
  })

  it('checks a top-level file the same way', () => {
    const util = { path: 'lila_util.py', source: 'def helper():\n    return 1\n' }
    expectPasses(validatePythonModFiles([util, { path: 'lila_main.py', source: 'from lila_util import helper\n' }]))
    expectBlocked(validatePythonModFiles([util, { path: 'lila_main.py', source: 'from lila_util import missing\n' }]), 'import-not-allowed')
  })

  it('says nothing more about a name when the file it comes out of cannot be read', () => {
    const result = pair('VERSION = "never closed\n', 'from . import VERSION\n')
    expect(result.ok ? [] : result.violations.map(({ code, file }) => [code, file])).toEqual([['syntax', 'demo/__init__.py']])
  })
})

describe('blocks with nothing in them', () => {
  it.each([
    ['an if at the end of the file', 'if True:\n'],
    ['an if at the end of the file with no line end', 'if True:'],
    ['a def followed by a line that is not indented', 'def f():\n\nx = 1\n'],
    ['a def followed only by a comment', 'def f():\n    # nothing yet\n'],
    ['a class at the end of the file', 'class A:\n'],
    ['a method with its body at its own depth', 'class A:\n    def f(self):\n    pass\n'],
    ['a body that is less deep', 'if a:\n    if b:\n  pass\n'],
    ['an else with nothing under it', 'if a:\n    pass\nelse:\n'],
    ['an elif with nothing under it', 'if a:\n    pass\nelif b:\nx = 1\n'],
    ['a for with nothing under it', 'for a in b:\nx = 1\n'],
    ['a while with nothing under it', 'while a:\n'],
    ['a try with nothing under it', 'try:\nexcept Exception:\n    pass\n'],
    ['an except with nothing under it', 'try:\n    pass\nexcept Exception:\n'],
    ['a finally with nothing under it', 'try:\n    pass\nfinally:\nx = 1\n'],
    ['a with with nothing under it', 'with a as b:\n'],
    ['an async def with nothing under it', 'async def f():\nx = 1\n'],
    ['an async with with nothing under it', 'async def f():\n    async with a as b:\n    pass\n'],
    ['a body indented by a tab under a header indented by eight spaces', 'if a:\n        if b:\n\tpass\n'],
    ['a body indented by spaces under a header indented by a tab', 'if a:\n\tif b:\n    pass\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('reports the line of the header, once', () => {
    const result = py('import json\n\ndef f():\n\nx = 1\nif True:\n')
    expect(result.ok ? [] : result.violations.map(({ code, line }) => [code, line])).toEqual([
      ['syntax', 3],
      ['syntax', 6]
    ])
  })

  it('refuses a line that holds only a backslash, since the depth of what follows cannot be read', () => {
    expectBlocked(py('if a:\n\\\n    pass\n'), 'syntax')
    expectPasses(py('if a:\n    x = 1 + \\\n2\n'))
  })

  it('passes blocks with a body, whatever stands between the header and it', () => {
    expectPasses(py('def f():\n\n    # a comment at any depth\n# and another\n\n    return 1\n'))
    expectPasses(py('class A:\n    """A docstring is a body."""\n'))
    expectPasses(py('class A:\n    def f(self):\n        pass\n\n    def g(self):\n        return (1,\n2)\n'))
    expectPasses(py('if a:\n\tpass\nelse:\n\tx = [\n1,\n]\n'))
    expectPasses(py('if a: pass\nelse: x = 1\nclass B: pass\ndef f(): return 1\n'))
    expectPasses(py('try:\n    x = 1\nexcept Exception:\n    pass\nfinally:\n    pass\nfor a in b:\n    continue\nwhile a:\n    break\n'))
    expectPasses(py('with a as b:\n    pass\nasync def f():\n    async with a as b:\n        await b\n    async for c in d:\n        pass\n'))
    expectPasses(py('if (a and\n        b):\n    pass\ndef g(a,\n      b):\n    return a\n'))
    expectPasses(py('if a:\r\n    pass\r\n'))
  })
})

describe('brackets that close on something unfinished', () => {
  it.each([
    ['a plus before ]', 'value = [1 + ]\n'],
    ['a minus before ]', 'value = x[1 -]\n'],
    ['a star before )', 'value = (2 *)\n'],
    ['two stars before )', 'value = (2 **)\n'],
    ['a slash before }', 'value = {1 /}\n'],
    ['two slashes before )', 'value = (4 //)\n'],
    ['a percent before )', 'value = (4 %)\n'],
    ['an at sign before )', 'value = (a @)\n'],
    ['an ampersand before )', 'value = (a &)\n'],
    ['a bar before )', 'value = (a |)\n'],
    ['a caret before )', 'value = (a ^)\n'],
    ['a shift before )', 'value = (a <<)\n'],
    ['a comparison before )', 'value = (a ==)\n'],
    ['a not-equals before )', 'value = (a !=)\n'],
    ['a less-than before ]', 'value = [a <]\n'],
    ['a greater-or-equal before )', 'value = (a >=)\n'],
    ['an and before )', 'value = (a and)\n'],
    ['an or before ]', 'value = [a or]\n'],
    ['an is before )', 'value = (a is)\n'],
    ['an in before )', 'value = (a in)\n'],
    ['a not before )', 'value = call(not)\n'],
    ['an equals before )', 'value = call(a=)\n'],
    ['a walrus before )', 'value = (a :=)\n'],
    ['a dot before )', 'value = (a.)\n'],
    ['a plus before a comma', 'value = [1 +, 2]\n'],
    ['an and before a comma', 'value = call(a and, b)\n'],
    ['an equals before a comma', 'value = call(a=, b=1)\n'],
    ['a star before a comma in a call', 'value = call(a *, b)\n'],
    ['a star before ) in a def', 'def f(a, *):\n    pass\n'],
    ['a plus before a comma in a dict', 'value = {1: 2 +, 3: 4}\n'],
    ['the same over several lines', 'value = [\n    1 +\n]\n'],
    ['the same inside another bracket', 'value = call([1, (2 + )])\n']
  ])('refuses %s', (_name, source) => {
    expectBlocked(py(source), 'syntax')
  })

  it('reports the line of the bracket, once', () => {
    const result = py('x = 1\nvalue = [\n    1 +\n]\n')
    expect(result.ok ? [] : result.violations.map(({ code, line }) => [code, line])).toEqual([['syntax', 4]])
  })

  it('passes brackets that close on something whole', () => {
    expectPasses(py('y = arr[1:]\nz = arr[:]\nw = arr[::-1]\nv = arr[1:, ::2]\n'))
    expectPasses(py('a = [1, -2,]\nb = (1,)\nc = {1: -2, 3: +4,}\nd = [not x, ~y]\n'))
    expectPasses(py('fn(*args, **kwargs)\nfn(*a, **k)\ne = [*a, *b]\ng = {**a, **b}\n'))
    expectPasses(py('def f(*args, **kwargs):\n    pass\ndef g(a, *, b):\n    pass\ndef h(*, a):\n    pass\n'))
    expectPasses(py('from typing import Callable\nT = Callable[..., int]\nu = x[..., 0]\nv = x[0, ...]\nw = (...)\nn = (1.)\nm = [1., 2.]\n'))
    expectPasses(py('p = call(a=1, b=(2 + 3))\nq = [x for x in y if x]\nr = (yield)\ns = ()\nt = [[], {}]\n'))
    expectPasses(py('x = f"{n:,} {m:>{w}} {k!r:^10}"\n'))
    expectPasses(py('k = sorted(v, key=lambda *, a=1: a)\nj = call(lambda *args, **kw: args)\n'))
  })
})

describe('the XML declaration and white space, read as XML 1.0 reads them', () => {
  it.each([
    ['the declaration in capitals', '<?XML VERSION="1.0"?><I/>'],
    ['xml in capitals', '<?XML version="1.0"?><I/>'],
    ['xml in mixed case', '<?Xml version="1.0"?><I/>'],
    ['version in capitals', '<?xml VERSION="1.0"?><I/>'],
    ['encoding in capitals', '<?xml version="1.0" ENCODING="utf-8"?><I/>'],
    ['standalone in mixed case', '<?xml version="1.0" Standalone="yes"?><I/>'],
    ['a standalone value in capitals', '<?xml version="1.0" standalone="YES"?><I/>'],
    ['a no-break space after xml', '<?xml\u00a0version="1.0"?><I/>'],
    ['a no-break space before encoding', '<?xml version="1.0"\u00a0encoding="utf-8"?><I/>'],
    ['a no-break space before the end', '<?xml version="1.0"\u00a0?><I/>'],
    ['a wide space after xml', '<?xml\u3000version="1.0"?><I/>']
  ])('refuses a declaration with %s', (_name, text) => {
    expectBlocked(xml(text), 'xml-forbidden-construct')
  })

  it.each([
    ['a no-break space after the tag name', '<I\u00a0a="x"/>'],
    ['a no-break space before the equals sign', '<I a\u00a0="x"/>'],
    ['a no-break space after the equals sign', '<I a=\u00a0"x"/>'],
    ['a no-break space between attributes', '<I a="x"\u00a0b="y"/>'],
    ['a no-break space before the end of a tag', '<I\u00a0/>'],
    ['a no-break space in a closing tag', '<I></I\u00a0>'],
    ['a no-break space after the root', '<I/>\u00a0'],
    ['a no-break space before the root', '\u00a0<I/>'],
    ['a wide space after the tag name', '<I\u3000a="x"/>'],
    ['an en space after the root', '<I/>\u2002'],
    ['a narrow no-break space after the tag name', '<I\u202fa="x"/>']
  ])('refuses %s', (_name, text) => {
    expectBlocked(xml(text), 'xml-malformed')
  })

  it('passes the four white space characters of XML wherever they may stand', () => {
    expectPasses(xml('<?xml\tversion\n=\r\n"1.0"\tencoding = "UTF-8"\nstandalone\t=\t"no" ?>\r\n<I\ta\n=\r\n"x"\tb = \'y\' >\n\t<T\r\n/>\n</I\t>\r\n \t'))
    expectPasses(xml('<I a="no\u00a0break is fine in a value">and\u00a0in text</I>'))
  })
})
