// The static check on a Blender script Claude wrote (docs/plan/v0.6.0-3d-creator.md, section 2.3, layer 1 of 3).
// It answers allow or deny before the script is ever written to disk. It is fail closed: the script is read
// token by token, and anything this file does not positively know is a denial. It is not the boundary: the
// audit hook (guard.ts) and the OS sandbox stand behind it. What it adds is that a script which names a file,
// a program, the network, made-up code or a part of Blender outside the short lists below never starts.
//
// The approach is the one of maker/safety-validator.ts (v0.4.0): no parser, a lexer that reads strings, comments,
// numbers and line joins exactly, and rules on the tokens. Its rules were written for Sims mods and refuse
// everyday Blender words (`type`), so the rules here are this file's own.
//
// Python words that the gate lint reads as TypeScript are written in two pieces below.

export const BPY_SCRIPT_CHARS_AT_MOST = 60_000
export const BPY_VIOLATIONS_AT_MOST = 20
export const BPY_ALLOWED_IMPORTS = ['bpy', 'bmesh', 'mathutils', 'math', 'random'] as const

/** The only names that may follow `bpy.data.`: collections of things built in memory. Nothing that loads or holds a file. */
export const BPY_ALLOWED_DATA: readonly string[] = [
  'objects',
  'meshes',
  'materials',
  'collections',
  'curves',
  'lights',
  'cameras',
  'lattices',
  'metaballs',
  'textures',
  'scenes',
  'orphans_purge'
]

/** The only names that may follow `bpy.context.`. No window, no preferences, and no copy of the whole context. */
export const BPY_ALLOWED_CONTEXT: readonly string[] = [
  'scene',
  'view_layer',
  'collection',
  'layer_collection',
  'active_object',
  'object',
  'selected_objects',
  'selected_editable_objects',
  'visible_objects',
  'selectable_objects',
  'editable_objects',
  'edit_object',
  'objects_in_mode',
  'mode',
  'evaluated_depsgraph_get',
  'temp_override',
  'engine'
]

/** The only operator groups that may follow `bpy.ops.`. Everything else (wm, file, render, script, node, ...) is denied. */
export const BPY_ALLOWED_OPS: readonly string[] = ['mesh', 'object', 'transform', 'curve', 'uv', 'material']

export interface BpyViolation {
  code: string
  line: number
  /** Short, for a retry prompt to Claude. Built from fixed text and this file's own lists, never from the script. */
  detail: string
}

export type BpyVerdict = { verdict: 'allow' } | { verdict: 'deny'; violations: readonly BpyViolation[] }

// ── Words

const two = (a: string, b: string): string => [a, b].join('')
const KW_IMPORT = two('imp', 'ort')
const KW_FROM = two('fr', 'om')

const KEYWORDS: ReadonlySet<string> = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
  'else', 'except', 'finally', 'for', 'global', 'if', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise',
  'return', 'try', 'while', 'with', 'yield', KW_IMPORT, KW_FROM
])
const BLOCKED_KEYWORDS: ReadonlySet<string> = new Set(['class', 'async', 'await'])

// Builtins that open a file, run text as code, reach a name through text, hand out a namespace or wait for a person.
// Denied wherever they are written: bare, after a dot, or as a keyword argument.
const BLOCKED_ALWAYS: ReadonlySet<string> = new Set([
  'open', 'exec', two('ev', 'al'), 'compile', 'execfile', 'getattr', 'setattr', 'delattr', 'globals', 'locals', 'vars',
  'breakpoint', 'input', 'memoryview', 'help', 'exit', 'quit', 'reload', 'copyright', 'credits', 'license'
])
// Builtins that are also everyday Blender words (`obj.type`, `type='BEVEL'`): denied as a bare name only.
const BLOCKED_BARE: ReadonlySet<string> = new Set(['type', 'dir'])

// Modules a script has no way to reach once imports are checked. Naming one is denied all the same, bare or
// after a dot, with any leading underscores taken off (`_os`, `_socket`).
const BLOCKED_MODULES: ReadonlySet<string> = new Set([
  'os', 'sys', 'subprocess', 'socket', 'ctypes', 'importlib', 'builtins', 'shutil', 'pathlib', 'tempfile', 'urllib',
  'marshal', 'pickle', 'inspect', 'gc', 'io', 'threading', 'multiprocessing', 'asyncio', 'runpy', 'pkgutil', 'winreg',
  'msvcrt', 'nt', 'posix', 'numpy', 'addon_utils', 'bpy_extras', 'bpy_types', 'bpy_restrict_state', 'zipfile', 'tarfile',
  'http', 'webbrowser', 'atexit', 'zipimport', 'imp', 'ssl', 'ftplib', 'smtplib', 'winapi', 'posixsubprocess', 'bl_ui', 'bl_operators', 'gpu', 'aud', 'imbuf', 'blf', 'bgl', 'idprop', 'freestyle'
])

