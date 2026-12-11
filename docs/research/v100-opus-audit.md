# Sims Helper v1.0.0: codebase audit and big-release feasibility (Opus)

*Prepared 2026-12-07/08 by Opus (`claude-opus-5-5`), read-only, on `main` at `ae47071` (`v0.10.0`). No repo file was
edited, and nothing was built or tested. `git status` was clean before and after.*

**Line references.** These were confirmed with `grep -n`:

- `ipc.ts:236-352`, `gate.ts:59` (WRITE_ZONES), `:71` (READ_ZONES), `:83` (GUARDED_ZONES), `:97`, `:232-234`
- `App.tsx:198` (navItems), `:231`, `:290`
- `Welcome.tsx:39`, `corebundle.ts:6-9,16,138`, `ccv2.ts:6-7,15-20`, `wire.ts:10-13`
- `ports.ts:77,186,360,400`, `fixes/handlers.ts:94`, `links.ts:27-65`, `model.ts:392-397`

Other ranges taken from unnumbered prints (`App.tsx` banners and route list, `Start.tsx`, `nav.tsx`) are approximate,
to within a few lines.

**Evidence tags.** Every claim carries one:

- `[code]` with a `file:line` reference
- `[doc]` for a repo document
- `[X]` for an X post or opinion, through the repo's Grok research
- `[unverified]` for something from memory that no repo source checks

---

## 0. Executive summary

- **`v0.10.0` is broad and its safety core is solid.**
  - It has 27 main-process modules (about 70k lines without tests) and 230 test files.
  - One write gate, a journal with Undo, crash recovery, verified backups, and 14 readiness flags. 12 are on; the 2
    off are `SHARE_READY` and `TOWNIE_FIXER_READY`.
- **What it lacks is cohesion, not capability:**
  - 11 top-level nav buttons in one wrapping row.
  - Three separate "make something" entries.
  - A check-up results page that stacks about 15 cards.
  - Patch Day can't be reached from the nav.
  - Most screens need a check-up run in this session first.
  - The Mods list renders every group without paging.
  - Two features are built but off: Share saves (stubs that throw) and the Townie Fixer.
- **Recommended v1.0.0:** one "true 1.0" release.
  1. **G**, UX unification and big-library hardening, as the spine. Zero Fable lines.
  2. **A-lite**, a unified Patch Day flow (Patch Day checklist) built from the pieces already shipped. Zero Fable lines.
  3. **C-lite**, a CC cleanup suite: chunked batch Set Aside, plus content-duplicate and orphan-recolor views. A
     texture-format flag waits for a live check. Zero Fable lines with one Undo per chunk of 50. "One Undo for the
     whole batch" needs a new `JournalOrigin`, which is a shared-contract change and probably not a Fable line (§2 C).
  4. **A release gate** that pays the open live-check debts and runs an Astra deep review.
