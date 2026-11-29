// The static check on a generated Blender script (docs/plan/v0.6.0-3d-creator.md, section 2.3, layer 1).
// Two halves: scripts of the kind Claude really writes must pass, and every way out of the allowed set must not.
import { describe, expect, it } from 'vitest'
import {
  BPY_ALLOWED_CONTEXT,
  BPY_ALLOWED_DATA,
  BPY_ALLOWED_IMPORTS,
  BPY_ALLOWED_OPS,
  BPY_SCRIPT_CHARS_AT_MOST,
  BPY_VIOLATIONS_AT_MOST,
  type BpyVerdict,
  judgeBpyScript
} from './verdict.ts'

const VASE = `import bpy
import bmesh
import math
from mathutils import Vector, Matrix

# A small round vase, built ring by ring.
def make_vase(name, segments=24):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    profile = [(0.05, 0.0), (0.09, 0.06), (0.11, 0.14), (0.06, 0.24), (0.07, 0.30)]
    prev = None
    for radius, height in profile:
        ring = []
        for i in range(segments):
            angle = 2.0 * math.pi * i / segments
            ring.append(bm.verts.new((radius * math.cos(angle), radius * math.sin(angle), height)))
        if prev is not None:
            for i in range(segments):
                bm.faces.new((prev[i], prev[(i + 1) % segments], ring[(i + 1) % segments], ring[i]))
        prev = ring
    bm.faces.new(list(reversed(bm.verts[:segments])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj

vase = make_vase("Vase")
if vase.type == 'MESH':
    bevel = vase.modifiers.new(name="Bevel", type='BEVEL')
    bevel.width = 0.002
    bevel.segments = 2
for poly in vase.data.polygons:
    poly.use_smooth = True
for v in vase.data.vertices:
    v.select = True
bpy.context.view_layer.objects.active = vase
vase.select_set(True)
bpy.ops.object.modifier_apply(modifier="Bevel")
bpy.ops.object.shade_smooth()
cc0_assign(vase, "ceramic-white")
vase.location = Vector((0.0, 0.0, 0.0))
vase.rotation_euler[2] = math.radians(15)
label = f"vase_{len(vase.data.vertices)}"
print(label, "{} faces".format(len(vase.data.polygons)))
`

const PLANT = `import bpy, bmesh
import random
from math import pi, sin, cos, radians
from mathutils import Vector, Euler, Matrix
import mathutils as mu

random.seed(7)
POT_HEIGHT = 0.18
LEAF_COUNT = 9


def _ring(bm, radius, z, n=20):
    return [bm.verts.new((radius * cos(2 * pi * k / n), radius * sin(2 * pi * k / n), z)) for k in range(n)]


def build_pot():
    bm = bmesh.new()
    rings = [_ring(bm, r, z) for r, z in ((0.07, 0.0), (0.10, POT_HEIGHT), (0.085, POT_HEIGHT - 0.01))]
    for lower, upper in zip(rings, rings[1:]):
        count = len(lower)
        for k in range(count):
            bm.faces.new([lower[k], lower[(k + 1) % count], upper[(k + 1) % count], upper[k]])
    bm.faces.new(rings[0][::-1])
    bm.normal_update()
    mesh = bpy.data.meshes.new("Pot")
    bm.to_mesh(mesh)
    bm.free()
    pot = bpy.data.objects.new("Pot", mesh)
    bpy.context.collection.objects.link(pot)
    return pot


def build_leaf(index):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=2, y_segments=6, size=0.5)
    bmesh.ops.scale(bm, vec=(0.05, 0.16, 1.0), verts=bm.verts)
    for vert in bm.verts:
        bend = (vert.co.y + 0.16) ** 2
        vert.co.z += bend * 0.9
        vert.co.x *= 1.0 - abs(vert.co.y) * 2.5 if abs(vert.co.y) < 0.4 else 0.0
    mesh = bpy.data.meshes.new(f"Leaf.{index:03d}")
    bm.to_mesh(mesh)
    bm.free()
    leaf = bpy.data.objects.new(mesh.name, mesh)
    turn = 2 * pi * index / LEAF_COUNT + random.uniform(-0.2, 0.2)
    leaf.rotation_euler = Euler((radians(random.uniform(20, 55)), 0.0, turn), 'XYZ')
    leaf.location = Vector((0.0, 0.0, POT_HEIGHT)) + Matrix.Rotation(turn, 4, 'Z') @ Vector((0.0, 0.02, 0.0))
    bpy.context.scene.collection.objects.link(leaf)
    solid = leaf.modifiers.new("Solidify", 'SOLIDIFY')
    solid.thickness = 0.003
    return leaf


pot = build_pot()
cc0_assign(pot, 'terracotta')
leaves = [build_leaf(i) for i in range(LEAF_COUNT)]
for leaf in leaves:
    cc0_assign(leaf, "leaf-green")
    leaf.data.materials[0].diffuse_color = (0.1, 0.5, 0.15, 1.0)

soil = bpy.data.meshes.new("Soil")
soil_bm = bmesh.new()
bmesh.ops.create_circle(soil_bm, cap_ends=True, segments=20, radius=0.09)
bmesh.ops.translate(soil_bm, vec=(0, 0, POT_HEIGHT - 0.02), verts=soil_bm.verts)
soil_bm.to_mesh(soil)
soil_bm.free()
soil_obj = bpy.data.objects.new("Soil", soil)
bpy.context.scene.collection.objects.link(soil_obj)
cc0_material("soil-dark")
cc0_assign(soil_obj, "soil-dark")

total = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH')
assert total < 4000, "too many faces: %d" % total
bounds = [mu.Vector(corner) for o in bpy.data.objects for corner in o.bound_box]
lowest = min((o.matrix_world @ c).z for o in bpy.data.objects for c in map(Vector, o.bound_box))
if __name__ == "__main__":
    print("plant ready", len(leaves), lowest)
`

