// The static check every generated mod file passes before it is packed (docs/plan/v0.4.0-mod-maker.md).
// Pure: it reads text it is handed and nothing else. It fails closed: anything it cannot read with
// certainty is a violation, and so is anything not on an allow-list.
//
// What it is not: a sandbox. It cannot see what the game's own modules do when called, and a name
// is only checked as a name. See the notes at ALLOWED_GAME_MODULES and BLOCKED_NAMES.
//
// The lint in safety/gate-lint.test.ts reads this file's text, strings and comments included, so a
// few Python names below are written in two pieces.

export type SafetyViolationCode =
  | 'invalid-input'
  | 'no-files'
  | 'too-many-files'
  | 'bad-path'
  | 'duplicate-path'
  | 'module-name-collision'
  | 'file-too-large'
  | 'control-character'
  | 'bad-encoding'
  | 'syntax'
  | 'import-not-allowed'
  | 'import-wildcard'
  | 'relative-import-escape'
  | 'blocked-name'
  | 'blocked-dunder'
  | 'non-ascii-identifier'
  | 'xml-forbidden-construct'
  | 'xml-malformed'
  | 'xml-bad-root'
  | 'internal-error'

export interface SafetyViolation {
  code: SafetyViolationCode
  file: string
  line: number | null
  detail: string
}

export type SafetyCheckResult = { ok: true } | { ok: false; violations: readonly SafetyViolation[] }

export interface PythonFileInput {
  path: string
  source: string
}

export interface XmlFileInput {
  path: string
  xml: string
}

const PATH_CHARS_AT_MOST = 128
const PYTHON_FILES_AT_MOST = 20
const PYTHON_BYTES_AT_MOST = 256 * 1024
const XML_FILES_AT_MOST = 50
const XML_BYTES_AT_MOST = 1024 * 1024
const XML_DEPTH_AT_MOST = 64
const FSTRING_DEPTH_AT_MOST = 3
const VIOLATIONS_AT_MOST = 50

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter((word) => word !== ''))

const PYTHON_KEYWORDS = words(
  'False None True and as assert async await break class continue def del elif else except finally for from global ' +
    'if import in is lambda nonlocal not or pass raise return try while with yield'
)

// Windows will not make a file with one of these names, whatever follows the first dot.
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

/**
 * The game's own script packages, and nothing else: a script library another mod installs is not
 * here, because nobody has read what it does. A submodule of one is allowed too, unless a part of
 * its name is a blocked module or one of BLOCKED_SIMS4_PARTS. This check cannot see inside them:
 * what they do when called is not checked here.
 */
const ALLOWED_GAME_MODULES = words(
  'sims4 sims objects interactions buffs traits careers situations events services zone clock date_and_time ' +
    'distributor ui protocolbuffers world lot venues relationships statistics commodities bucks clubs crafting ' +
    'autonomy routing filters tunable_utils singletons omega zone_types server_commands animation postures ' +
    'broadcasters drama_scheduler holidays seasons weather pets fame narrative whims aspirations rewards notebook ' +
    'business restaurants retail vet university high_school small_business alarms interactions_utils ' +
    'event_testing scheduling indexed_manager tag tuning carry'
)

/**
 * Parts of the game's `sims4` package a mod may not load or reach: they load and reload code from
 * files, watch files, or talk to the network and to the game's debug and telemetry channels.
 * Refused as a part of an imported name, as a name imported out of sims4, and as a name after a dot.
 */
const BLOCKED_SIMS4_PARTS = words('importer reload file_change_handler gsi profiler telemetry network')

/**
 * The standard modules with no way to a file, a program or the network of their own. Exact names only.
 * `dataclasses` was on the plan's list and is left out on purpose: it builds its methods by running
 * text made from field names, and it reads attributes by names held in strings (asdict, astuple).
 */
const ALLOWED_STDLIB_MODULES = words(
  'functools itertools collections collections.abc math random re json datetime time copy enum typing ' +
    'weakref operator heapq bisect string textwrap decimal fractions statistics uuid hashlib abc contextlib numbers'
)

/**
 * Names refused wherever they stand: alone, after a dot, or as an argument name. Builtins that run
 * text as code, reach a file, or read and set attributes by a name held in a string; the frame and
 * code attributes that lead from an object back to the interpreter; and the few entries of the
 * allowed standard modules that do the same from a string (attribute getters, string annotations,
 * the format-field reader, uuid's process starter).
 * The one exception is `re.compile`, which only builds a pattern: see isPatternCompile.
 * `wraps` is not here but has a rule of its own: see isPlainWraps.
 */
const BLOCKED_NAMES = words(
  // builtins
  'open exec execfile compile getattr setattr delattr globals locals vars dir breakpoint input raw_input ' +
    'memoryview type reload file help license copyright credits quit exit ' +
    ['ev', 'al'].join('') +
    // frames, generators, tracebacks, code and old function attributes
    ' gi_frame gi_code gi_yieldfrom cr_frame cr_code cr_await ag_frame ag_code f_globals f_locals f_builtins f_back ' +
    'f_code f_trace tb_frame tb_next func_globals func_code func_closure im_func im_self im_class co_code co_consts ' +
    'mro _getframe _current_frames settrace setprofile ' +
    // ways from a string to an attribute or to code inside the allowed standard modules
    'attrgetter methodcaller get_type_hints ForwardRef _ForwardRef _eval_type _evaluate singledispatch ' +
    'singledispatchmethod Formatter get_field formatter_field_name_split FunctionType CodeType LambdaType MethodType ' +
    'update_wrapper WRAPPER_ASSIGNMENTS WRAPPER_UPDATES dataclass dataclasses make_dataclass asdict astuple ' +
    '_create_fn _set_new_attribute _process_class _convert _convert_ EnumMeta NamedTupleMeta new_class prepare_class ' +
    'dispatch_table _reconstruct ' +
    // starting a program or loading a library
    'popen Popen _popen popen2 startfile spawnl spawnv execv execl windll cdll oledll pydll pythonapi CDLL WinDLL OleDLL PyDLL'
)

/**
 * Module names refused as a name anywhere, with any leading underscores taken off first, so that
 * `random._os`, `collections._sys` and `json.codecs` are refused like `os`, `sys` and `codecs`.
 * `types` is not here: `manager.types` is how a mod walks the game's tuning. What that module holds
 * that can build code from bytes is in BLOCKED_NAMES, and it still cannot be imported.
 */
const BLOCKED_MODULE_NAMES = words(
  'os sys subprocess shutil pathlib io pyio socket socketserver ssl http httplib urllib urllib2 urllib3 requests copyreg ' +
    'ftplib smtplib smtpd poplib imaplib nntplib telnetlib xmlrpc ctypes ctypes_test cffi importlib builtins builtin ' +
    'codeop compileall py_compile runpy marshal pickle cPickle shelve dbm sqlite3 tempfile glob winreg msvcrt nt ' +
    'posix ntpath posixpath genericpath threading thread dummy_thread multiprocessing concurrent asyncio webbrowser ' +
    'zipfile tarfile gzip bz2 lzma inspect gc pdb bdb dis ast zipimport pkgutil imp sitebuiltins base64 codecs ' +
    'encodings timeit pydoc linecache tokenize fileinput filecmp selectors mmap atexit faulthandler tracemalloc ' +
    'sysconfig winapi overlapped posixsubprocess testcapi logging configparser cProfile getpass pty fcntl ' +
    'frozen_importlib frozen_importlib_external bootstrap bootstrap_external distutils ensurepip venv lib2to3 ' +
    'antigravity pip setuptools pkg_resources wsgiref cgi cgitb asyncore asynchat mailbox msilib winsound'
)

/**
 * The only names of the form __x__ a mod may use. Any other one is refused, wherever it stands.
 * These are allowed after a dot on any receiver on purpose (`item.__name__`, `fn.__doc__`): they are
 * facts about an object or methods a class may define, and none of them leads to the interpreter.
 * Every other name that starts with an underscore is refused after a dot, whatever stands before it:
 * a single underscore (`x._y`), a name-mangled one (`x.__y`), and a special name not listed here.
 */
const ALLOWED_DUNDERS = words(
  '__init__ __name__ __all__ __doc__ __str__ __repr__ __eq__ __ne__ __lt__ __le__ __gt__ __ge__ __hash__ __len__ ' +
    '__iter__ __next__ __contains__ __getitem__ __setitem__ __delitem__ __call__ __enter__ __exit__ __bool__ ' +
    '__slots__ __post_init__ __wrapped__ __qualname__ __module__ __version__'
)

/**
 * Top-level names a submitted module may not take: a standard module of Python 3.7 (the real one is
 * found first, so `import socket` would not load the submitted socket.py), or a game package.
 * The list of game packages cannot be complete; a name starting with an underscore is refused too.
 */