// Names that walk from a generator, a traceback or a code object to the interpreter's own frames.
const BLOCKED_FRAME_NAMES: ReadonlySet<string> = new Set([
  'f_back', 'f_builtins', 'f_code', 'f_globals', 'f_lasti', 'f_lineno', 'f_locals', 'f_trace', 'f_trace_lines',
  'f_trace_opcodes', 'f_generator', 'gi_frame', 'gi_code', 'gi_running', 'gi_yieldfrom', 'gi_suspended', 'cr_frame',
  'cr_code', 'cr_await', 'cr_origin', 'cr_running', 'cr_suspended', 'ag_frame', 'ag_code', 'ag_await', 'ag_running',
  'tb_frame', 'tb_next', 'tb_lasti', 'tb_lineno', 'co_argcount', 'co_cellvars', 'co_code', 'co_consts', 'co_filename',
  'co_firstlineno', 'co_flags', 'co_freevars', 'co_kwonlyargcount', 'co_lnotab', 'co_name', 'co_names', 'co_nlocals',
  'co_posonlyargcount', 'co_stacksize', 'co_varnames', 'co_qualname', 'co_linetable', 'co_exceptiontable', 'co_lines',
  'co_positions', 'func_globals', 'func_code', 'func_closure', 'func_dict', 'func_defaults'
])

// Blender names that lead to a file, a library, a driver, a handler, the window, text blocks, pictures, node
// trees or the preferences. Denied as the whole name, wherever it is written.
const BLOCKED_BLENDER_NAMES: ReadonlySet<string> = new Set([
  'window_manager', 'window_managers', 'windows', 'clipboard', 'keyconfigs', 'operators', 'path_resolve', 'path_from_id',
  'bl_rna', 'rna_type', 'as_pointer', 'as_module', 'as_string', 'from_string', 'write', 'read', 'expression', 'render',
  'images', 'image', 'node_tree', 'node_group', 'node_groups', 'use_nodes', 'point_cache', 'use_disk_cache',
  'cache_directory', 'cache_file', 'cache_files', 'use_external', 'sequence_editor', 'sequence_editor_create', 'sequences',
  'sequences_all', 'strips', 'strips_all', 'shading_system', 'sound', 'sounds', 'fonts', 'movieclips', 'blend_data',
  'register', 'unregister', 'timers', 'persistent', 'pack', 'unpack', 'pack_all', 'unpack_all', 'ies', 'texts', 'temp_data',
  'screens', 'workspaces', 'volumes', 'user_map', 'use_autopack', 'is_saved', 'is_dirty', 'space_data', 'copybuffer'
])

// The same, as one word of a name split at its underscores: `filepath_raw`, `save_render`, `driver_add`,
// `load_post`. A word inside a longer one (`profile`, `important`) is not a match.
const BLOCKED_NAME_WORDS: ReadonlySet<string> = new Set([
  'file', 'files', 'filepath', 'filepaths', 'filename', 'filenames', 'directory', 'directories', 'library', 'libraries',
  'driver', 'drivers', 'handler', 'handlers', 'msgbus', 'preferences', two('add', 'on'), 'addons', 'script', 'scripts',
  'bytecode', 'save', 'load', 'reload', KW_IMPORT, 'export', 'importer', 'exporter', 'importers', 'exporters', 'sequencer'
])

// Operator names inside an allowed group that bake to disk, read or write a file, pull in an asset, or need a screen.
const BLOCKED_OP_WORDS: ReadonlySet<string> = new Set([
  'bake', 'cache', 'external', 'image', 'images', 'drop', 'asset', 'assets', 'volume', 'speaker', 'simulation', 'node',
  'nodes', 'menu', 'quick', 'paste', 'open', 'render', 'preview', 'fluid', 'smoke', 'ocean', 'sound', 'movie', 'clip'
])
const BLOCKED_MATERIAL_OPS: ReadonlySet<string> = new Set(['copy', 'paste']) // both go through a file in the temp folder

