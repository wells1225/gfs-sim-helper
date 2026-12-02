export type PromptClassification =
  | { supported: true }
  | { supported: false; why: 'needs-3d-or-cas' | 'use-3d-creator'; message: string }

const USE_3D_CREATOR_MESSAGE =
  'This sounds like decor or furniture, which the 3D Creator makes. You can describe it there in your own words, and nothing goes into your game until you choose.'

/** v0.6.0 (PR 3D-8): what the 3D Creator makes, or will make, from her words or a picture. */
const CREATOR_OBJECT_PATTERN =
  /\b(?:vases?|flowers?|bouquets?|tulips?|roses?|daisies|sunflowers?|orchids?|lilies|plants?|houseplants?|potted\s+plants?|succulents?|cactus|cacti|ferns?|palms?|bonsai|monstera|planters?|flower\s*pots?|candles?|candlesticks?|candle\s+holders?|bowls?|figurines?|statues?|statuettes?|sculptures?|ornaments?|knick[\s-]?knacks?|trinkets?|decor|decorations?|clutter|paintings?|wall\s+art|posters?|rugs?|furniture|chairs?|armchairs?|tables?|side\s+tables?|end\s+tables?|coffee\s+tables?|nightstands?|lamps?|sofas?|couches?|loveseats?|stools?|benches|bench)\b/i

/** Things the 3D Creator cannot make (they need slots, walls, plumbing, rigs or CAS), so they stay with Tyler. */
const NOT_FOR_CREATOR_PATTERN =
  /\b(?:beds?|cribs?|bunk\s+beds?|sinks?|doors?|windows?|roofs?|stairs|staircases?|toilets?|showers?|bathtubs?|fridges?|refrigerators?|stoves?|ovens?|counters?|cabinets?|fences?|fireplaces?|wardrobes?|dressers?|curtains?|wallpapers?|ceilings?|uv[\s-]?map\w*|normal[\s-]?maps?|bump[\s-]?maps?|specular[\s-]?maps?|rig(?:ging|ged)?|weight[\s-]?paint\w*|retopolog\w*|lod[0-3]|frankenmesh\w*)\b/i

/** Rules and categories whose match means CAS, animation, a recolor or a pro 3D tool: never the 3D Creator. */
const NOT_FOR_CREATOR_RULES: ReadonlySet<string> = new Set([
  '3d-tools',
  'cc-styles-and-cas-parts',
  'recolors-and-textures',
  'beauty-overlays-and-presets',
  'custom-animations-and-poses'
])
const NOT_FOR_CREATOR_CATEGORIES: ReadonlySet<string> = new Set([
  'cas-clothing',
  'cas-hair',
  'cas-footwear',
  'cas-accessories',
  'cas-body-beauty',
  'animation-pose'
])

const NEEDS_3D_OR_CAS_MESSAGE =
  'This idea needs visual 3D tools for things like clothes, hair, furniture, meshes, textures, or animations, which the in-app mod maker cannot build. You can send this idea to Tyler instead.'

interface DirectRule {
  readonly id: string
  readonly pattern: RegExp
}

interface AssetCategory {
  readonly id: string
  readonly terms: readonly string[]
  readonly allowBareDescription: boolean
}