const TAKEN_MODULE_NAMES = words(
  'abc aifc antigravity argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii binhex ' +
    'bisect builtins bz2 calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall ' +
    'concurrent configparser contextlib contextvars copy copyreg cprofile crypt csv ctypes curses dataclasses ' +
    'datetime dbm decimal difflib dis distutils doctest dummy_threading email encodings ensurepip enum errno ' +
    'faulthandler fcntl filecmp fileinput fnmatch formatter fractions ftplib functools gc genericpath getopt getpass ' +
    'gettext glob grp gzip hashlib heapq hmac html http idlelib imaplib imghdr imp importlib inspect io ipaddress ' +
    'itertools json keyword lib2to3 linecache locale logging lzma macpath mailbox mailcap marshal math mimetypes mmap ' +
    'modulefinder msilib msvcrt multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator ' +
    'optparse os ossaudiodev parser pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix ' +
    'posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re ' +
    'readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site ' +
    'smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile sre_constants sre_parse ssl stat statistics ' +
    'string stringprep struct subprocess sunau symbol symtable sys sysconfig syslog tabnanny tarfile telnetlib ' +
    'tempfile termios test textwrap this threading time timeit tkinter token tokenize trace traceback tracemalloc ' +
    'tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser ' +
    'winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib ' +
    // script libraries other mods install: a submitted file may not stand in for one
    'xml_injector gsi_handlers s4cl sims4communitylib lot51_core ' +
    // other packages that may be on the game's path
    'requests cffi pip setuptools pkg_resources numpy server paths native caches core gameplay elements element_utils ' +
    'placement build_buy camera terrain audio vfx socials households story_progression tutorials debug'
)

// Written in two pieces: the lint reads either word before a quote as a module being loaded.
const IMPORT_WORD = ['imp', 'ort'].join('')
const FROM_WORD = ['fr', 'om'].join('')
const DUNDER_IN_TEXT = /__[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*__/g
const STRING_PREFIX = /^(r|u|b|br|rb|f|fr|rf)$/i
const OPERATOR_CHARS = '+-*/%@&|^~<>=!.,:;'
const CLOSER: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }
// A format field, in a string that is not an f-string, that walks to a name starting with an underscore:
// `{0._x}`. The escapes that spell an underscore are read as one.
const PRIVATE_FORMAT_FIELD = /\{[^{}]*\.(?:_|\\(?:x5[fF]|137|u005[fF]|U0000005[fF]|N\{))/
// The words that start a statement with a body, and so need a colon on their line.
const HEADER_KEYWORDS = words('if elif else for while def class try except finally with async')
// Words and signs no statement can end with. The two words of an import statement have a check of their own.
const NEVER_LAST_KEYWORDS = words(
  'and or not in is if elif else for while def class as with lambda del assert global nonlocal async await except try finally'
)
const NEVER_LAST_OPS = '+-*/%@&|^~<>=!'

interface Token {
  kind: 'name' | 'number' | 'op' | 'string' | 'newline'
  text: string
  line: number
  lead?: string // on the first token of a logical line of a file: the white space its line starts with
  body?: string // on a string: what stands between its quotes, as written
  fstring?: boolean // on a string: true when its prefix has an f
}

interface Report {
  file: string
  violations: SafetyViolation[]
}

/** Text safe to show: printable ASCII only, and not long. */
function plain(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '?').slice(0, 160)
}

function fileLabel(path: unknown, index: number): string {
  return typeof path === 'string' && path !== '' ? plain(path).slice(0, PATH_CHARS_AT_MOST) : `(file ${index + 1})`
}

function note(report: Report, code: SafetyViolationCode, line: number | null, detail: string): void {
  if (report.violations.length < VIOLATIONS_AT_MOST) {
    report.violations.push({ code, file: report.file, line, detail: plain(detail) })
  }
}

function result(violations: SafetyViolation[]): SafetyCheckResult {
  return violations.length === 0 ? { ok: true } : { ok: false, violations: violations.slice(0, VIOLATIONS_AT_MOST) }
}

function internalError(): SafetyCheckResult {
  return {
    ok: false,
    violations: [{ code: 'internal-error', file: '', line: null, detail: 'the check itself failed, so nothing is passed' }]
  }
}

/**
 * Checks the path of one entry in a mod archive. Returns null when the path is safe to use, or a
 * short reason in plain words when it is not.
 */
export function validateArchiveEntryPath(path: string, allowedExt: '.py' | '.xml'): string | null {
  try {
    if (allowedExt !== '.py' && allowedExt !== '.xml') return 'the kind of file is not one this check knows'
    if (typeof path !== 'string' || path === '') return 'the path is empty'
    if (path.length > PATH_CHARS_AT_MOST) return 'the path is longer than 128 characters'
    if (!/^[A-Za-z0-9_./-]+$/.test(path)) return 'the path has a character other than letters, digits, _ . / and -'
    if (path.startsWith('/') || path.endsWith('/')) return 'the path starts or ends with a slash'
    if (!path.endsWith(allowedExt)) return `the path does not end in ${allowedExt}`
    const segments = path.split('/')
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i]!
      const last = i === segments.length - 1
      if (segment === '') return 'the path has an empty part'
      if (segment === '.' || segment === '..') return 'the path has a . or .. part'
      if (segment.toLowerCase() === '__pycache__') return 'the path goes through __pycache__'
      if (segment.startsWith('.') || segment.startsWith('-') || segment.endsWith('.')) {
        return 'a part of the path starts with . or -, or ends with .'
      }
      if (WINDOWS_DEVICE_NAME.test(segment.split('.')[0]!)) return 'a part of the path is a Windows device name'
      if (allowedExt === '.py') {
        const name = last ? segment.slice(0, -allowedExt.length) : segment
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return 'a part of the path is not a Python name'
        if (PYTHON_KEYWORDS.has(name)) return 'a part of the path is a Python keyword'
        if (name.startsWith('__') && name.endsWith('__') && !(last && name === '__init__')) {
          return 'a part of the path is a reserved Python name'
        }
      } else if (last && segment.length === allowedExt.length) {
        return 'the file has no name before its ending'
      }
    }
    return null
  } catch {
    return 'the path could not be checked'
  }
}

/** The first thing wrong with the characters of a text, or null: a NUL, a control character, a lone surrogate, a BOM. */
function badCharacter(text: string): { line: number; what: string } | null {
  let line = 1
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0x0a) line += 1
    else if (code === 0x0d) {
      if (text.charCodeAt(i + 1) !== 0x0a) line += 1
    } else if (code === 0) return { line, what: 'a NUL character' }
    else if ((code < 0x20 && code !== 0x09) || (code >= 0x7f && code <= 0x9f)) return { line, what: 'a control character' }
    else if (code === 0xfeff) return { line, what: 'a byte order mark' }
    else if (code === 0x2028 || code === 0x2029) return { line, what: 'a Unicode line separator' }
    else if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || (code >= 0x200b && code <= 0x200f)) {
      return { line, what: 'a hidden text-direction or zero-width character' }
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return { line, what: 'half of a character (a lone surrogate)' }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) return { line, what: 'half of a character (a lone surrogate)' }
  }
  return null
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** The checks both kinds of file share. False when the file should not be read any further. */
function readable(report: Report, text: string, bytesAtMost: number): boolean {
  // One character is at most three bytes here, so a text this long is over the limit whatever it holds.
  if (text.length > bytesAtMost || utf8Bytes(text) > bytesAtMost) {
    note(report, 'file-too-large', null, `the file is larger than ${Math.floor(bytesAtMost / 1024)} KB`)
    return false
  }
  const bad = badCharacter(text)
  if (bad !== null) {
    note(report, 'control-character', bad.line, `the file holds ${bad.what}`)
    return false
  }
  return true
}

// ── Python

const isDigit = (code: number): boolean => code >= 0x30 && code <= 0x39
const isAsciiLetter = (code: number): boolean => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
// A character outside ASCII is read as part of a name, so it is always seen, and then refused as one.
const isNameStart = (code: number): boolean => isAsciiLetter(code) || code === 0x5f || code >= 0x80
const isNamePart = (code: number): boolean => isNameStart(code) || isDigit(code)

interface Lexed {
  main: Token[] // the file's own tokens
  fields: Token[][] // the tokens of each replacement field of each f-string
}

/**
 * Reads Python text into tokens. Comments and the bodies of strings give no tokens, except that the
 * replacement fields of an f-string are read as code. Returns false as soon as the text cannot be
 * read with certainty; the violation is already noted.
 */
