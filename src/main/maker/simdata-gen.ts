import {
  DataType,
  encodeSimData,
  fnv32Utf8,
  simDataGroup,
  type DataTypeCode,
  type DataTypeName,
  type RowRef,
  type SimDataColumn,
  type SimDataSchema,
  type SimDataTable,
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
  'holiday_tradition',
  'recipe',
  'snippet'
] as const

export type CompanionTuningType = (typeof COMPANION_TUNING_TYPES)[number]

/**
 * A child schema measured under one parent column. Child schema names are not unique in the live game
 * (`TunableTuple` is generic, and `OptionalDisplayMixinTunable` has two layouts), so a child is only ever reached
 * through the parent column it was measured under, never looked up by name.
 */
export interface MeasuredChildSchema {
  name: string
  /** Live `mnSchemaHash`. */
  hash: number
  /** Live `mnSchemaSize`. */
  size: number
  /** Columns in layout order (ascending name for every measured schema). */
  columns: MeasuredColumn[]
}

export interface MeasuredSchema extends MeasuredChildSchema {
  /** Schema name, which is the tuning class (`c=`) it serves. */
  name: string
  /** How many live base-game instances use this schema as their top-level row. */
  liveCount: number
}

export interface MeasuredColumn extends SimDataColumn {
  /**
   * VARIANT only: the type hash live rows write when the variant is unset. Absent when no live row leaves this column
   * unset, so the empty encoding is unknown.
   */
  emptyVariantHash?: number
  /**
   * OBJECT only: the child row every live row points at. The generator writes one row of this schema with every
   * column empty, in its own unnamed table.
   */
  child?: MeasuredChildSchema
  /**
   * VARIANT only, for a variant no live row leaves unset: the type hash every live row writes, pointing at row 0 of a
   * one-row unnamed raw table of `rawType` (0 unless the XML sets the variant to this type).
   */
  filledVariant?: { typeHash: number; rawType: DataTypeCode }
}

type ColumnFill = Pick<MeasuredColumn, 'child' | 'filledVariant'>

function columns(specs: readonly string[], fills: Readonly<Record<string, ColumnFill>>): MeasuredColumn[] {
  return specs.map((spec): MeasuredColumn => {
    const [column, typeAndHash] = spec.split(':') as [string, string]
    const [type, emptyHash] = typeAndHash.split('=') as [DataTypeName, string | undefined]
    const measured: MeasuredColumn = { name: column, type: DataType[type] }
    if (emptyHash !== undefined) measured.emptyVariantHash = Number(emptyHash)
    return Object.hasOwn(fills, column) ? { ...measured, ...fills[column] } : measured
  })
}

function schema(
  name: string,
  hash: number,
  size: number,
  liveCount: number,
  specs: readonly string[],
  fills: Readonly<Record<string, ColumnFill>> = {}
): MeasuredSchema {
  return { name, hash, size, liveCount, columns: columns(specs, fills) }
}

function childSchema(name: string, hash: number, size: number, specs: readonly string[]): MeasuredChildSchema {
  return { name, hash, size, columns: columns(specs, {}) }
}

/** `object._components` in all 21 live object classes (1,927 of 1,927 resources). */
const OBJECT_COMPONENTS: Readonly<Record<string, ColumnFill>> = {
  _components: { child: childSchema('TunableTuple', 0x63a92969, 8, ['object_relationships:VARIANT=0xc1a03855']) }
}

/** The four recipe classes share one column set (813 of 813 live recipe resources). */
const RECIPE_COLUMNS = [
  '_retail_price:INT32', 'available_in_restaurant:BOOL', 'icon_override:RESOURCEKEY', 'name:LOCKEY',
  'recipe_description:LOCKEY', 'recipe_difficulty:UINT32', 'recipe_tags:VECTOR', 'restaurant_base_price:INT32',
  'restaurant_menu_icon_definition:UINT32', 'thumbnail_geo_state:STRING8', 'thumbnail_material_state:STRING8',
]

