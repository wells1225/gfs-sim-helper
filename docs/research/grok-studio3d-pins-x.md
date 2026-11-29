# Windows 3D pins: posts on X (2025–2026)

X search worked in this session (keyword search, semantic search, thread reads). Window: 1 Jan 2025 through 28 Nov 2026. Every item below is a post that came back. Nothing is filled in from memory or from a repo README.

Post links are `https://x.com/<handle>/status/<id>`. Dates are the post timestamps in GMT.

Queries that returned no relevant post (unrelated hits were dropped, not cited): `ilintar`, `trellis2-gguf` as a quant name, `from:pwilkin`, `sm_120` together with trellis.cpp, TripoSR plus Blackwell or cu128, MV-Adapter plus a VRAM number, portable Blender `--background --factory-startup` inside an AppContainer, and embeddable Python plus a torch wheel with no pip and no compiler.

Grok's own replies turned up in search. They are labeled **Grok reply** and are not treated as a bench.

## 1. trellis.cpp (pwilkin) and TRELLIS.2 GGUF

People use the name for several different programs. The posts do not show a Q4 vs Q8 VRAM split, and none show a CUDA build running on an RTX 5090, 5080, or 5070 (sm_120).

### pwilkin trellis.cpp

- 11 Nov 2026, @dextune. Calls trellis.cpp a GGML C++ port of TRELLIS.2-4B (background removal, conditioning, mesh, UV GLB) with no Python at runtime. Trellis Studio is a desktop app that downloads "the matching server and weights" and manages that server on launch. Prebuilt Linux and Windows binaries in Vulkan, ROCm, and CUDA variants. No GPU model, no VRAM, no CLI-vs-HTTP command. https://x.com/dextune/status/2120375968627888340
- 2 Sep 2026, @digdimension7. Triastasis, a Windows-only early alpha, built on pwilkin's trellis.cpp. Generate, test seeds at 512, export GLB. No VRAM or Blackwell note. https://x.com/digdimension7/status/2095255795869024762
- 23 Oct 2026, @_TrojanMorse. Runs trellis.cpp locally for static models on an RX 7900 XTX, Vulkan now, ROCm next. Not Windows, not NVIDIA. https://x.com/_TrojanMorse/status/2113643653901996153
- 31 Aug 2026, @enya_orc. License notes on Trellis Studio / https://github.com/pwilkin/trellis.cpp: texture bake moved off NVIDIA nvdiffrast/nvdiffrec onto xatlas + GGML; background removal moved off RMBG-2.0 onto BiRefNet; DINOv3 weights still need a "Built with DINOv3" credit. His conclusion, not a runtime report. https://x.com/enya_orc/status/2094356492707328114
- 31 Aug 2026, @koguGameDev. Says upstream license talk stayed vague, and that he may port from the trellis.cpp implementation. https://x.com/koguGameDev/status/2094415314645844367
- 4 Nov 2026, @grok (**Grok reply**). Says Effigy is Windows 11 + NVIDIA 16 GB (or AMD RX 9070, Fast engine only), and that a trellis.cpp Metal backend is planned and not built. Not a user bench. https://x.com/grok/status/2117772607047045566
- 20 Oct 2026, @grok (**Grok reply**). Says full TRELLIS.2 needs ~14 GB+, and that Q4 GGUF or a trellis.cpp quant at ~6 GB runs on a 6–8 GB RTX 3050 via ComfyUI. No user post in this search shows that number. https://x.com/grok/status/2112447181936336942

CLI vs HTTP: the only concrete line is @dextune's "manages the server." No post shows a one-shot CLI that writes a GLB with no server, and no post says the binary is HTTP-only.

### Other TRELLIS.2 runtimes (not shown to be pwilkin or ilintar)