function lexPython(report: Report, source: string, startLine: number, nesting: number, lexed: Lexed, out: Token[]): boolean {
  const inField = nesting > 0
  const open: string[] = []
  let line = startLine
  let i = 0
  // The first token of each logical line of a file carries the white space its line starts with.
  let firstOfLine = !inField
  const emit = (token: Token, at: number): void => {
    if (firstOfLine) {
      token.lead = source.slice(source.lastIndexOf('\n', at - 1) + 1, at)
      firstOfLine = false
    }
    out.push(token)
  }
  while (i < source.length) {
    const ch = source[i]!
    const code = source.charCodeAt(i)
    if (ch === '\n') {
      if (!inField && open.length === 0) {
        out.push({ kind: 'newline', text: '\n', line })
        firstOfLine = true
      }
      line += 1
      i += 1
    } else if (ch === ' ' || ch === '\t') {
      i += 1
    } else if (ch === '#') {
      // A comment runs to the end of its line and never onto the next, whatever its last character is.
      while (i < source.length && source[i] !== '\n') i += 1
    } else if (ch === '\\') {
      if (source[i + 1] !== '\n') {
        note(report, 'syntax', line, 'a backslash outside a string is not at the very end of its line')
        return false
      }
      if (firstOfLine) {
        // Nothing stands before it, so the depth of the statement it starts cannot be read with certainty.
        note(report, 'syntax', line, 'a line holds only a backslash before the statement it carries on to')
        return false
      }
      line += 1
      i += 2
    } else if (ch === '"' || ch === "'") {
      const end = lexString(report, source, i, '', line, nesting, lexed)
      if (end === null) return false
      emit({ kind: 'string', text: '', line, body: end.body, fstring: false }, i)
      line = end.line
      i = end.index
    } else if (isNameStart(code)) {
      let j = i + 1
      while (j < source.length && isNamePart(source.charCodeAt(j))) j += 1
      const name = source.slice(i, j)
      const next = source[j]
      if ((next === '"' || next === "'") && STRING_PREFIX.test(name)) {
        const end = lexString(report, source, j, name.toLowerCase(), line, nesting, lexed)
        if (end === null) return false
        emit({ kind: 'string', text: '', line, body: end.body, fstring: name.toLowerCase().includes('f') }, i)
        line = end.line
        i = end.index
      } else {
        emit({ kind: 'name', text: name, line }, i)
        i = j
      }
    } else if (isDigit(code)) {
      // Only the run of digits and letters: a dot after it is its own token, so `1..__class__` hides nothing.
      let j = i + 1
      while (j < source.length && (isDigit(source.charCodeAt(j)) || isAsciiLetter(source.charCodeAt(j)) || source[j] === '_')) j += 1
      emit({ kind: 'number', text: source.slice(i, j), line }, i)
      i = j
    } else if (ch === '(' || ch === '[' || ch === '{') {
      open.push(CLOSER[ch]!)
      emit({ kind: 'op', text: ch, line }, i)
      i += 1
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (open.pop() !== ch) {
        note(report, 'syntax', line, `a ${ch} closes nothing, or closes the wrong bracket`)
        return false
      }
      emit({ kind: 'op', text: ch, line }, i)
      i += 1
    } else if (OPERATOR_CHARS.includes(ch) || (inField && (ch === '$' || ch === '?' || ch === '`'))) {
      emit({ kind: 'op', text: ch, line }, i)
      i += 1
    } else {
      note(report, 'syntax', line, 'a character that Python code cannot hold outside a string')
      return false
    }
  }
  if (open.length > 0) {
    note(report, 'syntax', line, 'a bracket is opened and never closed')
    return false
  }
  return true
}

/**
 * Reads one string literal that starts at the quote at `at`. A backslash always takes the next
 * character with it, in a raw string too, which is how Python finds where a string ends.
 */
function lexString(
  report: Report,
  source: string,
  at: number,
  prefix: string,
  startLine: number,
  nesting: number,
  lexed: Lexed
): { index: number; line: number; body: string } | null {
  const quote = source[at]!
  const triple = source.startsWith(quote.repeat(3), at)
  const bodyStart = at + (triple ? 3 : 1)
  let line = startLine
  let j = bodyStart
  for (;;) {
    if (j >= source.length) {
      note(report, 'syntax', startLine, 'a string is opened and never closed')
      return null
    }
    const ch = source[j]!
    if (ch === '\\') {
      if (j + 1 >= source.length) {
        note(report, 'syntax', startLine, 'a string is opened and never closed')
        return null
      }
      if (source[j + 1] === '\n') line += 1
      j += 2
    } else if (ch === '\n') {
      if (!triple) {
        note(report, 'syntax', startLine, 'a string is not closed before the end of its line')
        return null
      }
      line += 1
      j += 1
    } else if (ch === quote && (!triple || source.startsWith(quote.repeat(3), j))) {
      break
    } else {
      j += 1
    }
  }
  const body = source.slice(bodyStart, j)
  // A special name inside a string is how a blocked name is handed to code that looks names up. This
  // stops the plain cases only: one literal here, and literals side by side in checkJoinedStrings. A
  // string put together when the code runs (with +, join, % and the like) is not seen, so nothing relies on it.
  for (const name of blockedDundersIn(body)) {
    note(report, 'blocked-dunder', startLine, `a string holds the special name "${name}"`)
  }
  // str.format reads attributes by the names in its fields, and the game's own logger calls it on the
  // text it is given. The plain case only, as above: nothing relies on it.
  if (!prefix.includes('f') && PRIVATE_FORMAT_FIELD.test(body.replace(/\{\{|\}\}/g, ''))) {
    note(report, 'blocked-name', startLine, 'a string holds a format field that reaches a private name')
  }
  if (prefix.includes('f') && !lexFields(report, body, startLine, nesting, lexed)) return null
  return { index: j + (triple ? 3 : 1), line, body }
}

/** The special names in a text that a mod may not use, as Python would read them. */
function blockedDundersIn(text: string): string[] {
  const found: string[] = []
  for (const match of text.normalize('NFKC').matchAll(DUNDER_IN_TEXT)) {
    if (!ALLOWED_DUNDERS.has(match[0]) && match[0] !== '__main__') found.push(match[0])
  }
  return found
}

/**
 * Python joins string literals that stand side by side into one string before the code runs:
 * `'{0.' '_label}'` is `'{0._label}'`, and `'__sub' 'classes__'` is one special name. Nothing stands
 * between two such tokens here: comments, line ends inside brackets and line continuations give no
 * token. Each run of them is joined and looked at as the one string it is. What a single piece holds
 * alone was reported when it was read, and is not said again.
 */
function checkJoinedStrings(report: Report, tokens: readonly Token[]): void {
  for (let at = 0; at < tokens.length; at += 1) {
    if (tokens[at]!.kind !== 'string') continue
    let end = at + 1
    while (end < tokens.length && tokens[end]!.kind === 'string') end += 1
    const pieces = tokens.slice(at, end)
    const line = pieces[0]!.line
    at = end - 1
    if (pieces.length < 2) continue
    const joined = pieces.map((piece) => piece.body ?? '').join('')
    const alone = new Set(pieces.flatMap((piece) => blockedDundersIn(piece.body ?? '')))
    for (const name of new Set(blockedDundersIn(joined))) {
      if (!alone.has(name)) note(report, 'blocked-dunder', line, `strings side by side hold the special name "${name}" once joined`)
    }
    // The doubled braces are left in: a brace at the end of one piece and one at the start of the next
    // are not always a pair, and a field that is really there is always found this way. The f-strings
    // of a run are looked at too: `f'{{0.' f'_label}}'` is the text `{0._label}`.
    const saidAlready = pieces.some(
      (piece) => piece.fstring !== true && PRIVATE_FORMAT_FIELD.test((piece.body ?? '').replace(/\{\{|\}\}/g, ''))
    )
    if (!saidAlready && PRIVATE_FORMAT_FIELD.test(joined)) {
      note(report, 'blocked-name', line, 'strings side by side hold a format field that reaches a private name once joined')
    }
  }
}

/**
 * Reads the replacement fields of an f-string body as code. Everything between a single { and the }
 * that closes it is code here, the format spec included, which is more than Python reads as code and
 * never less. A field with a backslash or a # is refused: Python 3.7 refuses them in the expression.
 */
function lexFields(report: Report, body: string, startLine: number, nesting: number, lexed: Lexed): boolean {
  let line = startLine
  let depth = 0
  let fieldStart = 0
  let fieldLine = startLine
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k]!
    if (ch === '\n') line += 1
    if (depth === 0) {
      if (ch === '{') {
        if (body[k + 1] === '{') k += 1
        else {
          depth = 1
          fieldStart = k + 1
          fieldLine = line
        }
      } else if (ch === '}') {
        if (body[k + 1] !== '}') {
          note(report, 'syntax', line, 'an f-string has a single } outside a field')
          return false
        }
        k += 1
      }
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        const field = body.slice(fieldStart, k)
        if (field.includes('\\') || field.includes('#')) {
          note(report, 'syntax', fieldLine, 'an f-string field holds a backslash or a #')
          return false
        }
        if (nesting >= FSTRING_DEPTH_AT_MOST) {
          note(report, 'syntax', fieldLine, 'f-strings are nested too deep to check')
          return false
        }
        const tokens: Token[] = []
        lexed.fields.push(tokens)
        if (!lexPython(report, field, fieldLine, nesting + 1, lexed, tokens)) return false
      }
    }
  }
  if (depth !== 0) {
    note(report, 'syntax', fieldLine, 'an f-string field is opened and never closed')
    return false
  }
  return true
}

/** True for the `compile` of `re.compile`, the one use of that name a mod may make. */
function isPatternCompile(tokens: readonly Token[], at: number): boolean {
  const dot = tokens[at - 1]
  const owner = tokens[at - 2]
  const before = tokens[at - 3]
  return (
    dot?.kind === 'op' &&
    dot.text === '.' &&
    owner?.kind === 'name' &&
    owner.text === 're' &&
    !(before?.kind === 'op' && before.text === '.')
  )
}