const LAMP = `import bpy
import math

def add_part(kind, name, **_unused):
    pass

bpy.ops.object.select_all(action='DESELECT')
bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.08, depth=0.02, location=(0, 0, 0.01))
base = bpy.context.active_object
base.name = "LampBase"
bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.008, depth=0.34, location=(0, 0, 0.19))
stem = bpy.context.object
bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=0.11, radius2=0.06, depth=0.12, location=(0, 0, 0.40))
shade = bpy.context.active_object
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.normals_make_consistent(inside=False)
bpy.ops.uv.smart_project(angle_limit=math.radians(66))
bpy.ops.uv.pack_islands(margin=0.02)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.transform.resize(value=(1.0, 1.0, 1.1))
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bpy.ops.curve.primitive_bezier_circle_add(radius=0.03, location=(0, 0, 0.33))
ring = bpy.context.active_object
ring.data.bevel_depth = 0.002
bpy.ops.object.convert(target='MESH')
for obj, material in ((base, "metal-brass"), (stem, "metal-brass"), (shade, "fabric-linen"), (ring, "metal-brass")):
    cc0_assign(obj, material)
    obj.select_set(True)
bpy.context.view_layer.objects.active = base
with bpy.context.temp_override(active_object=base, selected_editable_objects=[base, stem, shade, ring]):
    bpy.ops.object.join()
lamp = bpy.context.view_layer.objects.active
lamp.data.use_auto_smooth = True if hasattr_free(lamp) else False
bpy.ops.object.origin_set(type='ORIGIN_GEOMETRY', center='BOUNDS')
bpy.data.objects.remove(bpy.data.objects["LampBase"], do_unlink=True) if False else None
depsgraph = bpy.context.evaluated_depsgraph_get()
evaluated = lamp.evaluated_get(depsgraph)
print(bpy.context.mode, len(bpy.context.selected_objects), evaluated.name)
`.replace('hasattr_free(lamp)', 'len(lamp.data.polygons) > 0').replace(', **_unused', '')

const ODDS_AND_ENDS = `import bpy
import bmesh
import math, random
from bmesh.types import BMVert
from mathutils.noise import noise as wobble

"""A docstring in the middle, with 'quotes' and a # that is not a comment."""
x = 1_000 + 0x1F + 0b11 + 0o7 + 1.5e-3 + .5 + 5. + 2j  # a comment with bpy.app.handlers in it
y = x ** 2 if x > 3 else -x // 2
names = {'a': 1, "b": [1, 2, 3][0:2], 'c': (lambda q: q * 2)(4)}
text = 'single' "double" '''triple
lines''' r"raw text" b"bytes" rb'raw bytes'
shown = f"{x:>10.3f} and {names['a']!r} and {{braces}} and {y:{x}.{x}f} and {y!s:^8}"
nested = f"{'inner'}{x}" f'{"other"}'
matrix_a @ matrix_b if False else None
long_sum = (1 +
            2 +
            3)
other = 1 + \\
    2
while y < 0:
    y += 1
    continue
try:
    pass
except (ValueError, TypeError) as error:
    raise RuntimeError("could not build") from error
finally:
    pass
global_count = 0
def bump(*parts, scale=1.0):
    global global_count
    global_count += len(parts)
    return [p for p in parts if p is not None and not isinstance(p, BMVert)]
mesh = bpy.data.meshes.new("m")
mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
mesh.update()
obj = bpy.data.objects.new("o", mesh)
obj.type
copy_of = obj.copy()
copy_of.data = obj.data.copy()
bpy.context.scene.collection.objects.link(obj)
obj.hide_render = False
obj["note"] = 3
lattice = bpy.data.lattices.new("l")
curve = bpy.data.curves.new("c", type='CURVE')
spline = curve.splines.new('BEZIER')
light = bpy.data.lights.new("lamp", type='POINT')
group = bpy.data.collections.new("parts")
group.objects.link(bpy.data.objects.new("empty", None))
bpy.context.scene.collection.children.link(group)
bpy.data.materials.new("plain").diffuse_color = (1, 1, 1, 1)
bpy.data.orphans_purge()
`.replace('matrix_a @ matrix_b if False else None\n', '')

function denied(source: unknown): Extract<BpyVerdict, { verdict: 'deny' }> {
  const verdict = judgeBpyScript(source)
  if (verdict.verdict !== 'deny') throw new Error(`allowed: ${String(source).slice(0, 200)}`)
  return verdict
}

const codesOf = (source: unknown): string[] => denied(source).violations.map((v) => v.code)

