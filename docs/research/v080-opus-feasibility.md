# v0.8.0 Technical & Codebase Feasibility Research (Opus)

*Prepared 2026-12-03 by Opus (`claude-opus-5-5`) on `main` (`13bd43d`, right after `v0.7.0` Theme Packs shipped).*

## Recommendation

**Build Pillar A (Visual CC Browser & Read-Only Tray/Sim/Lot CC Inspector) as the core of `v0.8.0`.** Defer Pillar B (wallpapers/floors/slot furniture) and Pillar C (CAS Creator) to later releases.

- Pillar A never writes to `Tray/` or `Saves/`.
- It reuses the existing `disable-group` and `set-aside-files` safety flow (backup first, one-click Undo in History) and needs no new write-gate verdict or `ActionKind`.
- Live-game risk is very low because nothing new is injected into the game.

## 1. Existing Codebase Foundations

- **`src/main/inventory/dbpf.ts`**: index-only DBPF 2.1 reader via `openForRead`. Handles every `indexFlags` variant (`0..7`) without loading whole packages into memory, and validates every resource offset/size against file length.
- **`src/main/studio3d/package/decode.ts`**: full-file decoder for uncompressed and zlib (`0x5A42`) resources (`indexFlags = 0` only). Decodes `OBJD`, `COBJ`, `STBL`, `MODL`/`MLOD`/`MATD`/`MTST`, `DST` (including BC1/BC3 decode), and `LITE`.
- **`src/main/safety/gate.ts`**: already refuses any write in or under `saves/` or `Tray/` (links included), except restoring a save copy as a new slot. `disable-group` and `set-aside-files` already exist with mandatory backup and Undo.

## 2. Pillar A: Visual CC Browser & Read-Only Tray/Sim/Lot CC Inspector

### How Tray files store CC
- Each Library item is a set of files named `0x<type>!0x<instance>.<ext>`:
  - Household: `.trayitem` + `.householdbinary` + `.hhi` + one `.sgi` per Sim.
  - Lot: `.trayitem` + `.blueprint` + `.bpi`; Room: `.trayitem` + `.room` + `.rmi`.