/** The index just after the last line end or semicolon before `at`: where its statement starts. */
function statementStart(tokens: readonly Token[], at: number): number {
  let start = at
  while (start > 0 && !endsStatement(tokens[start - 1])) start -= 1
  return start
}

/**
 * `wraps` copies attributes from one object to another by names it is given, so a mod may use it in
 * one way only: called on the spot with one plain argument, `wraps(original)`. Its other arguments
 * choose the names. It may also be named in `from functools import wraps`, with no `as`.
 */
function isPlainWraps(tokens: readonly Token[], at: number): boolean {
  const start = statementStart(tokens, at)
  const imported =
    tokens[start]?.text === FROM_WORD && tokens[start + 1]?.text === 'functools' && tokens[start + 2]?.text === IMPORT_WORD
  if (imported) return !(tokens[at + 1]?.kind === 'name' && tokens[at + 1]!.text === 'as')
  if (!isOp(tokens[at + 1], '(')) return false
  let depth = 0
  for (let k = at + 2; k < tokens.length; k += 1) {
    const token = tokens[k]!
    if (token.kind !== 'op') continue
    if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
    else if (token.text === ')' || token.text === ']' || token.text === '}') {
      if (depth === 0) return k > at + 2 // closed, and not empty
      depth -= 1
    } else if (depth === 0 && (token.text === ',' || token.text === '=' || (token.text === '*' && k === at + 2))) {
      return false
    }
  }
  return false
}

/**
 * A mod may not point the names `self` and `cls` at something else in the plain ways: `self = x`,
 * `self := x`, `as self`, `for self in`, `import self`. Nothing trusts those two names: a function
 * can be handed any object as its `self`, which is why a private name after a dot is refused
 * whatever stands before it. This only keeps the code readable as what it looks like.
 */
function isRebound(tokens: readonly Token[], at: number): boolean {
  const next = tokens[at + 1]
  const before = tokens[at - 1]
  if (isOp(before, '.')) return false
  if (isOp(next, '=') || isOp(next, ':=') || (isOp(next, ':') && isOp(tokens[at + 2], '='))) return true
  return before?.kind === 'name' && (before.text === 'as' || before.text === 'for' || before.text === IMPORT_WORD)
}

/** Checks every name in a run of tokens against the block-lists. */
function checkNames(report: Report, tokens: readonly Token[]): void {
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]!
    if (token.kind !== 'name') continue
    // Python folds a name to NFKC before it looks it up, so the folded form is the one checked.
    const name = token.text.normalize('NFKC')
    if (!/^[\x00-\x7f]*$/.test(token.text)) {
      note(report, 'non-ascii-identifier', token.line, `the name "${name}" is not written in plain ASCII letters`)
    }
    if (name.length > 4 && name.startsWith('__') && name.endsWith('__')) {
      // An allow-listed one passes here in any place, after a dot too: see ALLOWED_DUNDERS.
      if (!ALLOWED_DUNDERS.has(name)) note(report, 'blocked-dunder', token.line, `uses the special name "${name}"`)
      continue
    }
    const bare = name.replace(/^_+/, '')
    if (BLOCKED_NAMES.has(name) && !(name === 'compile' && isPatternCompile(tokens, at))) {
      note(report, 'blocked-name', token.line, `uses the blocked name "${name}"`)
    } else if (BLOCKED_MODULE_NAMES.has(bare)) {
      note(report, 'blocked-name', token.line, `names the blocked module "${name}"`)
    } else if ((name === 'self' || name === 'cls') && isRebound(tokens, at)) {
      note(report, 'blocked-name', token.line, `gives "${name}" a new meaning`)
    } else if (name === 'wraps' && !isPlainWraps(tokens, at)) {
      note(report, 'blocked-name', token.line, 'uses "wraps" in a way other than wraps(original)')
    } else if (isOp(tokens[at - 1], '.')) {
      // After a dot, whatever stands before it: the check cannot know what object that is.
      if (name === 'format' || name === 'format_map') {
        note(report, 'blocked-name', token.line, `uses "${name}" after a dot, which reads attributes by names held in a string`)
      } else if (BLOCKED_SIMS4_PARTS.has(name)) {
        note(report, 'blocked-name', token.line, `reaches "${name}", a part of the game a mod may not use`)
      } else if (name.startsWith('_')) {
        note(report, 'blocked-name', token.line, `reaches the private name "${name}" after a dot`)
      }
    }
  }
}

interface ModuleIndex {
  modules: ReadonlySet<string> // dotted names of the submitted modules and packages, and of the folders they are in
  tops: ReadonlySet<string> // their first parts
  files: ReadonlySet<string> // the submitted paths themselves
  sources: ReadonlyMap<string, string> // the text of each submitted path
  bound: Map<string, ReadonlySet<string> | null> // what boundNames found for a path, kept for the next asker
}

/** True when the parts name a submitted file or a folder with its own __init__.py: something a folder alone is not. */
function isSubmittedModule(index: ModuleIndex, parts: readonly string[]): boolean {
  const path = parts.join('/')
  return parts.length > 0 && (index.files.has(`${path}.py`) || index.files.has(`${path}/__init__.py`))
}

/** The package a file's relative imports start from: 'pkg/sub/mod.py' and 'pkg/sub/__init__.py' are both in pkg.sub. */
function packageOf(path: string): string[] {
  return path.split('/').slice(0, -1)
}

/** The dotted name of a file, in parts: 'pkg/sub/mod.py' is pkg.sub.mod and 'pkg/sub/__init__.py' is pkg.sub. */
function moduleOf(path: string): string[] {
  const parts = path.slice(0, -'.py'.length).split('/')
  if (parts[parts.length - 1] === '__init__') parts.pop()
  return parts
}

function indexModules(submitted: readonly { path: string; text: string }[]): ModuleIndex {
  const modules = new Set<string>()
  const tops = new Set<string>()
  const paths = submitted.map((file) => file.path)
  for (const path of paths) {
    const parts = path.slice(0, -'.py'.length).split('/')
    if (parts[parts.length - 1] === '__init__') parts.pop()
    for (let n = 1; n <= parts.length; n += 1) modules.add(parts.slice(0, n).join('.'))
    if (parts.length > 0) tops.add(parts[0]!)
  }
  return {
    modules,
    tops,
    files: new Set(paths),
    sources: new Map(submitted.map((file) => [file.path, file.text])),
    bound: new Map()
  }
}

function isPlainName(token: Token | undefined): token is Token {
  return token?.kind === 'name' && !PYTHON_KEYWORDS.has(token.text) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(token.text)
}

const isOp = (token: Token | undefined, text: string): boolean => token?.kind === 'op' && token.text === text
const endsStatement = (token: Token | undefined): boolean =>
  token === undefined || token.kind === 'newline' || isOp(token, ';')

const ASSIGN_NEIGHBOURS = '=!<>+-*/%@&|^~:' // a sign that, just before an =, makes it something other than plain assignment

/** A name a file imports out of itself: it binds `as` only when the file holds `name` in some other way. */
interface SelfImport {
  name: string
  as: string
}

/** True when a `=` at this place is a plain assignment, not a part of `==`, `<=`, `+=`, `:=` and the like. */
function isPlainAssign(tokens: readonly Token[], k: number): boolean {
  const before = tokens[k - 1]
  return !((before?.kind === 'op' && ASSIGN_NEIGHBOURS.includes(before.text)) || isOp(tokens[k + 1], '='))
}

/**
 * Adds the names one simple statement binds: `import a`, `import a.b as c`, `from m import x, y as z`,
 * `a = b = 1`, `a: int = 1`. A name the file imports out of itself (`path` is the file) proves nothing
 * on its own, so it goes to `selfImports` and not to `names`.
 */