// Text that names a node which reads a file or runs a shader script, wherever it stands in a string.
const BLOCKED_TEXT_PARTS: readonly string[] = ['NodeScript', 'NodeTexImage', 'NodeTexEnvironment', 'NodeTexIES', 'NodeImport', 'OutputFile', 'NodeBake']
// Text that is shaped like a path or an address: a drive, a share, a root, a home folder, a climb, a scheme.
const PATH_LIKE: readonly RegExp[] = [/(^|[^A-Za-z])[A-Za-z]:\//, /:\/\//, /^\/\//, /^\/[A-Za-z0-9._~]/, /^~(\/|$)/, /\.\.\//, /^file:/i]

const STRING_PREFIXES: ReadonlySet<string> = new Set(['r', 'u', 'b', 'f', 'br', 'rb', 'fr', 'rf'])
const OPERATORS_3: readonly string[] = ['**=', '//=', '>>=', '<<=', '...']
const OPERATORS_2: readonly string[] = ['**', '//', '>>', '<<', '<=', '>=', '==', '!=', '->', ':=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '@=']
const OPERATORS_1 = '+-*/%@&|^~<>()[]{},:.;='
const CLOSER: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }
// One number, read exactly, so that `1..real` is a number, a dot and a name, never one long "number".
const NUMBER =
  /(?:0[xX](?:_?[0-9a-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:(?:[0-9](?:_?[0-9])*)?\.[0-9](?:_?[0-9])*|[0-9](?:_?[0-9])*\.?)(?:[eE][+-]?[0-9](?:_?[0-9])*)?[jJ]?)/y
const OLD_OCTAL = /^0[0-9_]*[1-9]/
const NESTING_AT_MOST = 6 // f-strings inside f-strings; Python itself stops sooner
const COLLECTED_AT_MOST = 400

// ── Details: fixed text only

const LIST = (names: readonly string[]): string => names.join(', ')
const SAY = {
  notScript: 'the script must be Python text with at least one statement',
  tooLong: `the script is longer than ${BPY_SCRIPT_CHARS_AT_MOST} characters; write a shorter one`,
  oddCharacter: 'only plain ASCII characters are allowed, in names, text and comments alike',
  stringOpen: 'a text literal is not closed; close it on the same line or use triple quotes',
  stringPrefix: 'only the prefixes r, b, u and f may stand before a text literal, and a name may not touch one',
  stringEscape: 'only the escapes \\n, \\t, \\\' and \\" are allowed in text; use no other backslash',
  stringField: 'an f-string field must be a plain expression: balanced braces, no backslash, no #, no quote of the outer kind and no = at its end',
  stringDeep: 'f-strings are nested too deeply; build the text in steps',
  number: 'a number is written in a way Python may read differently; put a space between a number and a name',
  character: 'a character that is not Python syntax stands outside text and comments',
  join: 'a backslash outside text must be the last character of its line',
  indent: 'the first statement of the script must start at the left edge',
  brackets: 'the brackets (), [] and {} do not match up',
  imports: `only these may be imported, each by its plain name: ${LIST(BPY_ALLOWED_IMPORTS)}. Write "${KW_IMPORT} bpy" with no "as", and "${KW_FROM} X ${KW_IMPORT} names" only for bmesh, mathutils, math and random`,
  special: 'names that start with two underscores are not allowed, apart from the bare __name__',
  private: 'a name that starts with an underscore may not follow a dot',
  specialText: 'text may not hold two underscores in a row; only "__main__" as the whole text is fine',
  specText: 'the format part of an f-string field (after its colon) may not hold an underscore',
  nodeText: 'text may not name a node that reads a file or runs a script; colour parts with cc0_assign(obj, id)',
  pathText: 'text may not be a file path or a web address; the script reads and writes no files',
  syntax: 'class, async, await and ** unpacking are not allowed; write plain functions and name each argument',
  bpyRoot: 'bpy may only be used as bpy.data.<name>, bpy.context.<name> or bpy.ops.<group>.<operator>(...), written in full each time, never stored in a variable',
  bpyData: `after bpy.data. only these are allowed: ${LIST(BPY_ALLOWED_DATA)}`,
  bpyContext: 'after bpy.context. only scene, view_layer, collection, active_object, object, selected_objects and a few more object lists are allowed; reach everything else through bpy.data',
  opsGroup: `bpy.ops is only allowed for these groups: ${LIST(BPY_ALLOWED_OPS)}`,
  opsCall: 'an operator must be called where it is written: bpy.ops.<group>.<operator>(...)',
  opsName: 'this operator bakes, reads or writes a file, pulls in an asset or needs a screen; build the shape with bmesh or mesh operators'
} as const

const blockedName = (word: string): string => `the name "${word}" is not allowed in a script: it can reach files, programs or run text as code`
const blockedBlender = (word: string): string => `the Blender name "${word}" is not allowed: it leads to files, libraries, drivers, handlers, node trees or the window`
const blockedModule = (word: string): string => `the module name "${word}" is not allowed anywhere in a script`

// ── Collecting

interface Found extends BpyViolation {
  order: number
}

class Collector {
  readonly found: Found[] = []
  private readonly seen = new Set<string>()

  add(code: string, line: number, detail: string): void {
    if (this.found.length >= COLLECTED_AT_MOST) return
    const key = `${code}|${line}|${detail}`
    if (this.seen.has(key)) return
    this.seen.add(key)
    this.found.push({ code, line, detail, order: this.found.length })
  }
}

// ── Lexing

type Token =
  | { kind: 'name'; text: string; line: number; column: number }
  | { kind: 'number'; line: number; column: number }
  | { kind: 'string'; line: number; column: number }
  | { kind: 'op'; text: string; line: number; column: number }
  | { kind: 'newline'; line: number; column: number }

const isNameStart = (ch: string): boolean => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9'
const isNameChar = (ch: string): boolean => isNameStart(ch) || isDigit(ch)

/** The four escapes a string may hold, read as the characters they stand for. Any other backslash was refused before. */
function plainText(body: string): string {
  return body.replace(/\\([nt'"])/g, (_all, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch))
}

function checkText(text: string, line: number, whole: boolean, out: Collector): void {
  if (text.includes('__') && !(whole && text === '__main__')) out.add('blocked-text', line, SAY.specialText)
  if (BLOCKED_TEXT_PARTS.some((part) => text.includes(part))) out.add('blocked-text', line, SAY.nodeText)
  if (PATH_LIKE.some((shape) => shape.test(text))) out.add('blocked-text', line, SAY.pathText)
}

/**
 * Reads the script (or one f-string field) into tokens, and reports everything about its strings, numbers and
 * characters that is not as it must be. A field of an f-string is code: it is judged in full, on its own.
 */
function lex(source: string, firstLine: number, depth: number, out: Collector): Token[] {
  const tokens: Token[] = []
  const open: string[] = []
  let line = firstLine
  let lineStart = 0
  let i = 0
  const n = source.length

  /** At a line end: moves past it and counts the line. */
  const passNewline = (): void => {
    if (source[i] === '\r' && source[i + 1] === '\n') i += 2
    else i += 1
    line += 1
    lineStart = i
  }
  const atNewline = (): boolean => source[i] === '\n' || source[i] === '\r'

  /** A string that starts at `i` (its opening quote), with the prefix that stood before it. */
  const readString = (prefix: string, startLine: number, column: number): void => {
    const lower = prefix.toLowerCase()
    const raw = lower.includes('r')
    const formatted = lower.includes('f')
    const quote = source[i]!
    const triple = source.startsWith(quote.repeat(3), i)
    i += triple ? 3 : 1
    const bodyStart = i
    let closed = false
    let badEscape = false
    while (i < n) {
      const ch = source[i]!
      if (ch === '\\') {
        const next = source[i + 1]
        if (raw || next === undefined || !"nt'\"".includes(next)) badEscape = true
        if (next === '\n' || next === '\r') {
          i += 1
          passNewline()
        } else {
          i += 2
        }
        continue
      }
      if (ch === '\n' || ch === '\r') {
        if (!triple) break
        passNewline()
        continue
      }
      if (triple ? source.startsWith(quote.repeat(3), i) : ch === quote) {
        closed = true
        break
      }
      i += 1
    }
    const body = source.slice(bodyStart, Math.min(i, n))
    if (closed) i += triple ? 3 : 1
    tokens.push({ kind: 'string', line: startLine, column })
    if (!closed) {
      out.add('odd-string', startLine, SAY.stringOpen)
      return
    }
    if (badEscape) {
      out.add('odd-string', startLine, SAY.stringEscape)
      return
    }
    if (formatted) readFields(body, startLine, depth, out)
    else checkText(plainText(body), startLine, true, out)
    // `"abc"def` and `"abc"1`: nothing may touch the closing quote but an operator or white space.
    const after = source[i]
    if (after !== undefined && isNameChar(after)) out.add('odd-string', startLine, SAY.stringPrefix)
  }

  while (i < n) {
    const ch = source[i]!
    if (atNewline()) {
      const at = { line, column: i - lineStart }
      passNewline()
      if (open.length === 0 && tokens.length > 0 && tokens[tokens.length - 1]!.kind !== 'newline') tokens.push({ kind: 'newline', ...at })
      continue
    }
    if (ch === ' ' || ch === '\t') {
      i += 1
      continue
    }
    if (ch === '#') {
      while (i < n && !atNewline()) i += 1
      continue
    }
    const column = i - lineStart
    if (ch === '\\') {
      const next = source[i + 1]
      if (next === '\n' || next === '\r') {
        i += 1
        passNewline()
      } else {
        out.add('odd-syntax', line, SAY.join)
        i += 1
      }
      continue
    }
    if (isNameStart(ch)) {
      let end = i + 1
      while (end < n && isNameChar(source[end]!)) end += 1
      const text = source.slice(i, end)
      const next = source[end]
      if (next === '"' || next === "'") {
        const startLine = line
        i = end
        if (STRING_PREFIXES.has(text.toLowerCase())) {
          readString(text, startLine, column)
        } else {
          // Not a prefix Python has: the name is judged as a name, the string as a string, and the pair is refused.
          out.add('odd-string', startLine, SAY.stringPrefix)
          tokens.push({ kind: 'name', text, line: startLine, column })
          readString('', startLine, end - lineStart)
        }
        continue
      }
      tokens.push({ kind: 'name', text, line, column })
      i = end
      continue
    }
    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1] ?? ''))) {
      NUMBER.lastIndex = i
      const match = NUMBER.exec(source)
      const text = match === null ? ch : match[0]
      i += Math.max(text.length, 1)
      tokens.push({ kind: 'number', line, column })
      const after = source[i]
      if (match === null || (after !== undefined && isNameChar(after)) || OLD_OCTAL.test(text)) out.add('odd-number', line, SAY.number)
      continue
    }
    if (ch === '"' || ch === "'") {
      readString('', line, column)
      continue
    }
    const three = source.slice(i, i + 3)
    const pair = source.slice(i, i + 2)
    const text = OPERATORS_3.includes(three) ? three : OPERATORS_2.includes(pair) ? pair : OPERATORS_1.includes(ch) ? ch : null
    if (text === null) {
      out.add('odd-syntax', line, SAY.character)
      i += 1
      continue
    }
    if (text === '(' || text === '[' || text === '{') {
      open.push(CLOSER[text]!)
    } else if (text === ')' || text === ']' || text === '}') {
      if (open.pop() !== text) out.add('odd-syntax', line, SAY.brackets)
    }
    tokens.push({ kind: 'op', text, line, column })
    i += text.length
  }
  if (open.length > 0) out.add('odd-syntax', line, SAY.brackets)
  return tokens
}

/**
 * The body of an f-string: text between the fields is checked as text, and every field is judged as code.
 * A format spec (after the colon) is text again, apart from the fields nested in it: each piece of it between
 * those fields is checked as text, and may hold no underscore (a fill sign repeats: `{'':_<2}` is two of them).
 */
function readFields(body: string, startLine: number, depth: number, out: Collector): void {
  if (depth >= NESTING_AT_MOST) {
    out.add('odd-string', startLine, SAY.stringDeep)
    return
  }
  const n = body.length
  let line = startLine
  let fieldsDeep = 0
  let broken = false
  const fail = (): void => {
    broken = true
    out.add('odd-string', startLine, SAY.stringField)
  }

  /** From just after a field's `{` to just after its `}`. Returns where it stopped. */
  const field = (from: number): number => {
    fieldsDeep += 1
    if (fieldsDeep > NESTING_AT_MOST) {
      fail()
      return n
    }
    let i = from
    const exprLine = line
    let nesting = 0
    let exprEnd = -1
    // The expression: up to the closing brace, a conversion (!r) or the format spec (:), outside every bracket.
    while (i < n) {
      const ch = body[i]!
      if (ch === '#' || ch === '\\') {
        fail()
        return n
      }
      if (ch === '\n' || ch === '\r') {
        if (!(ch === '\r' && body[i + 1] === '\n')) line += 1
        i += 1
        continue
      }
      if (ch === '"' || ch === "'") {
        const triple = body.startsWith(ch.repeat(3), i)
        const close = body.indexOf(triple ? ch.repeat(3) : ch, i + (triple ? 3 : 1))
        if (close < 0) {
          fail()
          return n
        }
        for (let k = i; k < close; k += 1) {
          // Python 3.11 refuses a backslash anywhere in a field and 3.12 reads it as an escape, so no reading is safe.
          if (body[k] === '\\') {
            fail()
            return n
          }
          if (body[k] === '\n' || (body[k] === '\r' && body[k + 1] !== '\n')) line += 1
        }
        i = close + (triple ? 3 : 1)
        continue
      }
      if (ch === '(' || ch === '[' || ch === '{') nesting += 1
      else if (ch === ')' || ch === ']') nesting -= 1
      else if (ch === '}') {
        if (nesting === 0) break
        nesting -= 1
      } else if (nesting === 0 && (ch === ':' || (ch === '!' && body[i + 1] !== '='))) break
      i += 1
    }
    if (i >= n || nesting < 0) {
      fail()
      return n
    }
    exprEnd = i
    const expression = body.slice(from, exprEnd)
    if (expression.trim() === '') {
      fail()
      return n
    }
    judgeCode(expression, exprLine, depth + 1, out)
    // `{type=}`, the debug form: it is no keyword argument, and it copies the field's own text into the result.
    // Outside every bracket an expression never ends in `=`, so this refuses nothing that Python would run.
    if (expression.trimEnd().endsWith('=')) {
      fail()
      return n
    }
    if (body[i] === '!') {
      if (!'rsa'.includes(body[i + 1] ?? ' ') || (body[i + 2] !== '}' && body[i + 2] !== ':')) {
        fail()
        return n
      }
      i += 2
    }
    if (body[i] === ':') {
      i += 1
      let specStart = i
      let specLine = line
      /** The piece of the spec from `specStart` to `end`: text, with no field in it. No backslash is in it either. */
      const specText = (end: number): void => {
        if (end <= specStart) return
        const text = body.slice(specStart, end)
        checkText(text, specLine, false, out)
        if (text.includes('_')) out.add('blocked-text', specLine, SAY.specText)
      }
      while (i < n && body[i] !== '}') {
        const ch = body[i]!
        if (ch === '#' || ch === '\\') {
          fail()
          return n
        }
        if (ch === '{') {
          specText(i)
          i = field(i + 1)
          if (broken) return n
          specStart = i
          specLine = line
          continue
        }
        if (ch === '\n' || (ch === '\r' && body[i + 1] !== '\n')) line += 1
        i += 1
      }
      if (i >= n) {
        fail()
        return n
      }
      specText(i)
    }
    fieldsDeep -= 1
    return i + 1 // past the closing brace
  }

  let i = 0
  let textStart = 0
  let textLine = line
  const flush = (end: number): void => {
    if (end > textStart) checkText(plainText(body.slice(textStart, end)), textLine, false, out)
  }
  while (i < n && !broken) {
    const ch = body[i]!
    if (ch === '{' && body[i + 1] === '{') {
      i += 2
    } else if (ch === '}' && body[i + 1] === '}') {
      i += 2
    } else if (ch === '{') {
      flush(i)
      i = field(i + 1)
      textStart = i
      textLine = line
    } else if (ch === '}') {
      fail()
    } else {
      if (ch === '\n' || (ch === '\r' && body[i + 1] !== '\n')) line += 1
      i += 1
    }
  }
  if (!broken) flush(n)
}

// ── Rules on the tokens

const isOp = (token: Token | undefined, text: string): boolean => token !== undefined && token.kind === 'op' && token.text === text
const isName = (token: Token | undefined): token is Extract<Token, { kind: 'name' }> => token !== undefined && token.kind === 'name'
const isWord = (token: Token | undefined, text: string): boolean => isName(token) && token.text === text
const isPlainName = (token: Token | undefined): token is Extract<Token, { kind: 'name' }> => isName(token) && !KEYWORDS.has(token.text)
const endsStatement = (token: Token | undefined): boolean => token === undefined || token.kind === 'newline' || isOp(token, ';')

/**
 * Every import statement. Returns the tokens that are a module's own name in one, which the name rules skip:
 * an import is judged here, as a whole. Anything but the two plain forms of the five modules is a denial.
 */
function checkImports(tokens: readonly Token[], out: Collector): Set<number> {
  const moduleAt = new Set<number>()
  const handled = new Set<number>()
  const deny = (line: number): void => out.add('import-not-allowed', line, SAY.imports)
  const allowed = (name: string): boolean => (BPY_ALLOWED_IMPORTS as readonly string[]).includes(name)

  /**
   * `name` or `name as other`, from `at`. Returns the index after it, or -1. A name that starts with an
   * underscore is never taken out of a module: `random` keeps the modules it loaded itself under such names.
   */
  const nameWithAlias = (at: number): number => {
    const name = tokens[at]
    if (!isPlainName(name) || name.text.startsWith('_')) return -1
    if (!isWord(tokens[at + 1], 'as')) return at + 1
    return isPlainName(tokens[at + 2]) ? at + 3 : -1
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (!isName(token)) continue
    if (token.text === KW_FROM) {
      const before = tokens[i - 1]
      const starts = endsStatement(before) || isOp(before, ':')
      // from <name>(.<name>)* import ...
      let j = i + 1
      const root = tokens[j]
      let shaped = isPlainName(root)
      if (shaped) {
        j += 1
        while (isOp(tokens[j], '.') && isPlainName(tokens[j + 1])) j += 2
      }
      let plainParts = true
      for (let k = i + 1; k < j; k += 1) {
        const part = tokens[k]
        if (isName(part) && part.text.startsWith('_')) plainParts = false
      }
      shaped = shaped && isWord(tokens[j], KW_IMPORT)
      if (!shaped) {
        // `raise X from Y` and `yield from Y` are not imports. A statement that starts with the word must be one.
        if (starts) deny(token.line)
        continue
      }
      handled.add(j)
      for (let k = i + 1; k < j; k += 1) moduleAt.add(k)
      let ok = plainParts && isName(root) && allowed(root.text) && root.text !== 'bpy'
      // The names: a, b as c   or   (a, b as c,)
      let k = j + 1
      const wrapped = isOp(tokens[k], '(')
      if (wrapped) k += 1
      let count = 0
      for (;;) {
        const next = nameWithAlias(k)
        if (next < 0) break
        count += 1
        k = next
        if (!isOp(tokens[k], ',')) break
        k += 1
      }
      if (wrapped) {
        if (isOp(tokens[k], ')')) k += 1
        else ok = false
      }
      if (count === 0 || !endsStatement(tokens[k])) ok = false
      if (!ok) deny(token.line)
      continue
    }
    if (token.text === KW_IMPORT && !handled.has(i)) {
      // import <name> [as <name>], ...   No dotted names, and bpy only under its own name.
      let ok = true
      let k = i + 1
      let count = 0
      for (;;) {
        const root = tokens[k]
        if (!isPlainName(root)) {
          ok = false
          break
        }
        moduleAt.add(k)
        if (!allowed(root.text)) ok = false
        count += 1
        k += 1
        if (isWord(tokens[k], 'as')) {
          if (root.text === 'bpy' || !isPlainName(tokens[k + 1])) ok = false
          k += 2
        }
        if (!isOp(tokens[k], ',')) break
        k += 1
      }
      if (count === 0 || !endsStatement(tokens[k])) ok = false
      if (!ok) deny(token.line)
    }
  }
  return moduleAt
}

/**
 * Why a name may not be written, or null. `afterDot`: it follows a dot. `beforeEquals`: it is a keyword argument
 * or is assigned to, which takes an `=` with a value after it (the `=` that ends `f"{type=}"` has none).
 */
function nameProblem(name: string, afterDot: boolean, beforeEquals: boolean): { code: string; detail: string } | null {
  if (name.startsWith('__')) return name === '__name__' && !afterDot ? null : { code: 'special-name', detail: SAY.special }
  if (afterDot && name.startsWith('_')) return { code: 'private-name', detail: SAY.private }
  const bare = name.replace(/^_+/, '')
  if (BLOCKED_MODULES.has(bare)) return { code: 'blocked-module', detail: blockedModule(bare) }
  if (BLOCKED_ALWAYS.has(name)) return { code: 'blocked-name', detail: blockedName(name) }
  if (BLOCKED_BARE.has(name) && !afterDot && !beforeEquals) return { code: 'blocked-name', detail: blockedName(name) }
  if (BLOCKED_FRAME_NAMES.has(name)) return { code: 'blocked-name', detail: blockedName(name) }
  if (BLOCKED_BLENDER_NAMES.has(name)) return { code: 'blocked-name', detail: blockedBlender(name) }
  for (const word of name.toLowerCase().split('_')) {
    if (BLOCKED_NAME_WORDS.has(word)) return { code: 'blocked-name', detail: blockedBlender(word) }
  }
  return null
}

/** `bpy` must be followed by `.data.<listed>`, `.context.<listed>` or `.ops.<group>.<operator>(`. Nothing else, and never alone. */
function checkBpy(tokens: readonly Token[], at: number, out: Collector): void {
  const line = tokens[at]!.line
  const part = tokens[at + 2]
  if (!isOp(tokens[at + 1], '.') || !isName(part)) {
    out.add('bpy-not-allowed', line, SAY.bpyRoot)
    return
  }
  const member = tokens[at + 4]
  const hasMember = isOp(tokens[at + 3], '.') && isName(member)
  if (part.text === 'data' || part.text === 'context') {
    const list = part.text === 'data' ? BPY_ALLOWED_DATA : BPY_ALLOWED_CONTEXT
    if (!hasMember) out.add('bpy-not-allowed', line, SAY.bpyRoot)
    else if (!list.includes(member.text)) out.add('bpy-not-allowed', member.line, part.text === 'data' ? SAY.bpyData : SAY.bpyContext)
    return
  }
  if (part.text !== 'ops') {
    out.add('bpy-not-allowed', line, SAY.bpyRoot)
    return
  }
  if (!hasMember) {
    out.add('bpy-not-allowed', line, SAY.bpyRoot)
    return
  }
  if (!BPY_ALLOWED_OPS.includes(member.text)) {
    out.add('ops-not-allowed', member.line, SAY.opsGroup)
    return
  }
  const operator = tokens[at + 6]
  if (!isOp(tokens[at + 5], '.') || !isName(operator) || !isOp(tokens[at + 7], '(')) {
    out.add('ops-not-allowed', member.line, SAY.opsCall)
    return
  }
  const words = operator.text.toLowerCase().split('_')
  if (words.some((word) => BLOCKED_OP_WORDS.has(word)) || (member.text === 'material' && BLOCKED_MATERIAL_OPS.has(operator.text))) {
    out.add('ops-not-allowed', operator.line, SAY.opsName)
  }
}

function checkTokens(tokens: readonly Token[], out: Collector): void {
  const moduleAt = checkImports(tokens, out)
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    const before = tokens[i - 1]
    if (token.kind === 'op') {
      // `**` right after an opening bracket, a comma or `lambda` unpacks a dict into arguments named by its text.
      if (token.text === '**' && (isOp(before, '(') || isOp(before, ',') || isOp(before, '{') || isWord(before, 'lambda'))) {
        out.add('blocked-syntax', token.line, SAY.syntax)
      }
      continue
    }
    if (token.kind !== 'name' || moduleAt.has(i)) continue
    if (KEYWORDS.has(token.text)) {
      if (BLOCKED_KEYWORDS.has(token.text)) out.add('blocked-syntax', token.line, SAY.syntax)
      continue
    }
    const problem = nameProblem(token.text, isOp(before, '.'), isOp(tokens[i + 1], '=') && !endsStatement(tokens[i + 2]))
    if (problem !== null) out.add(problem.code, token.line, problem.detail)
    if (token.text === 'bpy') checkBpy(tokens, i, out)
  }
}