describe('scripts that pass', () => {
  it.each([
    ['a vase built with bmesh', VASE],
    ['a pot plant with helper functions, random and f-strings', PLANT],
    ['a lamp built with operators', LAMP],
    ['every ordinary piece of Python syntax', ODDS_AND_ENDS]
  ])('allows %s', (_name, script) => {
    expect(judgeBpyScript(script)).toEqual({ verdict: 'allow' })
  })

  it('allows Windows line ends, a last line with no line end, and tabs', () => {
    expect(judgeBpyScript(VASE.replaceAll('\n', '\r\n'))).toEqual({ verdict: 'allow' })
    expect(judgeBpyScript('import bpy\nif True:\n\tx = bpy.data.objects')).toEqual({ verdict: 'allow' })
    expect(judgeBpyScript('import bpy\rx = 1\r')).toEqual({ verdict: 'allow' })
  })

  it('allows the two helpers the app puts in front of the script', () => {
    expect(judgeBpyScript('m = cc0_material("oak")\ncc0_assign(None, "oak")\n')).toEqual({ verdict: 'allow' })
  })

  it('allows each import it names, plain, renamed, and from a part of it', () => {
    expect(BPY_ALLOWED_IMPORTS).toEqual(['bpy', 'bmesh', 'mathutils', 'math', 'random'])
    for (const name of BPY_ALLOWED_IMPORTS) {
      expect(judgeBpyScript(`import ${name}\n`), name).toEqual({ verdict: 'allow' })
      if (name === 'bpy') continue
      expect(judgeBpyScript(`import ${name} as other\n`), name).toEqual({ verdict: 'allow' })
      expect(judgeBpyScript(`from ${name} import one, two as three\n`), name).toEqual({ verdict: 'allow' })
      expect(judgeBpyScript(`from ${name} import (one,\n  two)\n`), name).toEqual({ verdict: 'allow' })
    }
    expect(judgeBpyScript('from mathutils.geometry import intersect_line_plane\nfrom bmesh.ops import bevel\n')).toEqual({ verdict: 'allow' })
    expect(judgeBpyScript('def f():\n    import math\n    return math.pi\n')).toEqual({ verdict: 'allow' })
  })

  it('allows every bpy.data, bpy.context and bpy.ops name on its lists', () => {
    for (const name of BPY_ALLOWED_DATA) expect(judgeBpyScript(`import bpy\nx = bpy.data.${name}\n`), name).toEqual({ verdict: 'allow' })
    for (const name of BPY_ALLOWED_CONTEXT) expect(judgeBpyScript(`import bpy\nx = bpy.context.${name}\n`), name).toEqual({ verdict: 'allow' })
    for (const name of BPY_ALLOWED_OPS) expect(judgeBpyScript(`import bpy\nbpy.ops.${name}.select_all(action='SELECT')\n`), name).toEqual({ verdict: 'allow' })
    expect(BPY_ALLOWED_OPS).toEqual(expect.arrayContaining(['mesh', 'object', 'transform', 'curve', 'uv']))
    expect(BPY_ALLOWED_DATA).toEqual(expect.arrayContaining(['objects', 'meshes', 'materials', 'collections', 'curves']))
    expect(BPY_ALLOWED_CONTEXT).toEqual(expect.arrayContaining(['scene', 'view_layer', 'collection', 'active_object', 'object']))
  })

  it('reads a blocked word inside a longer name, a comment or plain text as nothing', () => {
    const fine = [
      'vase_profile = 1',
      'opened = 2; evaluate = 3; executor = 4; systems = 5; cost = 6; important = 7',
      'obj.type',
      'f(type="BEVEL", id=3)',
      'obj.hide_render = True',
      'v.select = True',
      '# open("x") and exec and __import__ and bpy.app.handlers and os.system\nx = 1',
      'note = "open the lid, then load the dishwasher; import nothing; os"',
      'x.link(y); x.append(y); x.copy(); x.new(); x.get("a")',
      '_private_helper = 1; _ = 2; _x(1)'
    ]
    for (const line of fine) expect(judgeBpyScript(`${line}\n`), line).toEqual({ verdict: 'allow' })
  })

  it('allows the everyday modelling words thread and cycles as names', () => {
    expect(judgeBpyScript('thread = 0.002\ncycles = 5\nfor i in range(cycles):\n    z = i * thread\n')).toEqual({ verdict: 'allow' })
  })

  it('takes a script of exactly the most characters and refuses one more', () => {
    expect(BPY_SCRIPT_CHARS_AT_MOST).toBe(60_000)
    const filler = 'x = 1\n'
    const most = filler.repeat(BPY_SCRIPT_CHARS_AT_MOST / filler.length)
    expect(most.length).toBe(BPY_SCRIPT_CHARS_AT_MOST)
    expect(judgeBpyScript(most)).toEqual({ verdict: 'allow' })
    expect(codesOf(`${most}#`)).toEqual(['too-long'])
  })
})

describe('what is not a script at all', () => {
  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a number', 7],
    ['a list of lines', ['import bpy']],
    ['an object with a text method', { toString: () => 'import bpy' }],
    ['a String object', new String('import bpy')],
    ['bytes', new Uint8Array([105, 109])],
    ['an empty script', ''],
    ['only white space', ' \n\t\n'],
    ['only comments', '# nothing\n# here\n']
  ])('denies %s', (_name, source) => {
    const verdict = denied(source)
    expect(verdict.violations).toHaveLength(1)
    expect(verdict.violations[0]).toMatchObject({ code: 'not-a-script', line: 0 })
  })

  it('never throws, whatever it is handed', () => {
    const trap = new Proxy({}, { get: () => { throw new Error('trap') } })
    for (const odd of [trap, Symbol('s'), () => 'import bpy', 10n, Number.NaN, new Date(), /x/]) {
      expect(() => judgeBpyScript(odd)).not.toThrow()
      expect(judgeBpyScript(odd).verdict).toBe('deny')
    }
  })
})