/**
 * Top-level SimData schemas measured read-only from the base game on Tylers_PC (game 1.128.90.1030,
 * `SimulationFullBuild0` + `SimulationDeltaBuild0`): names, column names, types and the live schema hash and size
 * only, no EA rows. Column flags were 0 everywhere. A schema is used only for a tuning whose `c=` equals its name.
 * `name:VARIANT=0x...` is the measured unset type hash of that variant column. Child schemas are listed only on the
 * OBJECT columns every live row fills (`child`); `filledVariant` marks the variants every live row sets. Lists,
 * tuples and other variants are always written empty.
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
    ], {
      // 223 of 223 live rows.
      pay_type: { filledVariant: { typeHash: 0xded374d3, rawType: DataType.INT32 } },
      work_schedule: { child: childSchema('TunableWeeklySchedule', 0xc897ddb0, 8, ['schedule_entries:VECTOR']) },
    }),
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
    ], OBJECT_COMPONENTS),
    schema('Fish', 0x662c5f94, 4, 24, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Jig', 0xec061f92, 4, 20, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Door', 0x356d928a, 4, 16, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('PrototypeObject', 0xde765175, 4, 16, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('SectionalSofaPiece', 0x7c15d83f, 4, 8, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Puddle', 0x3cf1666e, 4, 7, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Rug', 0xeff29dde, 4, 4, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('FishBowl', 0xd6e89db4, 4, 3, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Aquarium', 0xe0bb47d5, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Baby', 0x2179b226, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Fire', 0x652c5e06, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('FireSprinklerHead', 0x693d3ee2, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('HalfWall', 0x67de34bb, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Ocean', 0xa8264a8e, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Pond', 0x39628549, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('PoolSeat', 0xbb30d945, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('SectionalSofa', 0xd86e4d69, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Sim', 0xe7f05337, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('SwimmingPool', 0x7fc0e38d, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
    schema('Terrain', 0xda9d9445, 4, 1, [
      '_components:OBJECT',
    ], OBJECT_COMPONENTS),
  ],
  statistic: [
    schema('Commodity', 0xde657d91, 64, 568, [
      'ad_data:VECTOR', 'arrow_data:OBJECT', 'max_value_tuning:FLOAT', 'min_value_tuning:FLOAT', 'stat_name:LOCKEY',
      'states:VECTOR', 'trait_based_ui_overrides:VECTOR', 'ui_render_style:INT64', 'ui_sort_order:INT32',
      'ui_visible_distress_threshold:OBJECT', 'visible:BOOL',
    ], {
      // 568 of 568 live rows.
      arrow_data: {
        child: childSchema('TunableArrowData', 0x2804ccf3, 24, [
          'negative_double_arrow:FLOAT', 'negative_single_arrow:FLOAT', 'negative_triple_arrow:FLOAT',
          'positive_double_arrow:FLOAT', 'positive_single_arrow:FLOAT', 'positive_triple_arrow:FLOAT',
        ]),
      },
      ui_visible_distress_threshold: {
        child: childSchema('TunableDistressThreshold', 0x0ff0bf5c, 16, ['comparison:INT64', 'threshold_value:FLOAT']),
      },
    }),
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
    ], {
      // 86 of 86 live rows set it to `enabled` (fnv32 0xf8cbbf4c) over a one-row LOCKEY table.
      reward_description: { filledVariant: { typeHash: 0xf8cbbf4c, rawType: DataType.LOCKEY } },
    }),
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
  recipe: [
    schema('Recipe', 0x5c2ad790, 64, 717, RECIPE_COLUMNS),
    schema('PaintingRecipe', 0x7ceab44c, 64, 74, RECIPE_COLUMNS),
    schema('MusicRecipe', 0x423b01ed, 64, 16, RECIPE_COLUMNS),
    schema('PaintByReferenceRecipe', 0xd6f4a306, 64, 6, RECIPE_COLUMNS),
  ],
  // Scalar-only classes. Scenario (never-empty vectors), ScenarioPhase, ScenarioRole and DisplaySnippet stay out.
  snippet: [
    schema('ScenarioOutcome', 0x2f2933b3, 32, 60, [
      'outcome_bonus_reward_icon:RESOURCEKEY', 'outcome_description_text:LOCKEY', 'outcome_title_text:LOCKEY',
      'visible:BOOL',
    ]),
    schema('ScenarioTag', 0x70c44f8f, 16, 15, [
      'name:LOCKEY', 'theme:INT64',
    ]),
  ],
}

/**
 * The first column the live game always fills and this generator has no measured fill for: an OBJECT with no
 * measured child (or a child that itself has such a column), or a VARIANT with neither a measured unset hash nor a
 * measured filled type. Undefined when every column can be written.
 */
