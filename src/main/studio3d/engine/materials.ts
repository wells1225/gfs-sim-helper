// The CC0 material library for Describe it (PR 3D-8). Every recipe here is our own, written for this app and
// dedicated to the public domain (CC0 1.0): plain Principled BSDF numbers plus, for a few, one procedural texture
// node. No image files, nothing downloaded. Claude picks materials by name; a fixed Python prelude built from this
// table defines cc0_material(name) and cc0_assign(obj, name), and is put in front of Claude's script only after
// bpy/verdict.ts has allowed the script. The prelude is ours, so the static check never needs to see it, and the
// in-process guard still covers it at run time.

export type Cc0Pattern = 'none' | 'noise' | 'wave' | 'voronoi'

export interface Cc0Material {
  id: string // lower-case words joined by '-', what Claude passes to cc0_material
  label: string
  baseColor: string // '#rrggbb', sRGB
  roughness: number // 0..1
  metallic: number // 0..1
  pattern: Cc0Pattern
  /** The pattern's second colour, mixed in by the texture node; null when pattern is 'none'. */
  patternColor: string | null
  patternScale: number
}

const m = (
  id: string,
  label: string,
  baseColor: string,
  roughness: number,
  metallic: number,
  pattern: Cc0Pattern = 'none',
  patternColor: string | null = null,
  patternScale = 0
): Cc0Material => ({ id, label, baseColor, roughness, metallic, pattern, patternColor, patternScale })

export const CC0_MATERIALS: readonly Cc0Material[] = [
  m('ceramic-white', 'white glazed ceramic', '#f2efe9', 0.25, 0),
  m('ceramic-blue', 'blue glazed ceramic', '#3f6fb5', 0.25, 0),
  m('ceramic-sage', 'sage green glazed ceramic', '#9cb59a', 0.3, 0),
  m('ceramic-pink', 'blush pink glazed ceramic', '#e7b3b8', 0.3, 0),
  m('terracotta', 'terracotta clay', '#b5643c', 0.85, 0, 'noise', '#9c5232', 18),
  m('stoneware-speckled', 'speckled stoneware', '#d9d2c5', 0.7, 0, 'voronoi', '#6b6259', 60),
  m('concrete', 'smooth concrete', '#a7a5a0', 0.9, 0, 'noise', '#8f8d88', 12),
  m('marble-white', 'white marble', '#ecebe7', 0.2, 0, 'wave', '#b9b7b2', 4),
  m('wood-oak', 'light oak wood', '#b88a57', 0.6, 0, 'wave', '#9a6f42', 6),
  m('wood-walnut', 'dark walnut wood', '#5b3a24', 0.55, 0, 'wave', '#45291a', 6),
  m('wicker', 'woven wicker', '#c8a46b', 0.8, 0, 'voronoi', '#9f7f4c', 40),
  m('glass-clear', 'clear glass', '#dfeff2', 0.05, 0),
  m('glass-green', 'green bottle glass', '#5f8f6a', 0.05, 0),
  m('metal-gold', 'polished gold', '#d4af37', 0.25, 1),
  m('metal-brass', 'brushed brass', '#b5a642', 0.4, 1),
  m('metal-silver', 'polished silver', '#c7c9cc', 0.2, 1),
  m('metal-black', 'matte black metal', '#2b2b2b', 0.5, 1),
  m('wax-ivory', 'ivory candle wax', '#f3ead2', 0.55, 0),
  m('fabric-linen', 'natural linen', '#d8cdb8', 0.95, 0, 'noise', '#c4b9a3', 50),
  m('paper-white', 'white paper', '#f7f6f2', 0.9, 0),
  m('soil', 'potting soil', '#3b2a1e', 1, 0, 'noise', '#2a1d14', 30),
  m('pebbles', 'small grey pebbles', '#8e8a84', 0.8, 0, 'voronoi', '#6f6b66', 25),
  m('moss', 'soft moss', '#5d7a3a', 0.95, 0, 'noise', '#46602b', 40),
  m('leaf-green', 'fresh green leaf', '#3f7f3a', 0.55, 0),
  m('leaf-dark', 'deep green leaf', '#2a5a2e', 0.5, 0),
  m('leaf-variegated', 'cream-striped leaf', '#4e8a45', 0.55, 0, 'wave', '#d9e3b4', 8),
  m('stem-green', 'green stem', '#4f7a34', 0.7, 0),
  m('bark-brown', 'brown bark', '#5a4330', 0.95, 0, 'noise', '#3f2e20', 20),
  m('cactus-green', 'cactus green', '#4d7c52', 0.75, 0),
  m('petal-red', 'red petal', '#c4243a', 0.6, 0),
  m('petal-pink', 'pink petal', '#ef8fb1', 0.6, 0),
  m('petal-white', 'white petal', '#f6f3ee', 0.6, 0),
  m('petal-yellow', 'yellow petal', '#f3c623', 0.6, 0),
  m('petal-purple', 'purple petal', '#8a5bb5', 0.6, 0),
  m('petal-orange', 'orange petal', '#f08a24', 0.6, 0),
  m('petal-blue', 'blue petal', '#5c86d6', 0.6, 0),
  m('flower-center', 'yellow flower centre', '#e0a31b', 0.8, 0, 'voronoi', '#8a5a10', 80)
]