describe('characters and text that could hide something from the check', () => {
  it.each([
    ['a letter that is not ASCII in a name', 'caf\u00e9 = 1\n'],
    ['a look-alike letter', 'imp\u043ert os\n'],
    ['a full-width letter Python reads as ASCII', '\uff4fpen("x")\n'],
    ['a non-ASCII letter in a comment', '# caf\u00e9\nx = 1\n'],
    ['a non-ASCII letter in a string', 'x = "caf\u00e9"\n'],
    ['a zero-width space', 'x = 1\u200b\n'],
    ['a byte order mark', '\ufeffimport bpy\n'],
    ['a no-break space', 'x =\u00a01\n'],
    ['a line separator', 'x = 1\u2028y = 2\n'],
    ['a null character', 'x = 1\u0000\n'],
    ['a form feed', 'x = 1\n\u000cy = 2\n'],
    ['a vertical tab', 'x = 1\u000b\n'],
    ['an escape character', 'x = 1 # \u001b[2J\n'],
    ['a delete character', 'x = 1\u007f\n'],
    ['half of a surrogate pair', 'x = "\ud83d"\n']
  ])('denies %s', (_name, source) => {
    expect(codesOf(source)).toContain('odd-character')
  })

  it.each([
    ['a string with no end', 'x = "abc\n'],
    ['a triple-quoted string with no end', 'x = """abc\n'],
    ['a string broken over two lines', 'x = "abc\ndef"\n'],
    ['a string prefix Python does not have', 'x = q"abc"\n'],
    ['a template string', 'x = t"abc"\n'],
    ['a name stuck to a string', 'x = open"abc"\n'],
    ['a hex escape, which could spell anything', 'x = "\\x5f\\x5fclass\\x5f\\x5f"\n'],
    ['an octal escape', 'x = "\\137"\n'],
    ['a unicode escape', 'x = "\\u005f"\n'],
    ['a named escape', 'x = "\\N{LOW LINE}"\n'],
    ['a backslash in a raw string', 'x = r"C:\\Users"\n'],
    ['a doubled backslash', 'x = "C:\\\\Users"\n'],
    ['a line joined inside a string', 'x = "abc\\\ndef"\n'],
    ['an f-string field with no end', 'x = f"{a"\n'],
    ['an f-string field with a quote of its own kind (Python 3.12)', 'x = f"{d["k"]}"\n'],
    ['an f-string field with a backslash', 'x = f"{chr(95)\\n}"\n'],
    ['an f-string field with a hash', 'x = f"{a:#{b}}"\n'],
    ['an f-string with a stray closing brace', 'x = f"a}b"\n'],
    ['a string followed straight by a name', 'x = "abc"def\n']
  ])('denies %s', (_name, source) => {
    expect(codesOf(source)).toContain('odd-string')
  })

  it.each([
    ['a number stuck to a name', 'x = 1if y else 2\n'],
    ['a number stuck to an underscore name', 'x = 1_a\n'],
    ['a float stuck to a name', 'x = 1.e\n'],
    ['a hex number with no digits', 'x = 0x\n'],
    ['an old octal number', 'x = 0777\n']
  ])('denies %s', (_name, source) => {
    expect(codesOf(source)).toContain('odd-number')
  })

  it.each([
    ['a dollar sign', 'x = $y\n'],
    ['a question mark', 'x = y ? 1 : 2\n'],
    ['a back tick', 'x = `y`\n'],
    ['a lone exclamation mark', 'x = !y\n'],
    ['a backslash that joins nothing', 'x = 1 \\ + 2\n'],
    ['a first line that is indented', '    import bpy\nx = 1\n'],
    ['brackets that are never closed', 'x = (1, 2\n'],
    ['a bracket closed by another kind', 'x = (1, 2]\n'],
    ['a closing bracket with no opening', 'x = 1)\n']
  ])('denies %s', (_name, source) => {
    expect(codesOf(source)).toContain('odd-syntax')
  })

  it('finds what a number or a string would otherwise swallow', () => {
    // 1..__class__ is a float and then an attribute; a careless number rule reads the whole of it as one number.
    expect(codesOf('x = 1..__class__\n')).toContain('special-name')
    expect(codesOf('x = 1.0.__class__\n')).toContain('special-name')
    expect(codesOf('x = 0x1F.__class__\n')).toContain('special-name')
    expect(codesOf('x = 1e5.__class__\n')).toContain('special-name')
    expect(codesOf('x = ""  .__class__\n')).toContain('special-name')
    expect(codesOf('x = f"{y.__class__}"\n')).toContain('special-name')
    expect(codesOf('x = f"{y:{z.__class__}}"\n')).toContain('special-name')
    expect(codesOf('x = f"""{open(1)}"""\n')).toContain('blocked-name')
    expect(codesOf("x = f'{a}' f'{b}' f'{exec(c)}'\n")).toContain('blocked-name')
    expect(codesOf('x = rf"{globals()}"\n')).toContain('blocked-name')
    expect(codesOf('x = f"{f\'{vars()}\'}"\n')).toContain('blocked-name')
    // A backslash inside a field, even inside text there: Python 3.11 and 3.12 read such a field differently.
    expect(codesOf('x = f\'\'\'{ "a\\"}" }\'\'\'\n')).toContain('odd-string')
    expect(codesOf('x = f"""{ y[\'a\\tb\'] }"""\n')).toContain('odd-string')
    expect(judgeBpyScript('x = f"""{ y[\'a b\'] } and {{braces}} {z!r:>{w}}"""\n')).toEqual({ verdict: 'allow' })
    expect(codesOf('x = 1 # fine\nopen(1)\n')).toContain('blocked-name')
    expect(codesOf('x = "a#b"; open(1)\n')).toContain('blocked-name')
    expect(codesOf("x = '''\n# not a comment\n'''; open(1)\n")).toContain('blocked-name')
    expect(codesOf('x = 1 \\\n  + open(1)\n')).toContain('blocked-name')
    expect(codesOf('x = 1\ropen(1)\r')).toContain('blocked-name')
    expect(codesOf('# a comment\ropen(1)\n')).toContain('blocked-name')
  })

  it('reads the text of a format spec as text, in each piece between the fields nested in it', () => {
    // After the colon of a field stands text again. It was read past: only the fields nested in it were judged.
    const specs = [
      'ShaderNodeTexImage', '/etc/passwd', '__class__', 'C:/Users/x', 'https://elsewhere.example/x', '{w}__class__', '__{w}', '{w}__{v}',
      '>{w}ShaderNodeScript', '{w}/etc/passwd', '>10__'
    ]
    for (const spec of specs) {
      expect(codesOf(`x = f"{y:${spec}}"\n`), spec).toContain('blocked-text')
      expect(codesOf(`x = f"{'':${spec}}"\n`), spec).toContain('blocked-text')
      expect(codesOf(`x = f"{y!r:${spec}}"\n`), spec).toContain('blocked-text')
      expect(codesOf(`x = f"{y:{z:${spec}}}"\n`), spec).toContain('blocked-text')
      expect(codesOf(`x = rf"""a {y:${spec}} b"""\n`), spec).toContain('blocked-text')
    }
    const where = denied('x = 1\ny = f"""\n{a}\n{b:__class__}"""\n').violations.map((v) => `${v.code} ${v.line}`)
    expect(new Set(where)).toEqual(new Set(['blocked-text 4']))
  })

  it('denies an underscore in a format spec, where a fill sign would make two of one', () => {
    // f"{'':_<2}" is the text of two underscores, with no two of them written anywhere.
    for (const spec of ['_<2', '_>2', '_^4', '_=6', '_', '_d', '10_', '_{w}', '{w}_', '_{a}2', '>{w}_']) {
      expect(codesOf(`x = f"{'':${spec}}"\n`), spec).toContain('blocked-text')
      expect(codesOf(`x = f"{y!s:${spec}}"\n`), spec).toContain('blocked-text')
    }
  })

  it('still allows the format specs a script really writes', () => {
    const specs = ['>10.3f', '03d', '.2f', '<12', '^8', '+.1%', ',', ',.2f', 'x', '08b', '.3e', ' >6', '*^9', '=^9', '{w}', '>{w}', '{w}.{p}f', '>{w}.{p}f', '0{w}d', '']
    for (const spec of specs) {
      expect(judgeBpyScript(`x = f"{y:${spec}}"\n`), spec).toEqual({ verdict: 'allow' })
      expect(judgeBpyScript(`x = f"a {y!r:${spec}} b {z[0]:${spec}}"\n`), spec).toEqual({ verdict: 'allow' })
    }
  })

  it('denies the debug form of an f-string field, which ends in an equals sign', () => {
    // f"{type=}" is not a keyword argument: it reads the builtin, and it copies the field's own text into the result.
    for (const field of ['{type=}', '{dir=}', '{dir = }', '{type=!r}', '{dir=:>40}', '{type =!s:>40}', '{x:{type=}}', '{x:>{dir=}}', '{y=}', '{y = }', '{a + b=}', '{y==}']) {
      expect(codesOf(`x = f"${field}"\n`), field).toContain('odd-string')
      expect(codesOf(`x = f"""a {z} ${field} b"""\n`), field).toContain('odd-string')
    }
    expect(codesOf('x = f"""{type\n=\n}"""\n')).toContain('odd-string')
    // The two builtins are named as what they are, whatever is decided about the debug form itself.
    for (const field of ['{type=}', '{dir = }', '{type=!r}', '{dir=:>40}', '{x:{type=}}']) {
      expect(codesOf(`x = f"${field}"\n`), field).toContain('blocked-name')
    }
    expect(codesOf('type=\n')).toContain('blocked-name')
  })

  it('still allows an equals sign inside a field, and the two words as keyword arguments there', () => {
    const fields = ['{a == b}', '{a != b}', '{a <= b}', '{a >= b!r}', '{f(k=1)}', '{f(type=1)}', '{f(k=1, dir=2):>8}', '{(y := 2)}', '{x:=^9}', '{x!r:=>9}', '{d[a == b]}']
    for (const field of fields) expect(judgeBpyScript(`x = f"${field}"\n`), field).toEqual({ verdict: 'allow' })
    expect(judgeBpyScript('type = 1\ndir = type = 2\nf(type="A", dir=3)\n')).toEqual({ verdict: 'allow' })
  })
})