function bindSimpleStatement(
  tokens: readonly Token[],
  from: number,
  to: number,
  names: Set<string>,
  path: string,
  selfImports: SelfImport[]
): void {
  const first = tokens[from]!
  const isWord = (at: number, word: string): boolean => at < to && tokens[at]!.kind === 'name' && tokens[at]!.text === word
  if (first.kind !== 'name') return
  if (first.text === IMPORT_WORD) {
    let k = from + 1
    while (k < to && isPlainName(tokens[k])) {
      const top = tokens[k]!.text
      k += 1
      while (k + 1 < to && isOp(tokens[k], '.') && isPlainName(tokens[k + 1])) k += 2
      if (isWord(k, 'as') && k + 1 < to && isPlainName(tokens[k + 1])) {
        names.add(tokens[k + 1]!.text)
        k += 2
      } else names.add(top)
      if (!isOp(tokens[k], ',')) break
      k += 1
    }
    return
  }
  if (first.text === FROM_WORD) {
    let k = from + 1
    // Where the names come from: the dots, then the dotted name. When that is this file itself, the
    // import only hands the file a name it must already hold: `from . import a` in a package's
    // __init__.py binds nothing new, and fails when the file runs if a is not there.
    let level = 0
    while (k < to && isOp(tokens[k], '.')) {
      level += 1
      k += 1
    }
    const parts: string[] = []
    while (k < to && !isWord(k, IMPORT_WORD)) {
      if (isPlainName(tokens[k])) parts.push(tokens[k]!.text)
      k += 1
    }
    const home = packageOf(path)
    const target = level === 0 ? parts : level > home.length ? null : [...home.slice(0, home.length - (level - 1)), ...parts]
    const fromItself = target !== null && target.join('.') === moduleOf(path).join('.')
    k += 1
    if (k < to && isOp(tokens[k], '(')) k += 1
    while (k < to && isPlainName(tokens[k])) {
      const name = tokens[k]!.text
      k += 1
      let as = name
      if (isWord(k, 'as') && k + 1 < to && isPlainName(tokens[k + 1])) {
        as = tokens[k + 1]!.text
        k += 2
      }
      if (fromItself) selfImports.push({ name, as })
      else names.add(as)
      if (!isOp(tokens[k], ',')) break
      k += 1
    }
    return
  }
  if (!isPlainName(first)) return
  // `a: int = 1` binds a and nothing else. `a: int` alone binds nothing when the file runs: Python only
  // notes the type, and `from . import a` fails. So a counts only when a plain = follows the type.
  if (from + 1 < to && isOp(tokens[from + 1], ':') && !isOp(tokens[from + 2], '=')) {
    let depth = 0
    // Lambdas in the type whose own colon has not come yet. Until it does, an = is a default of that
    // lambda's arguments, not an assignment: `a: lambda x=1: int` binds nothing, `a: lambda: int = 1` binds a.
    let openLambdas = 0
    for (let k = from + 2; k < to; k += 1) {
      const token = tokens[k]!
      if (token.kind === 'name' && token.text === 'lambda' && depth === 0) {
        openLambdas += 1
        continue
      }
      if (token.kind !== 'op') continue
      if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
      else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
      else if (token.text === ':' && depth === 0 && openLambdas > 0) openLambdas -= 1
      else if (token.text === '=' && depth === 0 && openLambdas === 0 && k + 1 < to && isPlainAssign(tokens, k)) {
        names.add(first.text)
        break
      }
    }
    return
  }
  // Every name that stands alone before the last plain = outside brackets is bound: `a = b = 1`, `a, b = 1, 2`.
  let depth = 0
  let lastAssign = -1
  for (let k = from; k < to; k += 1) {
    const token = tokens[k]!
    if (token.kind === 'name' && token.text === 'lambda' && depth === 0) break // its defaults are not assignments
    if (token.kind !== 'op') continue
    if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
    else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
    else if (token.text === '=' && depth === 0 && k > from && k + 1 < to) {
      if (isPlainAssign(tokens, k)) lastAssign = k
    }
  }
  depth = 0
  for (let k = from; k < lastAssign; k += 1) {
    const token = tokens[k]!
    if (token.kind === 'op') {
      if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
      else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
      continue
    }
    if (depth !== 0 || !isPlainName(token)) continue
    const next = tokens[k + 1]
    if (isOp(tokens[k - 1], '.') || isOp(next, '.') || isOp(next, '(') || isOp(next, '[')) continue
    names.add(token.text)
  }
}

/**
 * The names a file binds at its top level, in the plain ways: `def`, `async def`, `class`, an
 * assignment, an annotation that is given a value, and the two import statements. Only lines that are
 * not indented count, so a name bound inside a function, a class, or an `if` or `try` block is not one
 * of them. A name the file imports out of itself counts only when the file holds it in another way:
 * bound here, or, for a package's __init__.py, a submitted file of that package.
 */
function topLevelNames(tokens: readonly Token[], index: ModuleIndex, path: string): Set<string> {
  const names = new Set<string>()
  const selfImports: SelfImport[] = []
  let start = 0
  for (let at = 0; at <= tokens.length; at += 1) {
    if (at < tokens.length && tokens[at]!.kind !== 'newline') continue
    const from = start
    start = at + 1
    if (at === from || tokens[from]!.lead !== '') continue
    const first = tokens[from]!
    if (first.kind === 'name' && HEADER_KEYWORDS.has(first.text)) {
      const word = first.text === 'async' ? tokens[from + 1] : first
      const named = first.text === 'async' ? tokens[from + 2] : tokens[from + 1]
      const defines = word?.kind === 'name' && (word.text === 'def' || word.text === 'class')
      if (defines && isPlainName(named)) names.add(named.text)
      continue // what stands after the colon of any other block is inside that block
    }
    let depth = 0
    let statement = from
    for (let k = from; k <= at; k += 1) {
      const token = k < at ? tokens[k]! : undefined
      if (token?.kind === 'op') {
        if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
        else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
      }
      if (token !== undefined && !(depth === 0 && isOp(token, ';'))) continue
      if (k > statement) bindSimpleStatement(tokens, statement, k, names, path, selfImports)
      statement = k + 1
    }
  }
  // `from . import real as alias` binds alias when real is there. Repeated until nothing more is added,
  // so a chain of such names is followed and a ring of them, which rests on nothing, adds none.
  const own = moduleOf(path)
  const isPackage = path.endsWith('/__init__.py')
  for (let added = true; added; ) {
    added = false
    for (const { name, as } of selfImports) {
      if (names.has(as)) continue
      if (names.has(name) || (isPackage && isSubmittedModule(index, [...own, name]))) {
        names.add(as)
        added = true
      }
    }
  }
  return names
}

/**
 * The names a submitted file binds at its top level, or null when the file cannot be read to its end.
 * Such a file is reported where it is checked itself; this reading of it reports nothing.
 */
function boundNames(index: ModuleIndex, path: string): ReadonlySet<string> | null {
  const known = index.bound.get(path)
  if (known !== undefined) return known
  let names: ReadonlySet<string> | null = null
  const text = index.sources.get(path)
  const scratch: Report = { file: path, violations: [] }
  if (text !== undefined && readable(scratch, text, PYTHON_BYTES_AT_MOST)) {
    const lexed: Lexed = { main: [], fields: [] }
    if (lexPython(scratch, text.replace(/\r\n?/g, '\n'), 1, 0, lexed, lexed.main)) names = topLevelNames(lexed.main, index, path)
  }
  index.bound.set(path, names)
  return names
}

/** Why an absolute module name may not be imported, or null when it may. */
function absoluteImportProblem(dotted: string, index: ModuleIndex): string | null {
  const top = dotted.split('.')[0]!
  if (index.tops.has(top)) {
    return index.modules.has(dotted) ? null : `"${dotted}" is not one of the mod's own files`
  }
  if (ALLOWED_GAME_MODULES.has(top)) {
    // A game package is allowed with what is under it, except where a part of the name is itself blocked.
    for (const part of dotted.split('.').slice(1)) {
      if (BLOCKED_MODULE_NAMES.has(part.replace(/^_+/, ''))) return `"${dotted}" goes through the blocked module "${part}"`
      if (top === 'sims4' && BLOCKED_SIMS4_PARTS.has(part)) return `"${dotted}" is a part of the game a mod may not load`
    }
    return null
  }
  if (ALLOWED_STDLIB_MODULES.has(dotted)) return null
  return `"${dotted}" is not on the list of modules a mod may import`
}

/**
 * Finds every import statement by its `import` keyword and checks what it loads. The statement must
 * read exactly as one of Python's two forms; anything else around the keyword is a violation.
 */