/** One piece of code: the whole script (depth 0) or the expression of one f-string field. */
function judgeCode(source: string, firstLine: number, depth: number, out: Collector): Token[] {
  const tokens = lex(source, firstLine, depth, out)
  checkTokens(tokens, out)
  return tokens
}

function deny(found: readonly Found[]): BpyVerdict {
  const sorted = [...found].sort((a, b) => a.line - b.line || a.order - b.order).slice(0, BPY_VIOLATIONS_AT_MOST)
  const violations = sorted.map(({ code, line, detail }) => Object.freeze({ code, line, detail }))
  return Object.freeze({ verdict: 'deny', violations: Object.freeze(violations) })
}

const ALLOW: BpyVerdict = Object.freeze({ verdict: 'allow' })
const whole = (code: string, detail: string): BpyVerdict => deny([{ code, line: 0, detail, order: 0 }])

/**
 * Allow or deny for one generated script. Never throws: a value that is not text, a script it cannot read to
 * the end, and anything that goes wrong inside this check are all a denial. The script is not changed, and
 * the caller must hand the sandbox exactly the text that was allowed here (the app's own prelude goes in front
 * of it afterwards, and is never judged: it is ours).
 */
export function judgeBpyScript(source: unknown): BpyVerdict {
  try {
    if (typeof source !== 'string') return whole('not-a-script', SAY.notScript)
    if (source.length > BPY_SCRIPT_CHARS_AT_MOST) return whole('too-long', SAY.tooLong)
    const out = new Collector()
    let line = 1
    for (let i = 0; i < source.length; i += 1) {
      const code = source.charCodeAt(i)
      if (code === 0x0a || (code === 0x0d && source.charCodeAt(i + 1) !== 0x0a)) line += 1
      else if (code !== 0x09 && code !== 0x0d && (code < 0x20 || code > 0x7e)) out.add('odd-character', line, SAY.oddCharacter)
    }
    // Nothing is read past a character Python and this lexer could read differently.
    if (out.found.length > 0) return deny(out.found)
    const tokens = judgeCode(source, 1, 0, out)
    const first = tokens[0]
    if (first === undefined) return whole('not-a-script', SAY.notScript)
    if (first.column !== 0) out.add('odd-syntax', first.line, SAY.indent)
    return out.found.length === 0 ? ALLOW : deny(out.found)
  } catch {
    return whole('not-a-script', SAY.notScript)
  }
}