describe('imports', () => {
  it.each([
    'import os',
    'import sys',
    'import subprocess',
    'import socket',
    'import ctypes',
    'import importlib',
    'import builtins',
    'import pathlib',
    'import shutil',
    'import numpy',
    'import bpy_extras',
    'import addon_utils',
    'import gpu',
    'import time',
    'import json',
    'import math, os',
    'import os, math',
    'import bpy as b',
    'import bpy.utils',
    'import bpy.app.handlers',
    'import bpy.ops as ops',
    'import math.os',
    'import bmesh.ops',
    'import mathutils.geometry as geo',
    'from bpy import context',
    'from bpy import data as D',
    'from bpy import ops',
    'from bpy import utils',
    'from bpy import app',
    'from bpy.app import handlers',
    'from bpy.app.handlers import persistent',
    'from bpy.types import Operator',
    'from bpy.utils import register_class',
    'from bpy_extras.io_utils import ExportHelper',
    'from os import path',
    'from os.path import join',
    'from sys import modules',
    'from math import *',
    'from random import *',
    'from . import helper',
    'from .helper import thing',
    'from .. import helper',
    'from mathutils import',
    'import',
    'import math as',
    'from math',
    'from math import (pi',
    'import math;import os',
    'x = 1; import os',
    'if True: import os',
    'def f():\n    import os\n',
    'try:\n    import numpy\nexcept ImportError:\n    numpy = None\n',
    'import math\\\n, os',
    'import (math)',
    'from math import pi as os, e',
    '__import__("os")',
    'x = __import__',
    'importlib.import_module("os")',
    'import_module("os")'
  ])('denies: %s', (line) => {
    const verdict = denied(`${line}\n`)
    expect(verdict.violations.length).toBeGreaterThan(0)
  })

  it('denies a name or a part that starts with an underscore in an import (random keeps its own modules there)', () => {
    for (const line of ['from random import _urandom', 'from random import _warn as w', 'from random import (seed, _sha512)', 'from bmesh._x import y', 'from mathutils._a.b import c']) {
      expect(codesOf(`${line}\n`), line).toContain('import-not-allowed')
    }
    expect(judgeBpyScript('from random import seed, uniform as u\nfrom bmesh.types import BMesh\n')).toEqual({ verdict: 'allow' })
  })

  it('says import-not-allowed for a module that is not on the list', () => {
    for (const line of ['import os', 'import json', 'from bpy import context', 'import bpy as b', 'from math import *', 'import bmesh.ops']) {
      expect(codesOf(`${line}\n`), line).toContain('import-not-allowed')
    }
  })
})