- 15 Jul 2026, @jichiep. `trellis2cpp` (https://github.com/rms80/trellis2cpp/pull/1) stayed under ~11 GB VRAM against the original's 24 GB recommendation, on a 16 GB card, text-to-3D in a few minutes. OS and quant not stated. https://x.com/jichiep/status/2077324710178689076 and https://x.com/jichiep/status/2077324712837853441 and https://x.com/jichiep/status/2077324714607817039
- 16 Nov 2026, @halcyonrayes. A separate CUDA C++ trellis.2, no Python, 5.3× vs PyTorch, tested on H200s. Not a Windows consumer GPU. https://x.com/halcyonrayes/status/2122366585692197349
- 28 Nov 2026, @cutetoxicguy. Quotes Polyzon Maker's Windows tests on an RTX 5070 Ti: TRELLIS.2 about 83 s, TripoSR on CPU about 35 s in a separate CPU test. Does not say trellis.cpp, GGUF, Q4, or Q8. https://x.com/cutetoxicguy/status/2126541600423915868
- 28 Nov 2026, @rollacode. `microsoft/TRELLIS.2-4B` at 512 with `low_vram=True` in WSL2 on a Windows host (RTX 4090), PBR GLB in about 30 s. Not Blackwell, not GGUF. https://x.com/rollacode/status/2126821355043590329
- 29 Nov 2026, @Onizuka_Renji. A "TRELLIS Studio" Windows install, his check on an RTX 4070 Ti 12 GB, REST API and MCP. UniRig auto-rig needs WSL. Not identified as pwilkin's binary. https://x.com/Onizuka_Renji/status/2126869908537696757
- 21 Aug 2026, @FlowOpsDaily. Reads the TRELLIS.2 README as Linux-only tests and at least 24 GB NVIDIA. Not a personal run. https://x.com/FlowOpsDaily/status/2090874249766695353
- 27 Oct 2026, @stellargent_lab, and the same writeup on 23 Oct from @xio1795236 and 13 Oct from @lksmlabc. Modly desktop app, Windows included, official extension "Trellis2 GGUF", plus a CLI so an agent can batch jobs. No quant, VRAM, or sm_120. https://x.com/stellargent_lab/status/2115028004196045061 https://x.com/xio1795236/status/2113585857844396081 https://x.com/lksmlabc/status/2109994060018856370
- 22 Nov 2026, @kaimakulink. Links a YouTube title "New Best Local 3D AI Runs Now on 6GB Vram!" tagged Trellis2 / ComfyUI. The post itself has no measurement. https://x.com/kaimakulink/status/2124627940201963720

No post in these queries names ilintar or a Q4 vs Q8 GGUF file with a VRAM or speed figure.

## 2. TripoSR on Windows

- 7 Jul 2025, @yukkuri_haruru. Got torchmcubes to build for a local TripoSR install on Windows. He matched PyTorch to Python 3.9.0 and CUDA 12.6. nvtx files that should have come with the CUDA install were missing, so he cloned torchmcubes, turned nvtx off, and commented the torchmcubes line out of `requirements.txt`. He says it still runs; GPU timing markers do not. Thread: https://x.com/yukkuri_haruru/status/1942256864265462100 https://x.com/yukkuri_haruru/status/1942257757882826836 https://x.com/yukkuri_haruru/status/1942258118681149444
- 21 Aug 2026, @FlowOpsDaily. Quotes TripoSR's default as about 6 GB VRAM, MIT. Same post says Stable Fast 3D still marks Windows as experimental. README summary, not his bench. https://x.com/FlowOpsDaily/status/2090874249766695353
- 28 Nov 2026, @cutetoxicguy. Polyzon Maker's separate CPU test: TripoSR about 35 s. No GPU TripoSR time on the 5070 Ti. https://x.com/cutetoxicguy/status/2126541600423915868

No 2025–2026 post in these queries says TripoSR or torchmcubes failed on Blackwell, sm_120, or a cu128 wheel. A prebuilt torchmcubes wheel (Windows, Python 3.11, CUDA 12.1) is only in a 5 Mar 2024 @MrForExample post, outside this window, so it is not used here.

## 3. MV-Adapter on Windows

- 5 Jun 2025, @MrForExample. Comfy3D dev branch adds MV-Adapter (IG2MV, T2MV, texturing). He says the next focus is an auto build and install path "to enable smooth install experience on both Windows & Linux," which is him saying that path is not there yet. No VRAM figure. https://x.com/MrForExample/status/1930614260712759396
- 6 Jun 2025, @koguGameDev. MV-Adapter and MV-Painter depend on nvdiffrast, so he will not use them for paid work as they ship. https://x.com/koguGameDev/status/1930787946262942079
- 30 Mar 2025, @koguGameDev. The mesh-projection demo depends on NVIDIA nvdiffrast, which he treats as not cleared for commercial use. https://x.com/koguGameDev/status/1906480519560536472
- 24 Aug 2025, @gabebusto. Got MV-Adapter running and says multi-view consistency is good. No OS, compile, or VRAM detail. https://x.com/gabebusto/status/1959615806092018015
- 27 Nov 2026, @thegreatest_sv. Lists MV-Adapter as "drop in a .glb, describe the look, get a textured model." No install or VRAM note. https://x.com/thegreatest_sv/status/2126340017530531976

No post gave a VRAM number for MV-Adapter, and none named a Visual Studio or CUDA compile error for it beyond the nvdiffrast dependency.

## 4. Blender headless on Windows, sandbox / AppContainer

- 28 Nov 2026, @krypxbt, and 26 Nov 2026, @andreysuperior. Prompts that order `blender -b --factory-startup --python`. They prescribe the flags. They do not report a Windows run, a portable zip, or a sandbox result. https://x.com/krypxbt/status/2126806692083933427 https://x.com/andreysuperior/status/2126058387423236248
- 26 Nov 2026, @WallbergSweden. On Windows, Antigravity runs commands on a hidden desktop. A process he sandboxed with AppContainer dies there with `0xC0000142` (`STATUS_DLL_INIT_FAILED`). His own app is a document engine, not Blender. He says someone posted the same crash with Blender and Python on Google's forum the day before. That Blender line is second-hand. https://x.com/WallbergSweden/status/2126043784160948596
- 21 Jul 2026, @potechi_vrc. Hardening Claude Desktop plus Blender MCP: firewall, Auto Run Python Scripts off, a limited Windows user, NTFS deny ACLs, and Windows Sandbox for untrusted checks. Not `--background` and not AppContainer. https://x.com/potechi_vrc/status/2079365546647462340
- 27 Nov 2026, @chipster70. Got Blender MCP working after turning LAN access off, and found sandbox settings to try. No headless flags, no error code. https://x.com/chipster70/status/2126363114035974245

No post reports portable Blender (`--background --factory-startup`) inside an AppContainer.

## 5. autoremesher (huxingyi) on Windows

- 20 Oct 2026, @ayugon_vrc. Uses huxingyi's AutoRemesher as a free auto-retopo while sculpting. For simple clothes, about 150–200k polygons kept enough detail to test skinning in VRChat. No OS, no exe flags. https://x.com/ayugon_vrc/status/2112388157572620310
- 20 Jul 2026, @gamefromscratch. Reviews "AutoRemesher 1.0," MIT, builds for Windows, Mac, and Linux, with a video. The post does not say huxingyi and does not show a CLI. https://x.com/gamefromscratch/status/2079230464267620444
- 23 Nov 2026, @adwolex, and 25 Nov 2026, @SzymonRybus. Link the GitHub releases and the repo. No use report. https://x.com/adwolex/status/2124896974138696079 https://x.com/SzymonRybus/status/2125588769109672354
- 27 Nov 2026, @nagi_aiwatch. An openclare author's bench (3,000 quads): openclare 86, Blender QuadriFlow 43, AutoRemesher 53. He says openclare is confirmed on Linux and Windows. He does not say the AutoRemesher score is the huxingyi exe. https://x.com/nagi_aiwatch/status/2126206242112823519

No post shows someone launching the huxingyi Windows binary, with flags or a result beyond "I use it for retopo."

## 6. Embeddable Python and torch wheels, no compiler

- 6 Aug 2026, @Yofu_ai. Local MiniMax-H3 on an RTX 4070 Ti SUPER 16 GB, ComfyUI. Embeddable Python has no `Python.h`, so Triton cannot JIT. ComfyUI prints that it is using PyTorch attention and retries. SageAttention stayed about 4× slower until he copied headers in and confirmed the Triton compile. Same thread: on Colab, comfy_kitchen quant kernels stayed off on a cu128 torch wheel and turned on after a swap to cu130 (about 2.4× on an A100). That cu128 note is Colab, not a Windows Blackwell box. https://x.com/Yofu_ai/status/2085283948629045277
- 2 Jul 2025, @Teach2Breach. A PowerShell script to unpack the Windows embeddable package with no installer and then add pip. Not a torch wheel, and it adds pip rather than avoiding it. https://x.com/Teach2Breach/status/1940459986850926991
- 23 Jan 2025, @__tensorcore__. CUDA 12.8 shipped with Blackwell support. No Windows wheel or Visual Studio note. https://x.com/__tensorcore__/status/1882532829999075366
- 23 Nov 2026, @Tesla_Lure. On an RTX 5080 he uses a ComfyUI graph marked SM120 for a video model (pi-H3), separate from the SM89 graph. Not TripoSR or trellis.cpp, but it is a Blackwell Windows user shipping a distinct sm_120 build. https://x.com/Tesla_Lure/status/2124868692211368348

No post shows dropping torch CUDA wheels into an embeddable Python tree and importing them with neither pip nor a compiler.

## What this suggests (opinion until backed by another source)

- The Windows story people actually post for pwilkin's tree is "prebuilt Vulkan/ROCm/CUDA binaries, and a desktop app that starts a server." That does not answer CLI-only vs HTTP-only, and it does not show an RTX 50-series run.
- VRAM talk that is tied to a named run is ~11 GB for rms80's trellis2cpp on a 16 GB card, ~12 GB for one person's TRELLIS Studio check on a 4070 Ti, and a vendor-quoted ~83 s for "TRELLIS.2" on a 5070 Ti. None of those is a Q4 vs Q8 GGUF comparison. The ~6 GB Q4 figure is a Grok reply.
- TripoSR's Windows pain that shows up in 2025 is still compiling torchmcubes (CUDA toolkit match, missing nvtx). Blackwell and cu128 are absent from TripoSR posts.
- MV-Adapter's posted Windows issue is nvdiffrast (compile and license), plus Comfy3D's author saying a smooth Windows install was still future work in June 2025. No VRAM number.
- Headless Blender flags are being copied into agent prompts. The only sandbox crash with a code is AppContainer-style processes dying with `0xC0000142` on a hidden Windows desktop, with Blender mentioned second-hand.
- huxingyi's tool is recommended and linked. Nobody posted a Windows exe session.
- Embeddable Python plus torch, in the one detailed 2026 post, still needed CPython headers before Triton would compile. A no-pip, no-compiler torch drop-in is not what people are describing.
