# Who may touch which file (PRs 4 to 14)

One rule: **a file has one owner.** A PR creates and edits only the paths in its row. Nobody edits a shared file
after the contract commit. Where `plan.md`'s "Files it may touch" column differs, this file wins (for example,
`plan.md` gives PR 7 all of `src/renderer/` and `src/preload/`; here it does not get them).

The contract commit creates a stub at every fixed path named in [`contracts.md`](contracts.md). From then on that
stub belongs to the PR whose row covers it.

## Branches and names

| PR | Slug and branch | Base |
|---|---|---|
| contract | `wells/contracts` | `wells/locate-sims-folders` (PR 3) |
| 4 | `wells/pr-04-inventory` | `wells/contracts` |
| 5 | `wells/pr-05-logs` | `wells/contracts` |
| 6 | `wells/pr-06-rules` | `wells/contracts` |
| 7 | `wells/pr-07-screens` | `wells/contracts` |
| 8 | `wells/pr-08-gate` | `wells/contracts` |
| 9 | `wells/pr-09-backup` | `wells/contracts` |
| 10 | `wells/pr-10-fixes` | `wells/contracts` |
| 11 | `wells/pr-11-fifty-fifty` | `wells/contracts` |
| 12 | `wells/pr-12-assist` | `wells/contracts` |
| 13 | `wells/pr-13-update` | `wells/contracts` |
| 14 | `wells/pr-14-share-saves` | `main`, after merge steps 5, 9 and 10 |

## Owned paths

`**` means the folder and everything under it, tests and snapshots included.

| PR | May create or edit |
|---|---|
| 4 | `src/main/inventory/**` · `.github/workflows/pr-04-inventory.yml` · `scripts/fixtures/specs/pr-04-*.json` |
| 5 | `src/main/logs/**` · `scripts/fixtures/specs/pr-05-*.json` |
| 6 | `src/main/rules/**` · `src/shared/copy/**` · `scripts/fixtures/specs/pr-06-*.json` |
| 7 | `src/main/scan/**` · `src/main/report/**` · `src/renderer/screens/**` · `src/renderer/About.tsx` · `src/renderer/About.test.tsx` · `test/e2e/app.spec.ts` · `test/e2e/screens/pr-07-screens.spec.ts` · `test/e2e/live/pr-07-screens.spec.ts` |
| 8 | `src/main/safety/gate.ts` · `src/main/safety/gate.test.ts` · `src/main/safety/gate-lint.test.ts` (first version from the contract commit) |
| 9 | `src/main/safety/**` except the three `gate*` files · `.github/workflows/pr-09-backup.yml` |
| 10 | `src/main/fixes/**` · `src/renderer/fixes/**` · `test/e2e/screens/pr-10-fixes.spec.ts` · `test/e2e/live/pr-10-fixes.spec.ts` |
| 11 | `src/main/fiftyfifty/**` · `src/renderer/fiftyfifty/**` · `test/e2e/screens/pr-11-fifty-fifty.spec.ts` · `test/e2e/live/pr-11-fifty-fifty.spec.ts` |
| 12 | `src/main/assist/**` · `src/renderer/assist/**` · `test/e2e/screens/pr-12-assist.spec.ts` |
| 13 | `src/main/update/**` · `src/renderer/update/**` · `scripts/release/**` · `.github/workflows/release.yml` · `.github/workflows/pr-13-update.yml` · `test/e2e/screens/pr-13-update.spec.ts` · `test/e2e/live/pr-13-update.spec.ts` |
| 14 | `src/main/share/**` · `src/renderer/share/**` · `src/main/assist/find-mod.ts` · `src/main/assist/find-mod.test.ts` · `test/e2e/screens/pr-14-share-saves.spec.ts` · `test/e2e/live/pr-14-share-saves.spec.ts` |

Inside PR 12, Fable writes `src/main/assist/key-store.ts` and `src/main/assist/key-store.test.ts`. The PR 12 builder
writes everything else in that row and does not edit those two files.

Inside PR 13, Fable writes `src/main/update/updater.ts` and `src/main/update/updater.test.ts`: the only code that
loads `electron-updater`, decides whether updates are allowed and starts the installer. The PR 13 builder writes
everything else in that row. The allow-list entry `ALLOWED_PACKAGES['electron-updater'] = ['main/update/updater.ts']`
goes in `gate-lint.test.ts`, which is PR 8's file.