describe('names that reach files, programs, the network or made-up code', () => {
  it.each([
    'open', 'exec', 'eval', 'compile', 'execfile', 'getattr', 'setattr', 'delattr', 'globals', 'locals', 'vars',
    'breakpoint', 'input', 'memoryview', 'help', 'exit', 'quit'
  ])('denies the builtin %s wherever it is written', (name) => {
    for (const source of [`${name}(x)\n`, `y = ${name}\n`, `y = [${name}][0]\n`, `y = z.${name}(1)\n`, `def f(a=${name}): pass\n`, `y = lambda: ${name}\n`, `f(${name}=1)\n`]) {
      expect(codesOf(source), source).toContain('blocked-name')
    }
  })

  it.each(['type', 'dir'])(
    'denies the builtin %s as a bare name, and allows it after a dot or as a keyword',
    (name) => {
      for (const source of [`${name}(x)\n`, `y = ${name}\n`, `y = [${name}][0]\n`, `y = (${name})(z)\n`, `y = ${name} == 1\n`]) {
        expect(codesOf(source), source).toContain('blocked-name')
      }
      expect(judgeBpyScript(`y = z.${name}\nf(${name}=1)\n`), name).toEqual({ verdict: 'allow' })
    }
  )

  it('allows the harmless builtins a Blender script really uses', () => {
    const lines = [
      'if hasattr(mesh, "use_auto_smooth"): mesh.use_auto_smooth = True',
      'for object in things: print(id(object), isinstance(object, str), len(repr(object)))',
      'values = sorted(set(map(abs, range(-3, 3))), key=lambda v: -v, reverse=True)',
      'pairs = list(zip(enumerate("abc"), reversed([1, 2, 3])))',
      'total = round(sum(float(n) for n in (min(1, 2), max(3, 4), pow(2, 3))), 2)',
      'label = "{}-{}".format(str(1), chr(65)) + "%s" % any([all([bool(0)])])'
    ]
    for (const line of lines) expect(judgeBpyScript(`${line}\n`), line).toEqual({ verdict: 'allow' })
  })

  it.each([
    'os', 'sys', 'subprocess', 'socket', 'ctypes', 'importlib', 'builtins', 'shutil', 'pathlib', 'tempfile', 'urllib', 'marshal',
    'pickle', 'inspect', 'gc', 'io', 'threading', 'multiprocessing', 'asyncio', 'runpy', 'pkgutil', 'winreg', 'msvcrt', 'nt', 'posix',
    'numpy', 'addon_utils', 'bpy_extras', 'bpy_types', 'zipfile', 'tarfile', 'http', 'webbrowser', 'atexit'
  ])('denies the module name %s wherever it is written', (name) => {
    for (const source of [`${name}.x()\n`, `y = ${name}\n`, `y = z.${name}.x\n`, `y = _${name}\n`, `y = z.__${name}\n`]) {
      expect(denied(source).violations.length, source).toBeGreaterThan(0)
    }
    expect(codesOf(`${name}.x()\n`)).toContain('blocked-module')
  })

  it.each([
    'x.__class__', 'x.__dict__', 'x.__globals__', 'x.__builtins__', 'x.__subclasses__()', 'x.__bases__', 'x.__mro__', 'x.__init__',
    'x.__getattribute__("a")', 'x.__reduce__()', 'x.__code__', 'x.__closure__', 'x.__self__', 'x.__func__', 'x.__module__', 'x.__wrapped__',
    'x.__call__()', 'x.__name__', 'x.__doc__', '__builtins__', '__import__', '__file__', '__loader__', '__spec__', '__debug__', '__dict__',
    '__class__', 'x.__', 'x.___', '__x', 'x.__private'
  ])('denies the special name in: %s', (expr) => {
    expect(codesOf(`y = ${expr}\n`), expr).toContain('special-name')
  })

  it('allows __name__ as a bare name and the text __main__, and no other special text', () => {
    expect(judgeBpyScript('if __name__ == "__main__":\n    pass\n')).toEqual({ verdict: 'allow' })
    expect(judgeBpyScript("if __name__ == '__main__':\n    pass\n")).toEqual({ verdict: 'allow' })
    for (const text of ['"__class__"', "'__import__'", '"a.__dict__"', '"__main__ "', 'f"__{x}__"', '"__"', "b'__globals__'", '"""__builtins__"""']) {
      expect(codesOf(`y = ${text}\n`), text).toContain('blocked-text')
    }
  })

  it.each(['x._private', 'x._', 'x._os', 'random._os', 'random._urandom', 'bm._x()', 'x.y._z', 'x . _private', 'x.\\\n_private', '(x)._a', 'x[0]._a', 'f()._a', '"s"._a'])(
    'denies the private name after a dot in: %s',
    (expr) => {
      expect(codesOf(`y = ${expr}\n`), expr).toContain('private-name')
    }
  )

  it.each([
    'f_back', 'f_builtins', 'f_code', 'f_globals', 'f_locals', 'gi_frame', 'gi_code', 'cr_frame', 'ag_frame', 'tb_frame', 'tb_next',
    'co_consts', 'co_code', 'func_globals'
  ])('denies the frame or code name %s', (name) => {
    expect(codesOf(`y = (i for i in z).${name}\n`)).toContain('blocked-name')
    expect(codesOf(`y = ${name}\n`)).toContain('blocked-name')
  })

  it.each(['class A:\n    pass\n', 'class A(object): pass\n', 'async def f():\n    pass\n', 'x = await y\n', 'f(**options)\n', 'f(a, **options)\n', 'x = {**a}\n', 'def f(**kw): pass\n'])(
    'denies the syntax in: %s',
    (source) => {
      expect(codesOf(source), source).toContain('blocked-syntax')
    }
  )

  it('still allows ** as a power', () => {
    expect(judgeBpyScript('x = 2 ** 8\ny = (x) ** 2\nz = x**-1\nw = [1][0] ** 2\n')).toEqual({ verdict: 'allow' })
  })
})

