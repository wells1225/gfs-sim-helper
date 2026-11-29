# Studio 3D package formats: clean-room spec for the Buy/Build compiler

This is a **clean-room format spec**. It is the only reference the `3D-3` compiler builders (encoder and decoder) code
from. They do not read the sources below. The spec describes layouts in tables, in its own words. It contains no code
from any GPL source and no bytes from EA game files. The only byte layouts it shows were built by hand for this doc.

Written 2026-11-28 by the research agent for PR `3D-2`. Plan reference: `v0.6.0-3d-creator-plan.md` §3 ("Package
Compiler").

## How to read this doc

- All multi-byte values are **little-endian** unless a row says otherwise.
- `u8/u16/u32/u64` are unsigned, `i32` is signed, `f32` is an IEEE-754 single. "Key" or "TGI" means a resource key:
  type (u32), group (u32) and instance (u64).
- Each fact is tagged with where it comes from: **[p2g]**, **[s4pi]**, **[s4tk]**, **[bt]**, **[LL]**, **[MS]**,
  **[repo]** (see Sources). Two independent tags on one row mean two sources agree on it.
- **Wrapper default** means a value s4pi's constructors use when making a new object. It is **not** proof of what the
  game ships. Every version number marked that way must be measured from a donor in K1.
- **UNVERIFIED — confirm in K1** means no fetched source states the fact. Do not code it as settled. Expose it as a
  template constant or a measured donor value.
- Offsets are byte offsets from the start of the structure named in the section heading.

## Sources (read for facts only)

| Tag | Source | License | Commit read |
|---|---|---|---|
| p2g | `infinition/sims-package2glb`: `src-tauri/src/{rcol,texture,dbpf,extract,glb}.rs` (<https://github.com/infinition/sims-package2glb>) | LICENSE file is MIT. GitHub's API reports `NOASSERTION`. | `907c3d4c2cabac133e00520eb9a78a2516beca23` |
| s4pi | `s4ptacle/Sims4Tools`: `s4pi Wrappers/{GenericRCOLResource,MeshChunks,s4piRCOLChunks,ImageResource,CatalogResource}`, `s4pi/Interfaces/{TGIBlock,BoundingBox,DependentList}.cs`, `CS System Classes/FNVHash.cs`, `s4pi Extras/Extensions/Extensions.txt` (<https://github.com/s4ptacle/Sims4Tools>) | GPL-3. **Facts only. No code quoted or ported.** | `fff19365a12711879bad26481a393a6fbc62c465` |
| (s4pi upstream) | `Kuree/Sims4Tools` (<https://github.com/Kuree/Sims4Tools>): compared `MODL.cs`, `MLOD.cs`, `GenericRCOLResource.cs`, `DSTResource.cs` | GPL-3 | `f50d697a8a1c4289c3a1f607add51cf214e4ee8d`. Same lineage. The diffs are parameter renames only, so it is **not an independent source**. Nothing in this doc rests on it alone. |
| s4tk | `sims4toolkit/models` (<https://github.com/sims4toolkit/models>): `src/lib/enums/binary-resources.ts`, `src/lib/resources/object-definition/**`; `sims4toolkit/hashing` (<https://github.com/sims4toolkit/hashing>): `src/hashing.ts` | MIT | models `4345132fab79a92516095d22d9458b0db334dce5`, hashing `c74a2bfa61ec8144ba784a6aea330fd154de69cb` |
| bt | `sims4toolkit/binary-templates` (<https://github.com/sims4toolkit/binary-templates>): `custom/ObjectDefinition_0xC0DB5AE7.bt` (010 Editor template, based on s4pi) | **No license file.** Treated like GPL: facts only, template not reproduced. | `b5a85b2c39aba84ab8352a208e34198bdc24c9ed` |
| LL | `Llama-Logic/LlamaLogic` (<https://github.com/Llama-Logic/LlamaLogic>): `LlamaLogic.Packages/ResourceType.cs` (type-ID names) | MIT | `4a3d576f0afb776aba783db561760afb5b5de8b7` |
| MS | Microsoft Learn: DDS_HEADER (<https://learn.microsoft.com/en-us/windows/win32/direct3ddds/dds-header>), DDS_PIXELFORMAT (<https://learn.microsoft.com/en-us/windows/win32/direct3ddds/dds-pixelformat>), Block Compression, Direct3D 10 (<https://learn.microsoft.com/en-us/windows/win32/direct3d10/d3d10-graphics-programming-guide-resources-block-compression>) | Docs | Web pages, accessed 2026-11-28 (no SHA) |
| repo | This repo: `src/main/maker/pack.ts` (`packDbpf`, `encodeStbl`, `fnv32`, `fnv64`, `fnv64HighBit`, `stblInstanceId`) | ours | this branch (`wells/3d-2-contract`) |

Searched but **not used as a fact source**: a web search for Sims 4 thumbnail type IDs (EA forums, Sims 4 Studio
threads). Its summary is quoted once in §7 as "reported only", because the page itself was not opened.

---

## 1. Type ID table

| Resource | Type ID | Tag | Role in our package | Sources | Notes |
|---|---|---|---|---|---|
| Object Definition | `0xC0DB5AE7` | `OBJD` | generated | s4pi, s4tk, bt, LL | Verified. Four sources agree. |
| Catalog Object | `0x319E4F1D` | `COBJ` | generated | s4pi, s4tk, LL | Verified. |
| Model (LOD list) | `0x01661233` | `MODL` | generated | s4pi, s4tk, p2g, LL | RCOL container. |
| Model LOD (mesh group) | `0x01D10F34` | `MLOD` | generated | s4pi, s4tk, p2g, LL | RCOL container. |
| Vertex format chunk | `0x01D0E723` | `VRTF` | chunk inside MLOD | s4pi | Embedded only, never standalone [s4pi `RCOLResources.txt`]. |
| Vertex buffer chunk | `0x01D0E6FB` | `VBUF` | chunk inside MLOD | s4pi | `0x0229684B` is the shadow-mesh VBUF variant (no VRTF). |
| Index buffer chunk | `0x01D0E70F` | `IBUF` | chunk inside MLOD | s4pi | `0x0229684F` is the shadow-mesh IBUF variant. |
| Material definition | `0x01D0E75D` | `MATD` | chunk inside MLOD | s4pi, LL | Can also be standalone. |
| Material set | `0x02019972` | `MTST` | chunk inside MLOD (optional) | s4pi, LL | |
| Skin chunk | `0x01D0E76B` | `SKIN` | not used | s4pi | |
| DST image (shuffled DDS) | `0x00B2D882` | `_IMG` | generated textures | s4pi (`DSTResource` handler), s4tk (`DstImage`), p2g (`TYPE_IMG`), LL (`DSTImage`) | Verified. Plain DXT and DST1/DST5 share this type; the FourCC tells them apart. |
| Plain DDS image | `0xB6C8B6A0` | `_IMG` | not used | s4pi `Extensions.txt`, s4tk (`DdsImage`) | Do not confuse with `0x00B2D882`. |
| RLE2 image | `0x3453CF95` | `RLE2` | not used in Phase 1 | s4pi, s4tk, LL | Run-length DXT5 variant used by CAS. |
| RLES image | `0xBA856C78` | `RLES` | not used | s4pi, s4tk, LL | RLE with specular. |
| PNG image | `0x2F7D0004` | `IMAG` | not used | s4pi, s4tk, LL | |
| Buy/Build thumbnail | `0x3C2A8647` | `THUM` | deferred (see §7) | LL (`BuyBuildThumbnail`), s4pi (`ThumbnailResource` handler lists it) | Only LL names it Buy/Build. **UNVERIFIED — confirm in K1** against a donor. |
| CAS part thumbnail | `0x3C1AF1F2` | `THUM` | not used | s4tk, LL | |
| Footprint | `0xD382BF57` | `FTPT` | referenced by donor key | s4pi `RCOLResources.txt`, s4tk, LL | s4pi `Extensions.txt` also lists `0x4F726BBE` and `0xB734E44F` as `FTPT .ftpt`. Trust `0xD382BF57`: three sources give it, and s4pi's own RCOL table gives it. The other two are UNVERIFIED — confirm in K1 (likely other games or uses). |
| Slot definition | `0xD3044521` | `RSLT` | referenced by donor key | s4pi, s4tk, LL | |
| Rig | `0x8EAF13DE` | `_RIG` | referenced by donor key | s4pi, s4tk, LL | Granny rig. |
| Light | `0x03B4C61D` | `LITE` | referenced (lamp archetype) | s4pi, s4tk, LL | |
| Model links | `0x736884F1` | `VPXY` | not used | s4pi | |
| Object catalog set | `0xFF56010C` | — | not used | s4tk, LL | |
| String table | `0x220557DA` | `STBL` | generated (exists) | repo, s4tk | Already in `pack.ts`. |
| Object tuning | `0xB61DE6B4` | `_XML` | referenced by base-game tuning ID | repo, s4pi | Already in `pack.ts` (`TUNING_TYPE_IDS.object`). |
| Geometry (CAS) | `0x015A1849` | `GEOM` | not relevant | s4pi, LL | Body/CAS mesh. Not used for Buy/Build. |

---

## 2. What the repo already encodes (short summary, not re-specified)

From `src/main/maker/pack.ts` [repo]:

- **DBPF container (`packDbpf`).** 96-byte header: `"DBPF"`; major version `2` at offset 4; minor version `1` at 8;
  entry count at 36; index size at 44; index type `3` at 60; index offset (u64) at 64. Resources follow the header. The
  index sits at the end: u32 flags `0`, then 32-byte entries (type, group, instance-high, instance-low, offset,
  stored-size with bit 31 set, raw size, compression u16 (`0x0000` none or `0x5A42` zlib), committed u16 `1`). Each
  resource is deflated only when that makes it smaller. Duplicate keys are rejected.
- **STBL v5 (`encodeStbl`)**, type `0x220557DA`, group `0x80000000`, instance from `stblInstanceId(name, locale)`
  (locale byte in the top byte, low 56 bits from FNV-64).
- **Hashes** `fnv32`, `fnv32HighBit`, `fnv64` and `fnv64HighBit`. See §9.

New resources plug into `packDbpf` as `{ type, group, instance, data }`. Nothing below changes the container.

---

## 3. OBJD: Object Definition (`0xC0DB5AE7`)

Sources: s4pi `ObjectDefinitionResource.cs`, s4tk `read-objdef.ts` / `write-objdef.ts`, bt template. All three agree on
every row below, except `EnvironmentScoreEmotionTags_32`, which s4pi lacks.

### 3.1 Container layout

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 2 | u16 | version | **`2`** [s4tk: the reader rejects anything else; `LATEST_VERSION = 2`]. s4pi preserves whatever it reads. |
| 2 | 4 | u32 | tablePosition | Absolute offset of the property table from the start of the resource. |
| 6 | … | — | property values | Values packed back to back with no padding [s4tk writer]. |
| tablePosition | 2 | u16 | entryCount | |
| +2 | 8 × n | — | table entries | Each entry is `u32 propertyId` then `u32 valueOffset`. The offset is absolute from the start of the resource. |

The s4tk writer places the values first, starting at offset 6, and the table last. s4pi writes the same way. A reader
must follow the offsets and must not assume an order. Property order in the table is free; s4pi writes the order it read.

### 3.2 Property IDs and value encodings

| Property | ID | Value encoding | Source of value (our compiler) |
|---|---|---|---|
| Name | `0xE7F07786` | `u32 byteLength` + bytes (s4pi: ASCII; s4tk: UTF-8). No terminator. | generated (internal object name; use ASCII) |
| Tuning | `0x790FA4BC` | same string encoding | template (the donor's tuning name) |
| TuningID | `0xB994039B` | u64 | template (donor's object tuning instance). An s4pi comment doubts its own half order here; s4tk writes a plain LE u64. **Byte order UNVERIFIED — confirm in K1** by matching it to the donor's tuning instance. |
| Icon | `0xCADED888` | key list (see 3.3) | generated or empty (see §7) |
| Rig | `0xE206AE4F` | key list | donor-measured (rig key) |
| Slot | `0x8A85AFF3` | key list | donor-measured (RSLT key) |
| Model | `0x8D20ACC6` | key list | generated (our MODL key) |
| Footprint | `0x6C737AD8` | key list | donor-measured (FTPT key) |
| Components | `0xE6E421FB` | `i32 count` + `count × u32` (component hashes) | template / donor-measured |
| MaterialVariant | `0xECD5A95F` | string | generated per swatch (see §6.4 and §8) |
| Unknown1 | `0xAC8E1BC0` | u8 | donor-measured |
| SimoleonPrice | `0xE4F4FAA4` | u32 | template |
| PositiveEnvironmentScore | `0x7236BEEA` | f32 | template / donor |
| NegativeEnvironmentScore | `0x44FC7512` | f32 | template / donor |
| ThumbnailGeometryState | `0x4233F8A0` | u32 | donor-measured |
| Unknown2 | `0xEC3712E6` | u8 (bool) | donor-measured |
| EnvironmentScoreEmotionTags | `0x2172AEBE` | `i32 count` + `count × u16` | template / donor |
| EnvironmentScoreEmotionTags_32 | `0x2143974C` | `i32 count` + `count × u32` | s4tk and bt only (s4pi lacks it) |
| EnvironmentScores | `0xDCD08394` | `u32 count` + `count × f32` | template / donor |
| Unknown3 | `0x52F7F4BC` | u64 | donor-measured |
| IsBaby | `0xAEE67A1C` | u8 (bool) | constant `0` |
| Unknown4 | `0xF3936A90` | `u32 count` + `count × u8` | donor-measured |

The property IDs are **not** FNV-32 of their English names. For example `fnv32("Name")` is `0x2F8B3BF4`. Treat them as
constants from the sources.

Which properties are **required** for a valid object is **UNVERIFIED — confirm in K1**. The safe path is to clone the
donor's property set, replace Name, Model and MaterialVariant, and keep every other property as measured from the
donor.

### 3.3 Key list encoding (Icon, Rig, Slot, Model, Footprint)

| Offset | Size | Type | Field |
|---|---|---|---|
| 0 | 4 | i32 | **dword count** = `4 × number of keys` (not the key count) |
| 4 + 16k | 4 | u32 | instance **high** 32 bits |
| 8 + 16k | 4 | u32 | instance **low** 32 bits |
| 12 + 16k | 4 | u32 | type |
| 16 + 16k | 4 | u32 | group |

The instance is stored **high half first**. This differs from DBPF and RCOL keys. All three sources agree (s4pi swaps
the halves; s4tk writes `instance >> 32` first; bt names the fields "instance, instanceEx").

Hand-built example (count = 4 dwords for one key, as the s4tk writer computes `keys × 4`): one key with type `0x01661233`, group `0`, instance `0x1122334455667788` encodes as
`04 00 00 00 | 44 33 22 11 | 88 77 66 55 | 33 12 66 01 | 00 00 00 00`.

---

## 4. COBJ: Catalog Object (`0x319E4F1D`)

**Single source: s4pi** (`AbstractCatalogResource.cs`, `CatalogCommon.cs`, `ColorList.cs`, `CatalogTag*.cs`). No MIT
or second source for the COBJ layout was found (s4tk and LL name the type but do not parse it). **Treat the whole
layout as UNVERIFIED — confirm in K1**: the K1 decoder must round-trip a donor COBJ byte for byte before the encoder is
trusted. Every version branch below is version-gated, so the writer must copy the donor's version numbers.

List counts below are `i32` unless a row says `u8`. s4pi's base list type stores an `i32` count; the exceptions are
noted in the rows [s4pi `DependentList.cs`].

### 4.1 Top level

| Order | Size | Type | Field | Source of value |
|---|---|---|---|---|
| 1 | 4 | u32 | version | donor (wrapper default `0x19`) |
| 2 | var | — | CatalogCommon block (4.2) | |
| 3 | 4 | u32 | auralMaterialsVersion | donor |
| 4 | 12 | 3 × u32 | auralMaterials1..3 | donor |
| 5 | 4 | u32 | auralPropertiesVersion | donor |
| 6 | 4 | u32 | auralQuality | donor |
| 7 | 4 | u32 | auralAmbientObject | present only if auralPropertiesVersion > 1 |
| 8 | 8 + 1 | u64 + u8 | ambienceFileInstanceId, isOverrideAmbience | present only if auralPropertiesVersion == 3 |
| 9 | 1 | u8 | unknown01 | present only if auralPropertiesVersion == 4 |
| 10 | 12 | 3 × u32 | unused0..2 | donor (expect 0) |
| 11 | 8 | 2 × u32 | placementFlagsHigh, placementFlagsLow | donor (decides wall, floor and surface placement) |
| 12 | 8 | u64 | slotTypeSet | donor |
| 13 | 1 | u8 | slotDecoSize | donor |
| 14 | 8 | u64 | catalogGroup | generated or donor. Ties swatches together? **UNVERIFIED — confirm in K1** |
| 15 | 1 | u8 | stateUsage | donor |
| 16 | var | — | colors: **`u8 count`** + `count × u32` ARGB | generated (swatch dot colors) |
| 17 | 4 | u32 | fenceHeight | donor (0 for decor) |
| 18 | 1 | u8 | isStackable | donor |
| 19 | 1 | u8 | canItemDepreciate | donor |
| 20 | 16 | key, ITG order (instance u64, type u32, group u32) | fallbackObjectKey | present only if version ≥ `0x19`. donor or zero. |

### 4.2 CatalogCommon block

| Order | Size | Type | Field | Source of value |
|---|---|---|---|---|
| 1 | 4 | u32 | commonBlockVersion | donor (wrapper default `0x9`; the branches below need ≥ 10 and ≥ 11) |
| 2 | 4 | u32 | nameHash | generated: STBL key (FNV-32) of the catalog name |
| 3 | 4 | u32 | descriptionHash | generated: STBL key of the description |
| 4 | 4 | u32 | price | template |
| 5 | 8 | u64 | thumbnailHash | generated or 0 (see §7) |
| 6 | 4 | u32 | devCategoryFlags | donor |
| 7 | 1 + 16n | **`u8 count`** + n keys (ITG) | productStyles | donor (usually 0) |
| 8a | 2 + 1 + 9 | i16, u8, 9 × u8 | packId, packFlags (`1` = hide pack icon), reserved | if commonBlockVersion ≥ 10. packId 0 (base game) for ours. |
| 8b | 1 (+1) | u8 (+u8) | unused2 (+unused3 if unused2 > 0) | if commonBlockVersion < 10 |
| 9a | 4 + 4n | `i32 count` + n × u32 | tags (catalog tags, 32-bit) | if commonBlockVersion ≥ 11. template (category tags). |
| 9b | 4 + 2n | `u32 count` + n × u16 | tags (16-bit) | if commonBlockVersion < 11 |
| 10 | 4 + 6n | `i32 count` + n × (u16 commodity, i32 amount) | sellingPoints | donor / empty |
| 11 | 4 | u32 | unlockByHash | 0 |
| 12 | 4 | u32 | unlockedByHash | 0 |
| 13 | 2 | u16 | swatchColorsSortPriority | generated (swatch order) |
| 14 | 8 | u64 | variantThumbImageHash | 0 or donor. **UNVERIFIED — confirm in K1** |

### 4.3 Note on `ObjectCatalogResource.cs`

s4pi has a second class, `ObjectCatalogResource`, with a different layout (catalogVersion, name, desc, price, three
unknowns, style list, tags as u16, …). It is **not** the COBJ parser: s4pi's COBJ handler registers `COBJResource`,
which uses §4.1. Do not mix the two.

---

## 5. RCOL containers: MODL and MLOD

Sources: s4pi `GenericRCOLResource.cs`, `MODL.cs`, `MLOD.cs`, `VRTF.cs`, `VBUF.cs`, `IBUF.cs`, `MATD.cs`, `MTNF.cs`,
`MTST.cs`, `ShaderData.cs`, `BoundingBox.cs`, `TGIBlock.cs`; p2g `rcol.rs`.

### 5.1 RCOL header (start of a MODL or MLOD resource)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | u32 | version | **UNVERIFIED — confirm in K1** (s4pi preserves it; copy the donor) |
| 4 | 4 | i32 | publicChunks | number of chunks at the front of the chunk list that are "public" (see 5.2) |
| 8 | 4 | u32 | unused | write 0 (UNVERIFIED — confirm in K1) |
| 12 | 4 | i32 | externalCount | number of external resource keys |
| 16 | 4 | i32 | internalCount | number of chunks |
| 20 | 16 × internalCount | key, **ITG** order (instance u64, type u32, group u32) | chunk keys | one per chunk, in chunk order [s4pi] |
| … | 16 × externalCount | key, ITG order | external keys | resources outside this RCOL that chunks reference [s4pi] |
| … | 8 × internalCount | u32 position, i32 length | chunk index | position is absolute from the start of the RCOL resource |
| … | — | — | chunk data | each chunk starts on a **4-byte boundary**; zero padding between chunks [s4pi writer] |

- **Key-list order conflict.** p2g's comment says "external keys, then internal keys". s4pi reads the internal (chunk)
  keys first, then the external keys, and its writer writes them in that order. p2g never reads either list (it only
  skips `(external + internal) × 16` bytes), so its comment is not evidence. **Trust s4pi: internal first.**
- A chunk key's type is the chunk's type ID from §1 (for example VRTF `0x01D0E723`). What group and instance the game
  expects on chunk keys is **UNVERIFIED — confirm in K1** (copy the donor's pattern).
- s4pi special case: when internalCount is 1, s4pi ignores the stored index and assumes the single chunk starts at
  `0x2C + 16 × externalCount` and runs to the end. Writing a correct index entry keeps both readers happy.
- Every chunk starts with its 4-byte ASCII tag (`MLOD`, `VRTF`, …). p2g identifies chunks by this tag.

### 5.2 Chunk references (the 32-bit refs inside chunks)

A chunk reference is a u32. Value `0` means "none". Otherwise the top 4 bits give the kind and the low 28 bits give a
1-based number N.

| Top nibble | s4pi name | s4pi resolver | p2g |
|---|---|---|---|
| `0x0` | Public | chunk `N − 1` | ignored (treated as null) |
| `0x1` | Private | chunk `N − 1 + publicChunks` | chunk `holderIndex + N` ("relative to the chunk holding the ref", measured as 110/110 on p2g's corpus) |
| `0x2` | External | not resolved by s4pi | null |
| `0x3` | Delayed | external key `N − 1` | null |

There are **three readings, and they conflict**:

1. **s4pi resolver** (the table above).
2. **s4pi creator.** When s4pi builds a new reference to chunk `i`, it encodes `i + 1`, with the Private bit set when
   `i + 1 ≥ publicChunks`. With `publicChunks = 1`, that makes chunk 2 → `0x10000003`. Its own resolver reads
   `0x10000003` as chunk `3 − 1 + 1 = 3`. The creator and the resolver disagree whenever `publicChunks > 0`. **Do not
   follow the creator.**
3. **p2g relative rule**: `holderIndex + N`.

**Layout where the resolver and p2g agree (use this for K1):** make the chunk holding the references chunk 0, set
`publicChunks = 1`, and use Private refs (`0x1` nibble) only. Then the resolver gives `N − 1 + 1 = N` and p2g gives
`0 + N = N`, so a ref to chunk k is `0x10000000 | k`.

Hand check with a K1 MLOD resource whose chunks are `[0] MLOD, [1] VRTF, [2] VBUF, [3] IBUF, [4] MATD`:

| Ref in the mesh entry | Value written | s4pi resolver | p2g | Lands on |
|---|---|---|---|---|
| material | `0x10000004` | 4 − 1 + 1 = 4 | 0 + 4 = 4 | MATD ✓ |
| vertex format | `0x10000001` | 1 | 1 | VRTF ✓ |
| vertex buffer | `0x10000002` | 2 | 2 | VBUF ✓ |
| index buffer | `0x10000003` | 3 | 3 | IBUF ✓ |

What the **game** does is **UNVERIFIED — confirm in K1**: decode a donor MLOD and check that its refs land on the
tagged chunks under this rule.

### 5.3 MODL chunk (tag `MODL`, inside resource `0x01661233`)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"MODL"` | |
| 4 | 4 | u32 | version | Sims 4 uses `0x03xx` [p2g: "0x03xx (Sims 4) … level-of-detail descriptors"]. Exact value **UNVERIFIED — confirm in K1; copy the donor**. |
| 8 | 4 | i32 | lodCount | |
| 12 | 24 | 6 × f32 | bounds: min x, y, z, then max x, y, z | [s4pi `BoundingBox`] |
| 36 | 20 | bytes | unknown, present when version ≥ `0x300` | s4pi keeps them as opaque bytes. **Copy from the donor or zero (UNVERIFIED — confirm in K1).** |
| 56 | 20 × lodCount | — | LOD entries (below) | |

(For `0x102 ≤ version < 0x300`, Sims 3, an extra-bounds list, fadeType and customFadeDistance replace the 20 bytes. Not
used.)

**LOD entry (20 bytes):**

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | chunk ref | MLOD reference | Private ref to an MLOD chunk in this RCOL, or Delayed (`0x3`) ref to an external MLOD resource key |
| 4 | 4 | u32 | flags | `0x1` Portal, `0x2` Door [s4pi]. 0 for decor. |
| 8 | 4 | u32 | LOD id | s4pi enum: `0x00000000` high, `0x00000001` medium, `0x00000002` low, `0x00010000/01/02` high/medium/low shadow. The enum comes from s4pi's Sims 3 heritage. **The Sims 4 values are UNVERIFIED — confirm in K1.** |
| 12 | 4 | f32 | minZ | LOD switch distance. s4pi's new-entry default is float min. **UNVERIFIED — confirm in K1; copy the donor.** |
| 16 | 4 | f32 | maxZ | default float max. **UNVERIFIED — confirm in K1; copy the donor.** |

**Where the MLODs live is UNVERIFIED — confirm in K1.** Either (a) the MODL resource holds the MLOD chunks internally,
or (b) each LOD is a separate `0x01D10F34` resource that the MODL references through its external key list. p2g's comment
"a MODL, and an MLOD per level of detail, all sharing an instance" points to (b), with every LOD's MLOD resource on the
same instance as the MODL (so they would have to differ by group). p2g parses every MLOD wherever it finds one, so
either layout passes the p2g CI check.

### 5.4 MLOD chunk (tag `MLOD`)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"MLOD"` | |
| 4 | 4 | u32 | version | p2g treats only `0x02xx` as a mesh list. s4pi's wrapper default is `0x202`; fields gate on `> 0x201` and `> 0x203`. **Exact Sims 4 value UNVERIFIED — confirm in K1; copy the donor.** |
| 8 | 4 | i32 | meshCount | |
| 12 | var | — | meshes, each `u32 entrySize` followed by `entrySize` bytes | entrySize counts the bytes **after** the size field [s4pi writer; p2g reader] |

**Mesh entry** (offsets from the first byte **after** `entrySize`):

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | u32 | name | Mesh name hash. Any stable hash (we use `fnv32` of our mesh name). |
| 4 | 4 | chunk ref | material | MATD, or MTST (p2g follows an MTST to its default MATD) |
| 8 | 4 | chunk ref | vertexFormat | VRTF. p2g skips a mesh whose ref is null (shadow placeholders). |
| 12 | 4 | chunk ref | vertexBuffer | VBUF |
| 16 | 4 | chunk ref | indexBuffer | IBUF |
| 20 | 4 | u32 | `primitiveType | (meshFlags << 8)` | primitiveType in the low byte: 0 PointList, 1 LineList, 2 LineStrip, **3 TriangleList**, 4 TriangleFan, 5 TriangleStrip, 6 RectList, 7 QuadList, 8 DisplayList. meshFlags: `0x01` BasinInterior, `0x02` HDExteriorLit, `0x04` PortalSide, `0x08` DropShadow, `0x10` ShadowCaster, `0x20` Foundation, `0x40` Pickable [s4pi]. |
| 24 | 4 | u32 | streamOffset | **byte** offset of this mesh's first vertex inside the VBUF payload [p2g and s4pi both read it as bytes] |
| 28 | 4 | i32 | startVertex | Neither reader uses it. Write 0 (UNVERIFIED — confirm in K1). |
| 32 | 4 | i32 | startIndex | offset, **in indices**, into the IBUF's decoded index list |
| 36 | 4 | i32 | minVertexIndex | write 0 |
| 40 | 4 | i32 | vertexCount | |
| 44 | 4 | i32 | primitiveCount | triangles for TriangleList |
| 48 | 24 | 6 × f32 | bounds (min xyz, max xyz) | |
| 72 | 4 | chunk ref | skinController | 0 (unskinned decor) |
| 76 | 4 + 4n | `i32 count` + n × u32 | jointReferences | count 0 |
| 80 + 4n | 4 | chunk ref | scaleOffset | 0 |
| … | 4 + 20m | `i32 count` + m × (u32 name, i32 startIndex, i32 minVertexIndex, i32 vertexCount, i32 primitiveCount) | geometryStates | count 0 for K1 |
| … | 4 | u32 | parentName | present if version > `0x201` |
| … | 16 | 4 × f32 | mirrorPlane | present if version > `0x201` |
| … | 4 | u32 | unknown1 | present if version > `0x203` |

With no joints and no geometry states, the entry is 108 bytes for version `0x202`/`0x203` and 112 bytes for
`0x204` or later. p2g reads only offsets 0–47 and needs `entrySize ≥ 48`.

p2g de-duplicates meshes on (name, VBUF ref, IBUF ref, streamOffset). Give every mesh a distinct name.

### 5.5 VRTF chunk (vertex format)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"VRTF"` | |
| 4 | 4 | u32 | version | wrapper default `2`. **UNVERIFIED — confirm in K1; copy the donor.** |
| 8 | 4 | i32 | stride | bytes per vertex |
| 12 | 4 | i32 | elementCount | |
| 16 | 4 | u32 | extendedFormat | non-zero = true. Meaning unknown. Write 0 (UNVERIFIED — confirm in K1). |
| 20 + 4i | 1 | u8 | usage | 0 Position, 1 Normal, 2 UV, 3 BlendIndex, 4 BlendWeight, 5 Tangent, 6 Colour [s4pi; p2g agrees on 0, 1, 2, 5] |
| 21 + 4i | 1 | u8 | usageIndex | UV set number. p2g reads only UV set 0. |
| 22 + 4i | 1 | u8 | format | see the next table |
| 23 + 4i | 1 | u8 | offset | byte offset of the element inside the vertex |

**Format codes, from the s4pi enum:** 0 Float1 (4 B), 1 Float2 (8 B), 2 Float3 (12 B), 3 Float4 (16 B), 4 UByte4 (4 B),
5 ColorUByte4 (4 B), 6 Short2 (4 B), 7 Short4 (8 B), 8 UByte4N (4 B), 9 Short2N, 10 Short4N (8 B), 11 UShort2N (4 B),
12 UShort4N (8 B), 13 Dec3N, 14 UDec3N, 15 Float16_2, 16 Float16_4, `0xFF` Short4_DropShadow (8 B).

**Conflict: the Sims 4 format code numbering is UNVERIFIED — confirm in K1.** p2g says Sims 3 and Sims 4 number the format codes
differently, and it never reads the format byte (it works out each element's width from the gap to the next element's
offset). s4pi's enum may be the Sims 3 numbering. The writer has to emit this byte, so **K1 blocks on it**: decode a
donor VRTF, read each element's width from the offset gaps, and match the format bytes to those widths.

### 5.6 VBUF chunk (vertex buffer)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"VBUF"` | |
| 4 | 4 | u32 | version | wrapper default `0x101`. **UNVERIFIED — confirm in K1; copy the donor.** |
| 8 | 4 | u32 | flags | `0x1` Dynamic, `0x2` DifferencedVertices, `0x4` Collapsed [s4pi]. Write 0. |
| 12 | 4 | chunk ref | swizzleInfo | 0 |
| 16 | … | — | vertex data | `vertexCount × stride` bytes per mesh, at each mesh's streamOffset [p2g reads the payload from byte 16] |

**How values are stored in the elements:**

| Element | p2g reading | s4pi reading | Agreement |
|---|---|---|---|
| Position as Float3 (12 B) | 3 × f32 | 3 × f32 | ✓ |
| Position as 8 B (Short4 / UShort4N) | 3 × i16 divided by the 4th i16; 0 means 32767. "Sims 4 always writes 32767." | Short4: ÷ 4th u16 (0 → 32767). UShort4N: ÷ 4th u16 (0 → 511). The s4pi writer uses a fixed scale of 512 and writes 0 as the 4th short. | ✗ The scale default and format pairing conflict. |
| Normal / Tangent as 4 B (ColorUByte4) | x = byte0, y = byte1, z = byte2; value = `b / 255 × 2 − 1` | **byte order reversed**: x = byte2, y = byte1, z = byte0; value = `(b + 1) / 128 − 1` (0 → −1); byte3 = handedness (0 → −1, 127 → none, 255 → +1) | ✗ The byte order and the scale both conflict. |
| Normal / Tangent as Float3 (12 B) | 3 × f32 | 3 × f32 | ✓ |
| UV as Float2 (8 B) | 2 × f32 | 2 × f32 | ✓ |
| UV as Short2 (4 B) | i16 / 32767 | i16 × uvScale (from the material; default 1/32767) | ≈ (they agree when uvScale is 1/32767) |
| Colour as ColorUByte4 | — | each byte / 255 | s4pi only |

**Recommendation:** for the K1 cube, write only formats where both readers agree (profile in §5.10), and let K1 decide
whether the game accepts them. If the game needs the compact formats, the 4-byte normal byte order is a **K1 question**:
decode a donor normal both ways, and take the order that gives unit-length normals pointing out of the mesh.

Coordinate convention: p2g copies positions and UVs straight into glTF (Y-up, UV origin top-left) with no axis or V flip.
That suggests Sims 4 meshes are Y-up with top-left UVs. This is **inferred, UNVERIFIED — confirm in K1** (cube faces
facing out, texture not upside down). Triangle winding (which side is the front face) is **UNVERIFIED — confirm in K1**.

### 5.7 IBUF chunk (index buffer)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"IBUF"` | |
| 4 | 4 | u32 | version | **UNVERIFIED — confirm in K1; copy the donor.** (s4pi has no default) |
| 8 | 4 | u32 | flags | `0x1` DifferencedIndices, `0x2` Uses32BitIndices, `0x4` IsDisplayList [s4pi] |
| 12 | 4 | u32 | displayListUsage | 0 |
| 16 | … | — | indices | 16-bit (or 32-bit if `0x2` is set) |

- **Differenced (delta) encoding** when flag `0x1` is set: each stored value is the difference from the previous decoded
  index. Decoding: `current = previous + stored`, starting from 0, read as **signed** i16 (s4pi and p2g agree). Encoding:
  `stored = (index − previousIndex)` truncated to 16 bits. The chain runs across the **whole** buffer, so all meshes
  sharing an IBUF are encoded as one chain, and each mesh's slice starts at its startIndex [p2g].
- p2g's comment "indices are stored as successive differences" suggests game files use delta encoding. Whether the game
  also accepts non-differenced indices is **UNVERIFIED — confirm in K1**. **Write flag `0x1` (delta) for K1.**
- p2g **ignores the 32-bit flag** and always reads 16-bit. Our caps (≤ 10k triangles) fit in 16 bits; **always write
  16-bit indices** and fail the build if any LOD has more than 65 535 vertices.

### 5.8 MATD chunk (material definition)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"MATD"` | |
| 4 | 4 | u32 | version | `≥ 0x103` adds the two bools below. Wrapper default `0x103`. **UNVERIFIED — confirm in K1; copy the donor.** |
| 8 | 4 | u32 | materialNameHash | any stable hash |
| 12 | 4 | u32 | shader hash | see the shader table |
| 16 | 4 | u32 | length | bytes of the parameter block that follows the two bools |
| 20 | 4 | i32 | isVideoSurface | version ≥ `0x103` only. 0. |
| 24 | 4 | i32 | isPaintingSurface | version ≥ `0x103` only. 0 (1 for a painting? **UNVERIFIED — confirm in K1**). |
| 28 | var | — | parameter block (MTRL or MTNF, below) | |

**Parameter block.** Both variants have a 12-byte prefix, then the same list. All offsets inside the block are relative
to the block's first byte (its tag).

| Offset | Size | MTRL variant | MTNF variant |
|---|---|---|---|
| 0 | 4 | tag `"MTRL"` | tag `"MTNF"` |
| 4 | 4 | u32 unknown1 | u32 unknown1 |
| 8 | 4 | u16 unknown2, u16 unknown3 | u32 dataLength (bytes of the value area) |
| 12 | 4 | u32 paramCount | u32 paramCount |
| 16 + 16i | 16 | parameter header (below) | same |
| … | — | value area | same |

**Which tag a Sims 4 MATD carries is an open question.** p2g accepts either tag (it searches for `MTRL`, then `MTNF`).
s4pi's MATD parser builds its MTRL reader in both version branches, and that reader rejects any other tag when checking
is on. That suggests MTRL, but it is not conclusive. **Write MTRL for K1**, copy unknown1–3 from the donor, and confirm
in K1.

**Parameter header (16 bytes):**

| Offset | Size | Type | Field |
|---|---|---|---|
| 0 | 4 | u32 | field hash (parameter name) |
| 4 | 4 | u32 | data type: 1 float, 2 int, 4 texture, `0x00010004` image map [s4pi]. p2g masks it with `& 0xFFFF`. |
| 8 | 4 | u32 | count, in 4-byte words |
| 12 | 4 | u32 | value offset, relative to the block tag |

**Value encodings:** float with count 1–4 is that many f32. int with count 1 is one i32. **texture with count 4** is a
16-byte key in **ITG** order (instance u64, type u32, group u32); this is the Sims 4 form [s4pi "TS4" branch; p2g reads
type 4, count 4 and takes the 8-byte instance]. Texture with count 5 is the same key plus 4 zero bytes (s4pi
`ElementTextureKey`). s4pi lays the values out back to back, in header order, right after the headers.

**Parameter hashes the compiler needs.** Each is `fnv32(lowercase name)`; this was checked by running the repo's hash
algorithm (§9) on the names, so these are derivable and not copied:

| Name | Hash | Type / count | Use |
|---|---|---|---|
| DiffuseMap | `0x6CC0FD85` | texture / 4 | [p2g `PARAM_DIFFUSE`] |
| NormalMap | `0x6E56548A` | texture / 4 | [p2g `PARAM_NORMAL`] |
| SpecularMap | `0xAD528A60` | texture / 4 | later archetypes |
| UVScales | `0x420520E9` | float / 3? | scale for Short2 UVs. **Count UNVERIFIED — confirm in K1.** Not needed if UVs are Float2 (also UNVERIFIED — confirm in K1). |
| AlphaMap | `0xC3FAAC4F` | texture / 4 | not used in Phase 1 |

**Shader hashes.** Also `fnv32` of the name (checked for Phong, SolidPhong, Painting and Rug):

| Shader | Hash |
|---|---|
| Phong | `0xB9105A6D` |
| SolidPhong | `0x47C6638C` |
| Painting | `0xAA495821` |
| Rug | `0x2A72B9A1` |

s4pi's shader list comes from Sims 3. Which shader the game expects for each archetype, and which parameters that
shader requires, are **UNVERIFIED — confirm in K1: measure the donor's MATD** in K1 and store them in the archetype template. (s4pi
lists PhongAlpha as `0xFC5FC212`, but `fnv32("PhongAlpha")` is `0xD9429C93`. Do not trust names from s4pi that the
hash does not reproduce.)

### 5.9 MTST chunk (material set, optional)

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0 | 4 | char[4] | tag `"MTST"` | |
| 4 | 4 | u32 | version | `< 0x300`: 8-byte entries. `≥ 0x300`: 12-byte entries. Wrapper default `0x200`. **UNVERIFIED — confirm in K1; copy the donor.** |
| 8 | 4 | u32 | nameHash | |
| 12 | 4 | chunk ref | default material | the MATD the game falls back to [p2g takes the first chunk ref it finds here] |
| 16 | 4 | i32 | entryCount | |
| 20 | 8 or 12 per entry | — | entries: chunk ref to a MATD, u32 state, then (version ≥ `0x300`) u32 materialVariant | |

State hashes [s4pi]: Default `0x2EA8FB98` (equals `fnv32("Default")`), Dirty `0xEEAB4327`, VeryDirty `0x2E5DF9BB`,
Burnt `0xC3867C32`, Clogged `0x257FB026`.

A mesh's material ref may point straight at a MATD; p2g handles both. **Whether the game needs an MTST for swatches
(OBJD MaterialVariant → MTST entry materialVariant) is UNVERIFIED — confirm in K1.** For K1 (one swatch), point the mesh straight at
the MATD. See Open questions.

### 5.10 K1 cube writer profile (stays inside what p2g can parse)

Plan §3.2 layer 3 runs p2g on our fixtures in CI, so the K1 cube must stay inside p2g's reader:

- MLOD version `0x02xx`. Mesh entries ≥ 48 bytes. Mesh chunk is chunk 0, `publicChunks = 1`, Private refs `0x10000000 | k`.
  This assumes each MLOD is **its own `0x01D10F34` resource** (option (b) in §5.3). If K1 shows the MLODs must be chunks
  inside the MODL resource, the MLOD is no longer chunk 0, the s4pi resolver and p2g's relative rule stop agreeing, and
  the ref rule has to be re-derived from the donor.
- VRTF elements: Position Float3 @ 0, Normal Float3 @ 12, UV set 0 Float2 @ 24; stride 32. (The format bytes come from
  s4pi's enum, whose Sims 4 numbering is UNVERIFIED — confirm in K1. Fix them from the donor in K1.)
- VBUF payload starts at byte 16, flags 0.
- IBUF with 16-bit indices, flag `0x1` (delta), one chain.
- MATD with an MTRL block whose DiffuseMap is texture/count 4 holding the key of our DST texture.
- Primitive type 3 (TriangleList). 12 triangles, 24 vertices (4 per face, so the normals stay flat).
- If K1 shows the game rejects Float3 normals or Float2 UVs, switch to the donor's formats. That change will not break
  p2g, which reads the compact formats too (see the 5.6 conflicts).

---

## 6. DST images (`0x00B2D882`): shuffled DDS

Sources: s4pi `DSTResource.cs`, `RLEResource.cs` (DDS header struct); p2g `texture.rs`; MS DDS docs. s4pi and p2g
**agree** on the shuffle.

### 6.1 Header: a standard 128-byte DDS header

| Offset | Size | Field | Value for our textures |
|---|---|---|---|
| 0 | 4 | magic `"DDS "` | |
| 4 | 4 | dwSize | 124 [MS; s4pi checks it] |
| 8 | 4 | dwFlags | CAPS `0x1` + HEIGHT `0x2` + WIDTH `0x4` + PIXELFORMAT `0x1000` (s4pi requires all four, `0x1007`), + MIPMAPCOUNT `0x20000` when there are mips, + LINEARSIZE `0x80000` [MS]. p2g writes `0xA1007`. |
| 12 | 4 | dwHeight | |
| 16 | 4 | dwWidth | |
| 20 | 4 | dwPitchOrLinearSize | bytes of the top mip level [MS] |
| 24 | 4 | dwDepth | 0 or 1 (s4pi accepts only these) |
| 28 | 4 | dwMipMapCount | ≤ 16 (s4pi limit) |
| 32 | 44 | dwReserved1[11] | 0 |
| 76 | 4 | ddspf.dwSize | 32 [MS] |
| 80 | 4 | ddspf.dwFlags | `0x4` DDPF_FOURCC [MS] |
| 84 | 4 | ddspf.dwFourCC | **`"DST1"`** (shuffled BC1) or **`"DST5"`** (shuffled BC3). `"DXT1"` or `"DXT5"` means not shuffled. |
| 88 | 20 | ddspf bit counts and masks | 0 |
| 108 | 4 | dwCaps | `0x1000` TEXTURE; add `0x8` COMPLEX and `0x400000` MIPMAP when mipmapped [MS] |
| 112 | 16 | dwCaps2–4, dwReserved2 | 0 |
| 128 | … | block data | shuffled (6.2) |

DST3 (shuffled DXT3) exists as a FourCC, but s4pi has no sample of it and refuses to import it. Do not emit it.

### 6.2 The shuffle

The block data is the normal DXT block stream for **every mip level, largest first, concatenated**. The shuffle then
splits that whole stream into planes, so the planes span all the mips at once [p2g: "planes spanning the whole mipmap
chain"; s4pi works on the whole body after byte 128]. Let `n` be the total block count:
`n = Σ over levels of ceil(max(1, W >> L) / 4) × ceil(max(1, H >> L) / 4)` [p2g `block_count`]. Mips smaller than
4 × 4 still take one whole block.

**DST1 (from an 8-byte BC1 block = 4 B endpoints `c0, c1` + 4 B color indices):**

| Plane | Starts at (body offset) | Size | Contents |
|---|---|---|---|
| 1 | 0 | 4n | each block's bytes 0–3 (`c0`, `c1`) in block order |
| 2 | 4n | 4n | each block's bytes 4–7 (color indices) |

**DST5 (from a 16-byte BC3 block = 2 B alpha endpoints + 6 B alpha indices + 4 B color endpoints + 4 B color indices):**

| Plane | Starts at | Size | Contents (BC3 block bytes) |
|---|---|---|---|
| 1 | 0 | 2n | bytes 0–1 (`alpha0`, `alpha1`) |
| 2 | 2n | 4n | bytes 8–11 (`c0`, `c1`) |
| 3 | 6n | 6n | bytes 2–7 (alpha indices) |
| 4 | 12n | 4n | bytes 12–15 (color indices) |

Note the **order**: alpha endpoints, then color endpoints, then alpha indices, then color indices. s4pi's offsets
(`0`, `size/8`, `3·size/8`, `3·size/4` for `size = 16n`) and p2g's (`0`, `2n`, `6n`, `12n`) are the same numbers.
Shuffling is a pure byte permutation, so decoding (un-shuffling) is the inverse. Test it as
`unshuffle(shuffle(x)) == x` on random bytes.

Hand-built example, a DST1 with 2 blocks: blocks `[A0 A1 A2 A3 | a0 a1 a2 a3]` and `[B0 B1 B2 B3 | b0 b1 b2 b3]`
shuffle to `A0 A1 A2 A3 B0 B1 B2 B3 a0 a1 a2 a3 b0 b1 b2 b3`.

### 6.3 BC1 / BC3 block encoding (for our encoder)

From [MS] (block sizes, BC3 alpha formula) and p2g's decoder (bit order, BC1 mode rule). The MS pages show the bit
diagrams only as images.

- **Blocks** cover 4 × 4 texels, row by row from the top-left of the image. Texel slot `s = 4·row + column` (0–15).
- **Color endpoints** `c0` and `c1` are u16 LE in RGB 5:6:5 (red in bits 15–11, green in 10–5, blue in 4–0). To expand
  to 8 bits: `r8 = round(r5·255/31)`, `g8 = round(g6·255/63)`, `b8 = round(b5·255/31)`.
- **Color indices**: a u32 LE. Texel `s` uses bits `2s … 2s+1`.
- **BC1 mode rule:** if `c0 > c1` (as u16), the palette is `{c0, c1, (2c0 + c1)/3, (c0 + 2c1)/3}`, which is opaque.
  If `c0 ≤ c1`, the palette is `{c0, c1, (c0 + c1)/2, transparent black}`. **Our encoder must always emit `c0 > c1` for
  opaque textures.** If both endpoints quantize to the same value, nudge one so `c0 > c1`, or use all-zero indices.
- **BC3**: bytes 0–1 are `alpha0` and `alpha1` (u8). Bytes 2–7 are a 48-bit LE index field; texel `s` uses bits
  `3s … 3s+2`. If `alpha0 > alpha1`, there are 6 interpolated values `((7 − i)·a0 + i·a1)/7` for i = 1…6. Otherwise
  there are 4 interpolated values `((5 − i)·a0 + i·a1)/5` for i = 1…4, plus 0 and 255 [MS formula; p2g]. Bytes 8–15 are
  a BC1 color block that is **always** read in 4-color mode (no punch-through) [p2g].
- **Normal maps** (later archetypes): Sims 4 stores X in **alpha** and Y in **green** (R, G and B carry about the same
  signal), DirectX green-down. Z is rebuilt from X and Y. So a normal map is BC3 (DST5) with X → A and Y → G [p2g
  `normal_map_to_rgb`].
- **Test plan:** encode, decode, and compare pixels within tolerance. Use p2g's DST decoder in CI as the independent
  check.

---

## 7. Thumbnails (THUM)

- **Type IDs.** s4pi's `ThumbnailResource` handler registers `0x0D338A3A`, `0x16CCF748`, `0x3BD45407`, `0x3C1AF1F2`,
  `0x3C2A8647`, `0x5B282D45`, `0xCD9DE247`, `0xE18CAEE2` and `0xE254AE6E`. LL names `0x3C2A8647` **"Buy Build
  Thumbnail"**, `0x3C1AF1F2` CAS part, `0x5B282D45` body part, `0x0D338A3A` lot preview, `0xCD9DE247` sim featured
  outfit and `0x3BD45407` sim household. s4pi `Extensions.txt` lists more `THUM .png` types (for example
  `0x0580A2B4/5/6`, `0x2653E3C8/9/A`, `0x5DE9DBA0/1/2`, `0x626F60CC/D/E`) without saying what they are for. **Buy-mode
  type = `0x3C2A8647` per LL only. UNVERIFIED — confirm in K1** against a donor's own thumbnail resource.
- **Format** [s4pi, LL "TS4 translucent JPEG"]: a JFIF (JPEG) image. When the image has transparency, at byte offset
  24 there is the 4-byte marker `"ALFA"`, then a **big-endian** i32 length, then a PNG holding the alpha mask (same width
  and height). Byte-level detail beyond that is **UNVERIFIED — confirm in K1** and deferred.
- **Linking.** The COBJ CatalogCommon `thumbnailHash` (u64) is presumably the thumbnail instance. The thumbnail's group
  and its tie to swatches (group or instance per swatch) are **UNVERIFIED — confirm in K1**.
- **Does the game make thumbnails itself? Unknown.** No fetched source states it. A web-search summary (pages not
  opened, Sims 4 Studio and EA forums) reported that the game makes catalog thumbnails for swatches into
  `localthumbcache.package` when the player views them in Buy mode. That is **reported only**. K1 decides: ship with no
  THUM; if the catalog tile is blank after viewing, encode a Three.js render.

---

## 8. Donor references: borrowing footprint, slots, rig and tuning by key

We **do not generate** FTPT, RSLT, rig or tuning. We write the donor's keys (integers measured on Tyler's PC by
`measure-donor.ts`) into our OBJD. No donor bytes are copied into our package.

| What | Where it is referenced | Value |
|---|---|---|
| Footprint (FTPT `0xD382BF57`) | OBJD `Footprint` key list (§3.3) | the donor's key, unchanged |
| Slots (RSLT `0xD3044521`) | OBJD `Slot` key list | the donor's key |
| Rig (`0x8EAF13DE`) | OBJD `Rig` key list | the donor's key |
| Object tuning (`0xB61DE6B4`) | OBJD `Tuning` (name string) **and** `TuningID` (u64 instance) | the donor's tuning name and instance |
| Model (MODL `0x01661233`) | OBJD `Model` key list | **our** MODL key |
| Light (LITE `0x03B4C61D`) | not in the OBJD property list above. **How a lamp references its light is UNVERIFIED — confirm in K1** (likely through the rig, the MODL chunks or tuning) | K1 / `3D-10` question |
| Catalog name and description | COBJ `nameHash` and `descriptionHash` → our STBL keys | generated |

**Must stay consistent when borrowing:**

1. **Slot positions vs. our mesh.** RSLT slot positions are absolute in object space. They only make sense if our mesh
   is built to the donor's envelope (plan §3.3). The `3D-3` invariant check enforces this, not the format.
2. **Rig ↔ slots.** Slots normally hang off rig bones, so borrow the **rig and the slots from the same donor**.
   (Inferred. The bone-name linkage was not read from a source; UNVERIFIED — confirm in K1.)
3. **Tuning name ↔ TuningID** must name the same tuning resource.
4. **COBJ ↔ OBJD pairing.** **UNVERIFIED — confirm in K1: no fetched source states how the game pairs a COBJ with its OBJD.** The
   common assumption (same instance ID for the pair, one pair per swatch) must be checked on a donor in K1.
5. **Swatches.** Each swatch is one OBJD + COBJ pair. The pair differs in `MaterialVariant` (OBJD string),
   `colors` / `swatchColorsSortPriority` (COBJ), and probably `catalogGroup`. Whether the MaterialVariant string
   selects an MTST entry through `fnv32(MaterialVariant)` = the entry's materialVariant is **UNVERIFIED — confirm in K1**. Phase 1
   (one swatch) can ship without MTST.
6. **Our keys never collide with the donor's.** Every generated instance is high-bit FNV-64 (§9) of a name in our own
   namespace. Donor keys appear only in the four reference lists above.

---

## 9. Hashing for instance IDs

All four implementations agree: s4pi `FNVHash.cs`, s4tk `hashing.ts`, the repo's `pack.ts`, and the shader and state
hashes that §5.8 reproduces.

- **Algorithm: FNV-1** (multiply, **then** XOR), over the **lowercased** string.
  - FNV-32: offset basis `0x811C9DC5`, prime `0x01000193`, arithmetic mod 2³².
  - FNV-64: offset basis `0xCBF29CE484222325`, prime `0x00000100000001B3`, arithmetic mod 2⁶⁴.
  - Per character: `h = (h × prime) mod 2^bits; h = h XOR code`.
- **Character units.** s4pi hashes the **ASCII bytes** of `lowercase(name)` (non-ASCII characters become `?`). s4tk and
  the repo hash **UTF-16 code units**. They agree only for ASCII, so **the compiler must restrict every hashed name to
  ASCII** and reject anything else before hashing.
- **High bit.** s4tk and the repo have an option to OR in the top bit (`0x80000000` / `0x8000000000000000`). The repo
  uses it for tuning instance IDs (`fnv64HighBit`). Using it for OBJD, COBJ, MODL, MLOD and DST instances, as the
  custom-content convention, is **UNVERIFIED — confirm in K1 (no fetched source states it)**. Recommendation: use `fnv64HighBit` for
  every generated 64-bit instance, so we stay out of the low-bit range where base-game IDs are assumed to live.
- **FNV-24** (s4pi, s4tk; not needed): `(h >> 24) XOR (h & 0xFFFFFF)` applied to FNV-32. **FNV-56** (s4tk) is the
  same idea on FNV-64. The repo's STBL instance uses its own rule instead: top byte = locale, low 56 bits = FNV-64 masked.
- **Groups** for generated resources (OBJD, COBJ, MODL, MLOD, DST, THUM): **UNVERIFIED — confirm in K1**. The repo uses `0x80000000` for
  STBL. Copy the donor's group pattern per type in K1.

---

## 10. Minimal decor object: checklist

Resources one swatch of the K1 cube needs (✓ = generated by us, ↪ = referenced by donor key):

| # | Resource | Type | Key | Links |
|---|---|---|---|---|
| 1 | ✓ OBJD | `0xC0DB5AE7` | inst = `fnv64HighBit(objName)` (pairing UNVERIFIED — confirm in K1) | Model → #3; Footprint, Slot, Rig → ↪ donor; Tuning + TuningID → ↪ donor tuning; MaterialVariant |
| 2 | ✓ COBJ | `0x319E4F1D` | inst = same as OBJD? (UNVERIFIED — confirm in K1) | nameHash/descHash → #6 keys; colors; price; tags; donor-copied version, aural and placement fields |
| 3 | ✓ MODL | `0x01661233` | inst = `fnv64HighBit(modelName)` | LOD entries → MLOD(s) (#4; internal or external, UNVERIFIED — confirm in K1) |
| 4 | ✓ MLOD ×3 (LOD0–2), each its own resource (the §5.10 profile needs this; chunks inside #3 would change the ref rule) | `0x01D10F34` | same instance as the MODL? (p2g hint, UNVERIFIED — confirm in K1) | chunks: MLOD (chunk 0), VRTF, VBUF, IBUF, MATD |
| 5 | ✓ DST image (diffuse) | `0x00B2D882` | inst = `fnv64HighBit(texName)` | referenced from the MATD DiffuseMap key |
| 6 | ✓ STBL | `0x220557DA` | `stblInstanceId(...)` | name and description strings |
| 7 | (deferred) THUM | `0x3C2A8647`? | — | COBJ thumbnailHash (§7) |
| 8 | ↪ FTPT, RSLT, rig, object tuning | — | donor keys only | not in our package |

**Validation before writing** (plan §3.2 layer 2): every chunk ref resolves to a chunk with the expected tag; every
mesh's `streamOffset + vertexCount × stride ≤ VBUF payload`; `startIndex + 3 × primitiveCount ≤ index count`; every
index `< vertexCount`; bounds contain every vertex; the MATD texture key is a DST resource in our package; every OBJD
key is either in our package or on the archetype's donor list; vertex count per LOD ≤ 65 535; all hashed names are ASCII.

---

## 11. Open questions for K1 (owner-run donor measurement and the golden-cube test)

1. **VRTF format codes for Sims 4** (§5.5): read each element's width from a donor's offset gaps and map the format bytes.
   **Blocks the encoder.**
2. **Versions** to copy from the donor: RCOL, MODL (and its 20 opaque bytes), MLOD, VRTF, VBUF, IBUF, MATD, MTST, COBJ
   (top level and commonBlockVersion), aural versions. All the numbers in this doc are wrapper defaults.
3. **Chunk-ref rule** (§5.2): check on a donor that `0x1000000N` from chunk 0 with `publicChunks = 1` lands on chunk N.
4. **Chunk key group and instance** inside RCOLs.
5. **MODL → MLOD:** internal chunks or external resources? Do the MLOD resources share the MODL instance, and with which
   groups? What are the Sims 4 LOD ids and the min/max switch distances?
6. **Vertex formats the game accepts:** Float3 normals and Float2 UVs, or only the compact forms? If compact, which byte
   order and scale does the 4-byte normal use (p2g vs s4pi, §5.6)? Is UVScales applied?
7. **Coordinates:** Y-up, top-left UV, and front-face winding.
8. **IBUF:** must the indices be delta-encoded?
9. **MATD:** MTRL or MTNF tag; unknown1–3; shader hash and required parameters per archetype.
10. **MTST:** needed at all? How does OBJD MaterialVariant map to MTST entries for swatches?
11. **OBJD:** the required property set; TuningID byte order; Unknown1–4 and ThumbnailGeometryState values.
12. **COBJ ↔ OBJD pairing rule**, catalogGroup meaning, and the full COBJ round-trip (the layout is single-sourced).
13. **Groups and high bit** for every generated type.
14. **THUM:** does the game generate it, the Buy/Build type ID, and how it links to a swatch.
15. **Lamp light:** where the LITE reference lives (`3D-10`).

---

## 12. License note

- **MIT sources** (p2g, s4tk models and hashing, LL): facts and layouts are taken from them. p2g is also run in CI as an
  independent parser at a pinned commit (plan §3.2). Its GitHub license field says `NOASSERTION`, but its LICENSE file
  is MIT. Even so, no code from these sources is pasted into the repo.
- **GPL-3 source** (s4pi / s4pe, both forks): **read for format facts only.** This doc quotes no s4pi code and ports
  none. Layouts are restated in tables in our own words. Builders must not open s4pi.
- **Unlicensed source** (`sims4toolkit/binary-templates`): treated like GPL. Facts only; the template is not reproduced.
- **Microsoft Learn**: public format docs (DDS header, BC1/BC3).
- **No EA bytes.** This doc contains no hex dumps from game files. The two byte examples (§3.3, §6.2) were built by
  hand. Tests use only our own fixtures. Donor measurement on Tyler's PC (`measure-donor.ts`) returns numbers (keys,
  versions, offsets, sizes), never resource bytes, and none of it is committed as raw data.