export function unfillableColumn(measured: Pick<MeasuredChildSchema, 'columns'>): MeasuredColumn | undefined {
  return measured.columns.find((column) =>
    column.type === DataType.OBJECT
      ? column.child === undefined || unfillableColumn(column.child) !== undefined
      : column.type === DataType.VARIANT && column.emptyVariantHash === undefined && column.filledVariant === undefined
  )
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

interface ElementText {
  n: string | undefined
  /** Text with comments removed and entities decoded; null when the element holds child elements. */
  text: string | null
}

interface RootChild extends ElementText {
  /** The `t=` attribute (a variant's chosen option). */
  t: string | undefined
  /** Direct children of this element, with their own text. */
  inner: ElementText[]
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
  type Open = { n: string | undefined; text: string; nested: boolean }
  let child: (Open & { t: string | undefined; inner: Open[] }) | null = null
  let cursor = 0
  const textOf = (element: Open): string | null => (element.nested ? null : decodeEntities(element.text).trim())
  const finishChild = (): void => {
    if (root === null || child === null || child.n === undefined) return
    const list = root.children.get(child.n) ?? []
    list.push({ n: child.n, text: textOf(child), t: child.t, inner: child.inner.map((e) => ({ n: e.n, text: textOf(e) })) })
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
        child = { n: attrs.get('n'), text: '', nested: false, t: attrs.get('t'), inner: [] }
      } else if (child !== null) {
        child.nested = true
        if (depth === 2) child.inner.push({ n: attrs.get('n'), text: '', nested: false })
        else child.inner[child.inner.length - 1]!.nested = true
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
    } else if (open.length === 3 && child !== null) {
      child.inner[child.inner.length - 1]!.text += token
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

const NOT_CONVERTED = 'lists, tuples, variants and object references are not converted yet'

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
      return { ok: false, reason: NOT_CONVERTED }
  }
}

/**
 * Converts one set tunable to its cell value. A filled variant converts only from `<V t="option">` whose option
 * hashes to the measured type and holds a single plain value; the result is that value, for the variant's raw table.
 */
function fromXml(column: MeasuredColumn, set: RootChild): ReturnType<typeof convert> {
  const variant = column.filledVariant
  if (variant === undefined) return set.text === null ? { ok: false, reason: NOT_CONVERTED } : convert(column.type, set.text)
  if (set.t === undefined || fnv32Utf8(set.t) !== variant.typeHash) {
    return { ok: false, reason: `only the measured variant option is converted, not t="${set.t ?? ''}"` }
  }
  const [value, ...rest] = set.inner
  if (value === undefined || rest.length > 0 || value.n !== set.t || value.text === null) {
    return { ok: false, reason: `the "${set.t}" option needs exactly one plain value` }
  }
  return convert(variant.rawType, value.text)
}

function isPrintableAscii(text: string): boolean {
  return /^[\x20-\x7e]+$/.test(text)
}

/**
 * Builds the companion SimData for one tuning XML from its measured schema. Columns the XML sets in a form that
 * converts without a lookup table are written; every other column gets its empty value (an empty measured child row
 * for an always-filled OBJECT, the measured type over a 0 for an always-set VARIANT), and each tunable that was set
 * but not written is listed in `dropped`.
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
  // without a measured unset hash is never unset in the game. Only measured children and filled variants are written.
  const unfillable = unfillableColumn(measured)
  if (unfillable !== undefined) {
    return {
      kind: 'skipped',
      reason: `${measured.name}.${unfillable.name} is always filled in the live game, and this generator cannot fill it`
    }
  }

  // Table 0 is the tuning's row; each measured child row and filled-variant value gets its own unnamed table after it,
  // in layout-column order. Schemas are added in first-use order, and a child schema is keyed by the measured object
  // it came from, never by name.
  const schemas: SimDataSchema[] = []
  const schemaIndex = new Map<MeasuredChildSchema, number>()
  const tables: SimDataTable[] = []
  const addSchema = (entry: MeasuredChildSchema): number => {
    const known = schemaIndex.get(entry)
    if (known !== undefined) return known
    schemas.push({ name: entry.name, columns: entry.columns })
    schemaIndex.set(entry, schemas.length - 1)
    return schemas.length - 1
  }
  const addRow = (entry: MeasuredChildSchema, tableName: string | null, cell: (column: MeasuredColumn) => SimDataValue): RowRef => {
    const table = tables.length
    const row: Record<string, SimDataValue> = {}
    tables.push({ kind: 'object', name: tableName, schema: addSchema(entry), rows: [row] })
    for (const column of entry.columns) row[column.name] = cell(column)
    return { table, row: 0 }
  }
  const addRaw = (type: DataTypeCode, value: SimDataValue): RowRef => {
    tables.push({ kind: 'raw', name: null, type, rows: [value] })
    return { table: tables.length - 1, row: 0 }
  }
  const emptyCell = (column: MeasuredColumn): SimDataValue => {
    if (column.child !== undefined) return addRow(column.child, null, emptyCell)
    if (column.filledVariant !== undefined) {
      return { ref: addRaw(column.filledVariant.rawType, 0), typeHash: column.filledVariant.typeHash }
    }
    return emptyValue(column)
  }

  const dropped: DroppedTunable[] = []
  const xmlCell = (column: MeasuredColumn): SimDataValue => {
    const set = parsed.children.get(column.name)
    if (set === undefined) return emptyCell(column)
    const filled = set.length === 1 ? fromXml(column, set[0]!) : { ok: false as const, reason: 'the tunable is set more than once' }
    if (filled.ok) {
      const variant = column.filledVariant
      return variant === undefined ? filled.value : { ref: addRaw(variant.rawType, filled.value), typeHash: variant.typeHash }
    }
    dropped.push({ column: column.name, reason: filled.reason })
    return emptyCell(column)
  }
  addRow(measured, name, xmlCell)

  const data = encodeSimData({ pack: 0, schemas, tables })
  return { kind: 'companion', schema: measured.name, group: simDataGroup(input.tuningType), data, dropped }
}