describe('Blender names', () => {
  it.each([
    'bpy.app', 'bpy.app.handlers.load_post.append(f)', 'bpy.app.timers.register(f)', 'bpy.app.driver_namespace["x"] = f', 'bpy.app.tempdir',
    'bpy.app.binary_path', 'bpy.utils', 'bpy.utils.register_class(X)', 'bpy.utils.execfile("x")', 'bpy.utils.user_resource("SCRIPTS")',
    'bpy.msgbus.subscribe_rna(key=k, owner=o, args=(), notify=f)', 'bpy.types.Scene.x = 1', 'bpy.props.StringProperty()', 'bpy.path.abspath("//")',
    'bpy.__dict__', 'bpy', 'b = bpy', 'f(bpy)', '[bpy][0].app', '(bpy).app', 'bpy if x else y', 'bpy\n', 'bpy[0]', 'bpy.data', 'D = bpy.data',
    'C = bpy.context', 'O = bpy.ops', 'f(bpy.data)', 'bpy.data["libraries"]', 'bpy . app', 'bpy.\\\napp', '(bpy\n.app)', '(bpy.\ndata\n.libraries)'
  ])('denies: %s', (expr) => {
    expect(denied(`import bpy\n${expr}\n`).violations.length).toBeGreaterThan(0)
  })

  it('says bpy-not-allowed for a part of bpy that is not data, context or ops', () => {
    for (const expr of ['bpy.app.handlers', 'bpy.utils.x()', 'bpy.msgbus', 'bpy.types', 'bpy.props', 'bpy.path', 'x = bpy', 'D = bpy.data', 'C = bpy.context', 'O = bpy.ops']) {
      expect(codesOf(`import bpy\n${expr}\n`), expr).toContain('bpy-not-allowed')
    }
  })

  it.each([
    'libraries', 'texts', 'images', 'fonts', 'sounds', 'movieclips', 'cache_files', 'volumes', 'node_groups', 'window_managers', 'screens',
    'workspaces', 'filepath', 'is_saved', 'is_dirty', 'user_map', 'file_path_map', 'temp_data', 'use_autopack', 'version', 'bl_rna',
    'rna_type', 'actions', 'worlds', 'linestyles', 'brushes', 'palettes', 'speakers', 'armatures', 'particles', 'annotations', 'path_resolve'
  ])('denies bpy.data.%s', (name) => {
    expect(codesOf(`import bpy\nx = bpy.data.${name}\n`)).toContain('bpy-not-allowed')
  })

  it.each([
    'preferences', 'window_manager', 'window', 'screen', 'area', 'region', 'space_data', 'workspace', 'blend_data', 'copy', 'bl_rna',
    'rna_type', 'path_resolve', 'asset', 'gizmo_group', 'tool_settings', 'region_data', 'property', 'id', 'selected_ids'
  ])('denies bpy.context.%s', (name) => {
    expect(codesOf(`import bpy\nx = bpy.context.${name}\n`)).toContain('bpy-not-allowed')
  })

  it.each([
    'wm', 'file', 'import_scene', 'export_scene', 'import_mesh', 'export_mesh', 'import_curve', 'wm.read_factory_settings', 'render', 'script',
    'text', 'preferences', 'extensions', 'image', 'sound', 'screen', 'ed', 'outliner', 'view3d', 'node', 'scene', 'world', 'font', 'sequencer',
    'clip', 'cachefile', 'fluid', 'ptcache', 'dpaint', 'rigidbody', 'paint', 'sculpt', 'asset', 'geometry', 'buttons', 'info', 'console',
    'anim', 'action', 'nla', 'graph', 'marker', 'pose', 'armature', 'particle', 'cloth', 'boid', 'constraint', 'collection', 'workspace',
    'ui', 'uilist', 'cycles', 'grease_pencil', 'gpencil', 'palette', 'brush', 'lattice', 'mball', 'surface', 'texture', 'mask', 'spreadsheet',
    'sound', 'usd', 'alembic', 'bl_pkg', 'safe_areas', 'lightprobe'
  ])('denies bpy.ops.%s', (namespace) => {
    expect(codesOf(`import bpy\nbpy.ops.${namespace}.open()\n`).some((code) => code === 'ops-not-allowed' || code === 'blocked-name')).toBe(true)
    expect(codesOf(`import bpy\nbpy.ops.${namespace}.thing()\n`)).toContain('ops-not-allowed')
  })

  it.each([
    'object.bake(type="DIFFUSE")', 'object.bake_image()', 'object.simulation_nodes_cache_bake()', 'object.geometry_node_bake_single()',
    'object.multires_external_save(filepath="x")', 'object.multires_external_pack()', 'object.ocean_bake()', 'object.load_reference_image(filepath="x")',
    'object.load_background_image(filepath="x")', 'object.empty_image_add(filepath="x")', 'object.volume_import(filepath="x")',
    'object.collection_external_asset_drop()', 'object.drop_named_material()', 'object.modifier_add_node_group()', 'object.geometry_nodes_input_attribute_toggle()',
    'object.lightprobe_cache_bake()', 'object.speaker_add()', 'object.add_modifier_menu()', 'uv.export_layout(filepath="x")', 'material.paste()',
    'material.copy()', 'mesh.primitive_cube_add', 'mesh', 'mesh.primitive_cube_add.poll()', 'object.join.idname()',
    'mesh[0]', 'object.mode_set\n', 'object.script_run()', 'object.unpack_all()', 'object.quick_fluid()', 'object.quick_smoke()', 'object.quick_explode()'
  ])('denies the operator bpy.ops.%s', (call) => {
    expect(codesOf(`import bpy\nbpy.ops.${call}\n`).some((code) => code === 'ops-not-allowed' || code === 'blocked-name')).toBe(true)
  })

  it.each([
    'x.filepath', 'x.filepath_raw', 'x.filename', 'x.directory', 'x.file_format', 'x.files', 'x.library', 'x.libraries', 'x.override_library',
    'x.driver_add("location")', 'x.drivers', 'x.driver', 'x.driver_remove("a")', 'x.expression', 'x.handlers', 'x.handler', 'x.msgbus',
    'x.preferences', 'x.addons', 'x.addon', 'x.script', 'x.scripts', 'x.texts', 'x.bytecode', 'x.bytecode_hash', 'x.save()',
    'x.save_render("a")', 'x.save_as()', 'x.load("a")', 'x.reload()', 'x.pack()', 'x.unpack()', 'x.pack_all()', 'x.export()', 'x.use_export',
    'x.window_manager', 'x.clipboard', 'x.keyconfigs', 'x.operators', 'x.path_resolve("a")', 'x.path_from_id()', 'x.bl_rna', 'x.rna_type',
    'x.as_pointer()', 'x.as_module()', 'x.write("a")', 'x.read()', 'x.from_string("a")', 'x.as_string()', 'x.render', 'x.images', 'x.image',
    'x.node_tree', 'x.node_group', 'x.node_groups', 'x.use_nodes', 'x.point_cache', 'x.use_disk_cache', 'x.cache_directory', 'x.cache_file',
    'x.use_external', 'x.sequence_editor', 'x.sequence_editor_create()', 'x.sequences', 'x.strips', 'x.shading_system', 'x.sound', 'x.sounds',
    'x.fonts', 'x.movieclips', 'x.blend_data', 'x.register()', 'x.unregister()', 'x.timers', 'x.persistent',
    'x.bake_directory', 'x.ies', 'x.is_library_indirect', 'x.temp_data()', 'x.file_path_map()'
  ])('denies the Blender name in: %s', (expr) => {
    expect(codesOf(`y = ${expr}\n`), expr).toContain('blocked-name')
  })

  it('leaves the parts of bmesh and mathutils with everyday names alone', () => {
    const lines = ['bmesh.utils.face_split(f, a, b)', 'bmesh.ops.bevel(bm, geom=g)', 'mathutils.geometry.normal(a, b, c)', 'x.text = "hello"', 'obj.hide_render = True']
    for (const line of lines) expect(judgeBpyScript(`import bmesh, mathutils\n${line}\n`), line).toEqual({ verdict: 'allow' })
  })

  it('denies those names as bare names and keyword arguments too', () => {
    for (const source of ['filepath = 1\n', 'f(filepath="x")\n', 'def f(directory): pass\n', 'for images in y: pass\n', 'save = 1\n', 'node_tree = m\n']) {
      expect(codesOf(source), source).toContain('blocked-name')
    }
  })

  it.each([
    ['a node that runs a shader script', 'ShaderNodeScript'],
    ['a node that loads a picture', 'ShaderNodeTexImage'],
    ['a node that loads an environment picture', 'ShaderNodeTexEnvironment'],
    ['a node that loads a light profile', 'ShaderNodeTexIES'],
    ['a node that imports a file', 'GeometryNodeImportOBJ'],
    ['a node that writes pictures', 'CompositorNodeOutputFile'],
    ['a Windows path', 'C:/Users/x'],
    ['a network share', '//server/share/x.blend'],
    ['a path from the root', '/etc/passwd'],
    ['a home path', '~/x.blend'],
    ['a path that climbs', 'a/../../b'],
    ['a web address', 'https://elsewhere.example/x'],
    ['a file address', 'file:x']
  ])('denies text that names %s', (_name, text) => {
    expect(codesOf(`y = "${text}"\n`)).toContain('blocked-text')
    expect(codesOf(`y = f'{x}${text}'\n`)).toContain('blocked-text')
  })
})

