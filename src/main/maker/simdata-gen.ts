import {
  DataType,
  encodeSimData,
  fnv32Utf8,
  simDataGroup,
  type DataTypeCode,
  type DataTypeName,
  type SimDataColumn,
  type SimDataValue
} from '../simdata/index.ts'

/**
 * Tuning types that ship a companion SimData (`0x545AC67A`) next to their XML
 * (docs/research/v070-spikes.md §2.1: 100% live coverage, or S4TK `REQUIRED_SIMDATAS`).
 */
export const COMPANION_TUNING_TYPES = [
  'trait',
  'buff',
  'career',
  'career_level',
  'career_track',
  'zone_modifier',
  'object',
  'statistic',
  'reward',
  'aspiration',
  'aspiration_track',
  'pie_menu_category',
  'mood',
  'relbit',
  'objective',
  'situation_job',
  'venue',
  'club_seed',
  'holiday_tradition'
] as const

export type CompanionTuningType = (typeof COMPANION_TUNING_TYPES)[number]

export interface MeasuredSchema {
  /** Schema name, which is the tuning class (`c=`) it serves. */
  name: string
  /** Live `mnSchemaHash`. */
  hash: number
  /** Live `mnSchemaSize`. */
  size: number
  /** How many live base-game instances use this schema as their top-level row. */
  liveCount: number
  /** Columns in layout order (ascending name for every measured schema). */
  columns: MeasuredColumn[]
}

export interface MeasuredColumn extends SimDataColumn {
  /**
   * VARIANT only: the type hash live rows write when the variant is unset. Absent when no live row leaves this column
   * unset, so the empty encoding is unknown.
   */
  emptyVariantHash?: number
}

function schema(name: string, hash: number, size: number, liveCount: number, columns: readonly string[]): MeasuredSchema {
  return {
    name,
    hash,
    size,
    liveCount,
    columns: columns.map((spec): MeasuredColumn => {
      const [column, typeAndHash] = spec.split(':') as [string, string]
      const [type, emptyHash] = typeAndHash.split('=') as [DataTypeName, string | undefined]
      return emptyHash === undefined
        ? { name: column, type: DataType[type] }
        : { name: column, type: DataType[type], emptyVariantHash: Number(emptyHash) }
    })
  }
}

/**
 * Top-level SimData schemas measured read-only from the base game on Tylers_PC (game 1.128.90.1030,
 * `SimulationFullBuild0` + `SimulationDeltaBuild0`): names, column names, types and the live schema hash and size
 * only, no EA rows. Column flags were 0 everywhere. A schema is used only for a tuning whose `c=` equals its name.
 * `name:VARIANT=0x...` is the measured unset type hash of that variant column. Child schemas are left out: they
 * appear only when a list, tuple or variant column is filled, and this generator always writes those empty.
 */