Inside PR 14, Fable writes `src/main/share/decide.ts`, `links.ts`, `receive.ts` and their tests: the only code
that decides whether a save may be replaced and plans a write into `saves/`. PR 14 also changes files that other
PRs own, each by the writer named here and nobody else:

- `src/main/safety/gate.ts`, `gate.test.ts`, `gate-lint.test.ts` (PR 8's): Fable. Two new zones, save slot and share.
- `src/main/assist/key-store.ts`, `key-store.test.ts` (PR 12's): Fable, unit D. One new function, `findWithKey`.
  Unit D also changes the one `find` line in `src/main/services.ts` to `findWithKey(keyStoreDeps, message)` and adds
  `src/main/assist/find-wiring.test.ts` (new, its own file because it mocks `key-store.ts`).
- `src/main/safety/actions.ts`, `journal.ts`, `index.ts` and their tests (PR 9's): an Opus builder, from
  `briefs/pr-14.md`, unit E. Five small changes there: a `move` may carry `expect`, `reason: 'share-save'` for the
  share kinds, `closeUndo`, `undo` of a save swap checks every hash first, and the fifth, no backup first for the
  share kinds in `runAction`, `undo` and `recover`. Unit E also changes the one `closeUndo` line in
  `src/main/services.ts` and that stub's `closeUndo` line in `src/main/contract.test.ts`.

### PRs 15 to 17 (Tyler, 2026-11-26)

Builders: Opus through OpenCode and Neon only. No Fable and no Claude-app Opus, gate changes included.

| PR | Branch | Builder | May create or edit |
|---|---|---|---|
| round 7 | `wells/round-7` | Opus (OpenCode) | every shared file listed in `briefs/pr-15.md` "Round 7", the round-7 parts of `briefs/pr-16.md` and `briefs/pr-17.md`, and `gate.ts`, `gate.test.ts`, `gate-lint.test.ts` for the `save-new-slot` and `mod-folder` zones |
| 15 | `wells/p15-save-copies` | Opus (OpenCode) | `src/main/savecopies/**` · `src/renderer/savecopies/**` · `test/e2e/screens/p15-save-copies.spec.ts` · `scripts/fixtures/specs/p15-*.json` · the one before-change call in `src/main/fixes/handlers.ts` |
| 16 | `wells/p16-patch-guard` | Neon | `src/main/patchguard/**` · `src/renderer/patchguard/**` · `src/renderer/patchday/**` · `test/e2e/screens/p16-patch-guard.spec.ts` · `scripts/fixtures/specs/p16-*.json` |
| 17 | `wells/p17-ask-tyler` | Neon | `src/main/requests/**` · `src/renderer/requests/**` · `test/e2e/screens/p17-ask-tyler.spec.ts` · `scripts/fixtures/specs/p17-*.json` |
| 17r | `wells/p17r-relay` | Opus (OpenCode) | `relay/**` |

The PR 14 builders (Opus for folder, state, send and "Find where to get it"; Neon for the mods list and the
screens) write everything else in that row. PR 14 adds no npm package and no workflow file.

## Shared files: the contract commit only

- **Root and config:** `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.node.json`,
  `tsconfig.web.json`, `electron.vite.config.ts`, `electron-builder.yml`, `vitest.config.ts`, `playwright.config.ts`,
  `components.json`, `.gitignore`, `.github/workflows/ci.yml`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `build/**`,
  `assets/**`.
- **Shared code:** `src/shared/model.ts`, `src/shared/ipc.ts`, `src/shared/app.ts`, `src/shared/testing/**`.
- **Main:** `src/main/index.ts`, `src/main/ipc.ts`, `src/main/services.ts`, `src/main/ports.ts`,
  `src/main/app-host.ts`, `src/main/app-paths.ts`, `src/main/fs-read.ts`, `src/main/redact.ts`, their tests, and
  `src/main/contract.test.ts`.
- **Preload:** `src/preload/**`.
- **Renderer:** `src/renderer/index.html`, `main.tsx`, `App.tsx`, `App.test.tsx`, `nav.tsx`, `session.tsx`,
  `api.tsx`, `styles.css`, `test-setup.ts`, `src/renderer/components/**`, `src/renderer/lib/**`,
  `src/renderer/testing/**`.
- **Fixtures:** `scripts/fixtures/**`, except new spec files named `<pr-slug>-*.json` as listed above.
- **End-to-end support:** `test/e2e/support/**`, `test/e2e/contract.spec.ts`.
- **PR 3's code:** `src/main/locate/**`. Nobody adds or edits a file there.
- **Docs:** `docs/**` belongs to the lead. Builders report in the PR body, not in a doc.

PR 14's units D and E are the only exceptions: the `find` and `closeUndo` lines in `services.ts`, the `closeUndo`
line in `contract.test.ts`, and the new `src/main/assist/find-wiring.test.ts`, as listed under PR 14 above.

A needed change to any of these goes to the lead as a "Contract request". The lead lands it on `wells/contracts`
(before the merge to `main`) or on `main` (after), and every open branch merges it in.

## Windows CI without sharing a workflow file

`ci.yml` already runs every unit test, the `smoke` and `screens` Playwright projects and the installer build on
`windows-latest` for each PR, and uploads the screenshots as the artifact `screens`. So:

- PRs 5, 6, 8: no workflow file. Their Windows proof is their unit tests in `ci.yml`.
- PRs 7, 10, 11, 12, 14: no workflow file. Their screenshots come from their own `test/e2e/screens/<pr-slug>.spec.ts`,
  which `ci.yml` runs and uploads.
- PR 13 adds `.github/workflows/pr-13-update.yml` (installer A updates itself to B on `windows-latest`) and
  `.github/workflows/release.yml` (a `v*` tag builds a draft release; published by hand). See `briefs/pr-13.md`.
- PRs 4 and 9 have a timing probe, so each adds its own `.github/workflows/<pr-slug>.yml`. Shape:

```yaml
name: pr-04-inventory
on:
  pull_request:
    paths: ['src/main/inventory/**', '.github/workflows/pr-04-inventory.yml']
  push:
    branches: [main]
jobs:
  probe:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run fixtures -- big
      - run: npm run inventory -- test/fixtures/big --time   # the PR's own probe command
```

## npm packages (the contract commit installs all of them, once)

All go in `devDependencies` (see `contracts.md`, section 1). The contract builder takes the newest stable version of
each with `npm view <name> version` and lets `package-lock.json` pin it. No PR runs `npm install <anything>`.

| Package | For | Used by |
|---|---|---|
| `fflate` | list `.ts4script` entries, write the report zip | PRs 4, 7 |
| `@anthropic-ai/sdk` | the AI call, inside `key-store.ts` only | PR 12 |
| `tailwindcss`, `@tailwindcss/vite`, `tw-animate-css` | styling | contract, PRs 7, 10, 11, 12 |
| `radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge` | shadcn/ui primitives | contract |
| `lucide-react` | icons | PRs 7, 10, 11, 12 |
| `sonner` | toasts with Undo | PRs 10, 11 |
| `@fontsource-variable/plus-jakarta-sans` | the bundled font | contract |
| `@testing-library/user-event` | clicks and typing in component tests | PRs 7, 10, 11, 12 |
| `electron-updater` (locked at 6.8.11) | check, download and install updates, inside `updater.ts` only | PR 13 |

On purpose **not** added: a router, a state library, an XML or HTML parser (the logs are read with bounded regular
expressions), an ini parser, `@s4tk/models` (we read the package index ourselves).

shadcn/ui primitives the contract commit generates into `src/renderer/components/ui/`: `button`, `card`, `badge`,
`alert`, `progress`, `accordion`, `dialog`, `radio-group`, `switch`, `input`, `separator`, `sonner`.

## `package.json` scripts the contract commit adds

| Script | Runs | Owner of the file it runs |
|---|---|---|
| `inventory` | `node src/main/inventory/cli.ts <fixture root> [--time]` | PR 4 |
| `logs` | `node src/main/logs/cli.ts <fixture root>` | PR 5 |
| `findings` | `node src/main/rules/cli.ts <fixture root>` | PR 6 |
| `test:screens` | `playwright test --project=screens` | contract |
| `test:live` | `playwright test --project=live` | contract |

## v0.6.0 3D Creator (PRs 3D-3 to 3D-13)

PR `3D-2` is this release's contract commit. After it, the shared files below are frozen again, and each later PR
creates and edits only the paths in its row. The plan with every PR's scope is
[`v0.6.0-3d-creator.md`](v0.6.0-3d-creator.md); the format spec is
[`../research/studio3d-formats.md`](../research/studio3d-formats.md); the pinned downloads are
[`../research/studio3d-pins.md`](../research/studio3d-pins.md).

### What `3D-2` froze

`src/shared/model.ts` and `src/shared/ipc.ts` (types and the 13 channels after Phase 1), `src/main/ports.ts` (the
`append` op, the `'addon'` reason, `pickImage`, `KeyStore.generateVision` and the vision message types),
`src/main/ipc.ts` (`CHANGING_CHANNELS`, handler registration), `src/main/app-paths.ts` (`studio3dPaths`),
`src/main/services.ts`, `src/main/index.ts`, `src/renderer/nav.tsx`, `src/renderer/App.tsx`,
`src/renderer/testing/fake-api.ts`, `package.json` (`three`, `@types/three`, the `studio3d:compile` script), the
write gate and both gate tests, and `AGENTS.md`.

### Owned paths

| PR | Owns | One stated edit outside its paths |
|---|---|---|
| `3D-3` compiler core + K1 | `src/main/studio3d/package/**` (except `admit.ts`'s verdict lines, Fable), `scripts/studio3d/**` except `scripts/studio3d/py/**` | none |
| `3D-4` Picture mode | `src/main/studio3d/creator-handlers.ts`, `src/main/studio3d/projects/**`, `src/main/studio3d/install/**`, `src/renderer/studio3d/**` except `setup/**`, `photo/**`, `builder/**`; `.github/workflows/studio3d-package.yml`; screen specs `test/e2e/screens/studio3d-*` | `STUDIO3D_READY` turns `true` in `src/shared/model.ts` (that one line) |
| `3D-5` add-on installer | `src/main/studio3d/addon/**` (except `verify.ts`'s verdict lines, Fable), `src/renderer/studio3d/setup/**` | none |
| `3D-6` sandbox + runner | `native/sandbox-run/**` (security block: Fable), `src/main/studio3d/run/**` (`admit.ts` verdict: Fable), `.github/workflows/studio3d-sandbox.yml` | `electron-builder.yml`: one `extraResources` entry for `sandbox-run.exe` |
| `3D-7` Blender pipeline | `scripts/studio3d/py/**`, `src/main/studio3d/blender/**` | none |
| `3D-8` Describe it | `src/main/studio3d/bpy/**`, `src/main/studio3d/engine/**` (verdict, guard: Fable) | `maker/classify.ts` and `maker/engine.ts` routing to `'use-3d-creator'` and the `studio3d` route's `initialPrompt`; `services.ts` swaps the `generateVision` stub for `generateVisionWithKey`; `assist/key-store.ts` and `maker/budget.ts` vision lines (Fable) |
| `3D-9` swatches | `src/main/studio3d/package/swatch.ts`, its UI under `src/renderer/studio3d/` | none |
| `3D-10` seating, surfaces, lamp | `src/main/studio3d/package/templates/**` | none |
| `3D-11` local AI runners | `src/main/studio3d/local/**` | none |
| `3D-12` Photo mode UI | `src/renderer/studio3d/photo/**` | none |
| `3D-13` modular builder + release | `src/renderer/studio3d/builder/**`, the shared release files | version bump, `AGENTS.md` |

`3D-4`, `3D-8` and `3D-12` each extend `creator-handlers.ts` in turn, never at the same time.

### Files the gate lint names before they exist

`gate-lint.test.ts` already lists these exact paths, so a later PR uses these names and no other:

- `three`: `renderer/studio3d/viewer/scene.ts`, `renderer/studio3d/viewer/Viewer.tsx`
- `child_process`: `main/studio3d/run/launch.ts` (constant launcher path, never `shell`)
- the `'addon'` reason: `main/studio3d/addon/download.ts`, `main/studio3d/addon/unpack.ts`,
  `main/studio3d/addon/state.ts`, `main/studio3d/run/outbox.ts`
- `fetch`: `main/assist/key-store.ts`, `main/studio3d/addon/download.ts` (K3: `trellis.cpp` ships `trellis-cli.exe`, so no loopback client is needed)

The lint is strict about words, comments included:

- `launch.ts` may call only `spawn` or `execFile(LAUNCHER_PATH, [args], { plain options })`, with
  `LAUNCHER_PATH = join(process.resourcesPath, …, 'sandbox-run.exe')`, and the word `shell` appears nowhere in it.
- A quoted `'addon'` or the word `fetch` anywhere else under `src/` fails the lint, even in a comment.
- An `'addon'` copy has both ends in the add-on folder, so `outbox.ts` reads its inputs elsewhere and uses `write`.

### Seams `3D-2` left for later PRs

- **GPU jobs and Play:** `ctx.holdGpuJob()` / `ctx.gpuJobRunning()` already exist, and `patchguard:play` already
  refuses `'gpu-job-running'` with her wording. `3D-6`'s job manager only holds it for each GPU job.
- **The QA loop and busy:** `registerIpc` lets busy go when `studio3d:create` answers `needs-qa`. `3D-8` holds
  `ctx.holdBusy?.()` itself from the first round to the last, so an update cannot restart the app between rounds.
- **Free VRAM:** `locate/host.ts` stays frozen. `3D-6` gives `sandbox-run.exe` a probe mode (DXGI
  `QueryVideoMemoryInfo`), started through `launch.ts` like every other start.
- **Remove add-on:** lives in the 3D Creator screen (`src/renderer/studio3d/setup/**`, `3D-5`), not in About or
  the Phase 1 PC check card.
- **Swatches and the Modular builder** use `Studio3dCreateRequest.swatches` / `.modular` and
  `studio3d:preview-mesh`'s `swatchIndex`; no new channel.

## v0.9.0 Core Bundle (Contract, PR-1 to PR-4, Release)

Plan: [`v0.9.0-core-bundle.md`](v0.9.0-core-bundle.md). After the Contract PR merges, shared files stay frozen until
the Release PR (or an approved contract amendment), and each feature PR owns only its row.

| PR | Branch | Builds | Reviews | Owns |
|---|---|---|---|---|
| Contract | `feat/v090-contract` | Neon (Fable: `guard.ts` only) | Opus | `src/shared/corebundle.ts`; edits to `src/shared/{model,ipc}.ts`; every site in §3.4; `src/main/{ipc,ports,services,contract.test}.ts`; `src/main/scan/index.ts`; `src/main/patchguard/play.ts` and its test; `src/main/rules/{rules,index}.ts`; `src/main/logs/clue-text.ts`; `src/main/fixes/options-ini.ts` plus the `planFix` lift; `src/main/savecopies/store.ts`; `src/main/corebundle.contract.test.ts`; `src/main/playsets/guard.ts`; all stubs in §8; `scripts/fixtures/` builder additions; `docs/plan/v0.9.0-core-bundle.md` and this table |
| PR-1 Culprit | `feat/v090-culprit` | Opus | Neon | `src/main/culprit/**`, `src/main/rules/v09/culprit.ts`, `src/shared/copy/culprit.ts`, `src/renderer/culprit/**`, `scripts/fixtures/specs/v09-culprit.json`, `test/e2e/screens/v09-culprit.spec.ts` |
| PR-2 Script safety | `feat/v090-script-safety` | Neon | Opus | `src/main/scriptsafety/**`, `src/main/rules/v09/scriptsafety.ts`, `src/shared/copy/scriptsafety.ts`, `src/renderer/scriptsafety/**`, `scripts/fixtures/specs/v09-script-safety.json`, `test/e2e/screens/v09-script-safety.spec.ts` |
| PR-3 Save safety | `feat/v090-save-safety` | Neon | Opus | `src/main/savesafety/**`, `src/main/savecopies/keep.ts` and its test, `src/main/rules/v09/savesafety.ts`, `src/shared/copy/savesafety.ts`, `src/renderer/savesafety/**`, `scripts/fixtures/specs/v09-save-safety.json`, `test/e2e/screens/v09-save-safety.spec.ts` |
| PR-4 Play Sets | `feat/v090-play-sets` | Opus | Neon | `src/main/playsets/**` except `guard.ts`, `src/shared/copy/playsets.ts`, `src/renderer/playsets/**`, `scripts/fixtures/specs/v09-play-sets.json`, `test/e2e/screens/v09-play-sets.spec.ts` |
| Release | `chore/release-0.9.0` | Opus | Neon | the four readiness flags, version, changelog, `AGENTS.md` line for new commands if any, `test/e2e/live/v09-*.spec.ts` |

## v0.10.0 CC performance check and townie fixer (Contract, PR-1 to PR-3, Live checks, Release)

Plan: [`v0.10.0-cc-perf-and-townie-fixer.md`](v0.10.0-cc-perf-and-townie-fixer.md), including its `Contract amendments`
section. After the Contract PR merges, shared files stay frozen until the Release PR (or an approved contract
amendment), and each feature PR owns only its row.

| PR | Branch | Builds | Reviews | Owns |
|---|---|---|---|---|
| Contract | `feat/v0100-contract` | Opus (Fable: §2.3 a, b, c only, plus B7) | Neon | `src/shared/ccv2.ts`; edits to `src/shared/{ccinspector,model,ipc}.ts`; every site in §3.4; the seams in §3.5 (`src/main/ccinspector/{service,snapshot}.ts`, `package/index.ts`, `src/renderer/ccinspector/CcInspectorScreen.tsx` and its test); `src/main/safety/{actions,prune}.ts` edits and tests; `src/main/safety/gate-lint.test.ts` self-test; `src/main/{ipc,ports,contract.test}.ts`; `src/main/ccv2.contract.test.ts`; `src/main/towniefixer/{guard,engine-api}.ts`; all stubs; `scripts/fixtures/` builder additions; the plan and this section |
| PR-1 CC performance | `feat/v0100-cc-perf` | Neon | Opus | `src/main/ccinspector/perf/**`, `src/renderer/ccinspector/perf/**`, `src/shared/copy/ccperf.ts`, `scripts/fixtures/specs/v010-cc-perf.json` |
| PR-2 Townie engine | `feat/v0100-townie-engine` | Opus | Neon | `src/main/towniefixer/engine/**` |
| PR-3 Townie fixer | `feat/v0100-townie-fixer` | Neon | Opus | `src/main/towniefixer/{service,handlers,store,files}.ts` and tests, `src/renderer/towniefixer/**`, `src/shared/copy/towniefixer.ts`, `scripts/fixtures/specs/v010-townie.json`, `test/e2e/screens/v010-ccv2.spec.ts` |
| Live checks | `fix/v0100-measured`, opened only after PR-1, PR-2 and PR-3 have merged | Opus (Fable: §2.3 d only) | Neon | `src/main/towniefixer/casp-flags.ts`; from then on `src/main/ccinspector/perf/{bands,headers}.ts` (PR-1 hands them over when it merges); `docs/research/v0100-live.md`; `test/e2e/live/v010-*.spec.ts` |
| Release | `chore/release-0.10.0` | Opus | Neon | the two readiness flags, version, changelog, `AGENTS.md` lines if a command was added |

Fable's lines, which no other PR edits (fixes inside them go to Fable):

- `src/main/towniefixer/guard.ts`: all of it (§2.3 a).
- `src/main/safety/actions.ts`: hunks B1 to B6 (§2.3 b) and B7 (amendment 1).
- `src/main/safety/prune.ts`: C1a, C1b and C2 (§2.3 c).
- `src/main/towniefixer/casp-flags.ts`: the measured table, written in the Live checks PR (§2.3 d).

`src/main/safety/gate.ts` and `src/main/safety/journal.ts` are not edited in v0.10.0.

Stubs the Contract PR creates: `src/main/ccinspector/perf/index.ts`; `src/main/towniefixer/{handlers,service}.ts`,
`engine/index.ts`, `casp-flags.ts`; `src/renderer/ccinspector/perf/index.tsx`; `src/renderer/towniefixer/index.tsx`;
`src/shared/copy/{ccperf,towniefixer}.ts`.

## v0.11.0 Patch Day and the hub shell (Contract, PR-1 to PR-4, Live checks, Release)

Plan: [`v0.11.0-patch-day.md`](v0.11.0-patch-day.md). After the Contract PR merges, shared files stay frozen until the
Release PR (or an approved contract amendment), and each feature PR owns only its row.

| PR | Branch | Builds | Reviews | Owns |
|---|---|---|---|---|
| Contract | `feat/v0110-contract` | Opus / Neon (Fable: `autofix/index.ts:711` `canOfferAi` deny line + C3b only) | Opus + Neon + Astra | `src/shared/patchday.ts`; edits to `src/shared/{model,ipc}.ts`; `src/main/{ipc,contract.test}.ts`; `src/main/patchday.contract.test.ts`; `src/main/autofix/{index,handlers}.ts` (`VALID_ISSUES` untouched); `src/main/maker/{install,install.test}.ts`; `src/main/modstatus/{index,handlers}.ts`; `src/renderer/{App,nav,nav.test}.tsx`; `src/renderer/shell/{hubs,hubs.test}.ts`; `src/renderer/modstatus/{ModStatusCard.tsx,ModStatusCard.test.tsx,UpdateCenter.test.tsx}`; `src/renderer/testing/fake-api.{ts,test.ts}`; all stubs below; `scripts/fixtures/{spec-types,make-fixture,make-fixture.test}.ts` + `specs/v011-patch-day.json`; `test/e2e/support/app.ts` and the nav-helper migration across the existing Playwright specs; `docs/plan/v0.11.0-patch-day.md`, this section, and `docs/research/v100-*.md` |
| PR-1 Hub shell | `feat/v0110-shell` | Neon | Opus | `src/renderer/shell/**` except `hubs.ts` and `hubs.test.ts` (frozen); banner split components (`src/renderer/patchguard/PatchGuardBanner.tsx`, `src/renderer/playsets/PlaySetsBanner.tsx`, and their tests); `test/e2e/screens/v011-shell.spec.ts` |
| PR-2 Patch Day main | `feat/v0110-patchday-main` | Opus | Neon | `src/main/patchday/**` |
| PR-3 Patch Day UI | `feat/v0110-patchday-ui` | Neon | Opus | `src/renderer/patchday/**` (including splitting `PatchDayScreen.tsx` into `parts/`), `src/shared/copy/patchday.ts`, `test/e2e/screens/v011-patchday.spec.ts` |
| PR-4 Mod status catalog v2 | `feat/v0110-catalog` | Opus | Neon | `src/main/modstatus/**` (splitting `catalog-data.ts` out of `catalog.ts`, `ALLOWED_STATUS_HOSTS` data additions only — `isAllowedStatusUrl` stays untouched and C13-pinned), `src/renderer/modstatus/**` |
| Live checks | `fix/v0110-measured`, opened only after PR-1 to PR-4 have merged | Opus / Neon | Opus / Neon | `docs/research/v0110-live.md`, `test/e2e/live/v011-*.spec.ts` |
| Release | `chore/release-0.11.0` | Opus / Neon | Opus / Neon | `HUBS_READY` and `PATCH_DAY_READY` flip, `App.tsx` old flat nav deletion, `test/e2e/contract.spec.ts` new-shell assertions, version, changelog, `AGENTS.md` lines if needed |

Fable's lines, which no other PR edits (fixes inside them go to Fable):

- `src/main/autofix/index.ts` line 711: the single `&& issue !== 'after-update'` guard in `const canOfferAi = ...` (plus test C3b).

`src/main/safety/{gate,journal,actions,prune}.ts`, `src/main/fixes/handlers.ts`, `src/main/share/links.ts`,
`src/main/autofix/ai-guard.ts`, `src/main/autofix/handlers.ts` `VALID_ISSUES`, `src/main/playsets/guard.ts`, and
`src/main/patchguard/waiting.ts` are not edited in v0.11.0.

Stubs the Contract PR creates: `src/main/patchday/{handlers,service}.ts`; `src/renderer/shell/index.tsx`;
`src/renderer/patchday/checklist/index.tsx`; `src/shared/copy/patchday.ts`.

Monthly data-only catalog releases (`v0.11.N` until `v0.12.0` publishes) edit only `src/main/modstatus/catalog-data.ts`
(plus version/changelog) and tag from `main` (no `release/0.11.x` branch), with gate G9 enforced on every release.