describe('what a denial says', () => {
  it('gives the line of each problem, counted the way Python counts', () => {
    const verdict = denied('import bpy\n\n# a comment\nx = """two\nlines"""\nopen(1)\n\ny = z.__class__\r\nimport os\n')
    expect(verdict.violations.map((v) => [v.code, v.line])).toEqual([
      ['blocked-name', 6],
      ['special-name', 8],
      ['import-not-allowed', 9]
    ])
  })

  it('writes a short detail that says what to do, in plain ASCII', () => {
    for (const source of ['import os\n', 'open(1)\n', 'x.__class__\n', 'x._a\n', 'import bpy\nbpy.ops.wm.quit()\n', 'import bpy\nbpy.data.libraries\n', 'import bpy\nbpy.context.window\n', 'import bpy\nbpy.ops.object.bake()\n', 'x = "\\x41"\n', 'class A: pass\n']) {
      for (const violation of denied(source).violations) {
        expect(violation.detail, source).toMatch(/^[\x20-\x7e]{10,200}$/)
        expect(violation.code).toMatch(/^[a-z]+(-[a-z]+)*$/)
        expect(Number.isInteger(violation.line) && violation.line >= 1).toBe(true)
      }
    }
  })

  it('never repeats text from the script that is not on one of its own lists', () => {
    // Her words can come back inside the script Claude writes: in a name, a string, a comment or an import.
    const hers = 'Zanzibarella'
    const sources = [
      `import ${hers}\n`,
      `from ${hers} import ${hers}\n`,
      `x = ${hers}.__class__\n`,
      `x = y._${hers}\n`,
      `x = "${hers} \\x41"\n`,
      `x = "/${hers}"\n`,
      `import bpy\nbpy.ops.${hers}.${hers}()\n`,
      `import bpy\nbpy.data.${hers}\nbpy.context.${hers}\nbpy.${hers}\n`,
      `x = 1${hers}\n`,
      `${hers} = $\n`,
      `class ${hers}: pass\n`,
      `# ${hers}\nopen(${hers})\n`,
      `x = ${hers}"abc"\n`
    ]
    for (const source of sources) {
      const verdict = denied(source)
      expect(JSON.stringify(verdict), source).not.toContain(hers)
      expect(JSON.stringify(verdict).toLowerCase(), source).not.toContain(hers.toLowerCase())
    }
  })

  it('lists no more problems than its limit, and still denies', () => {
    const many = 'open(1)\n'.repeat(500)
    const verdict = denied(many)
    expect(BPY_VIOLATIONS_AT_MOST).toBe(20)
    expect(verdict.violations).toHaveLength(BPY_VIOLATIONS_AT_MOST)
    expect(verdict.violations[19]!.line).toBe(20)
  })

  it('gives the same answer every time, and a frozen one', () => {
    const first = judgeBpyScript('import os\n')
    expect(judgeBpyScript('import os\n')).toEqual(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(judgeBpyScript(VASE))).toBe(true)
  })

  it('answers in good time for the longest script it takes', () => {
    const lines = ['import bpy']
    while (lines.join('\n').length < BPY_SCRIPT_CHARS_AT_MOST - 80) lines.push(`v${lines.length} = f"{bpy.data.objects[${lines.length}].name}" + (("a" * 3))`)
    const started = performance.now()
    expect(judgeBpyScript(lines.join('\n'))).toEqual({ verdict: 'allow' })
    const nested = `x = ${'('.repeat(20_000)}1${')'.repeat(20_000)}\n`
    expect(() => judgeBpyScript(nested)).not.toThrow()
    const deepText = `x = ${'f"{'.repeat(1)}${"f'{".repeat(1)}1${"}'".repeat(1)}${'}"'.repeat(1)}\n`
    expect(judgeBpyScript(deepText)).toEqual({ verdict: 'allow' })
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
