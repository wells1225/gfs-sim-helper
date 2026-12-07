# v0.10.0 Live Checks on Tylers_PC (§9)

*Recorded 2026-12-06 for the Live checks PR (`fix/v0100-measured`). The numbers below were measured read-only on
`Tylers_PC` and handed to this PR by the orchestrating thread. This PR records them, sets the bands from them, and adds
the L-P7 test. It did not re-run the measurements.*

Plan: [`docs/plan/v0.10.0-cc-perf-and-townie-fixer.md`](../plan/v0.10.0-cc-perf-and-townie-fixer.md) (§5.1.4 bands,
§8 Live checks row, §9 steps).

## Setup

| Item | Value |
|---|---|
| Machine | `Tylers_PC` (Windows 11) |
| Game | The Sims 4 `1.130.60.1030`, EA App install at `C:\Program Files\EA Games\The Sims 4` (read only) |
| Packages in the install | 629 |
| Files measured | Base `ClientFullBuild0..8`, base deltas `ClientDeltaBuild0..8`, and 117 pack delta packages |
| Her Documents folder | Never opened for writing (§9) |
| Real third-party CC | None on `Tylers_PC` |

"Base" means `ClientFullBuild*`, "base deltas" means `ClientDeltaBuild*`, and "pack deltas" means the 117 pack delta
packages.

## Status at a glance

| Step | Result | Status |
|---|---|---|
| L-P1 | MLOD/MODL prefix readers match the full decoders, 0 mismatches | Measured on EA files |
| L-P2 | 107,592 / 107,592 EA GEOMs pass the header walk | Measured on EA files |
| L-P3 | RLES, LRLE 100%; RLE2 99.97%; DST matches `decodeDst` wherever it decodes | Measured on EA files |
| L-P4 | EA p99 / max table below; bands set from it | Measured on EA files; bands set (Tyler, T3/A2) |
| L-P5 | 100% zlib in EA files and the 4 K1 packages | Measured on EA files and K1 packages only, not on real third-party CC (none exists on `Tylers_PC`) |
| L-P6 | Time and memory with the check on vs off | Measured on the fixture, the K1 packages and 2,002 synthetic copies, not on 2,000 real CC files |
| L-P7 | `test/e2e/live/v010-cc-perf.spec.ts` | **Pending.** The test is skipped until `CC_PERF_READY` flips in the Release PR |
| L-T1, L-T3, L-T4 | EA CASPs only (Pillar 2 deferred, A1) | Measured on EA files; L-T2 and later not run |

## Pillar 1: CC performance check

### L-P1: MLOD and MODL prefix readers vs full decoders

| Resource | Base | Base deltas | Pack deltas | Total matched |
|---|---:|---:|---:|---:|
| MLOD | 10,858 | 18,660 | 21,701 | **51,219 / 51,219** |
| MODL | 5,465 | 9,294 | 10,893 | **25,652 / 25,652** |

- 0 mismatches between the prefix readers and the full decoders.
- 232 zero-length MODLs were unread by both the prefix reader and the full decoder.
- 1,286 MLODs and 253 MODLs matched on truncated, bounded prefixes.

### L-P2: GEOM header walk

- **107,592 / 107,592** EA GEOMs passed the self-check, with 0 failures: 7,164 v`0x0C` (base) and 100,428 v`0x0F`
  (deltas).
- When decompressed, 100% landed exactly on the face table (`01 00 00 00 | 02 | <faceCount>`), where the walk says
  the vertex block ends.
- The `embeddedId = 0` branch had no EA coverage. It is tested only by the fixture tests.

### L-P3: Picture sizes

| Kind | Matched | Notes |
|---|---:|---|
| RLES | 2,357 / 2,357 (100%) | |
| LRLE | 6,205 / 6,205 (100%) | 9 rising mip offsets checked |
| RLE2 | 32,389 / 32,398 (99.97%) | The 9 others carry `L8  ` |
| DST | 56,954 / 74,333 | 18,985 / 18,985 matched `decodeDst`. 7,214 non-power-of-two UI art DSTs are skipped on purpose. 10,165 uncompressed, DXT3 or DST3 UI art DSTs are rejected by `decodeDst` too |

### L-P4: EA's own distribution