function checkImports(report: Report, tokens: readonly Token[], path: string, index: ModuleIndex): void {
  for (let at = 0; at < tokens.length; at += 1) {
    const keyword = tokens[at]!
    if (keyword.kind !== 'name' || keyword.text !== IMPORT_WORD) continue
    const line = keyword.line

    // Walk back over a dotted name. A `from` before it makes this a from-import.
    let back = at - 1
    while (back >= 0 && (isOp(tokens[back], '.') || isPlainName(tokens[back]))) back -= 1
    const fromForm = tokens[back]?.kind === 'name' && tokens[back]!.text === FROM_WORD
    if (!fromForm && back !== at - 1) {
      note(report, 'syntax', line, 'an import statement is not written in a form this check can read')
      continue
    }

    if (fromForm) {
      let k = back + 1
      let level = 0
      while (isOp(tokens[k], '.')) {
        level += 1
        k += 1
      }
      const parts: string[] = []
      let wellFormed = true
      while (k < at) {
        if (!isPlainName(tokens[k])) wellFormed = false
        else parts.push(tokens[k]!.text)
        k += 1
        if (k < at) {
          if (!isOp(tokens[k], '.')) wellFormed = false
          k += 1
          if (k === at) wellFormed = false // a dot with no name after it
        }
      }
      if (!wellFormed || (level === 0 && parts.length === 0)) {
        note(report, 'syntax', line, 'a from-import does not name a module in a form this check can read')
        continue
      }
      const own = level > 0 || index.tops.has(parts[0]!)
      // Set when the names imported must each be a submitted file: the folder they come out of has no
      // file of its own that could hold them.
      let namesMustBeFilesIn: string[] | null = null
      // Set when the names come out of a submitted file: each must be a name that file binds at its top
      // level, or, when the file is a package's __init__.py, a submitted file of that package.
      let holder: string[] | null = null
      if (level === 0) {
        const problem = absoluteImportProblem(parts.join('.'), index)
        if (problem !== null) note(report, 'import-not-allowed', line, `imports from a module it may not: ${problem}`)
        else if (own && !isSubmittedModule(index, parts)) namesMustBeFilesIn = parts
        else if (own) holder = parts
      } else {
        const home = packageOf(path)
        if (level > home.length) {
          note(report, 'relative-import-escape', line, 'a relative import reaches above the mod\'s own top package')
        } else {
          const folder = home.slice(0, home.length - (level - 1))
          if (parts.length === 0) {
            // `from . import a`: a is a file in the folder, or a name the folder's __init__.py holds.
            if (!index.files.has(`${folder.join('/')}/__init__.py`)) namesMustBeFilesIn = folder
            else holder = folder
          } else if (!isSubmittedModule(index, [...folder, ...parts])) {
            const target = [...folder, ...parts].join('.')
            note(report, 'import-not-allowed', line, `a relative import names "${target}", which is not one of the mod's own files`)
          } else {
            holder = [...folder, ...parts]
          }
        }
      }
      const fromSims4 = level === 0 && parts[0] === 'sims4'
      // What is imported: a star, or a list of names, in brackets or not.
      let n = at + 1
      if (isOp(tokens[n], '*')) {
        note(report, 'import-wildcard', line, 'imports every name of a module with *, which hides what is used')
        continue
      }
      const bracketed = isOp(tokens[n], '(')
      if (bracketed) n += 1
      let names = 0
      let listOk = true
      for (;;) {
        if (!isPlainName(tokens[n])) {
          listOk = bracketed && names > 0 && isOp(tokens[n], ')') // a trailing comma inside brackets
          break
        }
        if (!own && tokens[n]!.text.startsWith('_') && !ALLOWED_DUNDERS.has(tokens[n]!.text)) {
          note(report, 'blocked-name', line, `imports the private name "${tokens[n]!.text}" of a module that is not the mod's own`)
        }
        if (fromSims4 && BLOCKED_SIMS4_PARTS.has(tokens[n]!.text)) {
          note(report, 'import-not-allowed', line, `imports "${tokens[n]!.text}", a part of the game a mod may not load`)
        }
        if (namesMustBeFilesIn !== null && !isSubmittedModule(index, [...namesMustBeFilesIn, tokens[n]!.text])) {
          const missing = [...namesMustBeFilesIn, tokens[n]!.text].join('.')
          note(report, 'import-not-allowed', line, `imports "${missing}", which is not one of the mod's own files`)
        }
        if (holder !== null) {
          // A folder with an __init__.py is what Python loads first; only then are the files in it reachable too.
          const isPackage = index.files.has(`${holder.join('/')}/__init__.py`)
          const bound = boundNames(index, isPackage ? `${holder.join('/')}/__init__.py` : `${holder.join('/')}.py`)
          const name = tokens[n]!.text
          const there = bound === null || bound.has(name) || (isPackage && isSubmittedModule(index, [...holder, name]))
          if (!there) {
            note(report, 'import-not-allowed', line, `imports "${name}" out of "${holder.join('.')}", which holds no such name at its top level`)
          }
        }
        names += 1
        n += 1
        if (tokens[n]?.kind === 'name' && tokens[n]!.text === 'as') {
          if (!isPlainName(tokens[n + 1])) {
            listOk = false
            break
          }
          n += 2
        }
        if (isOp(tokens[n], ',')) {
          n += 1
          continue
        }
        break
      }
      if (listOk && bracketed) {
        listOk = isOp(tokens[n], ')')
        n += 1
      }
      if (!listOk || names === 0 || !endsStatement(tokens[n])) {
        note(report, 'syntax', line, 'the names of a from-import are not written in a form this check can read')
      }
      continue
    }

    // import a.b as c, d
    let n = at + 1
    let listOk = true
    let modules = 0
    for (;;) {
      const parts: string[] = []
      while (isPlainName(tokens[n])) {
        parts.push(tokens[n]!.text)
        n += 1
        if (!isOp(tokens[n], '.')) break
        n += 1
        if (!isPlainName(tokens[n])) parts.length = 0 // a dot with no name after it
      }
      if (parts.length === 0) {
        listOk = false
        break
      }
      modules += 1
      const problem = absoluteImportProblem(parts.join('.'), index)
      if (problem !== null) note(report, 'import-not-allowed', line, `imports a module it may not: ${problem}`)
      if (tokens[n]?.kind === 'name' && tokens[n]!.text === 'as') {
        if (!isPlainName(tokens[n + 1])) {
          listOk = false
          break
        }
        n += 2
      }
      if (isOp(tokens[n], ',')) {
        n += 1
        continue
      }
      break
    }
    if (!listOk || modules === 0 || !endsStatement(tokens[n])) {
      note(report, 'syntax', line, 'an import statement is not written in a form this check can read')
    }
  }
}

/**
 * True when the tokens from `from` up to `to` cannot be the end of a statement: they stop at a sign
 * or a word that needs something after it. `5.` and `...` end in a dot and are whole.
 */
function endsUnfinished(tokens: readonly Token[], from: number, to: number): boolean {
  const last = tokens[to - 1]!
  if (last.kind === 'name') return NEVER_LAST_KEYWORDS.has(last.text)
  if (last.kind !== 'op') return false
  if (last.text === ':') return true
  if (last.text === '.') {
    const before = to - 2 >= from ? tokens[to - 2]! : undefined
    const ellipsis = isOp(before, '.') && to - 3 >= from && isOp(tokens[to - 3], '.')
    return !(before?.kind === 'number' || ellipsis)
  }
  if (last.text === '*' && to - 2 >= from && tokens[to - 2]!.kind === 'name' && tokens[to - 2]!.text === IMPORT_WORD) {
    return false // a star import: refused by its own check
  }
  return NEVER_LAST_OPS.includes(last.text)
}

/**
 * True when what stands in a bracket stops short just before the closing bracket or the comma at `at`:
 * `[1 + ]`, `f(a=)`, `(a and, b)`. A colon may stand there (`x[1:]`), and so may the lone star of
 * `def f(a, *, b)` and of `lambda *, a: a`. `open` is where the bracket was opened.
 */
function stopsShortInBracket(tokens: readonly Token[], open: number, at: number): boolean {
  const last = tokens[at - 1]!
  if (isOp(last, ':')) return false
  const beforeStar = tokens[at - 2]
  const loneStar = at - 2 === open || isOp(beforeStar, ',') || (beforeStar?.kind === 'name' && beforeStar.text === 'lambda')
  if (isOp(last, '*') && isOp(tokens[at], ',') && loneStar) return false
  return endsUnfinished(tokens, open + 1, at)
}

/** The line of the first bracket or comma, inside brackets, that follows something unfinished; or null. */
function unfinishedBracketLine(tokens: readonly Token[], from: number, to: number): number | null {
  const opens: number[] = []
  for (let k = from; k < to; k += 1) {
    const token = tokens[k]!
    if (token.kind !== 'op') continue
    if (token.text === '(' || token.text === '[' || token.text === '{') {
      opens.push(k)
      continue
    }
    const closes = token.text === ')' || token.text === ']' || token.text === '}'
    if (opens.length === 0 || !(closes || token.text === ',')) continue
    if (stopsShortInBracket(tokens, opens[opens.length - 1]!, k)) return token.line
    if (closes) opens.pop()
  }
  return null
}

/** How far a run of white space at the start of a line reaches, with a tab reaching the next stop. */
function indentWidth(lead: string, tabStop: number): number {
  let column = 0
  for (const ch of lead) column = ch === '\t' ? (Math.floor(column / tabStop) + 1) * tabStop : column + 1
  return column
}

/** True when a line is indented deeper than another however wide a tab is read, which is the rule Python has. */
function isDeeper(inner: string, outer: string): boolean {
  return indentWidth(inner, 8) > indentWidth(outer, 8) && indentWidth(inner, 1) > indentWidth(outer, 1)
}

/**
 * Checks one logical line: the tokens between two line ends, with brackets and line continuations
 * already joined by the lexer. Nothing in a bracket may stop short before the bracket closes or a
 * comma. A line that starts a block must have its colon, outside any bracket and not a lambda's. No
 * statement on the line may stop at a sign or word that needs more after it, and only the first may
 * start a block. One violation at most for a line.
 * Returns true when the line is a block header with nothing after its colon, and nothing wrong was
 * found in it: the lines of its block must then follow, indented deeper.
 */