export const CC0_MATERIAL_IDS: ReadonlySet<string> = new Set(CC0_MATERIALS.map((one) => one.id))

/** '#rrggbb' as Blender's linear RGBA, rounded to 4 places so the prelude text is the same on every machine. */
export function linearRgba(hex: string): [number, number, number, number] {
  const channel = (at: number): number => {
    const s = parseInt(hex.slice(at, at + 2), 16) / 255
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    return Math.round(linear * 10_000) / 10_000
  }
  return [channel(1), channel(3), channel(5), 1]
}

function pyTuple(values: readonly number[]): string {
  return `(${values.map((v) => (Number.isInteger(v) ? `${v}.0` : String(v))).join(', ')})`
}

function pyEntry(one: Cc0Material): string {
  const second = one.patternColor === null ? 'None' : pyTuple(linearRgba(one.patternColor))
  return `    "${one.id}": (${pyTuple(linearRgba(one.baseColor))}, ${one.roughness}, ${one.metallic}, "${one.pattern}", ${second}, ${one.patternScale}),`
}

/**
 * The fixed Python put in front of Claude's script. It only makes materials in memory: no file, no import beyond
 * bpy, nothing Claude's text can change. A name not in the table falls back to white ceramic, so a typo still builds.
 */
export const CC0_PRELUDE_PY = [
  '# Sims Helper CC0 material library (public domain). Added by Sims Helper, not written by Claude.',
  'import bpy',
  '',
  'CC0_MATERIALS = {',
  ...CC0_MATERIALS.map(pyEntry),
  '}',
  '',
  'def cc0_material(name):',
  '    key = name if name in CC0_MATERIALS else "ceramic-white"',
  '    found = bpy.data.materials.get("cc0-" + key)',
  '    if found is not None:',
  '        return found',
  '    color, roughness, metallic, pattern, second, scale = CC0_MATERIALS[key]',
  '    mat = bpy.data.materials.new(name="cc0-" + key)',
  '    mat.use_nodes = True',
  '    nodes = mat.node_tree.nodes',
  '    links = mat.node_tree.links',
  '    bsdf = nodes.get("Principled BSDF")',
  '    if bsdf is None:',
  '        bsdf = nodes.new("ShaderNodeBsdfPrincipled")',
  '        out = nodes.get("Material Output") or nodes.new("ShaderNodeOutputMaterial")',
  '        links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])',
  '    bsdf.inputs["Base Color"].default_value = color',
  '    bsdf.inputs["Roughness"].default_value = roughness',
  '    bsdf.inputs["Metallic"].default_value = metallic',
  '    if pattern != "none" and second is not None:',
  '        kinds = {"noise": "ShaderNodeTexNoise", "wave": "ShaderNodeTexWave", "voronoi": "ShaderNodeTexVoronoi"}',
  '        tex = nodes.new(kinds[pattern])',
  '        tex.inputs["Scale"].default_value = scale',
  '        ramp = nodes.new("ShaderNodeValToRGB")',
  '        ramp.color_ramp.elements[0].color = color',
  '        ramp.color_ramp.elements[1].color = second',
  '        links.new(tex.outputs[0], ramp.inputs["Fac"])',
  '        links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])',
  '    mat.diffuse_color = color',
  '    return mat',
  '',
  'def cc0_assign(obj, name):',
  '    mat = cc0_material(name)',
  '    if obj is not None and obj.data is not None and hasattr(obj.data, "materials"):',
  '        obj.data.materials.append(mat)',
  '    return mat',
  '',
  '# ---- Claude’s script starts here ----',
  ''
].join('\n')

/** The script that runs in the sandbox: our prelude, then Claude's checked script, unchanged. */
export function withPrelude(checkedScript: string): string {
  return `${CC0_PRELUDE_PY}\n${checkedScript.replaceAll('\r\n', '\n')}\n`
}

/** How the material list reads in the prompt: one id and what it looks like per line. */
export function materialListForPrompt(): string {
  return CC0_MATERIALS.map((one) => `- ${one.id}: ${one.label}`).join('\n')
}
