# v1.0.0 planning: check of Grok's X findings against non-X sources

Checked 8 Dec 2026. Input: `v100-grok-x.md` (same folder). No repo files were touched.

## How to read this

- **backed**: a non-X page opened in this check says it.
- **still opinion**: no non-X page I opened confirms it. This includes personal anecdotes and claims that something is absent.
- **contradicted**: a non-X page says otherwise.

Source types: **EA note** = EA patch note, read as reprinted by Sims Community. **EA forum (Hero+)** = posts on forums.ea.com by luthienrising (rank shown: "Hero+"; their role was not verified here, and the Sims Community article calls the March forum replies "staff"). Do not read these as official EA policy without checking. **Maker** = the tool or mod creator. **Press** = Sims Community. **Community** = a user or fan creator, so it is a report, not an authority.

## Read these first (corrections and gaps)

1. **Better Exceptions is now at v3.17 (18 Jun 2026)**, newer than the releases Grok reported. The EA forum list says it is on TwistedMexi's website only.
2. **March 2026 was EA's own bug, fixed in two hotfixes** (18 and 23 Mar). It was not a case of waiting for mod creators. Blaming the Marketplace itself is speculation.
3. **CurseForge's blog says its website allows manual download.** That blog is from 9 Jun 2026, the X complaint is from 3 Dec 2026, and the live site was blocked by a bot check, so a later change is not ruled out.
4. **Tray Importer is not abandoned.** Last Windows release 23 Nov 2025, and the developer was still answering users in Nov 2026.
5. **LE Formatter is by John Baccarat** (not "Jean"). The author calls it a last resort that "may" help.
6. **The Mod Manager pages opened document updating CurseForge mods only**, not Patreon ones.

