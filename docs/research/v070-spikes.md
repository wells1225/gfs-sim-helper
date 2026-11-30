# v0.7.0 Theme Pack Builder: Read-Only Go/No-Go Spikes

*Prepared 2026-11-29 by Neon (`gemini-4-neon`), with read-only `Tylers_PC` game-file measurements by Opus (`claude-opus-5-5`) and X research by Grok (`grok-4.7`).*

This document records the five read-only go/no-go spikes deciding whether a future **v0.7.0 "Theme Pack"** builder — merging v0.4.0 Mod Maker tuning (`src/main/maker/`) with v0.6.0 3D objects (`src/main/studio3d/package/`) into one `.package` + `.ts4script` — holds up against the live game files, current community format specs, and this repository's safety architecture.

No code was changed in this PR. No EA resource bytes or EA XML text are included anywhere in this document — only integer keys, version numbers, flags, counts, structural field tables, and clean-room format specifications derived from public sources.

---

## Executive Verdicts (One Sentence per Spike)

| Spike | Verdict | Summary |
|---|---|---|
| **1. Measured donors & K1** | **NO-GO (needs decoder/donor fixes + Tyler's live test)** | All 9 donors are now measured from live `ClientDeltaBuild0.package` (`1.128.90.1030`), but K1 has never been recorded as passed, repo `decodeCobj` fails on current v`0x1A`/aural-v`5` COBJs, `donors-1128.ts` carries a deleted lamp tuning ID (`0x8ebf`), and lamp `LITE` (`0x03B4C61D`) is keyed by `modlInstance` so custom lamps cannot borrow it by key alone. |
| **2. SimData (S1)** | **NO-GO until SimData v`0x101` encoder lands (GO once built)** | Live base-game files ship companion `SimData` (`0x545AC67A`, v`0x101`) for **100%** of `trait` (693/693), `buff` (4,691/4,691), `career` (46/46), `career_level` (223/223), `career_track` (70/70), `zone_modifier` (18/18), and `object` (1,927/1,927) tunings — with S4TK requiring SimData on the first six (`alwaysTypes`, `TUN_011`) and flagging `object` as `sometimesTypes` (`TUN_015`) — so `pack.ts` (XML-only today) cannot ship visible custom gameplay content until a clean-room SimData encoder (specified in §2.3) is implemented. |
| **3. Donor tuning IDs (S8)** | **GO (with DeltaBuild ID fixes & pack-ID stripping)** | Custom per-object XML tuning (`0xB61DE6B4` + SimData `0x001DE602`) is viable without violating the Python validator's private-attribute/reflection ban, provided `donors-1128.ts` updates both the tuning names and IDs for the lamp (`object_lightTableQA_01`/`0x8ebf` → `object_light_table`/`0x3a59`) and side table (`object_tableGeneric`/`0x12e79` → `object_TableEnd`/`0x25f6a`) and custom object tunings emit only the base-game-resolved numeric IDs recorded in §3. |
| **4. String tables (S3)** | **GO (needs Tyler's K1 live test for group `0x80000000`)** | Base-game COBJ `nameHash`/`descriptionHash` (9/9) resolve across packages into separate `Strings_ENG_US.package` files proving global 32-bit STBL key space, while all 117 EA STBLs use group `0x00000000` and custom-mod group `0x80000000` (enforced by this repo and reported on X) remains to be confirmed live during K1. |
| **5. Grok on X** | **GO (informational; corroborates pack-group & SimData-group pitfalls)** | Practitioner posts on X corroborate post-patch-`1.105.297` tuning group filtering (`0x00000000`/`0x80000000` for base game, never altering SimData/MLOD groups), 32-bit trait Tuning IDs, custom-tuning OBJD reassignment, and pie-menu SimData twins, while leaving exact `zone_modifier` and custom crafting-station layouts undocumented on X. |

**Overall v0.7.0 Theme Pack decision:** **Conditional GO (architecturally sound, blocked on 5 concrete prerequisites).** Merging tuning + 3D objects into one `.package` + `.ts4script` is technically viable once: (1) Tyler runs and passes the live-game K1 + archetype checklist (§1.5), (2) `decode.ts` / `measure-donor.ts` / `donors-1128.ts` are updated to match `ClientDeltaBuild0`, (3) a clean-room `SimData` (`0x545AC67A` v`0x101`) encoder lands (§2.3), (4) a lamp `LITE` (`0x03B4C61D`) strategy is settled, and (5) Fable designs a Theme Pack admission verdict replacing `admit.ts`'s single-object constraints (§6).

---

## How Claims Are Labeled

- **`[game files]`** — Measured read-only on `Tylers_PC` (`3cabc0ae-7659-49a2-a633-a8d0ab061e97`) from `C:\Program Files\EA Games\The Sims 4` (game version `1.128.90.1030`, `codeversion 1.200.000.718`, `cdsversion 47.0`). `Documents\Electronic Arts\The Sims 4` was never opened or listed.
- **`[repo]`** — Verified directly from this repository on branch `wells/v070-spikes` (HEAD `98cf401`).
- **`[source: ...]`** — Verified directly from a named public source (exact repository, file, commit SHA, or URL listed in Sources below).
- **`[X opinion: @handle, date, URL]`** — Practitioner post on X retrieved by Grok; treated as opinion until corroborated by `[game files]` or `[source]`.
- **`[UNVERIFIED]`** — Not yet confirmed against the live game or a primary source; must be confirmed before shipping.

### Public Sources Read (Clean-Room Facts Only)

| Tag | Source | License | Commit / Access |
|---|---|---|---|
| `s4tk-models` | `sims4toolkit/models` (<https://github.com/sims4toolkit/models>): `src/lib/enums/{data-type,simdata-groups,stbl-locales}.ts`, `src/lib/resources/abstracts/data-resource.ts`, `src/lib/resources/simdata/{cells,simdata-resource,serialization/{read,write}-simdata}.ts`, `src/lib/resources/stbl/stbl-resource.ts` | MIT | `4345132fab79a92516095d22d9458b0db334dce5` |
| `s4tk-hash` | `sims4toolkit/hashing` (<https://github.com/sims4toolkit/hashing>): `src/hashing.ts` | MIT | `c74a2bfa61ec8144ba784a6aea330fd154de69cb` |
| `s4tk-val` | `sims4toolkit/validation` (<https://github.com/sims4toolkit/validation>): `src/lib/utils/constants.ts`, `src/lib/organize.ts`, `src/lib/validation-schemas/{helpers,simdata,string-table,tuning}.ts` | MIT | `eb477092e52601ce3f71b8d950e40e8ed60aa493` |
| `LL` | `Llama-Logic/LlamaLogic` (<https://github.com/Llama-Logic/LlamaLogic>): `LlamaLogic.Packages/ResourceType.cs`, `LlamaLogic.Packages/Models/StringTableModel.cs`, `LlamaLogic.Packages/Models/SimData/{SimDataModel,SimDataSchema,SimDataType,SimDataUtilities,SimDataVersion}.cs`, `LlamaLogic.TuningDescriptions/SimDataGenerator.cs` | MIT | `4a3d576f0afb776aba783db561760afb5b5de8b7` |
| `bt` | `sims4toolkit/binary-templates` (<https://github.com/sims4toolkit/binary-templates>): `fixed/CombinedTuning_0x62E94D38.bt` (EA DATA/SimData 010 Editor template, fixed by Frankk) | No license file; **facts only, template not reproduced** | `b5a85b2c39aba84ab8352a208e34198bdc24c9ed` |

---

## Spike 1: Measured Donors & K1 Live-Game Status (Blocks Everything)

### 1.1 Exact Inventory of Still-Unmeasured `BORROWED_FROM_K1` Fields in the Repo

Every shipped donor profile in the repository is currently marked `isPlaceholder: true`, so `isInstallable()` (`src/main/studio3d/projects/templates.ts:234-236`) and `validateCompileInput()` (`src/main/studio3d/package/validate.ts`) refuse to compile or install them `[repo]`:

1. **Picture mode (`wall-painting`, `rug`)** — `src/main/studio3d/projects/templates.ts:29-56, 176`:
   - `isPlaceholder: true` on both `MEASURED_PAINTING` and `MEASURED_RUG`.
   - `BORROWED_FROM_K1` (26 entries) `[repo]`:
     - **OBJD (8):** `objdUnknown1`, `objdUnknown2`, `objdUnknown3`, `objdUnknown4`, `thumbnailGeometryState`, `positiveEnvScore`, `negativeEnvScore`, `envScoreEmotionTags`.
     - **COBJ (8):** `cobj.ambienceFileInstanceId`, `cobj.isOverrideAmbience`, `cobj.auralUnknown01`, `cobj.unused`, `cobj.packId`, `cobj.packFlags`, `cobj.fallbackObjectKey`, `cobj.variantThumbImageHash`.
     - **RCOL (10):** `rcol.modlOpaque20`, `rcol.matdUnknown1-3`, `rcol.isVideoSurface`, `rcol.isPaintingSurface`, `rcol.mtstVersion`, `rcol.lodIds` (donors have 4 and 2 LOD entries, compiler writes 3), `rcol.lodDistances`, `rcol.vrtfFormatCodes`, `rcol.groups`, `rcol.chunkKeyGroup`.
2. **Describe mode (`tabletop-decor`, `table-plant`, `floor-plant`)** — `src/main/studio3d/engine/templates.ts:108-169`:
   - `isPlaceholder: true` on all 3 entries in `DESCRIBE_DONORS` (`lines 141, 154, 167`, with the type literal at `line 121`) `[repo]`.
   - These objects are not even wrapped into a `DonorProfile` yet — only `objdInstance`, `rigKey`, `slotKey`, `footprintKey`, `tuningName`, `tuningId`, `envelopeModl`, and 3 COBJ fields (`placementFlagsLow`, `slotTypeSet`, `slotDecoSize`) are recorded `[repo]`. Every other OBJD, COBJ, and RCOL field is unmeasured.
3. **Furniture mode (`side-table`, `lamp`, `dining-chair`, `armchair`)** — `src/main/studio3d/package/templates/donors-1128.ts:20-35, 117`:
   - `isPlaceholder: true` on all 4 profiles produced by `measuredDonorProfile()`.
   - `BORROWED_FROM_K1` (14 entries, covering almost all of OBJD/COBJ/RCOL) `[repo]`:
     - `components`, `objdUnknown1`, `objdUnknown2`, `objdUnknown3`, `objdUnknown4`, `thumbnailGeometryState`, `positiveEnvScore`, `negativeEnvScore`, `envScoreEmotionTags`, `envScoreEmotionTags32`, `envScores`, `cobj` (every field except `placementFlagsLow`, `slotTypeSet`, `slotDecoSize`), `rcol` (every field: format versions, shader, mesh flags, LOD ids and distances, groups), and `the lamp light (LITE) key and position`.

### 1.2 Was K1 (Golden Cube in Live Game) Ever Recorded as Passed?

**No `[repo]`.**

- `docs/plan/v0.6.0-3d-creator.md:19` defines Spike K1 (*"A 12-triangle decor cube compiled by our code shows in the catalog, places, and survives save/reload in the live game"*) as the gate for every compiler PR after `3D-3` `[repo]`.
- Reviewing the full commit history from PR #47 (`221b4c9`, compiler core + `scripts/studio3d/write-k1.ts`) through PR #57 (`98cf401`, furniture templates) shows:
  - CI runs an independent `sims-package2glb` parser check on `k1-cube`, `painting`, and `rug` (`src/main/studio3d/projects/package-check.test.ts:41, 120`) `[repo]`.
  - No known-good live-game byte hash, live-game checklist result, or K1 pass report is committed anywhere in `docs/` or git history `[repo]`.
  - All 9 donor profiles remain `isPlaceholder: true` (`projects/templates.ts:176`, `engine/templates.ts:121`, `donors-1128.ts:117`), and `MULTI_SWATCH_LIVE_CHECKED` remains `false` (`src/main/studio3d/package/swatch.ts:69`) `[repo]`.
- **Repo/doc mismatch to note (not edited here):** `src/main/studio3d/projects/templates.ts:5-10` cites `donor-archetypes-1.129.json` (*"measured on game 1.129.39.1030 from ClientFullBuild0.package on 2026-11-30"*) and writes *"until ... a painting and a rug have loaded in the game the way the K1 cube did"* `[repo]`. That JSON file is not in the repo, `Tylers_PC` is currently on game `1.128.90.1030` (`[game files]`), and no live-game K1 pass is recorded `[repo]`.

### 1.3 Critical Decoder & Build Findings from Live `ClientDeltaBuild0.package`

Measuring all 9 donors read-only on `Tylers_PC` (`C:\Program Files\EA Games\The Sims 4`, `gameversion 1.128.90.1030`, `TS4_x64.exe` matching) uncovered **six findings that materially affect v0.6.0/v0.7.0** `[game files]`:

1. **Every winning donor resource lives in `ClientDeltaBuild0.package`, not `ClientFullBuild0.package` `[game files]`.**
   - `ClientDeltaBuild0.package` has 237,808 entries (18,584 OBJD, 18,410 COBJ, 10,417 MODL, 18,804 MLOD, 8,926 LITE, 5,107 deleted-entry markers `0xFFE0`). `ClientFullBuild0.package` has 105,457 entries (10,667 OBJD, 10,567 COBJ, 5,656 MODL, 10,858 MLOD, 4,280 LITE). `ClientFullBuild1–8` and `ClientDeltaBuild1–8` hold 0 of these types `[game files]`.
   - For all 9 donors, OBJD, COBJ, MODL, and every MLOD are overridden in `ClientDeltaBuild0.package`, and none is byte-identical to its `ClientFullBuild0` copy `[game files]`. Previous repo measurements read `ClientFullBuild0.package` alone `[repo]`.
2. **Repo `decodeCobj` fails on every live `ClientDeltaBuild0` COBJ `[game files]` `[repo]`.**
   - All 9 winning COBJs in `ClientDeltaBuild0` are **version `0x1A`**, **common-block version `11`** (32-bit tags), **aural-properties version `5`** `[game files]`. (`ClientFullBuild0` COBJs are older v`0x18`, block v`9`, aural v`2`, which `decodeCobj` handles `[game files]`.)
   - On live v`0x1A` / aural v`5` COBJs, `decodeCobj` throws on 4/9 donors (`rug`, `tabletop-decor`, `table-plant`, `floor-plant`) and misaligns the other 5 with 22 or 30 trailing bytes `[game files]`.
   - Empirical scratch layout that parses all 9 donors and **18,276 of 18,383 (99.4%)** non-deleted COBJs in `ClientDeltaBuild0` (out of 18,410 total COBJ index entries; 27 were skipped as non-live/deleted `0xFFE0` markers; 97 threw; 10 left 12–28 bytes): `auralPropertiesVersion === 5` adds **2 bytes** after `auralAmbientObject` (pinned within a 6-byte zero run across all 9 donors, `[UNVERIFIED]` exact field meaning), and `version >= 0x1A` adds **16 bytes** after `fallbackObjectKey` (all zero in all 9 donors, `[UNVERIFIED]` exact field meaning) `[game files]`.
   - Whether the live game still accepts our compiler's COBJ v`0x18`/v`0x19` output (as older CC packages ship) must be confirmed in K1 `[UNVERIFIED]`.
3. **`donors-1128.ts` carries a deleted lamp tuning ID (`0x8ebf`) and an outdated side-table tuning ID (`0x12e79`) `[game files]` `[repo]`.**
   - In live `ClientDeltaBuild0` + `SimulationDeltaBuild0`: `lightTableQA_01_set1` (OBJD `0x047B`) now points to **`object_light_table` (`0x3A59` / `14937`)**; `0x8ebf` (`36543`) does not exist in live combined tuning (`SimulationDeltaBuild0` / `SimulationPreload`) `[game files]`.
   - `tableEndQA1x1_01_country01` (OBJD `0xD4FA`) now points to **`object_TableEnd` (`0x25F6A` / `155498`)** (`0x12e79` / `77433` still exists on 68 other live OBJDs, without the `portal` component) `[game files]`.
4. **Repo `resolveMlod` returns `material: null` on every primary mesh of all 9 donors `[game files]` `[repo]`.**
   - Real EA primary meshes point at an `MTST` whose `defaultMaterial` field is `0` (matching the earlier swatch scan noted in `swatch.ts:59`), and `decode.ts` falls back to null without recording a problem `[game files]` `[repo]`.
   - Furthermore, `measure-donor.ts`'s `primaryMeshIndex` heuristic mislabels shadow-LOD meshes (`meshFlags = 0x1810`, no VRTF, shadow VBUF/IBUF `0x0229684B`/`0x0229684F`) as `"primary"` `[game files]` `[repo]`.
5. **New OBJD property `0x6ed6c8e9` `[game files]`.**
   - Present in all 9 `ClientDeltaBuild0` OBJDs (4 bytes, value `0`), absent from `ClientFullBuild0` OBJDs, and unlisted in `s4tk-models` `read-objdef.ts` `[game files]` `[source: s4tk-models]`.
6. **Lamp `LITE` (`0x03B4C61D`) is keyed by `modlInstance`, NOT referenced in `MODL.externalKeys` `[game files]`.**
   - All 9 donors have a `LITE` resource at `(type=0x03B4C61D, group=0, instance=modlInstance)` (v`8` in Delta0, v`6` in Full0), with zero `LITE` entries in `MODL.externalKeys` `[game files]`.
   - Therefore, a custom lamp with a fresh hashed `modlInstance` **cannot borrow the donor's `LITE` by key** — the compiler must emit a `LITE` resource at our own `modlInstance` (and `admit.ts` must allow `0x03B4C61D`) for custom lamps to cast light `[game files]` `[repo]`.

### 1.4 Full Read-Only Measurements for All 9 Base-Game Donors (`1.128.90.1030`, `ClientDeltaBuild0`)

All numbers below are from the winning `ClientDeltaBuild0.package` resources `[game files]`. Zero raw EA bytes are included.

#### A. OBJD (`0xC0DB5AE7`, all version `2`, group `0x00000000`)

Common across all 9 donors `[game files]`:
- Absent properties (not stored on donor OBJD; compiler defaults apply only if emitted): `Unknown1`, `Unknown3`, `Unknown4`, `IsBaby`, `ThumbnailGeometryState`, `NegativeEnvironmentScore`, `EnvironmentScoreEmotionTags`, `EnvironmentScoreEmotionTags_32`, `EnvironmentScores`.
- Present unknown property: `0x6ed6c8e9` (4 bytes, value `0`).
- `Icon`: single zero key `(0, 0, 0)`.
- `TuningID` endianness confirmed `[game files]`: **plain little-endian `u64`** matches the live tuning instance ID in `SimulationDeltaBuild0` (resolving the `UNVERIFIED` byte-order note in `docs/research/studio3d-formats.md:115`). The half-swapped reading yields `0x00003a6900000000` etc., which matches nothing.
- `Components` (`u32` hashes):
  - `wall-painting` (7): `0x222e5f81, 0xee17c6ad, 0xc807312a, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859`.
  - All other 8 donors (8): same 7 plus `0x2ef1e401` inserted at index 3 (4th position).
  - Note: seating and lamp do **not** carry extra OBJD component hashes beyond this 8-entry list — sitting and lighting behavior come from the object tuning (`_components` in §3) and `LITE` `[game files]`.
- `Rig` type `0x8EAF13DE`, `Slot` type `0xD3044521`, `Footprint` type `0xD382BF57`, `Model` type `0x01661233` (all group `0`). `wall-painting` has zero `Slot` key; all other 8 use `rigInstance` for `Slot`.

| Archetype | Donor Name | OBJD Inst | Live Tuning Name / `TuningID` (LE) | Rig Inst | Model Inst | Footprint Inst | Price | +Env | `Unknown2` |
|---|---|---|---|---|---|---|---|---|---|
| `wall-painting` | `paintWallQA2x1x2_01_set1` | `0x097c` | `object_painting` / `0x3a69` (`14953`) | `de6f093068c5c614` | `= rig` | `= rig` | `495` | `8` | absent |
| `rug` | `rugC2x2_01_set1` | `0x404f` | `object_rug` / `0x3a6e` (`14958`) | `67980e6e0dc13db6` | `a0de74c529db409e` | `2a622e59047fdca8` | `85` | absent | `1` |
| `tabletop-decor` | `sculptTableFCHenBasket_01_set1` | `0x61c3` | `object_sculpture` / `0x3a71` (`14961`) | `6c9487841902a79f` | `8393f4f7827b522e` | `= model` | `270` | `5` | absent |
| `table-plant` | `plantPotTableSC_03_set1` | `0x61af` | `object_plant_non_gardening_generic` / `0x12ea3` (`77475`) | `0b23ee142879798c` | `f7207370e5a89cfb` | `= model` | `45` | `2` | absent |
| `floor-plant` | `plantPotFloorSC_01_set1` | `0x4fb8` | `object_plant_non_gardening_generic` / `0x12ea3` (`77475`) | `f81ed3845ff2286f` | `= rig` | `= rig` | `120` | `5` | absent |
| `side-table` | `tableEndQA1x1_01_country01` | `0xd4fa` | `object_TableEnd` / `0x25f6a` (`155498`) | `7e047f5bb883f702` | `= rig` | `5957371ca8d0a4c9` | `325` | absent | absent |
| `lamp` | `lightTableQA_01_set1` | `0x047b` | `object_light_table` / `0x3a59` (`14937`) | `f621777c038aec96` | `1d08ce7254c5830b` | `= model` | `175` | absent | absent |
| `dining-chair` | `sitDiningQA_01_country01` | `0xceb2` | `object_sitDiningQA_01` / `0x8f54` (`36692`) | `1194cab67150d15f` | `4b7fcc5ca56e2e54` | `= model` | `235` | absent | absent |
| `armchair` | `sitLivingQA_01_country01` | `0xf135` | `object_sitLivingQA_01` / `0x9e59` (`40537`) | `cd86a76f03b9831f` | `b9a71a025553bc14` | `= model` | `550` | absent | absent |

#### B. COBJ (`0x319E4F1D`, winning `ClientDeltaBuild0` v`0x1A` / block v`11` / aural v`5` via scratch parser)

Common across all 9 donors `[game files]`:
- `version = 0x1A`, `commonBlockVersion = 11` (32-bit tags), `thumbnailHash = 0`, `packId = 0`, `packFlags = 0`, 9 reserved bytes all `0`.
- `unlockByHash = 0`, `unlockedByHash = 0`, `swatchColorsSortPriority = 65535`, `variantThumbImageHash = 0`.
- `auralMaterialsVersion = 1`, `auralMaterials[2] = 0x811c9dc5`, `auralPropertiesVersion = 5`, `auralQuality = 0x811c9dc5`, `auralAmbientObject = 0x811c9dc5`, 2 new aural-v5 bytes = `0`, `ambienceFileInstanceId` / `isOverrideAmbience` / `auralUnknown01` absent at v5.
- `stateUsage = 0`, `fenceHeight = 1`, `isStackable = 1`, `canItemDepreciate = 1`, 16 new v`0x1A` trailing bytes = all `0`.
- Note on `unused[0..2]`: previously assumed `[0, 0, 0]` in K1; live donors have **non-zero `unused[1]` and `unused[2]`** (likely build/buy room/category bitmasks — `[UNVERIFIED]` exact names) `[game files]`.

| Archetype | `devCat` | `productStyle` (`0x9f5cff10`) | `aural[0,1]` | `unused[0..2]` | `placement` Hi / Lo | `slotTypeSet` / `decoSize` | `fallback` COBJ | Selling Points `(comm, amt)` |
|---|---|---|---|---|---|---|---|---|
| `wall-painting` | `0xa0` | `0x9609` | `9375c65e` ×2 | `0, 0x80, 0x1` | `0x4000` / `0x6` | `0` / `0` | `0` | `(739,2) (3166,0)` |
| `rug` | `0x80` | `0x5c04` | `8fcd7364` ×2 | `0, 0x4080, 0` | `0` / `0` | `0` / `0` | `0xa5b1` | none |
| `tabletop-decor` | `0x80` | `0x9615` | `ee29abf7, 754e2f8b` | `0, 0x80, 0` | `0` / `0` | `e0e05e611f225c2b` / `2` | `0` | `(739,2) (3166,0)` |
| `table-plant` | `0x80` | `0xe596` | `48896d1c` ×2 | `0, 0x80, 0` | `0` / `0x800` | `e0e05e611f225c2b` / `1` | `0` | `(739,1) (3166,0)` |
| `floor-plant` | `0x80` | `0xe596` | `754e2f8b` ×2 | `0, 0x80, 0` | `0` / `0x800` | `0` / `0` | `0` | `(739,1) (3166,0)` |
| `side-table` | `0x80` | `0x9609` | `7aab588a, 433616ce` | `0, 0x1000, 0x20` | `0` / `0` | `0` / `0` | `0x5011` | `(3166,0)` |
| `lamp` | `0xa0` | `0x9609` | `9375c65e` ×2 | `0, 0x20, 0` | `0` / `0x1000` | `e0e05e611f225c2b` / `2` | `0` | `(2398,10) (3166,0)` |
| `dining-chair` | `0x80` | `0x9609` | `7aab588a, 5180a26b` | `0, 0x800, 0x4` | `0` / `0x1000` | `3ddfe3ee4cf7c09e` / `0` | `0x4fdf` | `(784,1) (3166,0)` |
| `armchair` | `0x80` | none | `7aab588a, 5180a26b` | `0, 0x80000000, 0x20` | `0` / `0x1000` | `a7f713203b98169e` / `0` | `0x4feb` | `(784,7) (3166,0)` |

32-bit `tags` (hex, from Delta0 COBJ block v11) `[game files]`:
- `wall-painting`: `1be, 4ed, 4801a, 1e801, 54f, c9, 5f, 6b, 803, 1e4, 990, 1e804, 789, 81c, 37e, 983, 855, 85c, aea`
- `rug`: `667, 4ed, c6, 125, 5a, 789, 81c, 815, 7e4, 5f8`
- `tabletop-decor`: `4ed, c8, 5a, 69, 1e4, 8a1, 485, c65, 789, 3060, cc9, 304a, 855, 85b`
- `table-plant`: `664, aba, ca, 45, 69, c82, 990, 1e804, 83c, 789, 81c, 478, 8dc, c00f, 479`
- `floor-plant`: same as `table-plant` minus `83c` and `479`
- `side-table`: `4ed, 463, d5, 5c, 3f1, 98d, 9d4, c48, c3d, 1e804, 789, 81c, c3e, c00f, 1e6`
- `lamp`: `665, 4ed, 1e801, cb, 5f, c82, c48, c3d, c65, 789, 81c, 3060, 304a, c3e, c00f, 85b`
- `dining-chair`: `4ed, aba, d9, 44, 5c, 3ee, 98d, c48, c3d, 1e804, 789, 81c, e018, c3e, c00f, 85c, 68c`
- `armchair`: `4ed, dd, 44, 5c, 98d, 3e5, c48, c3d, 1e804, 789, 81c, 756, 457, e018, c3e, c00f, 85c, 68c`

*(Note: `Full0` COBJs had 16-bit tags, older `slotTypeSet = 0` on `tabletop-decor`/`table-plant`/`lamp`/`armchair`, and older `placementFlagsLow = 0` on `table-plant`/`floor-plant`, which is why `engine/templates.ts` and `donors-1128.ts` missed `slotTypeSet = 0xe0e05e611f225c2b` on decor/table-plant/lamp, `0xa7f713203b98169e` on armchair, and `placementFlagsLow = 0x800` on both plants `[game files]` `[repo]`.)*

#### C. MODL (`0x01661233`) & MLOD (`0x01D10F34`) RCOL Measurements

Common across all 9 donors `[game files]`:
- **MODL:** group `0`, `rcolVersion = 3`, `publicChunks = 2`, `rcolUnused = 0`, `modlVersion = 0x300`, 0 trailing bytes. The lowest visible LOD is an **internal** MLOD at chunk index `1` (`ref = 0x00000002`, s4pi reading, `maxZ = FLT_MAX`); higher visible LODs are external MLODs (`ref = 0x3000000n`); shadow LODs (`lodId = 0x00010000..0x00010002`) are external MLODs with `minZ = maxZ = FLT_MAX`, `flags = 0`.
- **MLOD:** `rcolVersion = 3`, `publicChunks = 1`, `rcolUnused = 0`, `mlodVersion = 0x205`, `mlodMeshUnknown1 = 0`, `primitiveType = 3` (TriangleList).
- **Buffers:** `vbufVersion = 0x101`, `vbufFlags = 0`; `ibufVersion = 2`, `ibufFlags = 0x1` (differenced), `displayListUsage = 0`.
- **Chunk-key groups:** `VRTF`, `VBUF`, `IBUF`, `MATD` are always group `0x00000000` (`chunkKeyGroup = 0`). The `MLOD` chunk itself uses the LOD resource's group. `MTST` uses a **per-object non-zero group** (listed below).
- **Primary visible mesh:** `meshFlags = 0x1850` (`0x1840` on `rug`); `MATD` v`0x103`, block tag `MTRL`, `isVideoSurface = 0`, `isPaintingSurface = 0`, `matdUnknown1 = 0`, `matdUnknown3 = 0`, `shaderHash = 0xb9105a6d` (Phong) on 8 donors and `0x2a72b9a1` (Rug) on `rug`; `matdUnknown2` varies per shader/param set (`180` rug; `212/228`, `228/244`, `264/280` Phong). `MTST` v`0x300`, `defaultMaterial = 0`. `DST` diffuse maps are type `0x00B2D882`, group `0x00000000`.
- **VRTF (`version = 2`, `extendedFormat = 0`):** All 9 EA donors use **packed** vertices (`Short4` pos format `7`, `UByte4N` normal format `8`, `Short2` UV format `6`, plus tangent/blend/UV2). Therefore `vrtfFormatCodes` for our compiler's float3/float3/float2 VBUF cannot be copied from EA's packed VRTFs — float VRTF acceptance by the live game remains an explicit K1 check `[game files]` `[UNVERIFIED]`.

| Archetype | `opaque20[4]/[12]` | Bounds (`min` / `max`, metres) | LODs (ext MLOD groups) | Primary V/T (LOD0 / 1 / 2) | MTST Group / Entries |
|---|---|---|---|---|---|
| `wall-painting` | `3 / 1` (+bytes 10–11 = `192, 64`) | `(-0.7143,-0.1585,0)` / `(0.7143,1.6556,0.0681)` | 4 (`0, 10000, 10001`) | `186/160`, `110/84` (int), – | `0x00ce2b56` / 16 |
| `rug` | `3 / 1` | `(-0.925,0.006,-0.925)` / `(0.925,0.006,0.925)` | 2 (`10000`) | `4/2` (int), –, – | `0x003763ea` / 19 |
| `tabletop-decor` | `3 / 1` | `(-0.2681,0,-0.2172)` / `(0.2681,0.4362,0.2172)` | 6 (`0, 1, 10000..10002`) | `361/317`, `235/187`, `203/137` (int) | `0x0095f7e9` / 8 |
| `table-plant` | `3 / 2` | `(-0.1898,0,-0.1898)` / `(0.1898,0.4548,0.1898)` | 3 (`0, 1`) | `230/144`, `224/138`, `223/137` (int) | `0x0042ff20` / 14 |
| `floor-plant` | `3 / 2` | `(-0.3887,0,-0.3718)` / `(0.3718,1.3194,0.3718)` | 3 (`0, 1`) | `227/174`, `183/130`, `161/106` (int) | `0x001009be` / 14 |
| `side-table` | `0 / 1` | `(-0.4233,0,-0.3601)` / `(0.4233,0.7414,0.3334)` | 6 (`0, 1, 10000..10002`) | `422/332`, `381/232`, `238/128` (int) | `0x0033dc0b` / 28 |
| `lamp` | `0 / 1` | `(-0.2074,0,-0.2074)` / `(0.2074,0.6755,0.2074)` | 6 (`0, 1, 10000..10002`) | `401/398`, `266/202`, `185/108` (int) | `0x007e1ea4` / 18 |
| `dining-chair` | `3 / 1` | `(-0.4266,-0.0001,-0.4266)` / `(0.4266,1.0883,0.4266)` | 6 (`0, 1, 10000..10002`) | `829/730`, `454/338`, `281/178` (int) | `0x00bc8cd7` / 70 |
| `armchair` | `0 / 1` | `(-0.4436,0,-0.4521)` / `(0.4433,1.0828,0.3473)` | 4 (`0, 10000, 10001`) | `975/798`, `659/396` (int), – | `0x000ffadf` / 70 |

#### D. Lamp `LITE` (`0x03B4C61D`) & Buy/Build Thumbnails (`0x3C2A8647`)

- **`LITE` (`0x03B4C61D`):** Present for all 9 donors at `(type=0x03B4C61D, group=0, instance=modlInstance)` — version `8` in `ClientDeltaBuild0`, version `6` in `ClientFullBuild0` `[game files]`. Layout fits `16 + 128 × lightCount + 56 × recordCount` (byte at offset 12 = `lightCount`, byte at offset 13 = `recordCount`) `[game files]`.
  - **Lamp (`lightTableQA_01_set1`, `instance = 0x1d08ce7254c5830b`):** `1` light source, `0` occluder records; header word at offset 8 = `0x84`; light fields (inferred names): type `5` (point/lamp light), position `(0, 0.5481, 0)` metres, RGB `(1.0, 0.98, 0.78)`, intensity `100` `[game files]`.
  - All other 8 donors: `0` light sources, `0–6` occluder records `[game files]`.
- **Thumbnails (`0x3C2A8647`):** Exist for all 9 donors at `objdInstance` in `thumbnails.package` (3 groups: `0x000<inst>1/2/3`) and `thumbnailsdeltabg1.package` (1 group: `0x000<inst>0`), never in `ClientFullBuild`/`ClientDeltaBuild` `[game files]`. Whether the game auto-generates Buy/Build catalog thumbnails for custom objects with `COBJ.thumbnailHash = 0` remains a K1 live check `[UNVERIFIED]`.

### 1.5 Tyler's Live-Game Verification Checklist (Owner-Run Only)

Do not flip `isPlaceholder` to `false`, `MULTI_SWATCH_LIVE_CHECKED` to `true`, or start v0.7.0 implementation until Tyler runs these checks on a disposable test save on `Tylers_PC` (never on her real saves) `[repo]`:

1. **Gate 0 — Spike K1 (Golden Cube):**
   - Build a measured-donor JSON (from §1.4, using `tabletop-decor` `0x61c3` values) and emit a test `.package` via `node scripts/studio3d/write-k1.ts <out.package> --donor <measured.json>`.
   - Drop into a clean test `Mods/` folder, launch The Sims 4 (`1.128.90.1030`), and verify:
     - [ ] Game boots cleanly with **zero** `lastException.txt` or `lastUIException.txt`.
     - [ ] Object appears in Build/Buy catalog with expected title, description, price (confirms `STBL` group `0x80000000` + `COBJ` v`0x19` compatibility on `1.128.90.1030`).
     - [ ] Catalog thumbnail auto-generates (or record if blank → triggers `THUM` encoder work).
     - [ ] Cube places on floor and table surface, rotates cleanly, shows golden checkerboard with bright top-left marker right-side-up (confirms float3 VRTF, CCW winding, UV top-left origin, DST1 block shuffle).
     - [ ] Zoom in/out across LOD0 → LOD1 → LOD2 without popping, vanishing, or crash (confirms external MLOD LOD layout + `lodDistances`).
     - [ ] Save lot, exit to main menu (and restart game), reload lot — object persists cleanly.
     - [ ] Remove `.package`, reload save — game warns cleanly with zero save corruption or `lastException`.
   - Record the passing `gameVersion` and `.package` SHA-256 in the repo.
2. **Gate 1 — Multi-Swatch (`MULTI_SWATCH_LIVE_CHECKED`):**
   - Test a 2-swatch compiled object (MTST `state = 0`, `defaultMaterial = 0`, `materialVariant = fnv32(name)`): catalog shows 2 color chips, switching swatches changes texture in catalog and with Design Tool, save/reload preserves chosen swatch.
3. **Gate 2 — Per-Archetype Functional Checks (all 9 archetypes):**
   - `wall-painting` (hangs at wall height, no z-fighting), `rug` (flat on floor, Sims walk over it), `tabletop-decor` / `table-plant` (slots onto end table & counter), `floor-plant` (floor placement), `side-table` (decor slots onto top surface cleanly at `y = 0.741 m`), `dining-chair` & `armchair` (Sim sits cleanly at seat plane without floating/clipping, stands up, eats/reads), `lamp` (once `LITE` emitter lands: casts warm light at night, Turn On/Off/Auto-Light works).
4. **Gate 3 — v0.7.0 Theme Pack Spike Validation (after SimData PR):**
   - One merged `.package` containing 1 custom 3D object pointing to a custom `object` XML tuning (`0xB61DE6B4` + SimData `0x001DE602`) + 1 custom `trait` (32-bit ID + SimData `0x005FDD0C`) + 1 custom `buff` (SimData `0x0017E8F6`) + 1 custom `zone_modifier` (SimData `0x001D87A5`) + 1 shared `STBL` (`0x80000000`): verify all appear in UI, interact cleanly, and produce zero `lastException`/`lastUIException`.

---

## Spike 2: Companion SimData (`0x545AC67A`) Requirement & Clean-Room Spec (S1)

### 2.1 Empirical Game-File Counts (`SimulationDeltaBuild0.package`, `1.128.90.1030`)

In the live base game, **there are zero standalone tuning XML resources** (`0xCB5FDDC7`, `0x6017E896`, `0x73996BEB`, `0x3C1D8799`, `0xB61DE6B4` all have count `0`) `[game files]`. All 47,163 base-game tuning instances (+ 446 module tunings) live inside the single Combined Binary Tuning resource (`0x62E94D38`, group `0`, instance `0xF1352E740C4710BA`) in `SimulationDeltaBuild0.package` (32.5 MB uncompressed, `DATA` v`0x101`, byte-identical to `SimulationPreload.package`; `SimulationFullBuild0`'s 14.5 MB plain-XML copy is stale and superseded) `[game files]`.

Live SimData (`0x545AC67A`) after applying `SimulationDeltaBuild0` over `SimulationFullBuild0` and removing `1,175` deleted markers (`0xFFE0`) consists of **21,920 unique `(group, instance)` pairs** (**21,906 unique instances**, matching `SimulationPreload` and `ClientDeltaBuild0` counts) `[game files]`. Every single live SimData resource (`21,920 / 21,920`) is **`DATA` version `0x0101`** (whereas stale `SimulationFullBuild0` had v`0x0100`) `[game files]`.

Cross-joining all 47,163 live tuning instances against the 21,906 live SimData instances by exact 64-bit instance ID `[game files]`, cross-checked against S4TK's `REQUIRED_SIMDATAS` (`[source: s4tk-val]`) and `SimDataGroup` (`[source: s4tk-models]`):

| Tuning Type (`i=`) | Live Tunings `[game files]` | Matching SimData `[game files]` | % `[game files]` | SimData Group (`fnv24(type)`) `[game files]` | S4TK Rule `[source: s4tk-val]` | Required for v0.7.0? |
|---|---:|---:|---:|---|---|---|
| **`trait`** | 693 | 693 | **100.0%** | `0x005FDD0C` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`buff`** | 4,691 | 4,691 | **100.0%** | `0x0017E8F6` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`career`** | 46 | 46 | **100.0%** | `0x00996B98` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`career_level`** | 223 | 223 | **100.0%** | `0x0070ADD4` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`career_track`** | 70 | 70 | **100.0%** | `0x00C75CAB` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`zone_modifier`** (lot trait) | 18 | 18 | **100.0%** | `0x001D87A5` | `alwaysTypes` (error `TUN_011`) | **YES** |
| **`object`** | 1,927 | 1,927 | **100.0%** | `0x001DE602` | `sometimesTypes` (info `TUN_015`) | **YES (recommended — 100% in base game)** |
| `statistic` | 917 | 917 | **100.0%** | `0x009BC58E` | `alwaysClasses` (Skill/Commodity/Statistic) | **YES** |
| `reward` | 384 | 384 | **100.0%** | `0x00A49847` | `alwaysTypes` | **YES** |
| `aspiration_track` | 38 | 38 | **100.0%** | `0x0020FC6D` | `alwaysTypes` | **YES** |
| `aspiration` | 642 | 417 | **65.0%** | `0x00B6465D` | `alwaysClasses` (UI aspirations) | **YES for UI aspirations** |
| `situation_job` | 283 | 283 | **100.0%** | `0x000785C3` | `alwaysTypes` | **YES** |
| `venue` | 18 | 18 | **100.0%** | `0x00BBD738` | `alwaysTypes` | **YES** |
| `club_seed` | 1 | 1 | **100.0%** | `0x0059B418` | `alwaysTypes` | **YES** |
| `pie_menu_category` | 404 | 404 | **100.0%** | `0x00E9D967` | `alwaysTypes` | **YES** |
| `mood` | 17 | 17 | **100.0%** | `0x007B6002` | `alwaysTypes` | **YES** |
| `relbit` | 257 | 257 | **100.0%** | `0x004DFB84` | `alwaysTypes` | **YES** |
| `objective` | 982 | 982 | **100.0%** | `0x0069453E` | `alwaysTypes` | **YES** |
| `action` (loot) | 5,895 | 5,776 | **98.0%** | `0x00772E2B` | not listed | Check per class |
| `recipe` | 2,310 | 813 | **35.2%** | `0x0097F8C8` | `alwaysClasses` (`Recipe`, `PaintingRecipe`, etc.) | **YES for craftable recipes** |
| `snippet` | 2,651 | 231 | **8.7%** | `0x00F216E1` | `alwaysClasses` (`DisplaySnippet`, policies, etc.) | Class-dependent |
| `interaction` | 8,242 | 0 | **0.0%** | — | not required | No |
| `object_state` | 3,244 | 0 | **0.0%** | — | not required | No |
| `situation_goal` | 2,026 | 0 | **0.0%** | — | not required | No |
| `whim` | 638 | 0 | **0.0%** | — | not required | No |
| `situation` | 315 | 0 | **0.0%** | — | not required | No |
| `broadcaster` | 261 | 0 | **0.0%** | — | not required | No |
| `role_state` | 457 | 0 | **0.0%** | — | not required | No |
| `holiday_tradition` | 0 (pack-only) | — | — | `0x00CD24B9` `[source: s4tk-models]` | `alwaysTypes` | **YES** |

### 2.2 Critical Consequence for `src/main/maker/pack.ts` & Instance ID Bit-Width

1. **`pack.ts` writes XML only — zero SimData `[repo]`.** Every tuning type asked about in S1 (`trait`, `buff`, `career`, `career_level`, `career_track`, `zone_modifier`) has **100% SimData coverage in the live game** `[game files]` and is flagged as an **error (`TUN_011`) when missing** by S4TK `[source: s4tk-val]`. Community docs also note that custom lot traits (`zone_modifier`) need their UI display metadata (`ZoneModifierDisplayInfo` / SimData display fields) to appear in the Build/Buy lot-trait picker `[UNVERIFIED — confirm in live test]`.
2. **Instance ID bit-width mismatch in `pack.ts` `[repo]` `[source: s4tk-val]`:**
   - Today `src/main/maker/pack.ts:508-511` enforces 32-bit high-bit IDs (`0x80000000..0xFFFFFFFF`) **only for `trait`**, and 64-bit high-bit IDs for everything else `[repo]`.
   - `s4tk-val` (`constants.ts:8-59`) enforces **32-bit max (`<= 0xFFFFFFFF`)** not just for personality `Trait`, but ALSO for `Preference`, `Reward`, `HouseholdReward`, `SimReward`, `RelationshipBit`, `SocialContextBit`, `Aspiration` (and all 11 Aspiration/WhimSet subclasses), and `ZoneDirectorEventListener`, plus **31-bit max (`<= 0x7FFFFFFF`)** for `DevelopmentalMilestone` `[source: s4tk-val]`.
   - In the live base game, every gameplay tuning instance ID is `<= 0x83BFD` (fits in 32 bits); 64-bit IDs occur only in engine/client types (`slot_type_set`, `slot_type`, `camera`, etc.) `[game files]`.
   - A companion SimData resource MUST use the **exact same instance ID** as its paired tuning XML (whether 32-bit or 64-bit) `[game files]` `[source: s4tk-val]`.

### 2.3 Clean-Room Binary Format Spec: SimData (`0x545AC67A`)

Written clean-room from two independent MIT implementations (`s4tk-models` @ `4345132f`, `LL` @ `4a3d576f`) cross-checked against EA's fixed binary template (`bt` @ `b5a85b2c`) and verified against all 21,920 live `SimulationDeltaBuild0` SimData headers (`[game files]`). All multi-byte fields are **little-endian**.

#### 2.3.1 Resource Key (TGI) Rules

- **Type:** `0x545AC67A` `[game files]` `[source: s4tk-models, LL, bt]`.
- **Group:** `fnv24(lowercase(tuning_type_name))` (i.e., `((fnv32(name) >> 24) ^ fnv32(name)) & 0x00FFFFFF`, verified across all entries in §2.1 — e.g., `0x005FDD0C` for `trait`, `0x0017E8F6` for `buff`, `0x00996B98` for `career`, `0x0070ADD4` for `career_level`, `0x00C75CAB` for `career_track`, `0x001D87A5` for `zone_modifier`, `0x001DE602` for `object`) `[game files]` `[source: s4tk-models, s4tk-val]`. **Never** overwrite SimData group to `0x00000000` or `0x80000000` `[source: s4tk-val]` `[X opinion: @SacrificialMods, 28 Feb 2024]`.
- **Instance:** Identical 64-bit (or 32-bit zero-extended) instance ID as the paired XML tuning resource `[game files]` `[source: s4tk-val]`.

#### 2.3.2 Relative Offset & Name-Hash Conventions

- **Relative offset (`i32`):** Every offset field stores `targetAbsolutePos - offsetFieldStartPos` as a signed 32-bit integer `[source: s4tk-models, LL, bt]`. Offsets may be negative (e.g., variant/object pointers pointing backward to an earlier table) `[source: s4tk-models, LL]`.
- **Null offset (`RELOFFSET_NULL`):** `-0x80000000` (`0x80000000` unsigned, `-2147483648` signed) means null/absent (`0` is a valid self-offset, though `LL` reader treats `0` as null for compatibility with third-party writers) `[source: s4tk-models, LL, bt]`.
- **Name hash (`u32`):** Standard Sims 4 FNV-1 32-bit hash of the **lowercased** string (`offset = 0x811C9DC5`, `prime = 0x01000193`, multiply then XOR) `[source: s4tk-hash, LL]`. **Encoding caveat for the encoder PR:** `LL` (`SimDataUtilities.cs:46-57`) hashes lowercased **UTF-8 bytes**, whereas `src/main/maker/pack.ts:131-139` `fnv32()` (matching `s4tk-hash`) hashes lowercased **UTF-16 code units** (`charCodeAt`) `[repo]` `[source: LL, s4tk-hash]`. They agree on all ASCII strings; the SimData encoder PR should either hash UTF-8 bytes or reject non-ASCII schema/column/instance names. When a table has no name (`mnNameOffset = RELOFFSET_NULL`), `mnNameHash = 0x811C9DC5` (`fnv32("")`) `[source: s4tk-models, LL]`.

#### 2.3.3 Overall Section Layout

Sections appear in this exact order (matching Maxis's serializer byte-for-byte per `LL` and `s4tk-models`) `[source: s4tk-models, LL, bt]`:

1. **Header** (`28` bytes for v`0x101`, `24` bytes for v`0x100`), zero-padded to a 16-byte boundary (**32 bytes** total) `[source: s4tk-models, LL]`.
2. **TableInfo array:** `mnNumTables × 28` bytes, starting at offset `32` (`mnTableHeaderOffset = 24`, since `8 + 24 = 32`) `[source: s4tk-models, LL]`.
3. **Table Row Data blocks:** One contiguous block per `TableInfo` (in order: schema-backed object tables first in schema order, then raw primitive/reference tables, then the `CHAR8` string-data table if any string/hashed-string values exist). Before each table's data block, align the cursor using `align(p, mask) = p + (-p & mask)`:
   - First `pos = align(pos, 15)` (16-byte align).
   - For **object tables**: `pos = align(pos, mnRowSize - 1)` `[source: s4tk-models, LL]`.
   - For **raw tables**: `LL` applies `align(pos, mnRowSize - 1)` and `s4tk-models` applies `align(pos, DataType.getAlignment(mnDataType) - 1)` — both yield the **exact same offset** after 16-byte alignment because every raw `DataType` has size `<= 16` B and alignment `1, 2, 4, or 8` (`CHAR8` needs only the 16-byte align) `[source: s4tk-models, LL]`.
   - *(Note on EA BT bug: both `s4tk-models` and `LL` confirm Maxis's SimData serializer applies `align(align(pos, 15), mnRowSize - 1)` on object tables when writing; `bt` commented out line 374 only because Combined Tuning `0x62E94D38` readers hit non-power-of-2 row sizes `[source: s4tk-models, LL, bt]`. Readers should seek via `TableInfo.mnRowOffset` directly rather than assuming padding.)*
4. **16-byte alignment pad** before the Schema array (`pos = align(pos, 15)`) `[source: s4tk-models, LL]`.
5. **Schema array:** `mnNumSchemas × 24` bytes `[source: s4tk-models, LL, bt]`.
6. **SchemaColumn array:** `(sum of mnNumColumns) × 20` bytes, immediately following the Schema array `[source: s4tk-models, LL, bt]`.
7. **Metadata String Table:** Deduplicated null-terminated UTF-8 strings for all schema names, column names, and named table (instance) names, running to EOF `[source: s4tk-models, LL, bt]`.

#### 2.3.4 Header Layout (32 bytes including pad for v`0x101`)

| Offset | Size | Type | Field | Notes & Sources |
|---:|---:|---|---|---|
| `0` | 4 | ASCII | `mnFileIdentifier` | Must be `"DATA"` (`44 41 54 41`) `[game files]` `[source: s4tk-models, LL, bt]`. |
| `4` | 4 | `u32` | `mnVersion` | Write **`0x00000101`** (v`0x101`, VariantSupport — 21,920/21,920 live base-game SimDatas use `0x101`; v`0x100` lacks `VARIANT` and offset 24) `[game files]` `[source: s4tk-models, LL, bt]`. |
| `8` | 4 | `i32` | `mnTableHeaderOffset` | Relative offset from byte `8` to `TableInfo[0]`. With 32-byte padded header, value is `24` (`0x18`) `[source: s4tk-models, LL, bt]`. |
| `12` | 4 | `i32` | `mnNumTables` | Total number of `TableInfo` entries `[source: s4tk-models, LL, bt]`. |
| `16` | 4 | `i32` | `mnSchemaOffset` | Relative offset from byte `16` to `Schema[0]` `[source: s4tk-models, LL, bt]`. |
| `20` | 4 | `i32` | `mnNumSchemas` | Total number of `Schema` entries `[source: s4tk-models, LL, bt]`. |
| `24` | 4 | `u32` | `mUnused` / `Pack` | Present iff `mnVersion >= 0x101`. `bt` comments `0xFFFFFFFF`, `LL` documents it as `sims4.common.Pack` (`0` = Base Game), and `s4tk-val` (`DAT_005`) checks it matches the paired tuning's `group` (`0x00000000` for Base Game). Write **`0x00000000`** for base-game custom packs `[source: s4tk-models, s4tk-val, LL, bt]`. |
| `28` | 4 | pad | — | Zero padding to align `TableInfo[0]` to byte `32` (`align(28, 15)`) `[source: s4tk-models, LL]`. |

#### 2.3.5 `TableInfo` Entry (28 bytes each)

| Offset | Size | Type | Field | Notes & Sources |
|---:|---:|---|---|---|
| `0` | 4 | `i32` | `mnNameOffset` | Relative offset (from `+0`) to null-terminated UTF-8 instance name in Metadata String Table, or `RELOFFSET_NULL` for anonymous child/raw/char tables. Named schema tables define top-level instances `[source: s4tk-models, LL, bt]`. |
| `4` | 4 | `u32` | `mnNameHash` | `fnv32(name)` (lowercased), or `0x811C9DC5` when unnamed `[source: s4tk-models, LL, bt]`. |
| `8` | 4 | `i32` | `mnSchemaOffset` | Relative offset (from `+8`) to `Schema` entry for `OBJECT` tables, or `RELOFFSET_NULL` for raw primitive/reference/`CHAR8` tables `[source: s4tk-models, LL, bt]`. |
| `12` | 4 | `u32` | `mnDataType` | `DataType` enum value (`13` = `OBJECT` for schema tables; element `DataType` for raw tables; `1` = `CHAR8` for string-value buffer) `[source: s4tk-models, LL, bt]`. |
| `16` | 4 | `u32` | `mnRowSize` | Byte stride of one row: `Schema.mnSchemaSize` for `OBJECT` tables, `DataType.getBytes(mnDataType)` for raw tables, `1` for `CHAR8` `[source: s4tk-models, LL, bt]`. |
| `20` | 4 | `i32` | `mnRowOffset` | Relative offset (from `+20`) to first byte of this table's row data `[source: s4tk-models, LL, bt]`. |
| `24` | 4 | `u32` | `mnRowCount` | Number of rows (for `CHAR8`, total byte count of all null-terminated UTF-8 string values) `[source: s4tk-models, LL, bt]`. |

#### 2.3.6 `Schema` Entry (24 bytes each) & `SchemaColumn` Entry (20 bytes each)

**`Schema` (24 bytes):**

| Offset | Size | Type | Field | Notes & Sources |
|---:|---:|---|---|---|
| `0` | 4 | `i32` | `mnNameOffset` | Relative offset (from `+0`) to null-terminated UTF-8 schema name `[source: s4tk-models, LL, bt]`. |
| `4` | 4 | `u32` | `mnNameHash` | `fnv32(schema.name)` `[source: s4tk-models, LL, bt]`. |
| `8` | 4 | `u32` | `mnSchemaHash` | Schema identity hash. Formula verified in `LL` (`SimDataSchema.cs:49-52`; size at line 49, hash at lines 50–52): `u32(fnv32(name) + (mnSchemaSize << 16) + mnNumColumns + sum_i(fnv32(col[i].name) ^ (col[i].type << 16) ^ (col[i].offset << 8)))` (column `flags` excluded) `[source: LL]`. |
| `12` | 4 | `u32` | `mnSchemaSize` | Total row byte size in memory: each column placed at `align(cursor, colAlign - 1)` in layout order, then final size rounded up to `maxColumnAlignment` `[source: s4tk-models, LL]`. |
| `16` | 4 | `i32` | `mnColumnOffset` | Relative offset (from `+16`) to first `SchemaColumn` for this schema `[source: s4tk-models, LL, bt]`. |
| `20` | 4 | `u32` | `mnNumColumns` | Column count `[source: s4tk-models, LL, bt]`. |

**`SchemaColumn` (20 bytes):**

| Offset | Size | Type | Field | Notes & Sources |
|---:|---:|---|---|---|
| `0` | 4 | `i32` | `mnNameOffset` | Relative offset (from `+0`) to null-terminated UTF-8 column name `[source: s4tk-models, LL, bt]`. |
| `4` | 4 | `u32` | `mnNameHash` | `fnv32(column.name)` `[source: s4tk-models, LL, bt]`. |
| `8` | 2 | `u16` | `mnDataType` | `DataType` enum (`0..21`) `[source: s4tk-models, LL, bt]`. |
| `10` | 2 | `u16` | `mnFlags` | Column flags (`0` for normal fields) `[source: s4tk-models, LL, bt]`. |
| `12` | 4 | `u32` | `mnOffset` | Byte offset of this column inside a row of its schema (computed in **layout order**, NOT hash order) `[source: s4tk-models, LL, bt]`. |
| `16` | 4 | `i32` | `mnSchemaOffset` | Write `RELOFFSET_NULL` (`-0x80000000`) `[source: s4tk-models, LL]`. |

**Critical column-ordering rule `[source: s4tk-models, LL, bt]`:**
1. **Row layout (`mnOffset`):** Computed in the schema's **layout order** (for most gameplay tuning schemas, ascending ASCII order of column name; for fixed-layout `Client_*`/`Renderer.*` schemas, the engine's fixed order) `[source: s4tk-models, LL]`.
2. **Serialized `SchemaColumn` array:** MUST be sorted in **ascending unsigned `mnNameHash` order** so the engine's binary search over columns succeeds `[source: s4tk-models, LL, bt]`.

#### 2.3.7 `DataType` Enum (`0..22`), Alignment, Size & Wire Encoding

Values `0..21`, sizes, alignments, and wire encodings agree across `s4tk-models`, `LL`, and `bt`; sentinel `22` (`UNDEFINED`) is defined in `s4tk-models` and `bt` only (`LL` defines `0..21`) `[source: s4tk-models, LL, bt]`:

| Code | Name (`bt` / `LL`) | Size (B) | Align (B) | Wire Encoding (little-endian) |
|---:|---|---:|---:|---|
| `0` | `BOOL` | 1 | 1 | `u8` (`0` = false, `1` = true) |
| `1` | `CHAR8` | 1 | 1 | `u8` (single UTF-8 byte; used as the row type of the string-value buffer table) |
| `2` | `INT8` | 1 | 1 | `i8` |
| `3` | `UINT8` | 1 | 1 | `u8` |
| `4` | `INT16` | 2 | 2 | `i16` |
| `5` | `UINT16` | 2 | 2 | `u16` |
| `6` | `INT32` | 4 | 4 | `i32` |
| `7` | `UINT32` | 4 | 4 | `u32` |
| `8` | `INT64` | 8 | 8 | `i64` |
| `9` | `UINT64` | 8 | 8 | `u64` |
| `10` | `FLOAT` | 4 | 4 | `f32` (IEEE-754 single) |
| `11` | `STRING8` | 4 | 4 | `i32 relOffset` (from this field) to null-terminated UTF-8 bytes in the `CHAR8` table, or `RELOFFSET_NULL` |
| `12` | `HASHEDSTRING8` | 8 | 4 | `i32 relOffset` to `CHAR8` table (or `RELOFFSET_NULL`), then `u32 fnv32(text)` (`0x811C9DC5` if null) |
| `13` | `OBJECT` | 4 | 4 | `i32 relOffset` (from this field) to target row in an `OBJECT` table, or `RELOFFSET_NULL` |
| `14` | `VECTOR` | 8 | 4 | `i32 relOffset` to first element in target table (or `RELOFFSET_NULL` when empty), then `u32 count` |
| `15` | `FLOAT2` | 8 | 4 | `f32 x, f32 y` |
| `16` | `FLOAT3` | 12 | 4 | `f32 x, f32 y, f32 z` |
| `17` | `FLOAT4` | 16 | 4 | `f32 x, f32 y, f32 z, f32 w` |
| `18` | `TABLESETREFERENCE` | 8 | 8 | `u64` tuning instance ID (distinct from `UINT64` so engine resolves it as a tuning ref) |
| `19` | `RESOURCEKEY` | 16 | 8 | **ITG order:** `u64 instance`, `u32 type`, `u32 group` |
| `20` | `LOCKEY` | 4 | 4 | `u32` STBL string key hash |
| `21` | `VARIANT` | 8 | 4 | `i32 relOffset` to target row (or `RELOFFSET_NULL`), then `u32 typeHash` (requires `mnVersion >= 0x101`) |
| `22` | `UNDEFINED` | — | 1 | Sentinel only; never serialized in valid columns |

#### 2.3.8 Hand-Built Minimal Golden Fixture (v`0x101`, 194 bytes total)

A 1-instance SimData (`name = "Demo"`, `schema = "DemoSchema"`, 2 columns in layout order: `display_name: LOCKEY` at offset `0` and `icon: RESOURCEKEY` aligned to offset `8` → `mnSchemaSize = 24`, max alignment `8`). Metadata string table begins at `0xA0`: `"display_name\0"` (`0xA0`, 13 B), `"icon\0"` (`0xAD`, 5 B), `"DemoSchema\0"` (`0xB2`, 11 B), `"Demo\0"` (`0xBD`, 5 B) → EOF `0xC2` (`194` B):
- **Header (`0x00..0x1F`, 32 B):** `"DATA"`, `mnVersion = 0x00000101`, `mnTableHeaderOffset = 24` (`0x20 - 0x08`), `mnNumTables = 1`, `mnSchemaOffset = 80` (`0x60 - 0x10`), `mnNumSchemas = 1`, `mUnused/Pack = 0`, 4 zero pad bytes (`0x1C..0x1F`).
- **TableInfo[0] (`0x20..0x3B`, 28 B):** `mnNameOffset = 157` (`0xBD - 0x20`), `mnNameHash = 0x6dd5a65c` (`fnv32("Demo")`), `mnSchemaOffset = 56` (`0x60 - 0x28`), `mnDataType = 13` (`OBJECT`), `mnRowSize = 24`, `mnRowOffset = 12` (`0x40 - 0x34`), `mnRowCount = 1`.
- **Pad (`0x3C..0x3F`, 4 B):** zeros (`align(0x3C, 15) = 0x40`, then `align(0x40, 23) = 0x40`).
- **Row 0 (`0x40..0x57`, 24 B):** `display_name = 0x12345678` (`u32` at `0x40..0x43`), 4 zero alignment pad bytes `0x44..0x47`, `icon = { instance: 0x0102030405060708, type: 0x00b2d882, group: 0x00000000 }` (`u64, u32, u32` at `0x48..0x57`).
- **Pad (`0x58..0x5F`, 8 B):** zeros (`align(0x58, 15) = 0x60`).
- **Schema[0] (`0x60..0x77`, 24 B):** `mnNameOffset = 82` (`0xB2 - 0x60`), `mnNameHash = 0x31c77515` (`fnv32("DemoSchema")`), `mnSchemaHash = 0xbeaa79fa` (`ComputedHash`), `mnSchemaSize = 24`, `mnColumnOffset = 8` (`0x78 - 0x70`), `mnNumColumns = 2`.
- **SchemaColumn[0] (`0x78..0x8B`, 20 B — `display_name`, hash `0x1e056969`):** `mnNameOffset = 40` (`0xA0 - 0x78`), `mnNameHash = 0x1e056969`, `mnDataType = 20` (`LOCKEY`), `mnFlags = 0`, `mnOffset = 0`, `mnSchemaOffset = -0x80000000`.
- **SchemaColumn[1] (`0x8C..0x9F`, 20 B — `icon`, hash `0x6eaa937a` > `0x1e056969`):** `mnNameOffset = 33` (`0xAD - 0x8C`), `mnNameHash = 0x6eaa937a`, `mnDataType = 19` (`RESOURCEKEY`), `mnFlags = 0`, `mnOffset = 8`, `mnSchemaOffset = -0x80000000`.
- **Metadata String Table (`0xA0..0xC1`, 34 B):** `"display_name\0icon\0DemoSchema\0Demo\0"`.
- **Fixture SHA-256 (194 bytes):** `16348061fbf8a00d84098dca7098836385eda9745830a8ffc0c095f7651efec5`.

#### 2.3.9 Schema Source Strategy for the Future Encoder PR

The binary format above is completely specified and compact (~250 LOC encoder + independent decoder). The second half of generating valid SimData is knowing **which columns and types** belong to each tuning type's schema (`Trait`, `Buff`, `Career`, `CareerLevel`, `CareerTrack`, `ZoneModifier`, `Object`, `Recipe`, `PieMenuCategory`). For v0.7.0, two clean-room options exist:
- **Option A (fixed clean-room schema table per v0.7.0 template type):** Measure the exact column names, types, layout order, and `mnSchemaHash` from base-game SimData on `Tylers_PC` (numbers + schema metadata only, no EA rows/bytes) and ship them as typed `.ts` schema definitions (just like `DonorProfile`). Simplest, zero external TDESC dependency, version-pinned alongside donors.
- **Option B (TDESC-driven generator like `LlamaLogic.TuningDescriptions`):** Parse EA's public tuning description XMLs (filtering for tunables flagged for client-binary export) at build time. More general, but adds a large TDESC ingestion surface and still needs column-order overrides for `Client_*` schemas `[source: LL]`.

**Recommendation:** Option A for v0.7.0's bounded set of Theme Pack tuning types, verified by round-trip unit tests + an independent decoder + live-game Gate 3 test.

---

## Spike 3: Donor Object Tuning Numeric IDs (S8)

### 3.1 Why Custom Object Tuning Is Required (Validator Check)

Verified directly in `src/main/maker/safety-validator.ts` `[repo]`:
- `BLOCKED_NAMES` (`lines 112-116`) forbids `getattr`, `setattr`, `delattr`, `globals`, `locals`, `vars`, `dir`, `exec`, `eval`, `compile`, `open` `[repo]`.
- Attribute-access rules (`lines 153-165, 650-692`) refuse **every** identifier starting with `_` after a dot (e.g., `cls._super_affordances`), and string-format checks (`lines 198-199, 497, 540`) block `{0._x}` `[repo]`.

Therefore, a Python script injector that mutates `_super_affordances` on base-game object tunings is **impossible** under our safety validator `[repo]`. Instead, v0.7.0 gives each custom object its **own custom `object` XML tuning** (`0xB61DE6B4` + companion SimData `0x545AC67A` group `0x001DE602`), and sets `OBJD.Tuning` / `OBJD.TuningID` (`src/main/studio3d/package/objd.ts:126-127`) to that custom tuning's name and 64-bit high-bit instance ID `[repo]`.

### 3.2 Live vs. Stale Donor OBJD → Object Tuning Mapping

Measured read-only on `Tylers_PC` (`SimulationDeltaBuild0.package` + `ClientDeltaBuild0.package`, `1.128.90.1030`) `[game files]`:

| Archetype | OBJD Inst | Repo `tuningName` / `TuningID` `[repo]` | Live `tuningName` / `TuningID` `[game files]` | Live Tuning Exists? | SimData `0x001DE602`? | Live OBJDs Using It |
|---|---:|---|---|---|---:|---:|
| `side-table` | `0xD4FA` | `object_tableGeneric` / `0x12E79` (`77433`) | **`object_TableEnd` / `0x25F6A` (`155498`)** | Yes | Yes | (`77433` still live on 68 OBJDs) |
| `lamp` | `0x047B` | `object_lightTableQA_01` / `0x8EBF` (`36543`) | **`object_light_table` / `0x3A59` (`14937`)** | **NO for `36543`** / Yes for `14937` | **NO for `36543`** / Yes for `14937` | 0 for `36543` / **126** for `14937` |
| `dining-chair` | `0xCEB2` | `object_sitDiningQA_01` / `0x8F54` (`36692`) | `object_sitDiningQA_01` / `0x8F54` (`36692`) | Yes | Yes | 34 |
| `armchair` | `0xF135` | `object_sitLivingQA_01` / `0x9E59` (`40537`) | `object_sitLivingQA_01` / `0x9E59` (`40537`) | Yes | Yes | 34 |
| `wall-painting` | `0x097C` | `object_painting` / `0x3A69` (`14953`) | `object_painting` / `0x3A69` (`14953`) | Yes | Yes | 572 |
| `rug` | `0x404F` | `object_rug` / `0x3A6E` (`14958`) | `object_rug` / `0x3A6E` (`14958`) | Yes | Yes | 482 |
| `tabletop-decor` | `0x61C3` | `object_sculpture` / `0x3A71` (`14961`) | `object_sculpture` / `0x3A71` (`14961`) | Yes | Yes | 588 |
| `table-plant` & `floor-plant` | `0x61AF`, `0x4FB8` | `object_plant_non_gardening_generic` / `0x12EA3` (`77475`) | `object_plant_non_gardening_generic` / `0x12EA3` (`77475`) | Yes | Yes | 194 |

**Decision needed for follow-up PR:** Update **both `tuningName` and `tuningId`** in `src/main/studio3d/package/templates/donors-1128.ts` (`objd.ts:126` writes `OBJD.Tuning` from `tuningName`): `lamp` (`:71-72`) to `object_light_table` / `0x3A59` (`14937`, mandatory — `0x8ebf` is deleted in live game) and `side-table` (`:59-60`) to `object_TableEnd` / `0x25F6A` (`155498`).

### 3.3 Numeric IDs Referenced by Each Donor Object Tuning (Numbers Only, Zero XML Text)

Notes `[game files]`:
- All 8 live donor tunings have a companion SimData in group `0x001DE602`, use class defaults directly (no `tuning_instance` template inheritance), and carry no `slot`, `_phone_affordances`, `slot_type_set`, or `cls_tags` overrides.
- **"Base-resolved"** IDs exist in base-game `SimulationDeltaBuild0` combined tuning. **"Unresolved"** IDs are absent from base combined tuning (pack-supplied interactions/states in the 116 installed packs — not parsed here). **Base-game-safe custom object tunings built by v0.7.0 should emit ONLY the base-resolved IDs** (plus our custom interactions) and omit unresolved pack-only IDs!

#### 1. `side-table` — Live `155498` (`0x25F6A`) & Legacy `77433` (`0x12E79`)
- **`_super_affordances` (15):**
  - Base-resolved (8): `13983, 13328, 13326, 103888, 13142, 33960, 74457, 102258`
  - Unresolved / pack-only (7): `196759, 401385, 106859, 393854, 393658, 168502, 324988`
- **`_part_data`:** `part_definition = 27103` (`object_part`)
- **`_components` (5 on `155498`; 4 on `77433` without `portal`):**
  - `focus`: 1 enum (no numeric IDs)
  - `portal` (`155498` only): `_portal_data = 163651`
  - `retail_component`: `110393` (`snippet`)
  - `state`:
    - `client_states` base-resolved (8): `131794, 131795, 39611, 39736, 39737, 77532, 35956, 35957`
    - `client_states` unresolved (5): `255047, 255048, 255049, 255050, 255051`
    - `defaults`: `131795, 39737, 35957` (+ unresolved `255047`)
    - `state_triggers`: `at_states = 77532`, `set_states = 39737`
  - `tooltip_component`: no numeric IDs

#### 2. `lamp` — Live `14937` (`0x3A59`) *(replaces deleted `36543` / `0x8EBF`)*
- **`_super_affordances` (9):**
  - Base-resolved (4): `13328, 13326, 103888, 74457`
  - Unresolved / pack-only (5): `196759, 393852, 106859, 393854, 324988`
- **`_components` (5):**
  - `focus`: 1 enum (no numeric IDs)
  - `lighting`:
    - `component_interactions` (14, all base-resolved): `13534, 13533, 13531, 13532, 13529, 13530, 76677, 143180, 76676, 141377, 141376, 141375, 254205, 254203`
    - Light states (`object_state`): on `239788`, off `239789`
  - `retail_component`: `115301` (`snippet`)
  - `state`:
    - `client_states` base-resolved (12): `131794, 131795, 254199, 254200, 39611, 39736, 39737, 77532, 35956, 35957, 239788, 239789`
    - `client_states` unresolved (2): `137056, 137057`
    - `defaults`: `131795, 254200, 39737, 35957, 239789` (+ unresolved `137057`)
    - `state_triggers`: `77532`, `39737`
    - `timed_state_triggers`: key `254199`, triggers `254200`, value `10`
    - Nested refs: `statistic = 233027`, `zone_modifier = 353534`
  - `tooltip_component`: no numeric IDs

#### 3. `dining-chair` — `36692` (`0x8F54`)
- **`_super_affordances` (42):**
  - Base-resolved (18): `13328, 13326, 103888, 13136, 239948, 239937, 239944, 244857, 240784, 13983, 135080, 149459, 163417, 163419, 163450, 157639, 31564, 74457`
  - Unresolved / pack-only (24): `228809, 239802, 239801, 239529, 239797, 240542, 240538, 244901, 240543, 240541, 240539, 240540, 240544, 240545, 243771, 245830, 266571, 111810, 115176, 134949, 120562, 132978, 403125, 106859`
- **`_preroll_super_affordances`:** `403125` (unresolved)
- **`autonomy_modifiers` (`stat_use_multiplier`):** `16654, 24998, 25002` (`statistic`)
- **`_part_data`:** none
- **`_components` (5):**
  - `focus`, `line_of_sight`, `tooltip_component`: no numeric IDs
  - `retail_component`: `115890` (`snippet`)
  - `state`:
    - `client_states` base-resolved (10): `163407, 163408, 131794, 131795, 39611, 39736, 39737, 77532, 35956, 35957`
    - `client_states` unresolved (2): `137056, 137057`
    - `defaults`: `163408, 131795, 39737, 35957` (+ unresolved `104260, 137057`; note `104260` appears in `defaults` without an entry in `client_states`, as stored in the live tuning)
    - `state_triggers`: `77532`, `39737`

#### 4. `armchair` — `40537` (`0x9E59`)
- **`_super_affordances` (42):**
  - Base-resolved (18): identical to `dining-chair` (`36692`).
  - Unresolved / pack-only (24): identical to `dining-chair` except `132978, 403125` are replaced by `135737, 143959`.
- **`_preroll_super_affordances`:** none; **`_part_data`:** none
- **`autonomy_modifiers` (`stat_use_multiplier`):** `24998, 25002` (`statistic`)
- **`_components` (6):** identical to `dining-chair` plus `portal` (`_portal_data = 154677`, unresolved).

#### 5. `wall-painting` — `14953` (`0x3A69`)
- **`_super_affordances` (31):**
  - Base-resolved (23): `13328, 13326, 103888, 35970, 14254, 14255, 14256, 14257, 14258, 14259, 14260, 40811, 100354, 33623, 33627, 33626, 157510, 156936, 198847, 328069, 328068, 465626, 102258`
  - Unresolved / pack-only (8): `137712, 139902, 137527, 168502, 324988, 401385, 116720, 108780`
- **`_preroll_super_affordances`:** `33623`
- **`environment_score_trait_modifiers`:** `trait = 27085`, `mood = 14641`, multiplier `2`
- **`_components` (5):**
  - `focus`: species score multiplier `trait = 27918` (+ 6 enums)
  - `line_of_sight`, `tooltip_component`: no numeric IDs
  - `retail_component`: `115927` (`snippet`)
  - `state`:
    - `client_states` base-resolved (11): `32305, 32313, 39478, 39479, 39612, 35956, 35957, 100570, 100571, 131794, 131795`
    - `client_states` unresolved (2): `108830, 108831`
    - `defaults`: `32313, 39612, 35957, 100571, 131795` (+ unresolved `108830`)

#### 6. `rug` — `14958` (`0x3A6E`)
- **`_super_affordances` (5):**
  - Base-resolved (4): `13328, 13326, 103888, 74457`
  - Unresolved / pack-only (1): `106859`
- **`_components` (3):**
  - `focus`: 1 enum (no numeric IDs)
  - `retail_component`: `110393` (`snippet`)
  - `state`: `client_states = [39478, 39479, 39612]`; `defaults = [39612]`

#### 7. `tabletop-decor` — `14961` (`0x3A71`)
- **`_super_affordances` (30):**
  - Base-resolved (21): `13328, 13326, 103888, 14254, 14255, 14256, 14257, 14258, 14259, 14260, 40811, 100354, 99593, 99767, 157510, 156936, 198847, 328069, 328068, 465626, 102258`
  - Unresolved / pack-only (9): `137712, 139902, 137527, 168502, 324988, 401385, 137713, 106859, 108780`
- **`_preroll_super_affordances`:** `33623` (present in `_preroll_super_affordances` even though absent from this tuning's `_super_affordances` list, as stored in the live tuning)
- **`environment_score_trait_modifiers`:** `trait = 27085`, `mood = 14641`, multiplier `2`
- **`_components` (5):** `focus`, `line_of_sight`, `tooltip_component` (no IDs); `retail_component = 110393`; `state` identical to `wall-painting` (`14953`).

#### 8. `table-plant` & `floor-plant` — `77475` (`0x12EA3`)
- **`_super_affordances` (4):**
  - Base-resolved (3): `13328, 13326, 103888`
  - Unresolved / pack-only (1): `106859`
- **`_components` (4):**
  - `focus`: 1 enum; `tooltip_component`: no numeric IDs
  - `retail_component`: `110393` (`snippet`)
  - `state`: `client_states = [39478, 39479, 39612, 131794, 131795]`; `defaults = [39612, 131795]`

---

## Spike 4: String Tables (`STBL`, `0x220557DA`) — Group & Global Key Space (S3)

### 4.1 Live Game-File Audit (`Tylers_PC`, `readDbpfIndex`)

Scanning all **629 `.package` files** under `C:\Program Files\EA Games\The Sims 4\Data\` and `Delta\` (0 unreadable) `[game files]`:
- **117 STBL resources total**, one per file named `Strings_ENG_US.package` (`Data\Client\Strings_ENG_US.package` plus each of the 116 installed Delta pack folders) `[game files]`.
- **Group ID:** **117 / 117 EA STBLs use group `0x00000000`**; 0 EA STBLs use `0x80000000` `[game files]`.
- **Locale & format:** All 117 use locale top byte `0x00` (English, matching `StringTableLocale.English = 0x00` in `s4tk-models`). Base-game STBL is instance `0x0054935f2685ad48`, STBL v5, 58,374 keys `[game files]`.
- **Zero STBLs in build packages:** `ClientFullBuild0` and `ClientDeltaBuild0` contain **0 STBLs** `[game files]`.
- **Cross-package global key resolution proven directly in game files `[game files]`:** All **9 / 9 `nameHash`** and **9 / 9 `descriptionHash`** values from our 9 donors' `COBJ` resources (stored in `ClientDeltaBuild0.package` and `ClientFullBuild0.package`) resolve directly to entries inside the completely separate `Data\Client\Strings_ENG_US.package` (0 appear in any pack's `Strings_ENG_US.package`).

### 4.2 Group `0x80000000` for Custom Mods & Theme Pack Implications

- **Group `0x80000000` evidence & live-game gate:** Both `src/main/maker/pack.ts:41` (`STBL_GROUP = 0x80000000`) and `src/main/studio3d/package/admit.ts:69` (`group !== STBL_GROUP` denies) emit and require group `0x80000000` `[repo]`, matching practitioner reports on X (`[X opinion: @SacrificialMods, 29 Mar 2024]` confirming translations must match instance and group `0x80000000`). Note that `s4tk-val`'s `groupIsBaseGame()` (`tuning.ts:83`, `TUN_016`) validates **tuning** groups only — `string-table.ts` does not enforce or check STBL group `[source: s4tk-val]`. Because EA's own 117 shipped STBLs all use `0x00000000` (`[game files]`), Tyler's K1 live-game test (Gate 0 in §1.5) is the real gate confirming that custom STBL group `0x80000000` loads cleanly on game `1.128.90.1030` `[UNVERIFIED in live game until K1]`.
- **Multi-locale pairing & key hygiene `[source: s4tk-val]`:**
  - `s4tk-val` (`organize.ts:27`, `string-table.ts:56-95`) pairs multi-locale STBLs by `(group, low-56-bit instance)`, flags missing non-English locales as info (`STB_003` — text shows blank if a player runs another language; for our single English player locale `0x00` suffices, or duplicating into all 18 locales from `stbl-locales.ts` avoids blank text on any language), rejects duplicate keys inside a table (`STB_004`), and warns on keys `0x00000000` (`STB_006`) or `0x811C9DC5` (`STB_007`, FNV-32 of `""`).
- **Theme Pack architecture impact:** Because STBL string keys live in a **global 32-bit key space across packages**, a merged v0.7.0 Theme Pack can safely store all catalog names/descriptions (OBJD/COBJ) AND all tuning strings (traits, buffs, careers, interactions, lot traits) in **one shared STBL resource** (type `0x220557DA`, group `0x80000000`, locale `0x00`), provided every key hash is derived from a unique `simshelper:<packId>:<key>` seed so it never collides with EA's 58,374+ keys or another mod's keys.

---

## Spike 5: Grok Research on X (Practitioner Reports)

Grok (`grok-4.7`) searched X with zero personal or project details in any query. **Every item below is practitioner opinion on X until corroborated by `[game files]` or `[source]`** (corroboration noted explicitly where available).

### 5.1 Custom Objects & Object Tuning vs. Injection

- **Pointing CC objects at custom or donor tuning via OBJD `Tuning`/`TuningID`:**
  - `@LeeryLemons` (21–22 Mar 2023, <https://x.com/LeeryLemons/status/1638318961283481602>, <https://x.com/LeeryLemons/status/1638404455732240385>): reassigning OBJD `Tuning`/`TuningID` in S4S makes custom meshes adopt target functional behavior `[X opinion]`.
  - `@SimChipped` (7 Aug 2021, <https://x.com/SimChipped/status/1424009246321135617>): tutorial pattern of shipping custom object tuning and pointing CC objects at it via S4S `[X opinion]`.
  - `@maru46521730` (7 Dec 2020, <https://x.com/maru46521730/status/1335869328458096641>, <https://x.com/maru46521730/status/1335869331612176387>, <https://x.com/maru46521730/status/1335869334736961537>): reading `tuningid` from OBJD in S4S Warehouse `[X opinion]`.
  - `@gigo_misaki0218` (4 Jun 2016, <https://x.com/gigo_misaki0218/status/738979339912368128>) & `@KsankaSims` (18 Nov 2026, <https://x.com/KsankaSims/status/2123047716410347832>, <https://x.com/KsankaSims/status/2123001610896822360>): custom objects must update `Tuning`/`TuningID` and catalog tags across **every swatch** (stale donor tags like `sculpture` or `generic-plant` break gameplay categorization) `[X opinion]`.
  - `@BakieGaming` (25 Mar 2019, <https://x.com/BakieGaming/status/1110139958612889603>): object tuning mod update fixing a pathing hole `[X opinion]`.
- **Interaction injection:**
  - `@SacrificialMods` (13 May 2026, <https://x.com/SacrificialMods/status/2054533036364955828>): shifted from hidden-trait injection to direct injection onto Sims and objects (no `_super_affordances` details) `[X opinion]`.
  - `@KiaraSims4Mods` (21 Jan 2023, <https://x.com/KiaraSims4Mods/status/1616806302155669507>), `@peachbearie` (22 Oct 2024, <https://x.com/peachbearie/status/1848835965596619129>), `@ellesimsworld` (23 Oct 2024, <https://x.com/ellesimsworld/status/1849016254419337490>), `@SnootysimsO` (24 Oct 2024, <https://x.com/SnootysimsO/status/1849277130112397734>), `@LittleMsSam` (6 Jul 2025, <https://x.com/LittleMsSam/status/1941783150188773585>): most gameplay modders rely on XML Injector rather than reimplementing script injection `[X opinion]`.

### 5.2 SimData, Traits, Buffs, Careers & Toolchains

- **Pie-menu SimData twin required:** `@sasha_sspace` (20 Aug 2026, <https://x.com/sasha_sspace/status/2090271682460082352>; replying to `@mosaicsimmer`, <https://x.com/mosaicsimmer/status/2090241388071842028>) & (26 Oct 2026, <https://x.com/sasha_sspace/status/2114773033575764050>): pie menus require both XML tuning and companion SimData or they fail to appear (`[corroborated by game files: 404/404 = 100%]` and `[source: s4tk-val]`) `[X opinion]`.
- **Never rewrite SimData or MLOD groups to `0x00000000`/`0x80000000`:** `@SacrificialMods` (28 Feb 2024, <https://x.com/SacrificialMods/status/1762680363900354947>) (`[corroborated by game files]` and `[source: s4tk-val DAT_002]`) `[X opinion]`.
- **32-bit Trait TuningID requirement:** `@maru46521730` (11 Nov 2020, <https://x.com/maru46521730/status/1326518502543355904>, <https://x.com/maru46521730/status/1326520953040375810>, relaying Zerbu) & `@SpaceySims` (11 Nov 2020, <https://x.com/SpaceySims/status/1326557732355366915>): 64-bit trait TuningIDs broke and had to switch to 32-bit FNV32 (`[corroborated by source: s4tk-val BIT_RESTRICTIONS]` and `[repo: pack.ts:508-510]`) `[X opinion]`.
- **Tooling ecosystem:** `@simstoolkit` (`@s4tk/extraction` 5 Jun 2022 <https://x.com/simstoolkit/status/1533475038149632001>; `@s4tk/models` 0.6.12 SimData fix 7 Feb 2024 <https://x.com/simstoolkit/status/1755092316753203660>), `@ZerbuTabek` (Mod Constructor retired except emergency updates 5 Oct 2024 <https://x.com/ZerbuTabek/status/1842356407863042094>; MC5 beta 15.1 restoring SimData folder 21 Aug 2025 <https://x.com/ZerbuTabek/status/1958508118565863446>), `@make_it_sizzle` (19 Aug 2025, <https://x.com/make_it_sizzle/status/1957952009488986596>), `@milkemie` (15 Nov 2026, <https://x.com/milkemie/status/2121759399702397380>), `@lineyakitty` (8 Nov 2026, <https://x.com/lineyakitty/status/2119443128986063002>), `@danitysimmer` (16 Nov 2026, <https://x.com/danitysimmer/status/2122331870998511847>), `@KiaraSims4Mods` (8 Jan 2026, <https://x.com/KiaraSims4Mods/status/2009306046980911287>), `@chingyu1023vick` (14 Apr 2025, <https://x.com/chingyu1023vick/status/1911786635957879260>) `[X opinion]`.
- **Volatile buff note:** `@SacrificialMods` (3 Mar 2024, <https://x.com/SacrificialMods/status/1764158125001572587>) reported a vanilla bug where moodlets/buffs not anchored to traits/motives/statistics dropped on save load `[X opinion]`.

### 5.3 Pack-Safe Tuning, Crafting Stations, Lot Traits & STBLs on X

- **Pack-group enforcement (Patch `1.105.297`, 27 Feb 2024):** `@SacrificialMods` (28 Feb 2024, <https://x.com/SacrificialMods/status/1762633243134718078>, <https://x.com/SacrificialMods/status/1762680363900354947>, crediting `@Lot51CC`): game now skips tuning whose group encodes an unowned pack (`0x00000001` = EP01, etc.); base-game-safe custom tuning must use group `0x00000000` or `0x80000000` (`[corroborated by source: s4tk-val TUN_016]`) `[X opinion]`.
- **Missing-pack / missing-dependency LEs:** `@sp_creates` (11 Apr 2022, <https://x.com/sp_creates/status/1513631241232269312>, custom recipes failing without Outdoor Retreat), `@simminalittle` (30 Oct 2024, <https://x.com/simminalittle/status/1851419557724111266>), `@SacrificialMods` (5 Aug 2025, <https://x.com/SacrificialMods/status/1952795485833490849>, hard reference to absent mod triggering startup LE), `@heidi1371` (21 Aug 2025, <https://x.com/heidi1371/status/1958511337711006096>), `@sanntibz` (23 Nov 2026, <https://x.com/sanntibz/status/2124892825183822043>, base-game custom elevator with pie-menu picker) `[X opinion]`.
- **STBL group `0x80000000`:** `@SacrificialMods` (29 Mar 2024, <https://x.com/SacrificialMods/status/1773823341649924265>) confirms translations must match instance and group `0x80000000`; `@simstoolkit` (12 Sep 2022, <https://x.com/simstoolkit/status/1569327910246584321>) launched STBL Studio; `@MissMannieAnnie` (13 Sep 2021, <https://x.com/MissMannieAnnie/status/1437415607750643712>) notes S4S String Table Lookup `[X opinion]`. *(Note: `@Dimenarius`, 29 Jun 2021, <https://x.com/Dimenarius/status/1409758500704641024>, wrote `080000006F70E5AC` calling `08000000` a group — cross-checking `[source: s4tk-models stbl-locales.ts]` shows `0x08` is the German locale high-byte of the 64-bit STBL instance ID, not a group ID.)*
- **Gaps on X (not found in any X post):** Zero posts mentioned `_super_affordances`, `0x545AC67A`, `is_available_pack`, or Sims 4 `zone_modifier`, and no post documented a custom crafting-station/recipe resource breakdown or a custom lot-trait packaging layout (`@chingyu1023vick`, `@LittleMsSam`, `@sagethephoenixx`, `@Bruji_Sims`, `@SimwithMichele`, `@p4ns3xual` only posted download/release announcements) `[X opinion]`.

---

## Section 6: Implications for `admit.ts` & Future v0.7.0 Theme Pack Design

`src/main/studio3d/package/admit.ts` is an **extremely sensitive verdict file owned by Fable** (not edited here) `[repo]`. Every spike above directly impacts what a merged Theme Pack admission verdict must allow while keeping fail-closed safety:

| Current `admit.ts` Invariant `[repo]` | Why a Merged Theme Pack Breaks It | Spike Implication for Fable's Future Verdict |
|---|---|---|
| Single `archetypeCategory: 'decor' \| 'seating'` (`admit.ts:121`) | A Theme Pack bundles multiple 3D objects of mixed categories plus non-3D gameplay tuning. | Move triangle caps to per-object descriptors (each object carries its own category & 1..3 LODs). |
| `meshes.length` in `1..3` (`admit.ts:83`) | Multiple 3D objects in one `.package` have `N × (1..3)` LOD meshes. | Validate 1..3 unique LODs **per object**, not globally across the whole package. |
| `REQUIRED = ['OBJD','COBJ','MODL','MLOD','DST','STBL']` (`admit.ts:9, 75`) | A Theme Pack might be tuning-heavy or mix objects + gameplay; lamps also need `LITE`. | Validate per-object completeness for each 3D object present, and require tuning + paired SimData completeness for each gameplay asset present. |
| `STUDIO3D_ALLOWED_PACKAGE_TYPES` (6 types only, `types.ts:39-46`, `admit.ts:48`) | Blocks `LITE` (`0x03B4C61D`), `SimData` (`0x545AC67A`), `OBJECT_TUNING` (`0xB61DE6B4`), and all 20+ tuning types in `pack.ts`. | Allow explicit union of Studio 3D types + `LITE` + `SimData` + validated `TUNING_TYPE_IDS`, still forbidding EA-override resources (`FTPT`, `RSLT`, `RIG`, `0x62E94D38`). |
| `STUDIO3D_NAMESPACE_PREFIX = 'simshelper:studio3d:'` (`admit.ts:65-67`) | Tuning resources in `pack.ts` hash tuning `n="..."` names, not `simshelper:studio3d:` seeds. | Define one Theme Pack namespace prefix (e.g., `simshelper:pack:<id>:`) applied across both 3D seeds and tuning `n` attributes so zero collisions with EA resources remain provable. |
| Bit 63 required on all non-STBL instances (`admit.ts:63`) | Personality `trait`, `reward`, `aspiration`, `relbit`, `preference`, and their **paired SimData** MUST use 32-bit high-bit IDs (`0x80000000..0xFFFFFFFF`, §2.2); `DevelopmentalMilestone` needs 31-bit. | Allow 32-bit high-bit IDs (and forbid `< 0x80000000` so base-game IDs `<= 0x83BFD` can never collide!) specifically for the 32-bit-restricted tuning types and their paired SimData. |
| `SimData` group check (absent today) | SimData must NOT use `0x00000000` or `0x80000000`; each requires its exact `fnv24(type)` group (§2.1), and tuning XML must use `0x00000000` or `0x80000000` (§5.3). | Enforce exact `SimDataGroup` per paired tuning type, exact instance match between tuning XML and SimData, and base-game tuning group (`0x00000000` or `0x80000000`). |
| `swatches` count `1..32` total OBJDs (`admit.ts:76-79`) | 5 objects × 8 swatches = 40 OBJD/COBJ pairs. | Cap swatches **per object** (e.g. `<= 8` or `<= 32`), with a separate per-pack object cap. |
| `maxResources = 256`, `maxPackageBytes = 32 MB` (`types.ts:62-63`) | A 6-object multi-swatch Theme Pack + tunings + SimData easily exceeds 256 resources (~220+ for objects alone + 30–60 tuning/SimData pairs) and approaches 32 MB. | Raise Theme Pack resource cap (e.g., `1024`) and size cap (e.g., `64 MB`) with per-object texture/poly caps intact. |

---

## Section 7: Repo & Doc Mismatches Found (Reported, Not Edited)

Per repo rules, these discrepancies are reported here for follow-up PRs and not modified in this research PR:

1. **`src/main/studio3d/package/templates/donors-1128.ts:59-60, 71-72`:** `lamp` carries `tuningName: 'object_lightTableQA_01'` and `tuningId: 0x8ebfn` (`36543`), which does not exist in live `SimulationDeltaBuild0.package` (live OBJD `0x047B` points to `object_light_table` / `0x3a59` = `14937`). `side-table` carries `tuningName: 'object_tableGeneric'` and `tuningId: 0x12e79n` (`77433`), whereas live OBJD `0xD4FA` points to `object_TableEnd` / `0x25f6a` (`155498`). Because `objd.ts:126` writes `OBJD.Tuning` from `tuningName`, both the name and the ID must be updated `[game files]` `[repo]`.
2. **`src/main/studio3d/package/templates/donors-1128.ts:87` (dining-chair bounds):** Repo records `ClientFullBuild0` bounds `[-0.369, 0, -0.35]` / `[0.374, 1.088, 0.386]`, whereas live `ClientDeltaBuild0` MODL (`0x4b7fcc5ca56e2e54`) measured `[-0.4266, -0.0001, -0.4266]` / `[0.4266, 1.0883, 0.4266]` (the other 3 furniture donors match to 3 decimals). Re-verify whether Delta0 changed the dining-chair MODL bounds before updating the furniture envelope `[game files]` `[repo]`.
3. **`src/main/studio3d/projects/templates.ts:5-10, 63, 120, 130, 134, 164`:**
   - Comment cites `donor-archetypes-1.129.json` (`1.129.39.1030`, dated `2026-11-30`) — not present in the repo while `Tylers_PC` runs `1.128.90.1030` — and refers to K1 as if it had loaded in the game (*"the way the K1 cube did"*), though no K1 live-game pass is recorded `[repo]` `[game files]`.
   - `mlodVersion` is `0x204` (`:63`) vs live `0x205`; `meshFlags` is `0x850` for both painting and rug (`:134, 164`) vs live `0x1850` / `0x1840`; painting `placementFlagsHigh` is `0` (`:120`) vs live `0x4000`; painting `sellingPoints` has 1 entry (`:130`) vs 2 entries live `(739,2)(3166,0)` `[game files]` `[repo]`.
4. **`src/main/studio3d/engine/templates.ts:153, 166`:** `placementFlagsLow` is `0` for `table-plant` and `floor-plant` (from `ClientFullBuild0`), vs live `ClientDeltaBuild0` `0x800`; `slotTypeSet` on `tabletop-decor` and `table-plant` (`:140, 153`) is `0n` vs live `0xe0e05e611f225c2b` `[game files]` `[repo]`.
5. **`src/main/studio3d/package/types.ts:37`:** Comment states `LITE` is *"referenced by key only and never embedded"*; Spike 1 (§1.3 #6) shows EA keys `LITE` (`0x03B4C61D`) at `modlInstance` with no `MODL.externalKeys` reference, so custom lamps cannot borrow a donor `LITE` by key and must embed their own `LITE` resource `[game files]` `[repo]`.
6. **`src/main/studio3d/package/decode.ts` & `scripts/studio3d/measure-donor.ts`:** `decodeCobj` throws or leaves trailing bytes on all 9 current `ClientDeltaBuild0` v`0x1A` / aural-v`5` COBJs; `decodeObjd` lacks property `0x6ed6c8e9`; `resolveMlod` returns `material: null` when MTST `defaultMaterial === 0`; `measure-donor.ts`'s shadow heuristic labels shadow-LOD meshes as `"primary"` `[game files]` `[repo]`.
7. **`src/main/maker/pack.ts:43-73, 508-510`:** Applies 32-bit high-bit instance IDs only to `trait`, omitting `reward` and `aspiration` (which are in `TUNING_TYPE_IDS`), while other 32-bit-restricted types flagged by `s4tk-val` (`relbit`, `preference`) are not yet in `TUNING_TYPE_IDS` at all `[repo]` `[source: s4tk-val]`.
8. **`docs/research/studio3d-formats.md:115`:** Marks `OBJD.TuningID` byte order as `UNVERIFIED — confirm in K1`; Spike 1 now confirms it is plain little-endian `u64` against all 9 live donors `[game files]`.