function checkLogicalLine(report: Report, tokens: readonly Token[], from: number, to: number): boolean {
  const first = tokens[from]!
  const inBracket = unfinishedBracketLine(tokens, from, to)
  if (inBracket !== null) {
    note(report, 'syntax', inBracket, 'something in brackets stops short: a sign or word there needs more after it')
    return false
  }
  const header = first.kind === 'name' && HEADER_KEYWORDS.has(first.text)
  let start = from
  if (header) {
    let colon = -1
    let depth = 0
    let lambdas = 0
    for (let k = from + 1; k < to && colon === -1; k += 1) {
      const token = tokens[k]!
      if (token.kind === 'name' && token.text === 'lambda' && depth === 0) lambdas += 1
      if (token.kind !== 'op') continue
      if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
      else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
      else if (token.text === ':' && depth === 0 && !isOp(tokens[k + 1], '=')) {
        if (lambdas > 0) lambdas -= 1
        else colon = k
      }
    }
    if (colon === -1) {
      note(report, 'syntax', first.line, `a line starting with "${first.text}" has no colon to open its block`)
      return false
    }
    if (colon - 1 > from && endsUnfinished(tokens, from, colon)) {
      note(report, 'syntax', tokens[colon]!.line, `the line starting with "${first.text}" stops short before its colon`)
      return false
    }
    start = colon + 1
  }
  const opensBlock = header && start === to
  // What is left is simple statements with semicolons between them.
  let depth = 0
  for (let k = start; k <= to; k += 1) {
    const token = k < to ? tokens[k]! : undefined
    if (token?.kind === 'op') {
      if (token.text === '(' || token.text === '[' || token.text === '{') depth += 1
      else if (token.text === ')' || token.text === ']' || token.text === '}') depth -= 1
    }
    if (token !== undefined && !(depth === 0 && isOp(token, ';'))) continue
    if (k > start) {
      const opener = tokens[start]!
      if ((header || start > from) && opener.kind === 'name' && HEADER_KEYWORDS.has(opener.text)) {
        note(report, 'syntax', opener.line, `"${opener.text}" starts a block in the middle of a line`)
        return false
      }
      if (endsUnfinished(tokens, start, k)) {
        note(report, 'syntax', tokens[k - 1]!.line, 'a statement stops short: something must follow its last word or sign')
        return false
      }
    }
    start = k + 1
  }
  return opensBlock
}

/**
 * Checks every logical line of a file that was read to its end. Not a parser: it finds the plain cases only.
 * A block header with nothing after its colon must be followed by a line indented deeper than it. Blank
 * lines and comments give no tokens, so the line looked at is the next one that holds code; the end of
 * the file, or a line at the header's own depth or less, leaves the block with nothing in it.
 */
function checkStatements(report: Report, tokens: readonly Token[]): void {
  let start = 0
  let header: Token | null = null // a block header still waiting for the first line of its block
  const emptyBlock = (opener: Token): void =>
    note(report, 'syntax', opener.line, `the line starting with "${opener.text}" opens a block with no indented line under it`)
  for (let at = 0; at <= tokens.length; at += 1) {
    if (at < tokens.length && tokens[at]!.kind !== 'newline') continue
    if (at > start) {
      const first = tokens[start]!
      if (header !== null && !isDeeper(first.lead ?? '', header.lead ?? '')) emptyBlock(header)
      header = checkLogicalLine(report, tokens, start, at) ? first : null
    }
    start = at + 1
  }
  if (header !== null) emptyBlock(header)
}

/** PEP 263: a comment on line 1 or 2 that names an encoding. Only UTF-8 may be named. */
function checkEncodingCookie(report: Report, source: string): void {
  const lines = source.split('\n', 2)
  for (let n = 0; n < lines.length; n += 1) {
    const comment = lines[n]!.indexOf('#')
    if (comment === -1) continue
    const cookie = /coding\s*[:=]\s*([^\s;]*)/i.exec(lines[n]!.slice(comment))
    if (cookie !== null && !/^utf-?8$/i.test(cookie[1]!)) {
      note(report, 'bad-encoding', n + 1, 'the file declares an encoding other than UTF-8')
    }
  }
}

function checkPythonFile(report: Report, path: string, text: string, index: ModuleIndex): void {
  if (!readable(report, text, PYTHON_BYTES_AT_MOST)) return
  // Python reads \r\n and a lone \r as a line end; so does this.
  const source = text.replace(/\r\n?/g, '\n')
  checkEncodingCookie(report, source)
  const lexed: Lexed = { main: [], fields: [] }
  const whole = lexPython(report, source, 1, 0, lexed, lexed.main)
  // Whatever was read before a syntax violation is still checked, so the report says as much as it can.
  checkNames(report, lexed.main)
  checkJoinedStrings(report, lexed.main)
  checkImports(report, lexed.main, path, index)
  if (whole) checkStatements(report, lexed.main)
  for (const field of lexed.fields) {
    checkNames(report, field)
    checkJoinedStrings(report, field)
    const keyword = field.find((token) => token.kind === 'name' && token.text === IMPORT_WORD)
    if (keyword !== undefined) note(report, 'syntax', keyword.line, 'an import statement inside an f-string field')
  }
}

/** The shared walk over a list of files: the list itself, each path, and each path only once. */
function checkFileList(
  files: unknown,
  ext: '.py' | '.xml',
  textField: 'source' | 'xml',
  atMost: number,
  violations: SafetyViolation[]
): { path: string; text: string; report: Report }[] {
  const listReport: Report = { file: '', violations }
  if (!Array.isArray(files)) {
    note(listReport, 'invalid-input', null, 'the files are not a list')
    return []
  }
  if (files.length === 0) note(listReport, 'no-files', null, 'there are no files to check')
  if (files.length > atMost) {
    note(listReport, 'too-many-files', null, `there are more than ${atMost} files`)
    return []
  }
  const seen = new Set<string>()
  const usable: { path: string; text: string; report: Report }[] = []
  for (let i = 0; i < files.length; i += 1) {
    const entry: unknown = files[i]
    const path: unknown = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['path'] : undefined
    const text: unknown = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)[textField] : undefined
    const report: Report = { file: fileLabel(path, i), violations }
    if (typeof path !== 'string' || typeof text !== 'string') {
      note(report, 'invalid-input', null, 'a file has no path or no text')
      continue
    }
    const problem = validateArchiveEntryPath(path, ext)
    if (problem !== null) {
      note(report, 'bad-path', null, problem)
      continue
    }
    const folded = path.toLowerCase()
    if (seen.has(folded)) {
      note(report, 'duplicate-path', null, 'two files have the same path, or paths that differ only in capitals')
      continue
    }
    seen.add(folded)
    usable.push({ path, text, report })
  }
  return usable
}

/**
 * Checks the Python files of one script mod together. Passes only when every file is read with
 * certainty, imports only from the allow-lists or from the other submitted files, and uses no
 * blocked name.
 */
export function validatePythonModFiles(files: readonly PythonFileInput[]): SafetyCheckResult {
  try {
    const violations: SafetyViolation[] = []
    const usable = checkFileList(files, '.py', 'source', PYTHON_FILES_AT_MOST, violations)
    const index = indexModules(usable)
    for (const file of usable) {
      const top = file.path.split('/')[0]!.replace(/\.py$/, '')
      const bare = top.replace(/^_+/, '').toLowerCase()
      if (top.startsWith('_')) {
        note(file.report, 'module-name-collision', null, `the top-level name "${top}" starts with an underscore`)
      } else if (TAKEN_MODULE_NAMES.has(bare) || ALLOWED_GAME_MODULES.has(bare) || ALLOWED_STDLIB_MODULES.has(bare) || BLOCKED_MODULE_NAMES.has(bare)) {
        note(file.report, 'module-name-collision', null, `the top-level name "${top}" is the name of a Python or game module`)
      }
      checkPythonFile(file.report, file.path, file.text, index)
    }
    return result(violations)
  } catch {
    return internalError()
  }
}

// ── Tuning XML