export const MEASURED_SIMDATA_SCHEMAS: Readonly<Record<CompanionTuningType, readonly MeasuredSchema[]>> = {
  trait: [
    schema('Trait', 0x236fc540, 192, 583, [
      'ages:VECTOR', 'bb_filter_styles:VECTOR', 'bb_filter_tags:VECTOR', 'cas_allowed_pack:INT64',
      'cas_idle_asm_key:RESOURCEKEY', 'cas_idle_asm_state:STRING8', 'cas_selected_icon:RESOURCEKEY',
      'cas_trait_asm_param:STRING8', 'cas_trait_hidden:BOOL', 'cas_trait_vfx:STRING8', 'conflicting_traits:VECTOR',
      'display_name:LOCKEY', 'display_name_gender_neutral:LOCKEY', 'display_overrides:VECTOR', 'genders:VECTOR',
      'icon:RESOURCEKEY', 'occults:VECTOR', 'refresh_sim_thumbnail:BOOL', 'species:VECTOR', 'tags:VECTOR',
      'thumbnail_type_asm_param:STRING8', 'trait_description:LOCKEY', 'trait_origin_description:LOCKEY',
      'trait_type:INT64', 'ui_category:VARIANT=0xc1a03855',
    ]),
    schema('Preference', 0xfbc3829f, 192, 92, [
      'ages:VECTOR', 'bb_filter_styles:VECTOR', 'bb_filter_tags:VECTOR', 'cas_allowed_pack:INT64',
      'cas_idle_asm_key:RESOURCEKEY', 'cas_idle_asm_state:STRING8', 'cas_selected_icon:RESOURCEKEY',
      'cas_trait_asm_param:STRING8', 'cas_trait_hidden:BOOL', 'cas_trait_vfx:STRING8', 'conflicting_traits:VECTOR',
      'display_name:LOCKEY', 'display_name_gender_neutral:LOCKEY', 'display_overrides:VECTOR', 'genders:VECTOR',
      'icon:RESOURCEKEY', 'occults:VECTOR', 'refresh_sim_thumbnail:BOOL', 'species:VECTOR', 'tags:VECTOR',
      'thumbnail_type_asm_param:STRING8', 'trait_description:LOCKEY', 'trait_origin_description:LOCKEY',
      'trait_type:INT64', 'ui_category:VARIANT=0xc1a03855',
    ]),
    schema('GameplayObjectPreference', 0x05aac0a0, 192, 18, [
      'ages:VECTOR', 'bb_filter_styles:VECTOR', 'bb_filter_tags:VECTOR', 'cas_allowed_pack:INT64',
      'cas_idle_asm_key:RESOURCEKEY', 'cas_idle_asm_state:STRING8', 'cas_selected_icon:RESOURCEKEY',
      'cas_trait_asm_param:STRING8', 'cas_trait_hidden:BOOL', 'cas_trait_vfx:STRING8', 'conflicting_traits:VECTOR',
      'display_name:LOCKEY', 'display_name_gender_neutral:LOCKEY', 'display_overrides:VECTOR', 'genders:VECTOR',
      'icon:RESOURCEKEY', 'occults:VECTOR', 'refresh_sim_thumbnail:BOOL', 'species:VECTOR', 'tags:VECTOR',
      'thumbnail_type_asm_param:STRING8', 'trait_description:LOCKEY', 'trait_origin_description:LOCKEY',
      'trait_type:INT64', 'ui_category:VARIANT=0xc1a03855',
    ]),
  ],
  buff: [
    schema('Buff', 0xdce584d3, 96, 4676, [
      'audio_sting_on_add:RESOURCEKEY', 'audio_sting_on_remove:RESOURCEKEY', 'buff_description:LOCKEY',
      'buff_name:LOCKEY', 'cas_vfx:STRING8', 'icon:RESOURCEKEY', 'mood_type:TABLESETREFERENCE', 'mood_weight:INT32',
      'plumbob_vfx:STRING8', 'timeout_string:LOCKEY', 'timeout_string_no_next_buff:LOCKEY', 'ui_sort_order:INT32',
    ]),
    schema('ClothingBuff', 0xbf4200e3, 96, 15, [
      'audio_sting_on_add:RESOURCEKEY', 'audio_sting_on_remove:RESOURCEKEY', 'buff_description:LOCKEY',
      'buff_name:LOCKEY', 'cas_vfx:STRING8', 'icon:RESOURCEKEY', 'mood_type:TABLESETREFERENCE', 'mood_weight:INT32',
      'plumbob_vfx:STRING8', 'timeout_string:LOCKEY', 'timeout_string_no_next_buff:LOCKEY', 'ui_sort_order:INT32',
    ]),
  ],
  career: [
    schema('Career', 0xc80851a2, 88, 46, [
      'build_buy_info:VARIANT=0xc1a03855', 'call_costar_interaction:VARIANT=0xc1a03855',
      'cancel_audition_interaction:VARIANT=0xc1a03855', 'cancel_gig_interaction:VARIANT=0xc1a03855',
      'career_category:INT64', 'career_panel_type:INT64', 'find_audition_interaction:VARIANT=0xc1a03855',
      'hire_agent_interaction:VARIANT=0xc1a03855', 'reputation_stat:VARIANT=0xc1a03855', 'show_ideal_mood:BOOL',
      'start_track:TABLESETREFERENCE',
    ]),
  ],
  career_level: [
    schema('CareerLevel', 0x5ff24a48, 56, 223, [
      'agents_available:VECTOR', 'aspiration:TABLESETREFERENCE', 'ideal_mood:TABLESETREFERENCE', 'pay_type:VARIANT',
      'performance_stat:TABLESETREFERENCE', 'pto_per_day:FLOAT', 'title:LOCKEY', 'title_description:LOCKEY',
      'work_schedule:OBJECT',
    ]),
  ],
  career_track: [
    schema('TunableCareerTrack', 0x23557c02, 88, 70, [
      'branches:VECTOR', 'busy_time_situation_picker_tooltip:LOCKEY', 'career_description:LOCKEY',
      'career_levels:VECTOR', 'career_name:LOCKEY', 'career_name_gender_neutral:LOCKEY', 'icon:RESOURCEKEY',
      'icon_high_res:RESOURCEKEY', 'image:RESOURCEKEY', 'show_now_hiring_string:BOOL',
    ]),
  ],
  zone_modifier: [
    schema('ZoneModifier', 0xbf95b197, 20, 18, [
      'conflicting_zone_modifiers:VECTOR', 'venue_requirements:VARIANT=0x2ca33bdb', 'zone_modifier_locked:BOOL',
    ]),
  ],
  object: [
    schema('GameObject', 0x1e75924b, 4, 1817, [
      '_components:OBJECT',
    ]),
    schema('Fish', 0x662c5f94, 4, 24, [
      '_components:OBJECT',
    ]),
    schema('Jig', 0xec061f92, 4, 20, [
      '_components:OBJECT',
    ]),
    schema('Door', 0x356d928a, 4, 16, [
      '_components:OBJECT',
    ]),
    schema('PrototypeObject', 0xde765175, 4, 16, [
      '_components:OBJECT',
    ]),
    schema('SectionalSofaPiece', 0x7c15d83f, 4, 8, [
      '_components:OBJECT',
    ]),
    schema('Puddle', 0x3cf1666e, 4, 7, [
      '_components:OBJECT',
    ]),
    schema('Rug', 0xeff29dde, 4, 4, [
      '_components:OBJECT',
    ]),
    schema('FishBowl', 0xd6e89db4, 4, 3, [
      '_components:OBJECT',
    ]),
    schema('Aquarium', 0xe0bb47d5, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Baby', 0x2179b226, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Fire', 0x652c5e06, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('FireSprinklerHead', 0x693d3ee2, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('HalfWall', 0x67de34bb, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Ocean', 0xa8264a8e, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Pond', 0x39628549, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('PoolSeat', 0xbb30d945, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('SectionalSofa', 0xd86e4d69, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Sim', 0xe7f05337, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('SwimmingPool', 0x7fc0e38d, 4, 1, [
      '_components:OBJECT',
    ]),
    schema('Terrain', 0xda9d9445, 4, 1, [
      '_components:OBJECT',
    ]),
  ],
  statistic: [
    schema('Commodity', 0xde657d91, 64, 568, [
      'ad_data:VECTOR', 'arrow_data:OBJECT', 'max_value_tuning:FLOAT', 'min_value_tuning:FLOAT', 'stat_name:LOCKEY',
      'states:VECTOR', 'trait_based_ui_overrides:VECTOR', 'ui_render_style:INT64', 'ui_sort_order:INT32',
      'ui_visible_distress_threshold:OBJECT', 'visible:BOOL',
    ]),
    schema('Statistic', 0x8273c673, 12, 256, [
      'max_value_tuning:INT32', 'min_value_tuning:INT32', 'stat_name:LOCKEY',
    ]),
    schema('SentimentTrack', 0x053f72c1, 1, 41, [
      'display_in_sim_profile:BOOL',
    ]),
    schema('Skill', 0xe2ded57d, 104, 38, [
      'ages:VECTOR', 'hidden:BOOL', 'icon:RESOURCEKEY', 'locked_description:LOCKEY', 'mood_id:TABLESETREFERENCE',
      'next_level_teaser:VECTOR', 'priority:INT32', 'skill_category:INT64', 'skill_description:LOCKEY',
      'skill_level_type:INT64', 'stat_name:LOCKEY', 'tooltip_icon_list:VECTOR',
    ]),
    schema('RelationshipTrack', 0x0071484d, 12, 8, [
      'display_in_sim_profile:BOOL', 'display_priority:VARIANT=0xc1a03855',
    ]),
    schema('ShortTermContextRelationshipTrack', 0x87b473cc, 12, 4, [
      'display_in_sim_profile:BOOL', 'display_priority:VARIANT=0xc1a03855',
    ]),
    schema('ObjectRelationshipTrack', 0xf56d4314, 12, 1, [
      'display_in_sim_profile:BOOL', 'display_priority:VARIANT',
    ]),
    schema('RankedStatistic', 0x76168569, 72, 1, [
      'associated_bucks_types:VECTOR', 'bar_color_override:OBJECT', 'center_bar_tooltip:BOOL', 'event_data:VECTOR',
      'event_intervals:VECTOR', 'icon:RESOURCEKEY', 'initial_rank:INT32', 'rank_tuning:VECTOR',
      'starting_rank_display_value:INT32', 'visible:BOOL', 'zero_point:INT32',
    ]),
  ],
  reward: [
    schema('SimReward', 0xeeed38ef, 32, 298, [
      'icon:RESOURCEKEY', 'name:LOCKEY', 'reward_description:VARIANT=0xc1a03855',
    ]),
    schema('HouseholdReward', 0xc8a8c045, 32, 86, [
      'icon:RESOURCEKEY', 'name:LOCKEY', 'reward_description:VARIANT',
    ]),
  ],
  aspiration: [
    schema('Aspiration', 0x36a57725, 20, 172, [
      'aspiration_valid_age_type:UINT32', 'descriptive_text:LOCKEY', 'display_name:LOCKEY', 'objectives:VECTOR',
    ]),
    schema('AspirationCareer', 0x8caf3605, 8, 159, [
      'objectives:VECTOR',
    ]),
    schema('AspirationSimInfoPanel', 0xfc2abb6c, 24, 37, [
      'category:TABLESETREFERENCE', 'descriptive_text:LOCKEY', 'display_name:LOCKEY', 'objectives:VECTOR',
    ]),
    schema('AspirationGig', 0x76c42b2e, 8, 30, [
      'objectives:VECTOR',
    ]),
    schema('AspirationAssignment', 0x114befcc, 8, 18, [
      'objectives:VECTOR',
    ]),
    schema('AspirationUnfinishedBusiness', 0xfdbaa26e, 8, 1, [
      'objectives:VECTOR',
    ]),
  ],
  aspiration_track: [
    schema('AspirationTrack', 0x1544019c, 88, 38, [
      'aspirations:VECTOR', 'category:TABLESETREFERENCE', 'description_text:LOCKEY', 'display_text:LOCKEY',
      'icon:RESOURCEKEY', 'icon_high_res:RESOURCEKEY', 'is_hidden_unlockable:BOOL', 'mood_asm_param:STRING8',
      'override_traits:VECTOR', 'primary_trait:TABLESETREFERENCE', 'reward:TABLESETREFERENCE',
    ]),
  ],
  pie_menu_category: [
    schema('PieMenuCategory', 0xe2eaa141, 64, 404, [
      '_collapsible:BOOL', '_display_name:LOCKEY', '_display_priority:INT32', '_icon:RESOURCEKEY',
      '_parent:TABLESETREFERENCE', '_special_category:INT64', 'always_show_disabled_interactions:BOOL',
      'mood_overrides:VECTOR',
    ]),
  ],
  mood: [
    schema('Mood', 0xdcb15169, 168, 17, [
      'audio_stings_on_add:VECTOR', 'base_color:OBJECT', 'buff_polarity:INT64', 'colored_ghost_list:VECTOR',
      'descriptions:VECTOR', 'descriptions_age_override:VECTOR', 'descriptions_trait_override:OBJECT',
      'edge_color:OBJECT', 'filter_param_desaturation:FLOAT', 'filter_param_lens_distortion:FLOAT',
      'filter_param_noise_distortion:FLOAT', 'filter_param_noise_jumpiness:FLOAT', 'filter_param_noise_scale_x:FLOAT',
      'filter_param_noise_scale_y:FLOAT', 'filter_param_noise_scroll_y:FLOAT', 'filter_param_opacity_offset:FLOAT',
      'icons:VECTOR', 'mood_colors:VECTOR', 'mood_frequencies:VECTOR', 'mood_names:VECTOR',
      'mood_text_color:VARIANT=0xe987a736', 'noise_texture:RESOURCEKEY', 'portrait_frames:VECTOR',
      'portrait_pose_indexes:VECTOR', 'thumbnail_vfx_list:VECTOR',
    ]),
  ],
  relbit: [
    schema('RelationshipBit', 0xf94b8fe1, 72, 218, [
      'bit_description:LOCKEY', 'collection_ids:VECTOR', 'directionality:UINT32', 'display_name:LOCKEY',
      'display_priority:INT32', 'group_id:UINT32', 'icon:RESOURCEKEY', 'sim_profile_background:VARIANT=0xc1a03855',
      'small_icon:VARIANT=0xc1a03855', 'visible:BOOL',
    ]),
    schema('RelationshipBitCollection', 0x383a9544, 32, 21, [
      'collection_id:INT64', 'icon:RESOURCEKEY', 'name:LOCKEY',
    ]),
    schema('SocialContextBit', 0x0bcd0123, 72, 18, [
      'bit_description:LOCKEY', 'collection_ids:VECTOR', 'directionality:UINT32', 'display_name:LOCKEY',
      'display_priority:INT32', 'group_id:UINT32', 'icon:RESOURCEKEY', 'sim_profile_background:VARIANT=0xc1a03855',
      'small_icon:VARIANT=0xc1a03855', 'visible:BOOL',
    ]),
  ],
  objective: [
    schema('Objective', 0x484467e3, 24, 982, [
      'display_age_list:VARIANT=0xc1a03855', 'display_text:LOCKEY', 'satisfaction_points:INT32', 'show_progress:BOOL',
      'tooltip:LOCKEY',
    ]),
  ],
  situation_job: [
    schema('SituationJob', 0x581b7d48, 8, 283, [
      'recommended_objects:VECTOR',
    ]),
  ],
  venue: [
    schema('Venue', 0xa8b70e9e, 200, 18, [
      'allowed_for_clubs:BOOL', 'category_tags:VECTOR', 'display_name:LOCKEY', 'display_name_incomplete:LOCKEY',
      'display_name_with_tier:LOCKEY', 'display_venue_features:VECTOR',
      'exclude_owned_objects_in_lot_value_calculation:BOOL', 'forbidden_objects:VECTOR',
      'gallery_upload_venue_type:TABLESETREFERENCE', 'hide_from_buildbuy_ui:BOOL',
      'new_venue_type_button_headline_text:LOCKEY', 'new_venue_type_buttons:VECTOR',
      'new_venue_type_dialog_description:LOCKEY', 'new_venue_type_dialog_example_item:RESOURCEKEY',
      'new_venue_type_dialog_image:RESOURCEKEY', 'new_venue_type_headline_text:LOCKEY', 'required_objects:VECTOR',
      'tier_banner_max_fail_text:LOCKEY', 'tier_banner_min_fail_text:LOCKEY', 'variable_venues:VARIANT=0xc1a03855',
      'venue_description:LOCKEY', 'venue_flags:VECTOR', 'venue_icon:RESOURCEKEY', 'venue_thumbnail:RESOURCEKEY',
      'venue_tiers:VECTOR', 'venue_type:INT64',
    ]),
  ],
  club_seed: [
    schema('ClubSeed', 0x962f576a, 8, 1, [
      'club_description:LOCKEY', 'name:LOCKEY',
    ]),
  ],
  holiday_tradition: [],
}

/** `fnv32("disabled")`: the unset type hash of almost every live VARIANT column (2,386 of 2,416 unset cells). */
export const EMPTY_VARIANT_TYPE_HASH = fnv32Utf8('disabled')

export interface DroppedTunable {
  column: string
  reason: string
}

export type CompanionSimData =
  | { kind: 'companion'; schema: string; group: number; data: Uint8Array; dropped: DroppedTunable[] }
  | { kind: 'skipped'; reason: string }

interface RootChild {
  /** Text with comments removed and entities decoded; null when the element holds child elements. */
  text: string | null
}

interface ParsedTuning {
  className: string | undefined
  name: string | undefined
  /** Direct children of the root, by their `n` attribute. */
  children: Map<string, RootChild[]>
}

const XML_TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([A-Za-z_][\w.-]*)\s*>|<([A-Za-z_][\w.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|[^<]+/g
const NAMED_ENTITIES: Readonly<Record<string, string>> = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' }
const XML_ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** Decodes the five named entities and numeric character references in one pass, so `&amp;#65;` stays `&#65;`. */
function decodeEntities(value: string): string {
  return value.replace(/&(?:(quot|apos|lt|gt|amp)|#([0-9]+)|#[xX]([0-9a-fA-F]+));/g, (_, named?: string, dec?: string, hex?: string) => {
    if (named !== undefined) return NAMED_ENTITIES[named]!
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16)
    // An invalid code point becomes U+FFFD, which the ASCII checks then refuse.
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '\ufffd'
  })
}

function readAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>()
  for (const match of raw.matchAll(XML_ATTR)) attrs.set(match[1]!, decodeEntities(match[2] ?? match[3] ?? ''))
  return attrs
}

/**
 * Reads the root's `c` and `n` and its direct children by `n`. The XML has already passed the safety validator
 * (no DTD, CDATA or namespaces), so a token scan is enough. Returns null when the tokens do not cover the whole text
 * or the tags do not nest.
 */
function parseTuning(xml: string): ParsedTuning | null {
  const open: string[] = []
  let root: ParsedTuning | null = null
  let child: { n: string | undefined; text: string; nested: boolean } | null = null
  let cursor = 0
  const finishChild = (): void => {
    if (root === null || child === null || child.n === undefined) return
    const list = root.children.get(child.n) ?? []
    list.push({ text: child.nested ? null : decodeEntities(child.text).trim() })
    root.children.set(child.n, list)
  }
  for (const match of xml.matchAll(XML_TOKEN)) {
    if (match.index !== cursor) return null
    const token = match[0]
    cursor += token.length
    if (token.startsWith('<!--') || token.startsWith('<?')) continue
    const [, closeTag, openTag, rawAttrs, selfClose] = match
    if (openTag !== undefined) {
      const depth = open.length
      const attrs = readAttrs(rawAttrs ?? '')
      if (depth === 0) {
        if (root !== null) return null
        root = { className: attrs.get('c'), name: attrs.get('n'), children: new Map() }
      } else if (depth === 1) {
        child = { n: attrs.get('n'), text: '', nested: false }
      } else if (child !== null) {
        child.nested = true
      }
      if (selfClose === '/') {
        if (depth === 1) finishChild()
      } else {
        open.push(openTag)
      }
    } else if (closeTag !== undefined) {
      if (open.pop() !== closeTag) return null
      if (open.length === 1) finishChild()
    } else if (open.length === 2 && child !== null) {
      child.text += token
    } else if (open.length === 0 && token.trim() !== '') {
      return null
    }
  }
  return cursor === xml.length && open.length === 0 ? root : null
}

const INT_RANGES: Partial<Record<DataTypeCode, readonly [bigint, bigint]>> = {
  [DataType.INT8]: [-0x80n, 0x7fn],
  [DataType.UINT8]: [0n, 0xffn],
  [DataType.INT16]: [-0x8000n, 0x7fffn],
  [DataType.UINT16]: [0n, 0xffffn],
  [DataType.INT32]: [-0x80000000n, 0x7fffffffn],
  [DataType.UINT32]: [0n, 0xffffffffn],
  [DataType.LOCKEY]: [0n, 0xffffffffn],
  [DataType.INT64]: [-0x8000000000000000n, 0x7fffffffffffffffn],
  [DataType.UINT64]: [0n, 0xffffffffffffffffn],
  [DataType.TABLESETREFERENCE]: [0n, 0xffffffffffffffffn]
}

const BIGINT_TYPES: ReadonlySet<DataTypeCode> = new Set([DataType.INT64, DataType.UINT64, DataType.TABLESETREFERENCE])

/** The value a column gets when the tuning does not set it (or sets it in a form this generator cannot convert). */
function emptyValue(column: MeasuredColumn): SimDataValue {
  switch (column.type) {
    case DataType.BOOL:
      return false
    case DataType.INT64:
    case DataType.UINT64:
    case DataType.TABLESETREFERENCE:
      return 0n
    case DataType.STRING8:
      // Live STRING8 cells are never null (Tylers_PC: 0 null of all rows measured); unset ones are "".
      return ''
    case DataType.HASHEDSTRING8:
      return { text: null, hash: 0 }
    case DataType.OBJECT:
      return null
    case DataType.VECTOR:
      return { ref: null, count: 0 }
    case DataType.VARIANT:
      return { ref: null, typeHash: column.emptyVariantHash! }
    case DataType.FLOAT2:
      return [0, 0]
    case DataType.FLOAT3:
      return [0, 0, 0]
    case DataType.FLOAT4:
      return [0, 0, 0, 0]
    case DataType.RESOURCEKEY:
      return { type: 0, group: 0, instance: 0n }
    default:
      return 0
  }
}

function parseInteger(text: string): bigint | null {
  if (!/^(?:-?[0-9]+|0[xX][0-9a-fA-F]+)$/.test(text)) return null
  return text.startsWith('-') ? -BigInt(text.slice(1)) : BigInt(text)
}

/** Converts one tunable's text to a cell value, or explains why it cannot. */
function convert(type: DataTypeCode, text: string): { ok: true; value: SimDataValue } | { ok: false; reason: string } {
  if (type === DataType.STRING8) return { ok: true, value: text }
  if (text === '') return { ok: false, reason: 'the value is empty' }
  const range = INT_RANGES[type]
  if (range !== undefined) {
    const value = parseInteger(text)
    if (value === null) {
      return {
        ok: false,
        reason:
          type === DataType.TABLESETREFERENCE
            ? `"${text}" is not a tuning ID; references by name are not resolved`
            : type === DataType.INT64 || type === DataType.UINT64
              ? `"${text}" is not a number; enum names need a value table this generator does not have`
              : `"${text}" is not a whole number`
      }
    }
    if (value < range[0] || value > range[1]) return { ok: false, reason: `${text} is out of range for this column` }
    return { ok: true, value: BIGINT_TYPES.has(type) ? value : Number(value) }
  }
  switch (type) {
    case DataType.BOOL: {
      const lower = text.toLowerCase()
      if (lower === 'true') return { ok: true, value: true }
      if (lower === 'false') return { ok: true, value: false }
      return { ok: false, reason: `"${text}" is not True or False` }
    }
    case DataType.FLOAT: {
      if (!/^-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?$/.test(text)) return { ok: false, reason: `"${text}" is not a number` }
      const value = Number(text)
      if (!Number.isFinite(value) || Math.abs(value) > 3.4028234663852886e38) return { ok: false, reason: `${text} does not fit a float` }
      return { ok: true, value }
    }
    case DataType.RESOURCEKEY: {
      const key = /^([0-9a-fA-F]{1,8}):([0-9a-fA-F]{1,8}):([0-9a-fA-F]{1,16})$/.exec(text)
      if (key === null) return { ok: false, reason: `"${text}" is not a type:group:instance resource key` }
      return {
        ok: true,
        value: { type: Number.parseInt(key[1]!, 16), group: Number.parseInt(key[2]!, 16), instance: BigInt(`0x${key[3]!}`) }
      }
    }
    default:
      return { ok: false, reason: 'lists, tuples, variants and object references are not converted yet' }
  }
}

function isPrintableAscii(text: string): boolean {
  return /^[\x20-\x7e]+$/.test(text)
}

/**
 * Builds the companion SimData for one tuning XML from its measured schema. Columns the XML sets in a form that
 * converts without a lookup table are written; every other column gets its empty value, and each tunable that was
 * set but not written is listed in `dropped`.
 */
export function buildCompanionSimData(input: { tuningType: CompanionTuningType; xml: string }): CompanionSimData {
  const parsed = parseTuning(input.xml)
  if (parsed === null) return { kind: 'skipped', reason: 'the tuning XML could not be read for SimData' }
  const name = parsed.name?.trim() ?? ''
  if (!isPrintableAscii(name)) return { kind: 'skipped', reason: 'the tuning needs a printable ASCII n to name its SimData' }
  const className = parsed.className?.trim() ?? ''
  const measured = MEASURED_SIMDATA_SCHEMAS[input.tuningType].find((entry) => entry.name === className)
  if (measured === undefined) {
    return {
      kind: 'skipped',
      reason: `no measured SimData schema for ${input.tuningType} class "${className}"`
    }
  }

  // Writing these empty would be an encoding no live row uses: every live row fills its OBJECT columns, and a VARIANT
  // without a measured unset hash is never unset in the game.
  const alwaysFilled = measured.columns.find(
    (column) => column.type === DataType.OBJECT || (column.type === DataType.VARIANT && column.emptyVariantHash === undefined)
  )
  if (alwaysFilled !== undefined) {
    return {
      kind: 'skipped',
      reason: `${measured.name}.${alwaysFilled.name} is always filled in the live game, and this generator cannot fill it`
    }
  }

  const dropped: DroppedTunable[] = []
  const row: Record<string, SimDataValue> = {}
  for (const column of measured.columns) {
    row[column.name] = emptyValue(column)
    const set = parsed.children.get(column.name)
    if (set === undefined) continue
    if (set.length > 1) {
      dropped.push({ column: column.name, reason: 'the tunable is set more than once' })
      continue
    }
    const text = set[0]!.text
    if (text === null) {
      dropped.push({ column: column.name, reason: 'lists, tuples, variants and object references are not converted yet' })
      continue
    }
    const converted = convert(column.type, text)
    if (converted.ok) row[column.name] = converted.value
    else dropped.push({ column: column.name, reason: converted.reason })
  }

  const data = encodeSimData({
    pack: 0,
    schemas: [{ name: measured.name, columns: measured.columns }],
    tables: [{ kind: 'object', name, schema: 0, rows: [row] }]
  })
  return { kind: 'companion', schema: measured.name, group: simDataGroup(input.tuningType), data, dropped }
}