## A. March 2026 break

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| A1 | The 17 Mar update stopped many mods and CC loading | **backed** | [Sims Community 17 Mar](https://simscommunity.info/2026/03/17/the-sims-4-mods-and-cc-update/) (Press): broke CC and mods "for some players"; quotes the EA forum: "Many .package mod files are not loading". Scope is "many/some", not proven "most". |
| A2 | That update introduced the Marketplace | **backed** | Same article. |
| A3 | The Marketplace caused the break | **still opinion** | Same article says only "likely related". [18 Mar hotfix note](https://simscommunity.info/2026/03/18/sims-4-update-hotfix-march-18th/) (EA note) names the bug: "pack-specific custom content would not fully load and triggered other CC to not load as well". |
| A4 | EA told people to be patient while creators update | **backed** | [18 Mar hotfix](https://simscommunity.info/2026/03/18/sims-4-update-hotfix-march-18th/): The Sims Direct note about mods that "might still be incompatible". It came with EA's fix for its own bug. |
| A5 | No player-side tool could fix it; people had to wait on EA | **backed** | [17 Mar article](https://simscommunity.info/2026/03/17/the-sims-4-mods-and-cc-update/) quotes the EA forum: "please just hold off on trying to 'fix' this yourself". [23 Mar hotfix](https://simscommunity.info/2026/03/23/sims-4-update-release-march-23-hotfix/) (EA note): fixed a launch crash for 2% of players with certain CC (build 1.122.218). |
| A6 | Individual March stories (400 hours lost, paid CC, rebuilding the folder, 50/50 odds, creators holding updates) | **still opinion** | Not checkable one by one. |

## B. Ordinary patches and December 2026

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| B1 | UI and script mods are what break; clothes and furniture usually survive | **backed** | [Sims Community](https://simscommunity.info/2026/03/17/the-sims-4-mods-and-cc-update/): updates usually break mods, "notably UI mods". [EA forum 1.130](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347) (Hero+): CAS and Build/Buy CC fixes are "now uncommon". |
| B2 | UI mods break with every patch / one small update broke every UI mod | **still opinion** | Nothing supports "every". The specific mods named for 21 Jul 2026 were not checked. |
| B3 | UI Cheats 1.59 was posted for patch 1.127.41 | **backed** | [weerbesu changelog](https://www.patreon.com/weerbesu/posts/ui-cheats-v1-59-26240068) (Maker): 1.59 on 26 Aug 2026 for 1.127.41; 1.59.1 on 27 Aug. |
| B4 | MCCC "cleared" status is a patch-day checkpoint | **backed** | [EA forum 1.130 core list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826364): MCCC v2026.6.0 (25 Oct) marked CLEARED, list updated 2 Dec. |
| B5 | Patch 1.129 = 27 Oct 2026, 1.130 = 1 Dec 2026, with EA forum threads | **backed** | [1.130 thread](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347), [1.129 thread](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-129-oct-27-2026/13830311) (now marked superseded). |
| B6 | The December patch "broke everything" | **still opinion** | The [compiled newly-broken list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826352) as read showed only 2 broken entries (Elbekri RoyaltiesTracker, Lily-Valley After-School Activities). It is selective, so this does not disprove player reports. |
| B7 | Back up saves and mods before patching | **backed** | [EA forum, game updates](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360659): back up Saves before updating. [Scarlet's Realm](https://scarletsrealm.com/): "backup saves and files". |
| B8 | A patch can stop the game loading, crash it, or break parts of the UI | **backed** | [Same EA forum post](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360659): outdated mods can block loading of the game, save, world or lot, or corrupt a save. |
| B9 | Individual crash and loading-screen stories | **still opinion** | Anecdotes. |
| B10 | A very large Mods folder lengthens loading | **backed** | [EA forum user](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/cc-and-game-lag/369290/replies/369292) (Community, about 10 years old): lots of CC "may make your game take longer to load". |

## C. Lag, high-poly CC, bloat

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| C1 | High-poly CC can cause lag | **backed** | [EA forum user](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/cc-and-game-lag/369290/replies/369292) (Community, old): a 50k-poly item used often can slow the game; CC alone does not. |
| C2 | Broken or conflicting mods slow the game "to that extent" | **still opinion** | No source opened that quantifies it. |
| C3 | Poly count can be checked in Sims 4 Studio | **backed** | [S4S tutorial](https://sims4studio.com/thread/16338/find-polygon-count-using-studio) (Maker). |
| C4 | Mod Manager can find high-poly items | **backed** | [S4MM wiki, Tools](https://s4mm-wiki.gametimedev.de/en/how-to-use/tools) (Maker): "Mesh/geometry polygon count" search. |
| C5 | Wrong functional tags are a major CC issue | **still opinion** | Not confirmed. |
| C6 | Hundreds of "missing objects" with CC installed, and the list of causes | **still opinion** | The list as a whole was not confirmed. |
| C7 | 600 GB folder, lots loading "for eternity" | **still opinion** | Anecdote. |

## D. DirectX 11 and Sims 4 Studio batch fixes

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| D1 | Fix path: Content Management > Batch Fixes > Misc > Update Images for DX11 | **backed** | [S4S DX11 thread](https://sims4studio.com/thread/35435/dx11-issues) (Maker, Jun 2024). Its "only for the DX11 pre-release" warning is out of date. |
| D2 | DX11-incompatible textures cause broken CC | **backed** | Same thread: question-mark or llama images, objects vanishing, lots not loading. |
| D3 | It runs on a whole folder | **backed** | [S4S batch fix information](https://sims4studio.com/thread/37124/batch-fix-information) (Maker): applies to "all packages in a folder". |
| D4 | It can take hours | **backed** | [Creator post](https://www.patreon.com/posts/ts4-dx11-update-112503650) (Community): about 150 GB took about 2 hours; depends on folder size. |
| D5 | Originals are backed up under Documents | **backed** | [S4S](https://sims4studio.com/thread/37124/batch-fix-information): `Documents/Sims 4 Studio/Batch Fixes`, one folder per run. It can grow very large. |
| D6 | A hair color-slider batch fix exists | **backed** | [S4S 2022 release](https://sims4studio.com/thread/28677/studio-updates-werewolves-batch-fixes) (Maker). |
| D7 | Slider conversion makes files bigger | **backed** | [Tutorial](https://yoruqueenofnightsims.tumblr.com/post/746948887860953088/converting-all-types-of-cas-cc-to-work-with-color) (Community): enabling color sliders "will increase the file sizes". The tutorial uses a different converter (TS4AlphaConverter), not the Sims 4 Studio batch fix Grok's poster ran. The DX11 fix can grow or shrink files ([S4S](https://sims4studio.com/thread/35435/dx11-issues)). |
| D8 | DX11 breaks are a 2025 topic with no 2026 wave | **still opinion** | Absence cannot be confirmed. DX11 testing dates to 2024. |

## E. Better Exceptions

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| E1 | v3.15 (21 Oct 2025): stuck Critical Scan fix, better script tracking, fewer false positives | **backed** | [Changelog](https://www.patreon.com/TwistedMexi/posts/better-v3-17-mod-130049745) (Maker); date from [EA forum 1.120 list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-120-dec-2-2025/12980168/replies/12980225). |
| E2 | v3.16 (23 Feb 2026): career-mod exceptions traced to the file | **backed** | Same changelog; date from [EA forum 1.122 list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-122-march-17-2026/13252814/replies/13252838). The 16 Feb early post was not opened. |
| E4 | It is a standard troubleshooting recommendation | **backed** | Same list, under testing and protection mods. |
| E5 | It often blames the wrong file / is rarely accurate | **still opinion** | The maker's changelog admits script-mod false positives existed and were reduced. No source supports "rarely accurate". |
| E6 | It tells you what is lagging the game | **still opinion** | The changelog describes exception tracking, not lag. |

## F. LE Formatter

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| F1 | It reads LastException files and helps find the mod | **backed** | [itch.io page](https://johnbaccarat.itch.io/ts4-le-formatter) (Maker): "may help you find what exact mod". Windows only, unsigned, AI-translated UI. |
| F2 | It works alongside Better Exceptions and MCCC | **backed** | Same page: yes; mainly a last resort when BE gives no report. |
| F3 | It ends the need for 50/50 | **still opinion** | The author is more cautious and says the user must interpret the output. |

## G. Sims 4 Mod Manager

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| G1 | Free tool with an official site | **backed** | [s4mm.gametimedev.de](https://s4mm.gametimedev.de/) (Maker): free, ad supported. [Changelog](https://s4mm-wiki.gametimedev.de/en/changelogs): Beta 2.1.24, 20 Sep 2026. |
| G2 | Previews CC without launching the game | **backed** | Same site: thumbnails and a 3D viewer for CAS and Build/Buy. |
| G3 | One-button mod updates | **backed** | Same site, **for CurseForge-sourced mods**. |
| G4 | It makes Patreon updates easy | **still opinion** | The docs list CurseForge updates only. |
| G5 | It misses conflicts and duplicates; Mod Assistant catches everything | **still opinion** | Both have such tools ([S4MM tools](https://s4mm-wiki.gametimedev.de/en/how-to-use/tools); [Sims Mod Assistant](https://modthesims.info/d/647653/sims-mod-assistant.html), "probable conflicts"). No comparison found. |
| G6 | It sometimes will not open | **still opinion** | Context only: the [downloads page](https://s4mm.gametimedev.de/downloads) (Maker) says that with large mod folders "crashes could occur". That does not confirm failure to open. |
| G7 | "Stable and safe for years" / use it to catch broken mods | **still opinion** | [EA forum](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653) (Hero+): don't rely entirely on mod managers. |
| G8 | Use official downloads; beware new, possibly AI-made tools | **backed** | [EA forum 1.130](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347) (Hero+): new mod tools are "coming in droves... None are necessary. Don't use them." |

## H. SimSweep

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| H1 | It is free | **backed** | [FAQ](https://simsweep.com/docs/faq) (Maker): free tier, plus paid "Decrypt" at $5/month. |
| H2 | It runs the 50/50 for you | **backed** | [50/50 docs](https://simsweep.com/docs/fifty-fifty): guided; it moves files, but you test the game each round, usually 10 to 15 rounds for thousands of mods. |
| H3 | Fixed everything in a few minutes | **still opinion** | One anecdote. |
| H4 | It can mark used items as unused | **backed** | [Maker post](https://www.patreon.com/SYVR/posts/simsweep-v2-16-2-152359387): pet, baby and NPC CC showed as unused (stated fixed in v2.16); preset use cannot be detected. [Usage docs](https://simsweep.com/docs/usage): treat "Never used" as a review list; Tray-only items are "uncertain". |
| H5 | It deleted skin details a player was actively using | **still opinion** | No independent report found. [File actions](https://simsweep.com/docs/file-actions): default delete goes to quarantine; permanent delete also exists. |

Also seen: its [Nexus page](https://www.nexusmods.com/thesims4/mods/5678?tab=posts) showed "Virus scan: some suspicious files". That is a scanner flag, not proof of malware.

## I. Tray Importer

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| I1 | It lists the CC used by a saved Sim or lot | **backed** | [Download page](https://luniversims.fr/files/file/73-sims-4-tray-importer/) (Maker). The [EA forum](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360659) also points players to it. |
| I2 | It crashes for some users | **backed** | [Support thread](https://luniversims.fr/forums/topic/6089-applicationsims-4-tray-importer/?page=26) (Community, 10 Nov 2026): crashes on scrolling, **on a Mac** (Mac build is older, 1.25.3.0). |
| I3 | It often crashes just viewing a Sim's CC list | **still opinion** | That exact symptom was not found. |
| I4 | Not updated since 2025 | **backed** | [Download page](https://luniversims.fr/files/file/73-sims-4-tray-importer/): 1.25.8.2, released 23 Nov 2025. |
| I5 | It looks unmaintained | **contradicted** | Developer deevo answered users on 4 and 10 Nov 2026 in the [support thread](https://luniversims.fr/forums/topic/6089-applicationsims-4-tray-importer/?page=26). |

## J. Scarlet's Realm

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| J1 | It is a current broken/updated list | **backed** | [Mod list](https://scarletsrealm.com/the-mod-list-sfw-only-edition/) (Maker): tracking 1.130. |
| J2 | It is incomplete for a while after a patch | **backed** | [Home](https://scarletsrealm.com/): statuses reset to Unknown at a patch. Mod list: all updates manual, scheduled Tuesdays and Fridays until the next patch. |

## K. CurseForge and keeping mods updated

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| K1 | The CurseForge website does not let you download manually | **contradicted** | [CurseForge blog, 9 Jun 2026](https://blog.curseforge.com/a-beginners-guide-to-using-mods-on-curseforge-for-the-sims-4/) (Maker): manual website download "is available too". The live site was behind a bot check, so a later change or a per-mod exception was not ruled out. |
| K2 | The CurseForge app is a good way to get and update mods | **backed** | Same blog: detects outdated mods and updates in one click. |
| K3 | Updates are spread across many sites | **backed** | [EA forum core list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826364): Patreon, creators' own sites, Tumblr/Drive, CurseForge. |
| K4 | Paywalled Patreon CC is a common frustration | **still opinion** | Sentiment. |

## L. Townie CC

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| L1 | MCCC tray-import settings can control how new townies look | **backed** | [Guide](https://sims4life.gg/stop-ugly-townies-from-spawning-with-mc-command-center-a-simple-reliable-setup/) (third-party site): MC Population > Populating Settings > Import Tray Settings. |
| L2 | A "No New Random Townie Generated" mod | **still opinion** | Not found. |
| L3 | Little demand for a batch "disallow for random" editor | **still opinion** | Absence on X. |

## M. Mood and sales posts

| ID | Claim | Verdict | Source and what it says |
|---|---|---|---|
| M1 | Players want EA to ship a free mod manager; folder clean-up takes weeks; tutorials are heavily saved; vendor and hobby managers keep appearing; pack-updater complaints | **still opinion** | Sentiment and sales posts; not checked. |

## Grok's Section 4 links

| Link | Result |
|---|---|
| Sims Community 17 Mar 2026 | Opened, real (A1). |
| EA forum 1.130 | Opened, real (B5). |
| EA forum 1.129 | Found and opened (B5). |
| Better Exceptions 3.15 / 3.16 notes | Opened on TwistedMexi's Patreon (E1, E2). twistedmexi.com itself not opened. |
| Deevo / Tray Importer fix thread | Download page and support thread opened (I1 to I5); the exact 9 Mar 2025 post not located. |

## Not in Grok's report, but relevant to planning

All from pages opened here.

- Better Exceptions v3.17 (18 Jun 2026) is the version on the [1.130 core list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826364), website only.
- Tray Importer's [download page](https://luniversims.fr/files/file/73-sims-4-tray-importer/) shows a release on 23 Nov 2025, after the 9 Mar 2025 fix post Grok found.
- The [EA forum Hero+ poster](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653) advises against relying on mod managers and against AI tools to fix a Mods folder.
- [Removing mods](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360657): also delete `localthumbcache.package`; some mods (new worlds, some careers and food mods) can damage saves if simply removed.
- Same post: the **CurseForge copy of a mod can trail the creator's own by a day or more**. Better Exceptions 3.17 is listed as website only.
- The [1.130 broken list](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826352) carries a malware alert and tells anyone with CC or mods to keep TwistedMexi's ModGuard installed.
- Same list: Patreon unpublishes a creator's page after 180 days without a login, so Patreon-only mods can disappear.
- [Mod/CC symptoms master post](https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/master-post-common-symptoms-of-modcc-issues-with-known-causes/9360744): OneDrive and similar syncing is a known cause of problems.