| Measure | Base p99 | Base max | Base deltas p99 | Base deltas max | Pack deltas p99 | Pack deltas max |
|---|---:|---:|---:|---:|---:|---:|
| CAS mesh points (GEOM) | 2,684 | 5,508 | 3,638 | 9,468 | 3,908 | **13,578** |
| Object triangles | 4,076 | 17,515 | 5,008 | 45,057 | 18,398 | **54,475** |
| Picture pixels (w × h) | 2,097,152 | 4,194,304 | 2,097,152 | **16,777,216** | 4,194,304 | 8,388,608 |

- Pack deltas also hold 1 unlinked world MLOD with 373,890 triangles. No MODL links it, so it is not a Build/Buy
  object, and it is outside the object-triangle claim below.
- Base-game pictures: 0 heavy under the bands below (max 4,194,304 = 2048 × 2048, not above it).

**Bands set in `src/main/ccinspector/perf/bands.ts` (Tyler's T3/A2 decision):**

| Measure | Heavy | Very heavy | EA items heavy? |
|---|---|---|---|
| CAS mesh points | ≥ 20,000 | ≥ 50,000 | **None.** EA max 13,578 |
| Object triangles | ≥ 60,000 | ≥ 150,000 | **None.** EA Build/Buy max 54,475 (was 25,000 / 75,000, which would have flagged EA objects) |
| Picture pixels | > 4,194,304 (above 2048 × 2048) | > 16,777,216 (above 4096 × 4096) | **Yes, by choice.** See below |

**Pictures do not meet §5.1.4's "zero EA items heavy" rule.** EA's own pictures reach 16,777,216 pixels in the base
deltas and 8,388,608 in the pack deltas, both above the heavy limit. Tyler kept these limits on purpose so that 4K CC
textures get a warning (decision A2). How many EA pictures are above 2048 × 2048 was not counted. CAS mesh points and
object triangles do meet the rule.

### L-P5: Compression share

- 100% of the EA resources measured, and all 4 K1 packages in the scratch `Mods/`, were zlib (`0x5A42`).
- 0 RefPack and 0 streamable.
- There is no real third-party CC on `Tylers_PC`, so §9's "share of real CC" is not measured yet.

### L-P6: Build time and peak memory, check off vs on

| Input | Off | On | Notes |
|---|---|---|---|
| `v010-cc-perf` fixture (10 files) | 8.7 ms / 88 MB | 11.9 ms / 91 MB | |
| 4 K1 packages + real EA index | 406 ms / 480 MB | 411 ms / 500 MB | |
| 2,002 synthetic copies | 291 ms / 115 MB | 598 ms / 120 MB | `partial: false`, exact counts: 858 heavy, 429 very heavy |

The 2,002 files are synthetic copies, not 2,000 real CC files as §9 asks.

### L-P7: Filter, sort, Set aside → Undo in the app

- `test/e2e/live/v010-cc-perf.spec.ts` covers it on a scratch copy of the `v010-cc-perf` fixture:
  - the "Heavy files" and "Very heavy files" chips and the "Heaviest first" toggle,
  - the Heavy / Very heavy badges and the detail readout, with zero banned words,
  - Set aside a heavy file, then Undo in History, then the tree is byte for byte as before.
- It is skipped while `CC_PERF_READY` is false, so it runs on Windows CI once the Release PR flips the flag. It still
  needs installed-app verification on `Tylers_PC`.

## Pillar 2: Townie fixer (deferred, Tyler's A1)

### L-T1, L-T3, L-T4: EA CASPs

- **114,922** EA CASPs: 7,069 v`0x1A` and 107,853 v`0x34`.
- 100% have `presetCount === 0` (L-T4).
- 100% give `decodeCaspMeta === 'full'`.
- 100% walked cleanly to offset 14, preceded by the empty-string hash `c5 9d 1c 81`.
- v`0x34` bit frequencies at +14: `0x04` 80.7%, `0x20` 54.6%, `0x40` 2.2% (`0x40` is 0% in v`0x1A`). +15 looks
  like a second flag byte.

Sims 4 Studio is not installed and no real CC exists on `Tylers_PC`, so L-T2 (needs T1) and L-T9 (T2, Tyler only)
cannot run. Until they do:

- `SHIPPED_TOWNIE_FLAGS` stays `[]`.
- `TOWNIE_FIXER_READY` stays `false`.