- **What to leave out of 1.0, and why:**
  - **Defer:** B (`.save` reading, no repo research), D (a picked export folder needs a new gate zone, Fable), the physical part of E (it moves files and changes group ids), and Share saves (Fable's decide/receive lines and a gate change).
  - **Finish if the dependency lands:** Townie Fixer, only if Tyler can do T1/T2 in time.

---

## 1. Current state of Sims Helper (`v0.10.0` at `ae47071`)

### 1.1 Shell and navigation

- **Routes:** 25 in `src/renderer/nav.tsx:3-28` `[code]`. Navigation is a single `useState` with no history or back
  stack (`nav.tsx:43-46`) `[code]`.
- **Top-level nav:** built in `src/renderer/App.tsx:198-214` `[code]`. With today's flags it shows **11 buttons**:

  | # | Label | Screen | Flag |
  |---|---|---|---|
  | 1 | Check-up | check-up | always |
  | 2 | Your mods | mods | `FIXES_READY` true |
  | 3 | History | history | `FIXES_READY` true |
  | 4 | Save copies | save-copies | `SAVE_COPIES_READY` true |
  | – | Share saves | share | **`SHARE_READY` false** (`src/renderer/share/feature.ts`) |
  | 5 | Make a mod | mod-maker | `MAKER_READY` true |
  | 6 | Make furniture | studio3d | `STUDIO3D_READY` true (`model.ts:983`) |
  | 7 | Theme Packs | theme-packs | `THEMEPACK_READY` true (`model.ts:1215`) |
  | 8 | Custom content | cc-inspector | `CC_INSPECTOR_READY` true (`model.ts:1286`) |
  | 9 | Play sets | play-sets | `PLAY_SETS_READY` true (`corebundle.ts:9`) |
  | 10 | Ask Tyler for a mod | ask-tyler | `REQUESTS_READY` true |
  | 11 | About | about | always |

- **Not in the nav:**
  - `patch-day`: reachable only from the What-happened link (`WhatHappened.tsx:128`), the PatchGuard banner
    (`PatchGuardBanner.tsx:65`) and the Play button (`PlayButton.tsx:39`).
  - `fifty-fifty`, `ask-for-help`, `key-setup` (also Ctrl+Shift+K, `App.tsx:195`), `send-to-tyler`, `pick-folder`
    and the share sub-routes.

  `[code]`
- **Banners stacked above every screen:** Update, PatchGuard, PlaySets, Share, RecoveryNotice and Resume
  (`App.tsx:277-283`) `[code]`.
- **Header layout:** the header is `max-w-3xl` with `flex-wrap` nav (`App.tsx:231`), so 11 buttons wrap onto two
  or three rows at normal window widths `[code, layout inferred]`.

### 1.2 First run and check-up flow

- **Startup routing:** `Start` sends her to `welcome` (first run), `what-happened` (folder known) or `pick-folder`
  (`screens/Start.tsx:16-36`) `[code]`.
- **Welcome:** three bullets and one button (`screens/Welcome.tsx`). There is no tour of the 11 sections `[code]`.
- **What happened?** Eight symptom choices (`WhatHappened.tsx:28-75`), then the check-up `[code]`.
- **Check-up results** stack, in order (`screens/CheckUp.tsx:390-494`) `[code]`:
  - verdict Alert, CoverageNotice, PlaySetsHomeCard, CulpritSlot, ScriptSafetySlot, EaErrorLookup,
    ExceptionVerdictCard, AutoFixPanel, ChangesCard
  - findings grouped by severity
  - ModStatusCard, RecentErrorsCard, the one-save Alert, FiftyEntry, AskEntry, SendCard

  That is about 15 card types on one scrolling page.
- **Session-scoped scan:** many screens refuse or show "Run a check-up first" without a check-up from this session.
  The scan is held per app session in the renderer and in main (main answers `no-scan` and validates `scanId`), and
  is not persisted. CC snapshots have no disk cache (v0.8.0 plan §1) `[code + doc]`. Screens affected:
  - Mods (`fixes/ModsScreen.tsx:416`), the CC Inspector (`'no-scan'`, `CcInspectorScreen.tsx:344`), Ask for help
    (`assist/AskScreen.tsx:74`), and Play Sets (every call takes a `scanId`, `playsets/index.tsx:135,243`).
  - Save copies needs the game folder known (`savecopies/words.ts:42`), not a session scan.

### 1.3 Readiness flags (all in code)

| Flag | Value | Where |
|---|---|---|
| `FIXES_READY` | true | `src/renderer/fixes/feature.ts` |
| `MAKER_READY` | true | `src/renderer/maker/feature.ts` |
| `REQUESTS_READY` | true | `src/renderer/requests/feature.ts` |
| `SAVE_COPIES_READY` | true | `src/renderer/savecopies/feature.ts` |
| **`SHARE_READY`** | **false** | `src/renderer/share/feature.ts` |
| `STUDIO3D_READY` | true | `src/shared/model.ts:983` |
| `THEMEPACK_READY` | true | `src/shared/model.ts:1215` |
| `CC_INSPECTOR_READY` | true | `src/shared/model.ts:1286` |
| `CULPRIT_READY`, `SCRIPT_SAFETY_READY`, `SAVE_SAFETY_READY`, `PLAY_SETS_READY` | true | `src/shared/corebundle.ts:6-9` |
| `CC_PERF_READY` | true | `src/shared/ccv2.ts:6` |
| **`TOWNIE_FIXER_READY`** | **false** (and `SHIPPED_TOWNIE_FLAGS = []`) | `src/shared/ccv2.ts:7`, `src/main/towniefixer/casp-flags.ts` |

**IPC surface:** 115 invoke channels in `INVOKE_CHANNELS`, `src/shared/ipc.ts:236-352` (counted with awk) `[code]`. Two blocks are dead today:

- the 16 `share:*` channels, whose `createShare` stubs throw "not implemented" (`src/main/share/index.ts`); `decide.ts`
  is `export {}`
- the 4 `towniefix:*` channels, which answer `not-ready`

### 1.4 Architectural foundations

| Foundation | Where | State |
|---|---|---|
| **Write gate** | `src/main/safety/gate.ts` (1,457 lines). Zones `forbidden`, `mods`, `resource-cfg`, `caches`, `options`, `app-data`, `addon`, `report`, `mod-folder`, `sims-other` (`gate.ts:16-27`). Per-op zone table `WRITE_ZONES` (`gate.ts:59-70`). `saves`/`tray` forbidden except `Slot_0xxxxxxx.save` new-slot (`gate.ts:90-99`). Guarded zones need the game closed and a verified backup (`gate.ts:83`, `1061-1063`) | Solid; Fable-owned |
| **Journal / Undo / Recovery** | `safety/actions.ts` (`runAction`, `revert`, `inspect`), `journal.ts`, `prune.ts` (`isValidJournalEntry`). Start-up recovery via `journal:recovery` (`App.tsx:149-163`) | Solid; v0.10.0 added the `swap` same-path pair (amendment B7) |
| **Backup** | `safety/backup.ts`, `manifest.ts`, `prune.ts`; perf baseline `safety/perf-baseline.json` (`windowsBigBackupMs` 9,446) | Shipped |
| **50/50** | `src/main/fiftyfifty/` (state machine), `ResumeBanner` | Shipped |
| **Rules engine** | `src/main/rules/rules.ts` with 21 `RuleId`s (`model.ts:155-176`), including `duplicate-files` (hash-exact, `rules.ts:265`), `known-ui-mod`, `missing-dependency`, `script-too-deep`, `culprit-package`, `risky-script`, `cloud-only-files`, `ea-launch-error`; exception verdict `rules/verdict.ts` | Shipped |
| **Logs** | `src/main/logs/`: `lastException*.txt`, `lastUIException*.txt`, `lastCrash*.txt`, `BE-ExceptionReport*.html`, MCCC subfolders up to 2 deep (`logs/read-logs.ts:20-36`) | Shipped |
| **Mod Status catalog** | `src/main/modstatus/catalog.ts`: **20** curated entries. **Strictly local**: `checkModStatus` makes zero network calls, and `includeOnline` is "accepted and ignored" (`modstatus/index.ts`, `handlers.ts:27`). The `'scarlets-realm'` source value in `ModStatusEntry` is never produced (`model.ts:870-889`) | Shipped, local heuristics only |
| **CurseForge awareness** | Reads `AddonGameInstance.json` locally: `addonId`, `fileId`, `fileDate`, `fileNameOnDisk`, `moduleNames` (`inventory/curseforge.ts`, `model.ts:94-101`). No API | Shipped |
| **Patch Guard** | `src/main/patchguard/` (watch, play, waiting); `PlayButton`, `PatchGuardBanner`, `PatchDayScreen` (1,025 lines, "Patch-day script check") | Shipped, but outside the nav |
| **Save Safety** | `src/main/savesafety/`: before-play copy, OneDrive online-only check, `.ver` count, EA `85262c58`. Reads only `readdir`/`stat` of `Slot_*.save`, never contents (`before-play.ts:58`) | Shipped |
| **Save copies** | `src/main/savecopies/`: copies of Saves and Tray to `saveCopiesDir`; put back as a new slot | Shipped |
| **Script Safety** | `src/main/scriptsafety/`: read-only zip peek and stray-program detection | Shipped |
| **Play Sets** | `src/main/playsets/` (`guard.ts` by Fable): move-to-holding only; "Play without mods today" | Shipped |
| **CC Inspector + Perf** | `src/main/ccinspector/` (5,155 lines): range DBPF reader, RefPack, CASP/COBJ/OBJD/STBL decoders, thumbnails, schema-free Tray protobuf walker (`tray/wire.ts`), EA key index, health (`broken-package`, `missing-mesh`, `shared-key`), "not in Library" filter. Perf bands in `perf/bands.ts`. In-memory only | Shipped |
| **Townie Fixer** | `src/main/towniefixer/` (2,857 lines): engine, verify, service, card; empty flag table | Built, **gated off** |
| **3D Creator** | `src/main/studio3d/` (74 files, 24,993 lines): sandbox-run, Blender, local AI tiers, photo mode, builder. Roadmap folders 3D-9 to 3D-13 exist (`package/swatch.ts`, `package/templates/`, `local/`, `renderer/studio3d/{photo,builder}`) | Shipped |
| **Theme Packs** | `src/main/themepack/` (5,350 lines), paid AI planning | Shipped |
| **Mod Maker** | `src/main/maker/` (7,587 lines), paid AI, Fable's validator and budget | Shipped |
| **Ask Tyler / relay** | `src/main/requests/`, `relay/` | Shipped |
| **Auto-Update** | `src/main/update/` + `electron-updater`, GitHub Releases (`electron-builder.yml` `publish: github`) | Shipped |
| **Installer** | NSIS assisted, `forceCodeSigning: false` (unsigned, so SmartScreen warns) | Shipped |

### 1.5 Why `v0.10.0` does not yet feel like 1.0

**UX, nav and cohesion**

1. **11 top-level buttons** in a wrapping row (`App.tsx:198-214`), which is a lot for a non-technical player.
   - Three are "make something": Make a mod, Make furniture, Theme Packs.
   - Two cover saves (Save copies, and Share when it ships).
   - Two are about "what's in my folder" (Your mods, Custom content).
2. **No Patch Day home.** The most-cited player pain (`grok-player-needs-x.md` #1 `[X]`) has a 1,025-line screen that
   is reachable only from a banner, the Play button and one link `[code]`. Mod status (`ModStatusCard`) sits on the
   check-up page. Patch Day ("Waiting on") is separate. The before-play copy is a third surface.
3. **The check-up page is about 15 stacked cards** (`CheckUp.tsx:390-494`). It has no tabs and no "what to do first"
   summary beyond the verdict line `[code]`.
4. **The symptom gate.** Every session starts at "What happened?". Nothing like a "Today" dashboard shows health, the
   last fix, pending Undo, a new game version and waiting-on mods at a glance.
5. **No back button or breadcrumb.** The nav is plain state (`nav.tsx:43-46`), so sub-flows (share setup, ask-tyler
   setup, 50/50) depend on in-screen buttons.
6. **Six banners can stack** above content (`App.tsx:277-283`), with no priority or limit.
7. **The footer still carries a PR note.** `App.tsx:290` has the comment "PR 14 changes this line again when Share saves
   lands". Its text promises "saves... never overwritten", which Share would change.

**Onboarding**

8. **Welcome is one card** (`Welcome.tsx`). There is no guided tour and no first-run "here are your sections". There
   is no setup checklist either: folder found, backup made, CurseForge seen, API key (optional), before-play copy on.
9. **Paid AI features need a key** (`key-setup`), reachable only via Ctrl+Shift+K or in-screen links. A first-run
   explanation of what is free and what costs money is missing `[code]`.
10. **For Tyler to decide, not a defect:** the welcome copy is personal ("Hi Lila! Tyler made this...",
    `Welcome.tsx:39`) and the build is unsigned. Both are fine for a single user. Whether 1.0 should be signed
    (plan.md "After v1": about $10 a month) is his call.

**Scale and performance**

11. **The Mods screen renders every row** with no paging or virtualization: `rows.map` at `ModsScreen.tsx:603` over
    `applyModsView(items, ...)` (`ModsScreen.tsx:245`). The `big` fixture has 5,000 packages and 300 scripts
    (`scripts/fixtures/specs/big.json`), and X reports 4k to 54k-file folders `[X]`. No renderer list virtualization
    exists anywhere (`grep virtual|react-window` found nothing) `[code]`.
12. **The whole `Scan` crosses IPC** (`ScanResult` includes `inventory`, `model.ts:258`), and it is re-run every
    session. Nothing persists between launches, so a 10k-mod folder pays the full inventory and CC build every time
    `[code + doc]`.
13. **Caps quietly downgrade at scale:**
    - `maxLookupPackages: 20_000` (culprit lookup becomes name-only, `corebundle.ts:16`)
    - `maxSetAsidePackages: 50` per `fix:apply` (`ccinspector.ts:79`)
    - `maxMeasured: 200_000` resources and `maxMillis: 120_000` for perf (`ccv2.ts:15-20`)

    A 1.0 should explain these limits in her words. CoverageNotice covers inventory only.
14. **Live perf evidence is synthetic or small.**
    - L-P6 ran on 2,002 synthetic copies (598 ms / 120 MB with perf on).
    - v0.8.0 L8 ran on a real but tiny Library (386 ms cold, about 377 MB peak).
    - There is no measurement on a real multi-thousand-file third-party CC folder (`docs/research/v0100-live.md`)
      `[doc]`.

**Unfinished or deferred**

15. **Share saves.** Brief, routes, 16 channels, renderer screens (21 lines in total, stubs) and the flag exist, but
    the main service throws (`src/main/share/index.ts`) and Fable's `decide.ts` is empty `[code]`.
16. **Townie Fixer** is built but off until L-T2 (needs T1, Sims 4 Studio's GUI batch fix) and L-T9 (Tyler in-game)
    (`v0.10.0 plan §9`, `v0100-live.md`) `[doc]`.
17. **No conflict scan in the UI** beyond the CC Inspector's `shared-key` health flag. plan.md "After v1" lists it
    `[doc]`.
18. **"Show in folder" for CC** was intentionally left out; it needs a Fable containment guard (v0.8.0 §1) `[doc]`.

**Open live-check debts (a release gate, separate from the pillars)** `[doc]`

- No real third-party CC measured on `Tylers_PC`: L-P5 and L-P6 are EA/K1/synthetic only (`v0100-live.md`).
- L-P7: the installed-app check on `Tylers_PC` is still owed (v0.10.0 release status).
- v0.9.0: L1, L2 and L4 (real external mod releases), a real OneDrive "Free up space" placeholder, and a real
  mid-switch process kill (v0.9.0 Status, coverage note).
- v0.8.0: lots and rooms not measured on a real `.blueprint` (v0.8.0 Status, coverage note).
- **Astra deep review was skipped** for v0.8.0 and v0.9.0 because Codex was unavailable (both plans' Status). The
  v0.10.0 doc does not record that an Astra pass ran.

---

## 2. Candidate pillars for v1.0.0

Scores run 1 to 5, where 5 is best (highest impact, cheapest, or safest).

### A. Patch-Day Mod Update Tracker and Compatibility Hub

- **Already there `[code]`:**
  - local mod status (20 signatures, `catalog.ts`) and patch age vs `gameUpdatedAt`
  - CurseForge local `fileDate`/`addonId` (`inventory/curseforge.ts`)
  - PatchGuard version watch, the "Waiting on" list and `clear-holding`
  - before-play save copy, the exception verdict, `known-ui-mod` and `missing-dependency` rules
  - the Play button stop-once
- **Missing:**
  - a single checklist ("Game updated → copy made → UI mods set aside → script libraries checked → caches cleared →
    test → re-enable")
  - nav placement
  - per-mod "open the creator / CurseForge page" from one list (partly there via `modstatus:open-link`)
  - a catalog-refresh path that needs no app release
- **Live feed: already rejected twice.**
  - plan.md "Decisions": "CurseForge API: Not in v1". The key can't ship in an `.exe`, and the terms forbid saving
    API data to disk `[doc]`.
  - v0.5.0 plan §2 re-check 8: Scarlet's Realm has no public JSON/CSV/API. Its table loads through nonce-gated
    WordPress AJAX and one edition is age-gated, so the check is strictly local `[doc]`.
  - Scraping it would be fragile and against the doc's own decision.
- **Feasible without breaking those decisions:**
  1. **A-lite (recommended).** A unified Patch Day flow from existing services. Add `curseforge.com/projects/<addonId>`
     links (the same pattern plan PR 14 already approved for missing mods) and "updated since patch" from
     `fileDate > gameUpdatedAt`.
     - **Link check:** `safeWebLink` (`src/main/share/links.ts:27-55`) accepts any https host with a dot, no
       port and no credentials. A `https://www.curseforge.com/projects/<n>` URL built in `modstatus/` passes as it
       stands, so there is **no Fable edit** `[code]`.
     - The PR 14 helpers `curseForgePage` and `placeOf` in that file are still stubs that throw
       (`links.ts:59-65`). That file is Fable-owned (plan.md PR 14), so A-lite should build its URL in `modstatus/`
       and not fill those stubs.
  2. **A signed catalog file in GitHub Releases** (the same channel as auto-update), so Tyler can mark mods
     broken/cleared between app versions. Fetching it is a new network read. Verifying its signature or hash is an
     identity check, which falls in Fable's scope; using plain HTTPS from the repo's own release avoids that.
  3. **CurseForge API (not recommended for 1.0).** Only with Tyler's personal key in safeStorage, in-memory only (ToS
     clause (e), `neon-curseforge-tools-stack.md:73-77`), with no published rate limit and 403/429 throttling `[doc]`.
     Key handling is Fable's (`key-store.ts`).
- **Gate fit:** A-lite needs zero gate changes. The set-aside, clear-caches and before-play copy actions already run
  through `runAction`.
- **Fable footprint:** none for A-lite. Small for option 2 (if signature verification is chosen). Medium for option 3
  (key-store).
- **Scores:** impact 5 (`[X]` #1 and #4), effort 4 (A-lite), safety 5.

### B. Save Health and Bloat / Corruption Inspector (read-only)

- **Already there:**
  - `Slot_*.save` name/size/mtime only (`savesafety/before-play.ts:58`)
  - the `.ver` count, the OneDrive check and EA `85262c58`
  - a DBPF index reader (`inventory/dbpf.ts`) and a range reader plus RefPack (`ccinspector/package/`)
  - a schema-free protobuf walker (`ccinspector/tray/wire.ts`) `[code]`
- **Missing:** no repo research on `.save` internals at all. `grep` over `docs/research` finds only Tray protobuf work
  and anecdotal save sizes, 18 MB to about 220 MB (`sol-save-sharing.md:10`) `[doc]`. Everything below is
  `[unverified]`:
  - the `.save` is a DBPF whose main resource is a large compressed protobuf (`SaveGameData`)
  - the schema lives in the game's Python protos, changes between patches and is mostly append-only
  - household, Sim and lot counts are reachable by field path, but the paths move
- **Read-contract impact:**
  - The gate governs writes only, so reading saves needs no gate change.
  - The repo's own read-only contracts forbid it in two places. `ccinspector/contract.test.ts:45` bans any `/saves/i`
    string, and the townie contract bans `saves|tray` (`v0.10.0 plan`, "Notes"). Save reading can't live in
    `ccinspector/` or `towniefixer/`.
  - It needs a new module, e.g. `src/main/saveinspect/`, with its own read-only contract test: no gate import, no fs
    write, only `openForRead`.
  - It also needs a contract PR to amend v0.8.0's decision "`Saves/` is never opened" (v0.8.0 §1), which Tyler
    explicitly left to himself.
- **Risks:**
  - Save files of 50–500 MB need streaming, which the range reader supports.
  - Field paths need live measurement per patch.
  - The "corruption triggers" list (rentals, excessive inventory) comes from X and forum sources with no non-X backing
    in the repo `[X/unverified]`.
  - False alarms on her one precious save would erode trust. The v0.8.0 "never a false alarm" rule applies.
- **Gate fit:** zero gate changes. **Fable footprint:** none for reading. Sensitive only if it ever offers to change a
  save, which it must not.
- **Scores:** impact 3 to 4 (`[X]` #7 says saves are lost around updates, but the ask is backups, which ship today),
  effort 2 (research-heavy), safety 4. **Not for 1.0**; make it a research spike instead (save-aware "unused CC" is
  the strongest payoff).

### C. CC Cleanup Suite (dedupe, broken recolor, DX11/format checker, batch Set Aside)

- **Already there `[code]`:**
  - `duplicate-files` (hash-exact, `rules.ts:265`)
  - CC health `missing-mesh` (an orphan recolor is exactly this), `broken-package` and `shared-key`
  - perf bands
  - Set aside capped at `maxSetAsidePackages: 50` per call with Undo
  - texture headers that already classify DST1/DST5/DXT1/DXT5 (`perf/headers.ts:69`)
- **Missing:**
  - a content-duplicate finder (same resource set under different bytes or names), done by hashing the index of
    `(type, group, instance)` plus resource sizes
  - one "Clean up" screen grouping duplicates, orphans and broken files
  - batch Set Aside over 50, chunked, or one journal entry per batch
  - a DX11 texture flag. Which formats are "DX11-incompatible" is `[unverified]`; no repo doc covers it, so a live
    check on EA vs CC textures is needed before any warning ships.
- **Gate fit:** zero gate changes when it uses `set-aside-files` / `disable-group`. The v0.8.0 `isFixCall` `cc-inspector`
  guard (`src/main/fixes/handlers.ts:94`) is Fable's. Raising the cap of 50, or a new `FixCall` shape, touches that
  guard (Fable lines, small).
- **One Undo for a batch:**
  - Chunked calls under the cap give **one journal entry and one Undo per chunk of 50**. That needs zero Fable lines.
  - History groups many entries into one row only by origin. `history-groups.ts:53-97` groups `fifty-fifty`,
    `auto-fix` (`runId`) and `play-set` (`switchId`), and `autofix:undo-run` undoes a whole run.
  - A true single Undo would need a new `JournalOrigin` member (`model.ts:392-397`, e.g. `{ by: 'cc-cleanup'; runId }`)
    plus a grouped undo channel.
  - `prune.ts` and `journal.ts` don't validate origin (grep found no origin checks), so this is a shared-contract
    change for Opus/Neon. It is not a Fable line unless the `isFixCall` guard must accept the new origin; check that
    in the contract PR.
- **Townie Fixer unlock:** needs T1 (a Sims 4 Studio GUI run) and L-T2 to fill `SHIPPED_TOWNIE_FLAGS`, then L-T9 in a
  real game (Tyler only) `[doc]`. Filling the flag table is data inside Fable's allow/deny code path (`casp-flags.ts`
  decides what bits are patched), so Fable should write or approve it.
- **Fable footprint:** none for detection. Small if the batch cap or guard changes. Small for the townie flags.
- **Scores:** impact 4 (`[X]` #5 says "one duplicate-CC cleanup instead of Tray Importer + Mod Manager + manual
  deletes", 80 bookmarks), effort 3, safety 5.

### D. Sim and Lot CC Bundler / Tray Exporter

- **Already there:** Tray item → CC package mapping (`ccinspector:tray` with `trayId`, `CcTrayResult`). Lots match only
  on `> 0xFFFFFFFF` IDs until a real `.blueprint` is measured (v0.8.0 Status) `[code + doc]`.
- **Gate problem:**
  - `copy-to` is allowed only into `app-data` and `addon` (`gate.ts:59-70`).
  - The Desktop `report` zone accepts exactly one name pattern, `Sims Helper report <stamp>.zip` (`gate.ts:97`, `232-234`).
  - So a zip **in app data** plus a reveal fits today. Main already has `ctx.reveal(file)` (`ports.ts:400`), which
    `report:reveal` uses.
  - A zip **in a folder she picks**, or on the Desktop under any other name, needs a new zone and name rule in
    `gate.ts`. That is Fable's.
- **Read side:** reading `Tray/` and `Mods/` for copying is allowed (`READ_ZONES` includes `forbidden`, `gate.ts:71-82`).
  But the bundler must sit outside `ccinspector/`, whose contract forbids gate imports.
- **Risks:**
  - Redistributing paid or early-access CC is a creator-terms issue `[unverified]`.
  - Zips can be large, which needs a disk-space check (`safety/disk.ts` exists).
- **Scores:** impact 3 (`[X]` #6 asks "which CC is this lot or Sim using?", which v0.8.0 already answers; exporting is
  thinner), effort 3, safety 4 (app-data variant). **Fable footprint:** none in the app-data variant; a gate zone for
  a user-picked target.

### E. Smart Mods Folder Organizer and Tag Manager

- **Split it in two:**
  1. **Virtual organization:** tags, collections, creator grouping and search, stored as app-data state (`reason:
     'state'`). Zero gate changes and zero Fable lines. It needs list virtualization (gap 11) to be usable at 5k+.
  2. **Physical moves:** flattening nested folders, `.ts4script` one level deep. `move-script-up` and
     `move-package-up` already exist as fixes. A bulk re-folder would change paths, which changes:
     - **group ids**, which Play Sets members key on (`PlaySetMember.groupId`, `corebundle.ts:138`)
     - **CurseForge tracking**, because `fileNameOnDisk` no longer matches and CurseForge may reinstall
     - **journal Undo** for earlier entries ("unclear")
- **Gate fit:** moves inside `mods` are allowed today, but a large reorg is many guarded moves needing a fresh backup.
  The townie plan explicitly rejected renaming files for these reasons (v0.10.0 §1.2 #2) `[doc]`.
- **Scores:** impact 3 (`[X]` "sort and flatten", 453 likes per the v0.5.0 plan), effort 3 virtual / 2 physical,
  safety 5 virtual / 2 physical. **Recommend:** virtual tags plus Play Sets v2 integration only, folded into G.

### F. Deeper Diagnostics (lastUIException, BE/MCCC, crash dumps, simulation lag)

- **Already there `[code]`:**
  - All the named logs are read already: `lastException`, `lastUIException`, `lastCrash`, BE HTML, MCCC
    (`logs/read-logs.ts:20-36`).
  - Verdict classifier (`rules/verdict.ts`), Crash-to-Culprit v2 (named-in-log and holds-resource), RecentErrorsCard.
- **Real deltas:**
  - **Windows crash dumps** (`*.dmp` under the game's crash folder): location and format are `[unverified]`, and
    parsing minidumps is heavy.
  - **Simulation-lag heuristics:**
    - the existing CC perf bands
    - script count
    - very large Tray/Saves sizes
    - a known "lag" mod list (would need a catalog and source)

    Lag has no log signal, so this is heuristic and false-alarm-prone `[unverified]`.
  - **`mc_lastexception.html`:** already read. `collectMcccLogs` matches this exact name (`logs/read-logs.ts:60`)
    `[code]`, so it is not a delta.
- **Gate fit:** read-only, zero gate changes. **Fable footprint:** none.
- **Scores:** impact 3 (most of the asked-for value shipped in v0.5 and v0.9), effort 3, safety 5. **Recommend:** only
  small deltas inside G, e.g. a "why it's slow" explainer that reuses perf bands and counts.

### G. "True 1.0" UX Unification, Guided Onboarding and Big-Library Polish

- **Proposed information architecture** (11 buttons → 6):

  | New section | Holds |
  |---|---|
  | Home / Today | dashboard: verdict, last change and Undo, game version, waiting-on, play sets, save copy status, "Run check-up" |
  | Patch Day | pillar A-lite |
  | Mods & CC | Your mods + Custom content + Play sets as tabs; cleanup (C-lite) |
  | Saves | Save copies (+ Share when ready) |
  | Create | Make a mod, Make furniture, Theme Packs, Ask Tyler |
  | History | unchanged |
  | About / Settings | gear menu: key setup, before-play switch, updates |

- **Check-up redesign:** a "Do this first" summary with tabs or accordions (Likely causes · Safe fixes · Mod status ·
  Logs · Get help) instead of about 15 stacked cards.
- **Session persistence:** keep the last scan summary and inventory index in app data (`reason: 'state'`, already
  allowed) so screens don't demand a fresh check-up. Keep the CC snapshot in-memory rule, or revisit it with Tyler.
  The CurseForge ToS no-cache rule applies only to API data, which isn't used.
- **Scale:**
  - virtualize the Mods and CC lists
  - page `ScanResult` over IPC (send groups on demand)
  - measure on a real 5k–10k third-party folder (`Tylers_PC` has none today, so Tyler needs to supply one; the
    approved Haiku donor job reads EA packages only, so it does not count)
  - the CC Inspector list is already paged over IPC (`ccinspector:items` takes `page`/`pageSize`), so the
    virtualization gap is mainly the Mods list
- **Onboarding:** a 3–4 step first-run tour and a setup checklist; explain what is free and what is paid.
- **Accessibility:** 55 renderer files already use `aria-*`. A 1.0 pass needs keyboard-only navigation of the new
  shell, focus management on route change (none today, since nav is plain state), contrast in dark mode, and
  Windows high-contrast.
- **Installer:** code signing is Tyler's decision (cost). Keep `oneClick: false`.
- **Banners:** one priority-ordered banner slot instead of six.
- **Gate fit:** zero gate changes. **Fable footprint:** none. App-state files go through the existing `app-data` zone.
- **Scores:** impact 5 (every flow gets easier), effort 3 (broad but ordinary code), safety 5.

### H. Finish Share saves (the eighth candidate; the largest unfinished item)

- **State:** 16 channels, 4 routes and the brief (`briefs/pr-14.md`) exist. The services are stubs that throw, the
  renderer screens are 21 lines in total, and `SHARE_READY` is false `[code]`.
- **Fable footprint: large.**
  - plan.md PR 14 names Fable for the gate change, `share/decide.ts`, `links.ts` and `receive.ts` ("the lines that
    decide whether a save may be replaced") and `key-store.ts` `[doc]`.
  - This is the one candidate that replaces a file in `Saves/`, which is the app's first rule.
- **Live needs:** two real PCs with a Google Drive folder, half-synced file behaviour, and loading a save under another
  slot number (plan.md "What stays unproven") `[doc]`.
- **Scores:** impact 4 for Tyler and her (it was his request), effort 2, safety 2 (highest-risk write in the app).
  **Recommend:** its own release (1.1), not bundled into 1.0's polish.

### Comparison matrix

| Pillar | Player impact | Effort | Safety | Gate change | Fable lines | 1.0? |
|---|---|---|---|---|---|---|
| G UX unification + scale | 5 | 3 | 5 | none | none | **Yes, the spine** |
| A-lite Patch Day flow | 5 | 4 | 5 | none | none | **Yes** |
| C-lite CC cleanup | 4 | 3 | 5 | none | none (one Undo per chunk); small if the cap or `isFixCall` changes | **Yes** |
| Townie unlock | 3 | 4 (code done) | 4 | none | flag table | If T1/T2 land |
| F deltas | 3 | 3 | 5 | none | none | Fold into G |
| E virtual tags | 3 | 3 | 5 | none | none | Fold into G (optional) |
| D bundler (app data) | 3 | 3 | 4 | none | none | Later |
| D bundler (picked folder) | 3 | 3 | 3 | new zone | yes | Later |
| B save inspector | 3–4 | 2 | 4 | none (new read contract) | none | Spike only |
| E physical reorg | 3 | 2 | 2 | none, but breaks ids | review | No |
| A + CurseForge API | 4 | 2 | 3 | none | key-store | No (ToS/key) |
| H Share saves | 4 | 2 | 2 | yes | large | 1.1 |

---

## 3. Architectural and safety constraints for Fable

### 3.1 Seams reusable with zero gate changes

- **`ports.ts`:**
  - `Fixes.setAside` / `putBack` / `clearCaches` (`ports.ts:186-193`) and `Safety.runAction` / `undo` / `createBackup`.
  - `AppContext.openWeb` (only `safeWebLink`-passed URLs), `reveal`, `pickFolder` (`ports.ts:360-400`).
  - Together these cover A-lite actions, C-lite batch set-aside, the G dashboard and Undo, and creator/CurseForge links.
- **`WriteRequest.reason`:** `'state'` and `'report'` (`ports.ts:77-95`) cover new app-data state (tags, last-scan
  cache, Patch Day checklist progress).
- **`modstatus/`:**
  - Extend `KNOWN_MODS` (data only), add `curseforge.com/projects/<id>` links via `safeWebLink`
    (`modstatus/catalog.ts:2` already imports it), and derive "updated since patch" from `fileDate`.
  - The "patch-day mod catalog check" Haiku swarm (approved job #2 in the owner's rules) can refresh entries before
    each release.
- **`rules/`:** add rule ids (`RuleId` union, exhaustive `Record`s). The registry is `rules.ts:607`.
- **`ccinspector/`:** new read-only analyzers (content-dupe, texture format) under its read-only contract (no gate, no
  `saves` string).
- **`savesafety/`:** more `stat`-level facts, such as save size growth over time from `before-play` history. No content
  read is needed for a "this save grew 3× this month" note, and this is a cheap slice of B.

### 3.2 Ideas that touch Fable's allow/deny lines

| Idea | Fable-owned code touched |
|---|---|
| Export to a picked folder, or a new Desktop name (D) | `gate.ts` zone table, name rule and gate tests |
| "Show in folder" for a Mods file | new containment guard (v0.8.0 §1) |
| Batch set-aside over 50 / new `FixCall` shape (C) | `isFixCall` `cc-inspector` guard (`fixes/handlers.ts:94`) |
| Filling `curseForgePage` / `placeOf` stubs (not needed for A-lite) | `share/links.ts` (PR 14, Fable) |
| Townie flag table (C) | `towniefixer/casp-flags.ts` data plus guard review |
| Signed catalog verification (A option 2) | identity/signature check |
| CurseForge key (A option 3) | `assist/key-store.ts` |
| Share saves (H) | `gate.ts`, `share/decide.ts`, `links.ts`, `receive.ts`, `key-store.ts` |
| Any save edit or repair | must not exist (AGENTS.md: nothing in `Saves/` changes) |

### 3.3 Non-X technical caveats

- **`.save` schema** `[unverified]`: protobuf inside DBPF. Field numbers can move between patches (the Tray walker
  needed measured paths per patch: `tray/wire.ts:10-13` pins 1.130 paths). Any save reader must be schema-free and
  fail-soft, and be re-measured each patch.
- **CurseForge API** `[doc]`, `neon-curseforge-tools-stack.md:73-77`:
  - no published rate limits; 403/429 throttling
  - the key is non-transferable and must not ship in the binary
  - no saving or caching of API data
  - the app must not compete with CurseForge
  - `allowModDistribution: false` gives a null `downloadUrl`
- **Scarlet's Realm** `[doc]`: no public API, nonce-gated AJAX, an age-gated edition (v0.5.0 plan §2 note). Scraping is
  fragile and, for an age-gated page, inappropriate. Opening it in her browser, as today, is the correct boundary.
  Statuses reset to Unknown each patch (`grok-player-needs-x.md`, "Other sources").
- **Patch cadence:** about monthly (1.126 to 1.129 shipped July to October 2026, per the same note) `[doc via X lead]`.
  Every catalog or field-path claim decays monthly.
- **Electron/IPC scale:** a full `Scan` object over IPC for 50k files is a large structured clone `[unverified size]`.
  Paging is the remedy.
- **Memory:** the CC build peaked at about 377–500 MB on small real inputs (`v0100-live.md` L-P6) `[doc]`. A 10k-file
  real folder is unmeasured.

---

## 4. Recommendation (ranked)

1. **G: UX unification and big-library hardening.**
   - Six sections, a Home/Today dashboard, a check-up summary with tabs, one banner slot.
   - First-run tour and setup checklist, back navigation and focus management.
   - Virtualized lists, a paged scan over IPC, a persisted last-scan summary.
2. **A-lite: Patch Day as a first-class flow.** A checklist that drives the existing services, CurseForge project links
   from local `addonId`, "updated since patch" from `fileDate`, and a catalog refresh before release via the approved
   Haiku swarm.
3. **C-lite: CC cleanup.**
   - Content-duplicate and orphan-recolor (`missing-mesh`) views in one "Clean up" tab.
   - Chunked batch Set Aside under the existing 50 cap.
   - A texture-format flag only after a live check.
4. **Release gate for 1.0** (not a feature):
   - a real third-party CC folder measured (L-P5/L-P6 for real)
   - the L-P7 installed-app check
   - the OneDrive placeholder check
   - a real kill-mid-switch check
   - an Astra deep review of the whole release (skipped for v0.8.0 and v0.9.0); if Codex is unavailable, say so and
     do not substitute
5. **Optional, if Tyler's steps land:** turn on the Townie Fixer (T1 → L-T2 → L-T9, flag table by Fable).
6. **After 1.0:** Share saves as 1.1, a B spike (save-aware unused CC), and the D bundler in app data.

**Fable footprint of the recommended 1.0:** zero gate edits. Fable lines appear only if the C batch cap or guard
changes, or the Townie flag table is filled. That keeps 1.0 in Opus/Neon territory, matching the owner's rule that
Fable writes only the extremely sensitive lines.

---

## 5. Doc/code mismatches found (reported, not edited)

1. **CC Inspector screen length:** v0.10.0 plan §10.14 says `CcInspectorScreen.tsx` is 982 lines; it is **1,036** today.
2. **L-P7 status:** `v0100-live.md` lists L-P7 as "Pending... skipped until `CC_PERF_READY` flips", but the flag is now
   true (`ccv2.ts:6`). The v0.10.0 release status says it runs on Windows CI and still needs the installed-app check.
   The live doc was not updated.
3. **Stale footer comment:** `App.tsx:290` comment ("PR 14 changes this line again when Share saves lands") refers to
   Share saves, which is still unbuilt.
4. **CurseForge decision:** plan.md "Decisions" says "CurseForge API: Not in v1". If the next release is literally
   named 1.0, that line becomes a live constraint to restate or revise with Tyler.
5. **Mod status type:** `ModStatusEntry.source` / `ModStatusReport.source` allow `'scarlets-realm'`
   (`model.ts:877,884`), but no code produces it (strictly local by decision). The type is broader than the behaviour.
6. **Mac vs `tyler-M8`:** `v080-opus-feasibility.md` §5 already noted that the AGENTS.md "this Mac runs out of memory"
   heading vs `tyler-M8`. It is still as is (minor).