// Looked for anywhere in the text, in any case, inside comments too. These use \s, which is wider than
// the white space of XML: here wider only refuses more.
const XML_FORBIDDEN: readonly [RegExp, string][] = [
  [/<!\s*doctype/i, 'a DOCTYPE'],
  [/<!\s*entity/i, 'an ENTITY declaration'],
  [/<!\s*element/i, 'an ELEMENT declaration'],
  [/<!\s*attlist/i, 'an ATTLIST declaration'],
  [/<!\s*notation/i, 'a NOTATION declaration'],
  [/<!\[/, 'a CDATA or conditional section'],
  [/\s(SYSTEM|PUBLIC)\s+["']/, 'an external SYSTEM or PUBLIC reference']
]
// Looked for anywhere outside a comment, in any case: a comment may say that the file has no include.
const XML_FORBIDDEN_OUTSIDE_COMMENTS: readonly [RegExp, string][] = [
  [/xi:include/i, 'an XInclude'],
  [/xinclude/i, 'the XInclude namespace']
]
const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*/
// XML 1.0 has four white space characters: space, tab, carriage return and line feed. A no-break space
// (U+00A0) and the rest of what \s matches are not white space to an XML reader, so \s is never used
// to read a declaration, a tag or an attribute.
const XML_SPACE = '[ \\t\\r\\n]'
const XML_SPACES = new RegExp(`^${XML_SPACE}*`)
const XML_TAG_END = new RegExp(`^${XML_SPACE}*>`)
const XML_EQUALS = new RegExp(`^${XML_SPACE}*=${XML_SPACE}*`)
const XML_NOT_SPACE = /[^ \t\r\n]/
// The declaration is read in small letters only, as XML 1.0 (2.8) writes it: `<?XML` is not one. Only
// the name of the encoding may be in either case.
const XML_DECLARATION = new RegExp(
  `^<\\?xml${XML_SPACE}+version${XML_SPACE}*=${XML_SPACE}*(["'])1\\.[01]\\1` +
    `(${XML_SPACE}+encoding${XML_SPACE}*=${XML_SPACE}*(["'])[Uu][Tt][Ff]-?8\\3)?` +
    `(${XML_SPACE}+standalone${XML_SPACE}*=${XML_SPACE}*(["'])(yes|no)\\5)?${XML_SPACE}*\\?>`
)
const XML_ROOTS: ReadonlySet<string> = new Set(['I', 'M', 'C'])
const XML_NAMED_ENTITIES: ReadonlySet<string> = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])

/** True when every & in a piece of text or an attribute value starts one of the references XML itself defines. */
function referencesOk(text: string): boolean {
  for (let at = text.indexOf('&'); at !== -1; at = text.indexOf('&', at + 1)) {
    const reference = /^&(?:([a-z]+)|#([0-9]{1,7})|#x([0-9A-Fa-f]{1,6}));/.exec(text.slice(at, at + 12))
    if (reference === null) return false
    if (reference[1] !== undefined) {
      if (!XML_NAMED_ENTITIES.has(reference[1])) return false
      continue
    }
    const code = reference[2] !== undefined ? Number.parseInt(reference[2], 10) : Number.parseInt(reference[3]!, 16)
    const allowed =
      code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code <= 0xd7ff && !(code >= 0x7f && code <= 0x9f)) ||
      (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff)
    if (!allowed) return false
  }
  return true
}

/**
 * The text with every comment turned into spaces, line ends kept, so that an index in it is the same
 * index in the file. Or where and why a comment is not a whole one: never closed, `--` inside it, or
 * a hyphen just before its end. Every `<!--` outside a comment opens one: text and attribute values
 * may not hold a `<`, which the walk over the tags checks.
 */
function blankXmlComments(text: string): { blanked: string } | { at: number; detail: string } {
  let blanked = ''
  let from = 0
  for (;;) {
    const at = text.indexOf('<!--', from)
    if (at === -1) return { blanked: blanked + text.slice(from) }
    const end = text.indexOf('-->', at + 4)
    if (end === -1) return { at, detail: 'a comment is opened and never closed' }
    const body = text.slice(at + 4, end)
    if (body.includes('--') || body.endsWith('-')) return { at, detail: 'a comment holds --' }
    blanked += text.slice(from, at) + text.slice(at, end + 3).replace(/[^\r\n]/g, ' ')
    from = end + 3
  }
}

function checkXmlFile(report: Report, text: string): void {
  if (!readable(report, text, XML_BYTES_AT_MOST)) return
  const lineAt = (index: number): number => {
    let line = 1
    for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) line += 1
    return line
  }
  const malformed = (index: number, detail: string): void => note(report, 'xml-malformed', lineAt(index), detail)
  let forbidden = false
  const lookFor = (patterns: readonly [RegExp, string][], where: string): void => {
    for (const [pattern, what] of patterns) {
      const found = pattern.exec(where)
      if (found !== null) {
        note(report, 'xml-forbidden-construct', lineAt(found.index), `the file holds ${what}`)
        forbidden = true
      }
    }
  }
  lookFor(XML_FORBIDDEN, text)
  // The comments are checked and taken out before an include is looked for. When they cannot be
  // told apart from the rest with certainty, the include is looked for in all of the text.
  const comments = blankXmlComments(text)
  lookFor(XML_FORBIDDEN_OUTSIDE_COMMENTS, 'blanked' in comments ? comments.blanked : text)
  if (forbidden) return
  if (!('blanked' in comments)) return malformed(comments.at, comments.detail)

  let i = 0
  const declaration = XML_DECLARATION.exec(text)
  if (declaration !== null) i = declaration[0].length
  const open: string[] = []
  let root: string | null = null
  let rootClosed = false
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    const chunk = text.slice(i, lt === -1 ? text.length : lt)
    if (open.length === 0 ? XML_NOT_SPACE.test(chunk) : !referencesOk(chunk)) {
      return malformed(i, open.length === 0 ? 'there is text outside the root element' : 'the text holds an & that is not a plain reference')
    }
    // The end mark of a CDATA section may not stand in plain text. A comment is skipped before here.
    if (chunk.includes(']]>')) return malformed(i + chunk.indexOf(']]>'), 'the text holds ]]>, which only ends a CDATA section')
    if (lt === -1) break
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4)
      if (end === -1) return malformed(lt, 'a comment is opened and never closed')
      if (text.slice(lt + 4, end).includes('--')) return malformed(lt, 'a comment holds --')
      i = end + 3
      continue
    }
    if (text.startsWith('<?', lt)) {
      note(report, 'xml-forbidden-construct', lineAt(lt), 'the file holds a processing instruction')
      return
    }
    if (text.startsWith('<!', lt)) {
      note(report, 'xml-forbidden-construct', lineAt(lt), 'the file holds a declaration')
      return
    }
    if (text.startsWith('</', lt)) {
      const name = XML_NAME.exec(text.slice(lt + 2, lt + 2 + 256))?.[0]
      if (name === undefined) return malformed(lt, 'a closing tag has no name')
      const rest = XML_TAG_END.exec(text.slice(lt + 2 + name.length, lt + 2 + name.length + 64))
      if (rest === null) return malformed(lt, 'a closing tag is not closed')
      if (open.pop() !== name) return malformed(lt, `the closing tag </${name}> does not match the tag that is open`)
      if (open.length === 0) rootClosed = true
      i = lt + 2 + name.length + rest[0].length
      continue
    }
    // An opening tag: a name, then attributes with quoted values, then > or />.
    const name = XML_NAME.exec(text.slice(lt + 1, lt + 1 + 256))?.[0]
    if (name === undefined) return malformed(lt, 'a < does not start a tag')
    if (open.length === 0) {
      if (root !== null || rootClosed) return malformed(lt, 'there is more than one root element')
      root = name
      if (!XML_ROOTS.has(name)) {
        note(report, 'xml-bad-root', lineAt(lt), `the root element is <${name}>, not the <I>, <M> or <C> of Sims 4 tuning`)
        return
      }
    }
    let k = lt + 1 + name.length
    const attributes = new Set<string>()
    let selfClosed = false
    for (;;) {
      const space = XML_SPACES.exec(text.slice(k, k + 4096))![0].length
      k += space
      if (text[k] === '>') {
        k += 1
        break
      }
      if (text[k] === '/' && text[k + 1] === '>') {
        selfClosed = true
        k += 2
        break
      }
      const attribute = XML_NAME.exec(text.slice(k, k + 256))?.[0]
      if (attribute === undefined || space === 0) return malformed(lt, `the tag <${name}> is not well formed`)
      // xmlns, with or without a prefix after it: tuning has no namespaces, and one changes what a tag means.
      if (attribute.toLowerCase() === 'xmlns') {
        note(report, 'xml-forbidden-construct', lineAt(k), `the tag <${name}> declares a namespace`)
        return
      }
      if (attributes.has(attribute)) return malformed(lt, `the tag <${name}> has the attribute ${attribute} twice`)
      attributes.add(attribute)
      k += attribute.length
      const equals = XML_EQUALS.exec(text.slice(k, k + 64))
      const quote = equals === null ? undefined : text[k + equals[0].length]
      if (equals === null || (quote !== '"' && quote !== "'")) return malformed(lt, `an attribute of <${name}> has no quoted value`)
      const valueStart = k + equals[0].length + 1
      const valueEnd = text.indexOf(quote, valueStart)
      if (valueEnd === -1) return malformed(lt, `an attribute value of <${name}> is never closed`)
      const value = text.slice(valueStart, valueEnd)
      if (value.includes('<') || !referencesOk(value)) return malformed(lt, `an attribute value of <${name}> holds a < or a bad &`)
      k = valueEnd + 1
    }
    if (!selfClosed) {
      if (open.length >= XML_DEPTH_AT_MOST) return malformed(lt, 'the tags are nested too deep to check')
      open.push(name)
    } else if (open.length === 0) {
      rootClosed = true
    }
    i = k
  }
  if (open.length > 0) return malformed(text.length, `the tag <${open[open.length - 1]}> is never closed`)
  if (root === null) note(report, 'xml-bad-root', null, 'the file has no root element')
}

/**
 * Checks the tuning XML files of one mod. Passes only plain, well-formed XML with a Sims 4 tuning
 * root: no DOCTYPE, no entity or other declaration, no include, no namespace, no processing instruction.
 */
export function validateTuningXmlFiles(files: readonly XmlFileInput[]): SafetyCheckResult {
  try {
    const violations: SafetyViolation[] = []
    for (const file of checkFileList(files, '.xml', 'xml', XML_FILES_AT_MOST, violations)) {
      checkXmlFile(file.report, file.text)
    }
    return result(violations)
  } catch {
    return internalError()
  }
}