- `.trayitem` and `.householdbinary` are protobuf (see [sims4-tray-downgrader](https://github.com/JaxsonDyer/sims4-tray-downgrader), [Sims4ModSieve #12](https://github.com/stella-wood/Sims4ModSieve/issues/12)).
- `.householdbinary` lists outfit `CASP` instance IDs (uint64/varint), plus skin tone / sculpt IDs.
- `.blueprint` / `.room` reference `OBJD` / `COBJ` and wall/floor (`CWAL`/`CFLR`) IDs. (Note: whether `.blueprint` wraps lot data in an extra binary header/layer needs a quick read-only verification on real `Tray/` files before flipping the ready flag.)
- `.hhi`, `.sgi`, `.bpi`, `.rmi` hold JPEG/PNG thumbnail bytes behind a small EA header.

### Reading CC names, metadata, and thumbnails safely at scale (10k+ files)
- **Selective range-based reader:** read only the DBPF index via `openForRead`, then fetch only needed resource types (`CASP` `0x034AEECB`, `COBJ` `0x319E4F1D`, `OBJD` `0xC0DB5AE7`, `STBL` `0x220557DA`, thumbnails `0x3C1AF1F2` CAS / `0x3C2A8647` BB / `0x5B282D45` generic) by byte offset. Never read whole multi-hundred-MB packages into RAM.
- **Decompression:** support uncompressed (`0x0000`), zlib (`0x5A42`), and **RefPack / QFS (`0xFFFF`)** (common in older CC and EA files), with a strict per-resource decompressed cap (e.g., 8 MiB, far lower than `decode.ts`'s 128 MiB).
- **Minimal CASP header decoder:** parse version, name / STBL hash, body type, swatch colors, and TGI key table (`GEOM` `0x015A1849`, `RLE2`/`LRLE` textures).
- **Thumbnail fallback order:**
  1. Embedded `THUM` (`0x3C1AF1F2` / `0x3C2A8647` / `0x5B282D45` — JPEG, optionally with `ALFA` PNG alpha mask).
  2. Read-only lookup in `localthumbcache.package` by resource instance ID.
  3. Clean category placeholder in UI (optional diffuse texture fallback if cheap and bounded).
- **Memory discipline:** at most 2 workers, bounded thumbnail cache / size cap, virtualized or paged grid in the renderer.

### Static broken-CC checks & honest "Not in Library" wording
- **Broken/unreadable package:** corrupt header/index/compression/truncated resource.
- **Missing mesh dependency:** `CASP` referencing a `GEOM` (`0x015A1849`) or `OBJD` referencing a `MODL`/`MLOD` not found in any `Mods/` package and not found in the EA game-install key index (when the game install is available).
- **Duplicate/overriding resource keys:** two distinct `.package` files defining the same key — presented neutrally since default replacements intentionally override keys.
- **"Not used in your Library (Tray)":** NEVER claim "unused in your game" because active `Saves/` may reference CC never saved to `Tray/`, and recolors depend on meshes while script mods/overrides are never listed in `Tray/`. Only offer "not in saved Library (Tray)" filtering for CAS/Build-Buy items not referenced by another CC item, with clear plain-language copy explaining that active saves are not checked.

### Gate implications
- **No new write path or `ActionKind`:** reuses `disable-group` and `set-aside-files` through `ctx.safety.runAction` (backup first, Undo in History).
- **No new allow/deny verdict code for Fable.**
- Tests enforce that `Tray/` and `localthumbcache.package` are read strictly via `openForRead` / read-only `fs`, and all disable/set-aside actions go through the existing safety gate.

## 3. Comparative Matrix (Pillars A, B, C)

| Dimension | A: CC Browser & Tray Inspector | B1: Wallpapers & Floors | B2: Slot Furniture | C: CAS Creator |
|---|---|---|---|---|
| Player impact (X + non-X backed) | **High** (top documented pain point) | Medium (thin demand) | Medium (thin demand) | High (patch-fragile) |
| New binary encoders | None (read-only) | `CWAL`, `CFLR`, standalone `MATD` | None (new donors) | `CASP`, `LRLE`/`RLE2` |
| New decoders | RefPack, range reader, CASP header, Tray protobuf | — | — | `CASP`, `LRLE` |
| Live-game crash risk | **Very low** | Low–medium | Medium–high | **High** |
| Patch fragility | Medium (protobuf fields, fail-soft) | Medium | Low | **High** (CASP versions) |
| Gate / Fable verdict work | **None new** | New contract + admit rules | Donor checks | Full new `admitCasPart` |
| Live `Tylers_PC` spikes needed | Light (verify real `Tray/` & `localthumbcache` before enabling flag) | Moderate (donors + boot) | Per-donor in-lot | Heavy |
| **v0.8.0 Rank** | **#1 (Selected)** | #2 (Defer) | #3 (Defer) | #4 (Defer) |

## 4. Open Live-PC Checks Before Enabling `CC_INSPECTOR_READY`

1. Verify real `Tray/` protobuf field numbers for `.trayitem`, `.householdbinary`, `.blueprint`, `.room` and header framing for `.hhi`/`.sgi`/`.bpi`/`.rmi` on a real Sims 4 `1.130` Library (read-only).
2. Verify `localthumbcache.package` resource key layout against real CC instance IDs (read-only).
3. Measure compression distribution (`0x0000` / `0x5A42` / `0xFFFF`) and scan memory/latency on a real multi-thousand-package `Mods/` folder.
4. Decide with Tyler whether a future release (`v0.8.1` / `v0.9.0`) should optionally read `Saves/*.save` read-only for full save-aware "unused CC" detection.

## 5. Doc/Code Discrepancies Observed (Reported, Not Edited)

- `docs/research/studio3d-formats.md` §7 still marks thumbnails unverified/deferred even though `v070-spikes.md` §1.4 D measured `0x3C2A8647` and Gate 3 showed auto-generated catalog thumbnails.
- `AGENTS.md` heading "Checks (this Mac runs out of memory)" still says Mac though this environment is `tyler-M8` (the 2-worker cap still applies).

## Sources
- [JaxsonDyer/sims4-tray-downgrader](https://github.com/JaxsonDyer/sims4-tray-downgrader)
- [Sims4ModSieve issue #12](https://github.com/stella-wood/Sims4ModSieve/issues/12)
- [Sims 4 Viewer (Nexus)](https://www.nexusmods.com/thesims4/mods/6948)
- [S4 CAS Tools (MTS)](https://modthesims.info/d/582348)
- [S4S: convert LRLE thread](https://sims4studio.com/thread/22909/convert-lrle-resource-editable-image)
- [sims4toolkit/images](https://github.com/sims4toolkit/images)
- [S4S: creating walls thread](https://sims4studio.com/thread/127/?page=1)
- [fileinfo .householdbinary](https://www.fileinfo.com/extension/householdbinary)