/** Patterns that unambiguously describe 3D modeling, meshes, textures, CAS CC, or custom animations. */
const DIRECT_3D_CAS_RULES: readonly DirectRule[] = [
  {
    id: '3d-and-meshes',
    pattern:
      /\b(?:3d(?:\s+(?:model|models|mesh|meshes|asset|assets|object|objects|item|items|hair|clothes|clothing|furniture|lashes|eyelashes))?|mesh(?:es)?|frankenmesh(?:ing)?|retopolog\w*|uv[\s-]?map(?:ping|s)?|weight[\s-]?paint\w*|rigging|rigged|poly(?:gon)?[\s-]?count|lod[0-3]|normal[\s-]?map|bump[\s-]?map|specular[\s-]?map|diffuse[\s-]?map)\b/i
  },
  {
    id: '3d-tools',
    pattern: /\b(?:blender|sims\s*4\s*studio|s4s|marvelous\s+designer|zbrush|maya)\b/i
  },
  {
    id: 'cc-styles-and-cas-parts',
    pattern:
      /\b(?:(?:alpha|maxis[\s-]?match|mm)\s+(?:cc|hair|clothes|clothing|skin|eyes|lashes|eyelashes|makeup|furniture)|cas\s+(?:cc|item|items|part|parts|asset|assets|preset|presets|slider|sliders|background)|build[\s/]?buy\s+(?:cc|item|items|set|pack|object|objects|furniture|decor))\b/i
  },
  {
    id: 'recolors-and-textures',
    pattern: /\b(?:recolor(?:s|ed|ing)?|recolour(?:s|ed|ing)?|retexture(?:s|d|ing)?|reskin(?:s|ned|ning)?|swatch(?:es)?|textures?|wallpaper(?:s)?|wall\s+pattern(?:s)?|floor\s+tile(?:s)?|flooring)\b/i
  },
  {
    id: 'beauty-overlays-and-presets',
    pattern:
      /\b(?:skin\s+overlay(?:s)?|skin\s+detail(?:s)?|skin\s+blend(?:s)?|body\s+preset(?:s)?|face\s+preset(?:s)?|eye\s+preset(?:s)?|default\s+replacement\s+(?:skin|eyes|eyebrows|lashes|eyelashes|hair|body)|eyelash(?:es)?|lipstick(?:s)?|lip\s+gloss|eyeshadow(?:s)?|eyeliner|mascara|highlighter|acrylic\s+nails|press[\s-]?on\s+nails|nail\s+polish)\b/i
  },
  {
    id: 'custom-animations-and-poses',
    pattern:
      /\b(?:pose\s+pack(?:s)?|animation\s+pack(?:s)?|pose\s+player\s+poses?|(?:custom|new)\s+(?:[a-z0-9'-]+\s+){0,2}(?:poses?|animations?|walkstyles?)|animate\s+(?:my\s+|a\s+|an\s+|the\s+|our\s+|your\s+)?(?:sims?\b|their\b|them\b|her\b|him\b))\b/i
  }
]

const NEGATED_ASSET_DISCLAIMER =
  /\b(?:no|without|not(?:\s+asking\s+for)?|don't\s+(?:need|want|make|add)|do\s+not\s+(?:need|want|make|add)|doesn't\s+need|does\s+not\s+need)\s+(?:any\s+)?(?:a\s+|an\s+)?(?:new\s+|custom\s+)?(?:3d\s+)?(?:mesh(?:es)?|models?|textures?|recolors?|recolours?|swatches?|animations?|poses?|walkstyles?|cas\s+(?:cc|items?|parts?|assets?|outfits?|clothes|clothing|hair)|cc|assets?)\b/gi

const ASSET_CATEGORIES: readonly AssetCategory[] = [
  {
    id: 'cas-clothing',
    allowBareDescription: true,
    terms: [
      'crop top',
      'tank top',
      't-shirt',
      'tshirt',
      'sundress',
      'dresses',
      'dress',
      'gown',
      'shirts',
      'shirt',
      'blouse',
      'sweaters',
      'sweater',
      'hoodies',
      'hoodie',
      'sweatshirts',
      'sweatshirt',
      'jerseys',
      'jersey',
      'jackets',
      'jacket',
      'blazers',
      'blazer',
      'pullover',
      'overalls',
      'vests',
      'vest',
      'coats',
      'coat',
      'cardigan',
      'bodysuit',
      'romper',
      'jumpsuit',
      'pants',
      'jeans',
      'shorts',
      'skirts',
      'skirt',
      'leggings',
      'swimsuit',
      'bikini',
      'lingerie',
      'pajamas',
      'outfits',
      'outfit',
      'clothing',
      'clothes',
      'costumes',
      'costume',
      'uniforms',
      'uniform',
      'tuxedo',
      'suits',
      'suit',
      'socks',
      'sock',
      'tights',
      'stockings'
    ]
  },
  {
    id: 'cas-hair',
    allowBareDescription: true,
    terms: [
      'facial hair',
      'hairstyles',
      'hairstyle',
      'haircuts',
      'haircut',
      'ponytail',
      'eyebrows',
      'mustache',
      'braids',
      'bangs',
      'beard',
      'updo',
      'hair',
      'wigs',
      'wig'
    ]
  },
  {
    id: 'cas-footwear',
    allowBareDescription: true,
    terms: [
      'sneakers',
      'sneaker',
      'slippers',
      'slipper',
      'footwear',
      'sandals',
      'sandal',
      'loafers',
      'loafer',
      'boots',
      'boot',
      'heels',
      'heel',
      'shoes',
      'shoe'
    ]
  },
  {
    id: 'cas-accessories',
    allowBareDescription: true,
    terms: [
      'accessories',
      'accessory',
      'sunglasses',
      'necklaces',
      'necklace',
      'bracelets',
      'bracelet',
      'piercings',
      'piercing',
      'jewellery',
      'jewelry',
      'earrings',
      'earring',
      'backpack',
      'glasses',
      'handbag',
      'beanie',
      'gloves',
      'beret',
      'crown',
      'tiara',
      'purse',
      'scarf',
      'rings',
      'ring',
      'hats',
      'hat',
      'bags',
      'bag',
      'belt',
      'cap'
    ]
  },
  {
    id: 'cas-body-beauty',
    allowBareDescription: true,
    terms: [
      'eye color',
      'elf ears',
      'manicure',
      'freckles',
      'contacts',
      'tattoos',
      'tattoo',
      'makeup',
      'nails',
      'blush',
      'scars',
      'scar',
      'wings',
      'horns',
      'eyes'
    ]
  },
  {
    id: 'build-buy-objects',
    allowBareDescription: true,
    terms: [
      'decorations',
      'decoration',
      'chandelier',
      'teddy bear',
      'bookshelf',
      'fireplace',
      'furniture',
      'armchair',
      'loveseat',
      'bookcase',
      'wardrobe',
      'cabinets',
      'cabinet',
      'counters',
      'counter',
      'curtains',
      'curtain',
      'painting',
      'paintings',
      'wall art',
      'sculpture',
      'bathtub',
      'dresser',
      'mirrors',
      'mirror',
      'posters',
      'poster',
      'clutter',
      'plushie',
      'windows',
      'window',
      'couches',
      'chairs',
      'tables',
      'plants',
      'statue',
      'shower',
      'toilet',
      'fridge',
      'stairs',
      'chair',
      'sofas',
      'couch',
      'table',
      'desks',
      'lamps',
      'decor',
      'plant',
      'stove',
      'doors',
      'fence',
      'sofa',
      'desk',
      'beds',
      'crib',
      'lamp',
      'rugs',
      'sink',
      'door',
      'roof',
      'bed',
      'rug'
    ]
  },
  {
    id: 'animation-pose',
    allowBareDescription: true,
    terms: ['animations', 'animation', 'walkstyles', 'walkstyle', 'dance moves', 'dance move', 'poses', 'pose']
  }
]

const CREATION_VERBS =
  '(?:make|create|build|design|add|craft|draw|sculpt|model|generate|animate|give\\s+me|i\\s+want|i\\s+need|looking\\s+for)'

// Words that break a direct "create <item>" noun phrase and instead signal a gameplay rule about sims or mechanics.
const MODIFIER_STOP_WORDS =
  '(?:sims?|sim|when|while|after|before|from|buff|moodlet|trait|whim|aspiration|career|skill|autonom\\w*|faster|slower|cheaper|better|more|less|stop|prevent|disable|skip|remove|fix|change|wearing|wear|sitting|sleeping|dancing|cooking|painting|using|buying|selling|earning|getting)'

// Gameplay-tuning predicates or mechanics nouns right after an object noun (e.g. "make furniture cheaper", "new painting interaction").
const TUNING_FOLLOWUP =
  '(?!\\s+(?:cheaper|faster|slower|stronger|better|unbreakable|never\\s+\\w+|always\\s+\\w+|restore|give\\s+more|more\\s+(?:comfortable|fun|energy|hygiene|social|filling|satisfying)|cost\\s+less|last\\s+longer|worth\\s+more|interactions?|skills?|buffs?|moodlets?|traits?|whims?|aspirations?|careers?|autonomy))'

const WEAR_OR_USE_PREFIX = '(?<!\\b(?:wearing|wear|change\\s+into|putting\\s+on|put\\s+on|buying|buy|using|use)\\s+(?:a\\s+|an\\s+|the\\s+)?)'

const GAMEPLAY_CUE_PATTERN =
  /\b(?:moodlet|moodlets|buff|buffs|trait|traits|aspiration|aspirations|whim|whims|career|careers|skill|skills|autonom\w*|automatically|skip|idle|faster|slower|harvest\w*|watering|sell\w*|inventory|gift\w*|grow\w*|cheaper|expensive|simoleon|simoleons|money|salary|homework|relationship|relationships|romance|friendship|energy|hunger|hygiene|bladder|fun|social|comfort|comfortable|uncomfortable|motives?|needs?|lifespan|aging|pregnancy|cheat|cheats|command|commands|interaction|interactions|tuning|script|stop\s+sims?|prevent\s+sims?|disable|enable|never|always|restore|gain|decay|drain|bills?|rent|school|grades?|promotion|unbreakable|laundry|cooking|dancing|sitting|sleeping|wearing|wear|change\s+clothes|change\s+into|when\s+sims?)\b/i

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface CompiledCategory {
  readonly id: string
  readonly allowBareDescription: boolean
  readonly creationPattern: RegExp
  readonly customAssetPattern: RegExp
  readonly bareTermPattern: RegExp
}

function compileCategory(category: AssetCategory): CompiledCategory {
  const sorted = [...category.terms].sort((a, b) => b.length - a.length)
  const termGroup = sorted.map(escapeRegex).join('|')
  const modifierToken = `(?:(?!${MODIFIER_STOP_WORDS}\\b)[a-z0-9'-]+\\s+)`
  return {
    id: category.id,
    allowBareDescription: category.allowBareDescription,
    creationPattern: new RegExp(
      `\\b${CREATION_VERBS}\\s+${modifierToken}{0,7}(?:${termGroup})\\b${TUNING_FOLLOWUP}`,
      'i'
    ),
    customAssetPattern: new RegExp(
      `${WEAR_OR_USE_PREFIX}\\b(?:new|custom|bespoke|handmade|cc)\\s+${modifierToken}{0,3}(?:${termGroup})\\b${TUNING_FOLLOWUP}`,
      'i'
    ),
    bareTermPattern: new RegExp(`\\b(?:${termGroup})\\b`, 'i')
  }
}

const COMPILED_CATEGORIES: readonly CompiledCategory[] = ASSET_CATEGORIES.map(compileCategory)

function use3dCreator(): PromptClassification {
  return { supported: false, why: 'use-3d-creator', message: USE_3D_CREATOR_MESSAGE }
}

function needs3dOrCas(): PromptClassification {
  return {
    supported: false,
    why: 'needs-3d-or-cas',
    message: NEEDS_3D_OR_CAS_MESSAGE
  }
}

/** Theme Pack swatch phrases describing color variants of new pack items (e.g. "in 3 rustic color swatches", "with 4 swatches"). */
const PACK_SWATCH_VARIANT_PHRASE = /\b(?:in|with)\s+(?:(?:\d+|one|two|three|four|several|multiple|different|matching|cozy|warm|pastel|rustic|earthy|neutral|bright|dark|light|vibrant|soft|rich|muted)\s+){0,3}(?:colou?r\s+)?swatch(?:es)?\b/gi

/** Requests asking to add swatches onto existing game objects stay refused even in Theme Packs. */
const EXISTING_OBJECT_SWATCH_PATTERN =
  /\b(?:add|make|create|give|more|extra|new|custom)\s+(?:[a-z0-9'-]+\s+){0,2}swatch(?:es)?\s+(?:for|to|on)\b|\bswatch(?:es)?\s+(?:for|to|on)\s+(?:the\s+)?(?:base[\s-]?game|existing|ea|maxis)\b/i

/** Asking a Theme Pack to include an object the Creator cannot build (even without a creation verb, alongside gameplay). */
const PACK_UNSUPPORTED_OBJECT_PATTERN =
  /\b(?:with|includes?|including|featuring|holding)\s+(?:[a-z0-9'-]+\s+){0,3}(?:beds?|cribs?|bunk\s+beds?|sinks?|doors?|windows?|roofs?|stairs|staircases?|toilets?|showers?|bathtubs?|fridges?|refrigerators?|stoves?|ovens?|counters?|cabinets?|fences?|fireplaces?|wardrobes?|dressers?|curtains?)\b/i

/** Pure classifier checking whether a Theme Pack prompt fits supported decor/furniture plus gameplay. */
export function isThemePackPromptSupported(prompt: string): boolean {
  const trimmed = prompt.trim()
  if (trimmed === '') return true

  const withoutNegated = trimmed.replace(NEGATED_ASSET_DISCLAIMER, ' ').trim()
  if (withoutNegated === '') return true

  // Adding swatches to existing game items is a recolor, not a new Theme Pack object.
  if (EXISTING_OBJECT_SWATCH_PATTERN.test(withoutNegated)) return false

  // Strip benign multi-swatch descriptions on new pack objects ("in 3 rustic color swatches", "with 4 swatches")
  // before running the shared recolor/CAS/animation checks.
  const normalized = withoutNegated.replace(PACK_SWATCH_VARIANT_PHRASE, ' ').trim()
  if (normalized === '') return true

  const hits = new Set<string>()
  for (const rule of DIRECT_3D_CAS_RULES) {
    if (rule.pattern.test(normalized)) hits.add(rule.id)
  }

  const hasGameplayCue = GAMEPLAY_CUE_PATTERN.test(normalized)

  for (const category of COMPILED_CATEGORIES) {
    if (
      category.creationPattern.test(normalized) ||
      category.customAssetPattern.test(normalized) ||
      (!hasGameplayCue && category.allowBareDescription && category.bareTermPattern.test(normalized))
    ) {
      hits.add(category.id)
    }
  }

  // Always refuse CAS, animations, recolors/wallpapers/flooring, and pro 3D tools.
  if ([...hits].some((id) => NOT_FOR_CREATOR_RULES.has(id) || NOT_FOR_CREATOR_CATEGORIES.has(id))) {
    return false
  }

  // Refuse unsupported build/buy objects (beds, doors, windows, sinks, counters, etc.) whenever the prompt asks for objects.
  if (
    ((hits.has('build-buy-objects') || hits.has('3d-and-meshes')) && NOT_FOR_CREATOR_PATTERN.test(normalized)) ||
    PACK_UNSUPPORTED_OBJECT_PATTERN.test(normalized)
  ) {
    return false
  }

  return true
}

/** Pure classifier checking whether a mod request needs 3D modeling, CAS assets, build/buy meshes, or custom animations. */
export function classifyMakerPrompt(prompt: string): PromptClassification {
  const trimmed = prompt.trim()
  if (trimmed === '') {
    return { supported: true }
  }

  const normalized = trimmed.replace(NEGATED_ASSET_DISCLAIMER, ' ').trim()
  if (normalized === '') {
    return { supported: true }
  }

  const hits = new Set<string>()
  for (const rule of DIRECT_3D_CAS_RULES) {
    if (rule.pattern.test(normalized)) hits.add(rule.id)
  }

  const hasGameplayCue = GAMEPLAY_CUE_PATTERN.test(normalized)

  for (const category of COMPILED_CATEGORIES) {
    if (
      category.creationPattern.test(normalized) ||
      category.customAssetPattern.test(normalized) ||
      (!hasGameplayCue && category.allowBareDescription && category.bareTermPattern.test(normalized))
    ) {
      hits.add(category.id)
    }
  }

  // v0.6.0 (PR 3D-8): decor, plants, flowers and furniture go to the 3D Creator, unless anything in the idea is
  // CAS, an animation, a recolor, a pro 3D tool or an object the Creator cannot make. A gameplay idea about such an
  // object ("make plants grow faster") is still a Mod Maker idea.
  const forCreator =
    !hasGameplayCue &&
    CREATOR_OBJECT_PATTERN.test(normalized) &&
    !NOT_FOR_CREATOR_PATTERN.test(normalized) &&
    [...hits].every((id) => !NOT_FOR_CREATOR_RULES.has(id) && !NOT_FOR_CREATOR_CATEGORIES.has(id))
  if (hits.size === 0) return forCreator ? use3dCreator() : { supported: true }
  return forCreator ? use3dCreator() : needs3dOrCas()
}
