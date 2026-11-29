# Spike K3 Pin Sheet: pinned 3D tools for the Studio 3D add-on

**What K3 is.** K3 is the go/no-go spike that gates PRs `3D-5` and `3D-11` (plan section 0). For every component the
app will download, this sheet records the exact upstream URL, version or commit, byte size, SHA-256, license, archive
type and entry points. The app's compiled-in manifest takes its values from here.

**Date:** 2026-11-28. **Target:** Windows 11 x64 with an NVIDIA RTX 50-series (Blackwell, `sm_120`) GPU or weaker,
and **no compiler** on the PC.

**How the hashes were obtained.** Every SHA-256 below was copied from an upstream source. None was computed locally or
written from memory.

- **GitHub release assets:** the `digest` field (`gh api repos/O/R/releases/tags/<tag> --jq '.assets[]'`).
- **Hugging Face files:** LFS `lfs.oid` from `https://huggingface.co/api/models/<repo>/tree/<commit>?recursive=true`.
  It was cross-checked with `x-linked-etag` from `curl -sI` on the `resolve/<commit>/` URL for one LFS file in each
  HF repo: `trellis2-gguf`, `mv-adapter`, `TripoSR`, the SD 2.1 mirror and `BiRefNet`. All matched.
- **Blender:** the published `blender-5.2.5.sha256` file.
- **PyTorch wheels:** the `#sha256=` fragment on `download.pytorch.org/whl/cu128/<pkg>/`.
- **PyPI wheels:** `digests.sha256` from the PyPI JSON API.

**Files with no upstream SHA-256** are marked **`verify on download/CI`**, with the reason and any weaker upstream value
(MD5, git blob SHA-1, Sigstore bundle). For these, CI downloads the file once, checks the weaker value, computes the
SHA-256, and commits it to the manifest.

> **trellis.cpp is NOT server-only.** The v0.8.1 Windows CUDA zip ships both `trellis-cli.exe` (one-shot CLI) and
> `trellis-server.exe` (resident HTTP server). Use the CLI. Then **no third loopback `fetch` site is needed**, and the
> `fetch` allowlist in plan section 2.2 item 4 stays at two files.

## Summary

| Component (model-picker id) | Version / pin | File | Bytes | SHA-256 | License | Mode |
|---|---|---|---|---|---|---|
| Portable Blender (`portable-blender`, `portable-blender-core`) | 5.2.5 LTS | `blender-5.2.5-windows-x64.zip` | 405726688 | `1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a` | GPL-2.0-or-later (+ bundled libs) | headless CLI `blender.exe -b -P` |
| blender-skills | v1.3.4 @ `11310568838d854fceff28e261e71854c2dab76b` | source zip (codeload) | verify | verify on download/CI | MIT | data (prompt context), not run |
| AutoRemesher (`auto-remesher`) | 1.2.0 @ `d9ef96bd72f0b134dd7e51acf5904f32a5679704` | `autoremesher-1.2.0-win32-x86_64.zip` | 21529937 | `f6184622cef84f0bcf032a0474df44e2076f4c10c159f1af0cb7230259af7476` | MIT (+ Qt 5.15 LGPL, TBB, Eigen) | CLI `--input --output` |
| trellis.cpp runtime (`trellis2-q4`, `trellis2-q8`) | v0.8.1 @ `c0bed38c1578f7e36e3e50c8ff1e38fa0d47583f` | `trellis-cuda-windows-x64.zip` | 715040905 | `d2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48` | MIT | **CLI** `trellis-cli.exe` (server also shipped) |
| trellis2-gguf Q4 (10 files) | HF @ `a57397bd3d351599d9729fc144b3f87c3f87d65b` | `q4/*.gguf` | 6546263488 total | all 10 pinned (table below) | TRELLIS MIT + DINOv3 License + BiRefNet MIT | data for `--models` |
| trellis2-gguf Q8 (10 files) | same commit | `q8/*.gguf` | 9997159776 total | all 10 pinned (table below) | same | data for `--models` |
| TripoSR code (`triposr`) | @ `107cefdc244c39106fa830359024f6a2f1c78871` | source zip (codeload) | verify | verify on download/CI | MIT | CLI `python run.py` |
| TripoSR weights | HF `stabilityai/TripoSR` @ `5b521936b01fbe1890f6f9baed0254ab6351c04a` | `model.ckpt` | 1677246742 | `429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee` | MIT | data |
| MV-Adapter code (`mv-adapter`) | @ `4277e0018232bac82bb2c103caf0893cedb711be` | source zip (codeload) | verify | verify on download/CI | Apache-2.0 | CLI `python -m scripts.texture_i2tex --variant sd21` |
| MV-Adapter weights | HF `huanngzh/mv-adapter` @ `6de4033df6b53366f3c009d22f5ec434bb55e59f` | `mvadapter_ig2mv_sd21.safetensors` (+ `tg2mv_sd21`) | 708310064 | `7940d6197be614fc6a3483ece1ed37cac850f94375d127ada6ae6464ce9252c3` | Apache-2.0 | data |
| SD 2.1 base (MV-Adapter dependency) | HF mirror `sd2-community/stable-diffusion-2-1-base` @ `4e63672c03103b6c636b8fb4119ba982469b2955` | 3 LFS + 10 config files | 2580061174 (fp16) / 5159966792 (fp32) | LFS pinned, configs verify | **CreativeML OpenRAIL++-M** | data |
| Python embeddable | **3.11.9** | `python-3.11.9-embed-amd64.zip` | 11249023 | verify on download/CI (python.org publishes MD5 + Sigstore only) | PSF-2.0 | `python.exe -I` |
| PyTorch | 2.11.0+cu128 (cp311) | `torch-2.11.0+cu128-cp311-cp311-win_amd64.whl` | 2753148611 | `90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5` | BSD-3-Clause | wheel, unpacked by us |
| torchvision | 0.26.0+cu128 (cp311) | `torchvision-0.26.0+cu128-cp311-cp311-win_amd64.whl` | 9313819 | `d26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3` | BSD-3-Clause | wheel |

**File counts.** These are primary records only. Alternates are listed in their sections.

**Pinned with an upstream SHA-256: 32 files.**

| Component | Files |
|---|---|
| Blender | 1 |
| AutoRemesher | 1 |
| trellis.cpp zip | 1 |
| trellis2-gguf | 20 (Q4 10 + Q8 10) |
| TripoSR `model.ckpt` | 1 |
| MV-Adapter SD2.1 adapters | 2 |
| SD 2.1 fp16 weights | 3 |
| BiRefNet `model.safetensors` | 1 |
| torch | 1 (cp311) |
| torchvision | 1 (cp311) |

**`verify on download/CI`: 22 files.**

| Component | Files | Upstream value available instead |
|---|---|---|
| Python 3.11.9 embeddable | 1 | MD5 and Sigstore bundle |
| Source archives: blender-skills, TripoSR, MV-Adapter | 3 | none; GitHub codeload zips have no published digest |
| SD 2.1 configs and tokenizer | 10 | git blob SHA-1 |
| TripoSR `config.yaml` | 1 | git blob SHA-1 |
| `facebook/dino-vitb16` `config.json` | 1 | git blob SHA-1 |
| BiRefNet `config.json`, `BiRefNet_config.py`, `birefnet.py` | 3 | git blob SHA-1 |
| `u2net.onnx`, `RealESRGAN_x2plus.pth`, `big-lama.pt` | 3 | none; GitHub release assets uploaded before digests existed (u2net has an MD5 in rembg's code) |

**Python dependency wheels.** All 28 direct-dependency wheels in section 7 carry a PyPI SHA-256.

**No upstream Windows wheel exists** for `torchmcubes`, `nvdiffrast` or `cvcuda`. These are K4 items.

---

## 1. Portable Blender: 5.2.5 LTS

**Which version, and why 5.2.**

- **5.2 is the current LTS line.** endoflife.date's API (`/api/blender.json`) marks 5.2 as `lts: true`. It was
  released 2026-07-14 and is supported until **2028-07-14**. Its latest patch is 5.2.5.
- **5.3.0 is a regular release** (2026-11-10, not LTS).
- **4.5 LTS ends sooner**, on 2027-07-14.
- **blender-skills requires 5.2 LTS or newer.** Its README says: "Requirements: Blender 5.2 LTS or newer", and it
  recommends 5.3.0.
- **blender.org's own LTS page could not be read.** It returned a Cloudflare "Just a moment..." page to `curl`, so the
  LTS status above rests on endoflife.date plus the blender-skills README.
- **Alternate:** 5.3.0.
  - File: `blender-5.3.0-windows-x64.zip`
  - Bytes: 425299259
  - SHA-256: `3ac567a63d59d9934f7b9213bfb27ba05760e1fb366f8f55c381573ec3eabfa8`
  - Source: `blender-5.3.0.sha256`

**The file.**

| Field | Value |
|---|---|
| URL | `https://download.blender.org/release/Blender5.2/blender-5.2.5-windows-x64.zip` (no redirect; served from `download.blender.org`) |
| Bytes | 405726688 (`content-length`; `last-modified` 2026-11-24) |
| SHA-256 | `1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a` (from `https://download.blender.org/release/Blender5.2/blender-5.2.5.sha256`) |
| Source tag | `v5.2.5` = `5f2fd03c4701bff02694e06c861d9a4658155710` (GitHub mirror `blender/blender`) |
| License | GPL-2.0-or-later |
| Archive | `.zip` |
| Entry point | headless: `blender.exe --background --factory-startup --python <harness.py> -- <args>` |

**License details.**

- `COPYING` at `v5.2.5` points to `doc/license/GPL-license.txt`, which is GPL v2.
- `doc/license/SPDX-license-identifiers.txt` maps that file to GPL-2.0-or-later.
- The bundled libraries carry their own licenses. The `doc/license/` folder lists Apache-2.0, BSD-2/3, BSL-1.0,
  GPL-3.0-or-later, LGPL-2.1, MIT, MPL-2.0 and Zlib.
- Links: https://github.com/blender/blender/blob/v5.2.5/COPYING and https://github.com/blender/blender/tree/v5.2.5/doc/license

**Unpacked layout.** We read the central directory with HTTP range requests (about 1.2 MB), so the whole zip was
not downloaded.

- **Size:** **7504 entries, 945123791 bytes unpacked.**
- **Layout:** a single top folder, `blender-5.2.5-windows-x64/`.

| Path inside the top folder | Bytes |
|---|---|
| `blender.exe` | 113095640 |
| `blender-launcher.exe` | 335312 |
| `blender.crt/vcruntime140.dll` | 124544 |
| `blender.crt/msvcp140.dll` | 557728 |
| `5.2/python/bin/python.exe` (Blender's own Python) | 106456 |

- **The MSVC runtime is bundled** in `blender.crt/`, so no VC++ redistributable is needed for Blender.

**Size against model-picker.** The zip is 406 MB and unpacks to 945 MB, so the peak during install is about 1.35 GB.
The 1.1 GB `portable-blender` label is close. The `portable-blender-core` label of 300 MB is below the download size.

## 2. `EL4CTEO/blender-skills`: v1.3.4

| Field | Value |
|---|---|
| Tag | `v1.3.4` (published 2026-11-27) = commit `11310568838d854fceff28e261e71854c2dab76b` |
| Release assets | none, so we download the source archive |
| URL | `https://codeload.github.com/EL4CTEO/blender-skills/zip/11310568838d854fceff28e261e71854c2dab76b` |
| Bytes and SHA-256 | **verify on download/CI** |
| Size from the git tree API | 191 files, 6731124 bytes. `skills/` alone is 115 files, 727834 bytes. |
| License | MIT: https://github.com/EL4CTEO/blender-skills/blob/11310568838d854fceff28e261e71854c2dab76b/LICENSE |
| Mode | Markdown agent skills plus helper scripts, used as prompt and reference context for the Claude `bpy` path |

**Why the archive is "verify".** GitHub publishes no digest for codeload archives. The `etag` header on the response
(`"6e4453c1…"`) is not a content SHA-256, and GitHub does not promise these zips stay byte-for-byte the same.

**Recommendation.** CI should fetch the archive at the commit, extract only `skills/**`, and ship that subset as an
app-built archive with a tree hash. The alternative is to fetch each needed file from
`raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>` and check it against its git blob SHA-1, which the tree API
gives.

**Scripts in the repo.**

- The repo holds 104 `.py` files. Its README runs `tools/run_tests.py`, which is 67 headless Blender tests.
- None of these may run on her PC unless they pass the plan's `bpy` validator. Treat the whole repo as **data**.

## 3. `huxingyi/autoremesher`: 1.2.0

| Field | Value |
|---|---|
| Tag | `1.2.0` (2026-08-23) = commit `d9ef96bd72f0b134dd7e51acf5904f32a5679704` |
| URL | `https://github.com/huxingyi/autoremesher/releases/download/1.2.0/autoremesher-1.2.0-win32-x86_64.zip` |
| Redirect | 302 to `release-assets.githubusercontent.com` |
| Bytes | 21529937 |
| SHA-256 | `f6184622cef84f0bcf032a0474df44e2076f4c10c159f1af0cb7230259af7476` (GitHub `digest`) |
| License | MIT: https://github.com/huxingyi/autoremesher/blob/d9ef96bd72f0b134dd7e51acf5904f32a5679704/LICENSE |
| Archive | `.zip` |
| Entry point | `autoremesher.exe` |

**Third-party code.**

- **Qt 5.15.2:** LGPL-3.0, shipped as DLLs in the zip (confirmed from the central directory below).
- **Vendored under `thirdparty/`:** `tbb` (Apache-2.0), `eigen` (MPL-2.0), `meshoptimizer` (MIT), `QtAwesome`,
  `QtWaitingSpinner` and `isotropicremesher`. Each has its own LICENSE in that folder at the commit.

**CLI.** The README at the tag documents a headless CLI mode:

```
autoremesher --input in.obj --output out.obj --report report.txt --target-quads 50000 \
  --edge-scaling 1.0 --sharp-edge 90.0 --smooth-normal 0.0 --adaptivity 1.0 --anisotropy 1.0
```

- **Formats:** input and output are OBJ.
- **Windows behaviour to check:** it is a Qt GUI app, so on Windows it may not write to stdout. Use `--report` and
  the exit code.
- **K2 or CI should confirm** that the Windows build honours the CLI flags without opening a window.

**Unpacked layout.** Read from the central directory by range request.

- **Size:** **30 entries, 54805072 bytes unpacked.**
- **Layout:** flat (no top folder).
- **Main files:**
  - `autoremesher.exe` (1751552 bytes)
  - `Qt5Core.dll`, `Qt5Gui.dll`, `Qt5Widgets.dll`, `Qt5Svg.dll` and `Qt5WinExtras.dll`
  - `platforms/qwindows.dll` and **`platforms/qoffscreen.dll`**. Use `QT_QPA_PLATFORM=offscreen` for headless runs.
  - `tbb.dll`
  - `opengl32sw.dll`, `libEGL.dll`, `libGLESv2.dll` and `d3dcompiler_47.dll`
  - **`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll` and `msvcp140_1.dll`**. The MSVC runtime is bundled.

## 4. `pwilkin/trellis.cpp` v0.8.1 + `ilintar/trellis2-gguf`

### 4.1 Runtime

| Field | Value |
|---|---|
| Tag | `v0.8.1` (2026-09-25). An annotated tag object `367f0672…` points to commit `c0bed38c1578f7e36e3e50c8ff1e38fa0d47583f`. |
| URL | `https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/trellis-cuda-windows-x64.zip` |
| Redirect | to `release-assets.githubusercontent.com` |
| Bytes | 715040905 |
| SHA-256 | `d2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48` (GitHub `digest`) |
| License | MIT: https://github.com/pwilkin/trellis.cpp/blob/v0.8.1/LICENSE |
| Archive | `.zip`, built with 7z, flat (no top folder) |
| CI | the `windows · cuda` job of the v0.8.1 release run (id 36128412730) concluded `success` |

**Central directory.** We read it with an HTTP range request for the last 128 KB, so the whole file was not
downloaded. It holds **9 entries, 866002256 bytes unpacked**:

| Entry | Unpacked bytes |
|---|---|
| `cublas64_13.dll` | 51569776 |
| `cublasLt64_13.dll` | 480693360 |
| `cudart64_13.dll` | 540784 |
| `ggml-base.dll` | 670720 |
| `ggml-cpu.dll` | 857600 |
| `ggml-cuda.dll` | 325486080 |
| `ggml.dll` | 61952 |
| `trellis-cli.exe` | 2943488 |
| `trellis-server.exe` | 3178496 |

**The other Windows assets in v0.8.1 are the wrong choice for her PC.** We record them so nobody pins them by mistake.

| Asset | Bytes | SHA-256 | Why not |
|---|---|---|---|
| `trellis-cuda12-windows-x64.zip` | 642052797 | `8b948b62fc857cab0e064d0962b9f7961a246620bddabbc8a0c00521db78dfb5` | CUDA 12.9.1, archs `60;61;70` only, **no `sm_120`** |
| `trellis-vulkan-windows-x64.zip` | 14131887 | `d6c70678635f5367f9aa93261e9310e7c0c327ca8395399cf2ef869ccc2e72ba` | possible no-CUDA fallback |
| `trellis-rocm-windows-x64.zip` | 190947402 | `87c3b3eaf14f241fdccc4618430329dd5c74033de191ced189cd889d1288f145` | AMD only |

Upstream's own installer (`install/install.ps1` at v0.8.1) picks `cuda12` only when compute capability is ≥ 6.0 and
< 7.5. Otherwise it picks `cuda`.

**CLI.** The README at v0.8.1 shows `trellis-cli <image.png> <out.glb> --models <DIR>`. Useful flags:

| Flag | What it does |
|---|---|
| `--res 512\|1024\|1536` | output resolution; default is the 1024 cascade |
| `--bg-removal threshold\|birefnet` | background removal; default auto |
| `--no-texture` | skip texturing |
| `--decim GRID` | decimation grid |
| `--atlas PX` | texture atlas size |
| `--box-uv` | box UV mapping |
| `--seed N` | random seed |
| `--steps N` | sampling steps |
| `--backend NAME` | compute backend |
| `--threads N` | CPU threads |
| `--require-gpu` | fail instead of falling back to CPU; **use this** |
| `--verbose` | more logging |
| `--fa-fast` / `--fa-f32` | attention precision |
| `--help` | full flag list |

- **Upstream's measured run:** 3:16 for a light input at res 1024 on an **RTX 5060 Ti (CUDA)**.
- **Server:** `trellis-server` exposes `GET /health` and `POST /generate` (multipart `image`; returns
  `model/gltf-binary`). We do not need it.

**Models folder.** `install.ps1` downloads all 10 files of the chosen quant (`q4/` or `q8/` subpath, same filenames,
`birefnet.gguf` included) into one flat folder passed as `--models DIR`. It uses `resolve/main`. We pin the commit
instead.

### 4.2 Weights: `ilintar/trellis2-gguf` @ `a57397bd3d351599d9729fc144b3f87c3f87d65b`

- **Repo:** last modified 2026-07-27, not gated, card `license: other` ("License: see the source model").
- **Redirects:** `resolve/` URLs redirect to `us.aws.cdn.hf.co` (Xet bridge). The `x-linked-etag` on
  `q4/ss_dec.gguf` matched `lfs.oid`.

**Q4: 10 files, 6546263488 bytes.** Without the optional `birefnet.gguf` it is 5663514464 bytes.

| Path | Bytes | SHA-256 (LFS oid) | URL |
|---|---|---|---|
| `q4/birefnet.gguf` | 882749024 | `10c5dd4dcac904cf81c9a16180eb66f167dd52ab55867f54a44567b0b2babbc1` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/birefnet.gguf` |
| `q4/dinov3.gguf` | 172662976 | `6473cf96fd275bf84f5cc0556975a2abaa10b641e4a07101dcad561df1917ef2` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/dinov3.gguf` |
| `q4/shape_dec.gguf` | 845423552 | `79a52ddfed3454f724683940c11cfbfcf76c427ab3b7fdeb4c3cfc6d26647de4` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/shape_dec.gguf` |
| `q4/shape_flow_1024.gguf` | 730520576 | `54e49e3408b9f77bdc85c3f5a400a58a1d9fc091e111986eda7caeaea621b305` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/shape_flow_1024.gguf` |
| `q4/shape_flow_512.gguf` | 730520576 | `de7b87a92280035258c94314258e3b8314de39e5f001eac1ada0b4087785fb63` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/shape_flow_512.gguf` |
| `q4/ss_dec.gguf` | 147379392 | `2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/ss_dec.gguf` |
| `q4/ss_flow.gguf` | 730496672 | `a43c6393ee4a763a03e382de750d4f62752bacf969940442fd856230e62b88c2` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/ss_flow.gguf` |
| `q4/tex_dec.gguf` | 845414272 | `20b208e402db907c6800dd4ad486a0d6e927e4511a6ff87fb51049794988927b` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/tex_dec.gguf` |
| `q4/tex_flow_1024.gguf` | 730548224 | `028d3be82075f8a4d8b4bd08985e1215ac3783ed332dbf7e8fd6535fcdd3d5a8` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/tex_flow_1024.gguf` |
| `q4/tex_flow_512.gguf` | 730548224 | `fff7bca6418ad607b8b9ff24034ff63f591d0a9b72f308960bffd6f5cd17390b` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q4/tex_flow_512.gguf` |

**Q8: 10 files, 9997159776 bytes.**

| Path | Bytes | SHA-256 (LFS oid) | URL |
|---|---|---|---|
| `q8/birefnet.gguf` | 882749024 | `10c5dd4dcac904cf81c9a16180eb66f167dd52ab55867f54a44567b0b2babbc1` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/birefnet.gguf` |
| `q8/dinov3.gguf` | 323657920 | `0dd4ffd4b46a248f5b7d49c35275d68461fbf73f57ddb4c1fa8afb4f7bb45a0d` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/dinov3.gguf` |
| `q8/shape_dec.gguf` | 881361568 | `0de7c7a675022dd8696d526a9279e5a50b2a35c8a79452f434a72dc53d40f169` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/shape_dec.gguf` |
| `q8/shape_flow_1024.gguf` | 1376125952 | `997e9fc10ab95fda11c4cd1cbaf425101980ac36a2ef80e9c83e0b9c4bfc9680` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/shape_flow_1024.gguf` |
| `q8/shape_flow_512.gguf` | 1376125952 | `29b639f4ff22ded8f91b619376a835f64b9874b0ebcadb9ac6c305195bf5d1f9` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/shape_flow_512.gguf` |
| `q8/ss_dec.gguf` | 147379392 | `2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/ss_dec.gguf` |
| `q8/ss_flow.gguf` | 1376059040 | `ea6d8a42b20661a5c6a52e5ffbdc1df7aca9b212792193873b418c69f871422c` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/ss_flow.gguf` |
| `q8/tex_dec.gguf` | 881344576 | `88b4fced46455e02f316664d5c43584a311921dd9a1cdc1b7b7d981cca9214d4` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/tex_dec.gguf` |
| `q8/tex_flow_1024.gguf` | 1376178176 | `cb2cb3aee74ba09c018f918ed8c146bc7e4f96335b61fa0d1fc1ff1a7811e6da` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/tex_flow_1024.gguf` |
| `q8/tex_flow_512.gguf` | 1376178176 | `389a2cbdda59d53b21e5989650d9d36b7ac603266eaef06712cd07a9fc377210` | `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/q8/tex_flow_512.gguf` |

**Files shared between quants.** `birefnet.gguf` (`10c5dd4d…`) and `ss_dec.gguf` (`2790b5ee…`) are byte-identical in
Q4 and Q8. The upstream README says BiRefNet is "optional background removal, CUDA only". If the app does its own
matting and passes `--bg-removal threshold`, it can skip `birefnet.gguf`. Keep it in the set until a test shows
`trellis-cli` starts without it.

**Weight licenses.** Each source is listed separately; the GGUF repo itself defers to the source models.

| Part | Source | License |
|---|---|---|
| flows and decoders | `microsoft/TRELLIS.2-4B` (`af44b45f…`) and `microsoft/TRELLIS-image-large` (`25e0d31f…`) | **MIT** (HF card) |
| `dinov3.gguf` | `timm/vit_large_patch16_dinov3.lvd1689m` (`30c11095…`) | **DINOv3 License** (`license: other`, `license_name: dinov3-license`): https://ai.meta.com/resources/models-and-libraries/dinov3-license |
| `birefnet.gguf` | `ZhengPeng7/BiRefNet` | **MIT** |

The DINOv3 terms were not reviewed here. Read the linked license before shipping. The model-picker label "MIT,
ungated" is incomplete.

## 5. `VAST-AI-Research/TripoSR`

**Repo and code.**

| Field | Value |
|---|---|
| Releases | none |
| Pin | `main` head = commit `107cefdc244c39106fa830359024f6a2f1c78871` (2026-06-04) |
| Code archive | `https://codeload.github.com/VAST-AI-Research/TripoSR/zip/107cefdc244c39106fa830359024f6a2f1c78871`: **verify on download/CI** (no published digest) |
| License | MIT: https://github.com/VAST-AI-Research/TripoSR/blob/107cefdc244c39106fa830359024f6a2f1c78871/LICENSE |

**Weights.** From `stabilityai/TripoSR` @ `5b521936b01fbe1890f6f9baed0254ab6351c04a`. The card says `mit`, not gated.

| File | Bytes | SHA-256 |
|---|---|---|
| `model.ckpt` | 1677246742 | `429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee` (LFS) |
| `config.yaml` | 987 | verify (git blob SHA-1 `fa3e59a701f02679bd1dca02fbaf97306174d291`) |

URLs: `https://huggingface.co/stabilityai/TripoSR/resolve/5b521936b01fbe1890f6f9baed0254ab6351c04a/<file>`.

**Hidden downloads.** These must be pinned and pre-placed, because the plan runs Python offline.

1. **The DINO config.**
   - `tsr/models/tokenizers/image.py` calls `hf_hub_download(repo_id="facebook/dino-vitb16", filename="config.json")`
     at construction.
   - Pin `facebook/dino-vitb16` @ `f205d5d8e640a89a2b8ef0369670dfc37cc07fc2`: `config.json`, 454 bytes, verify (git
     blob SHA-1 `77374d76174bf4b940cc485b61568ff27fcbbc0d`). License Apache-2.0.
   - Only the config is fetched. The ViT weights are inside `model.ckpt`.
   - `TSR.from_pretrained` (in `tsr/system.py`, about lines 52–63) uses `os.path.isdir` and loads
     `config.yaml` and `model.ckpt` from a local folder when given one through `--pretrained-model-name-or-path`.
   - The DINO `config.json` fetch inside the image tokenizer still calls `hf_hub_download`. So the harness must set
     `HF_HUB_OFFLINE=1` and pre-seed the HF cache, or patch that call.
2. **The rembg model.**
   - `run.py` calls `rembg.new_session()`. The default `u2net` session uses `pooch.retrieve` to fetch
     `https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx` (175997641 bytes).
   - The GitHub `digest` is empty, so this file is **verify on download/CI**. rembg's own code carries
     `md5:60024c5c889badc19c04ad937298a77b` (in `rembg/sessions/u2net.py` at v2.0.88). rembg is MIT.
   - **Or skip it:** pass `--no-remove-bg` and do the matting in the app. Then u2net and onnxruntime are not needed.

**CLI.** From `run.py` at the commit. The values shown are the script's defaults.

```
python run.py <image...> --device cuda:0 --pretrained-model-name-or-path <dir> --chunk-size 8192 \
  --mc-resolution 256 [--no-remove-bg] --foreground-ratio 0.85 --output-dir <dir> \
  --model-save-format obj|glb [--bake-texture --texture-resolution 2048] [--render]
```

**Dependencies.** From `requirements.txt` at the commit. Native means the package has compiled parts.

| Requirement | Native? | Prebuilt Windows wheel upstream | Notes |
|---|---|---|---|
| `omegaconf==2.3.0` | no | py3 wheel | |
| `Pillow==10.1.0` | yes | cp38–cp312 | **no cp313** |
| `einops==0.7.0` | no | py3 | |
| `git+https://github.com/tatsy/torchmcubes.git` | **yes, C++/CUDA** | **none** (not on PyPI) | **prebuild in CI (K4)**. MPL-2.0. Without nvcc it builds CPU-only and warns. |
| `transformers==4.35.0` | no | py3 | pulls in `tokenizers>=0.14,<0.15` |
| (`tokenizers==0.14.1`) | yes, Rust | **cp37–cp311 only** | **this is what forces Python 3.11** |
| `trimesh==4.0.5` | no | py3 | |
| `rembg` | no | py3 (2.0.88) | pulls in `onnxruntime` (cp311–cp314 at 1.32.0) and `pooch` |
| `huggingface-hub` | no | py3 | the latest, 2.5.0, will not satisfy transformers 4.35's `<1.0` bound. K4 picks the version. |
| `imageio[ffmpeg]` | ffmpeg binary | `imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl` | needed only for `--render` video. Can skip. |
| `gradio` | no | py3 | `gradio_app.py` only, **not needed** for the CLI |
| `xatlas==0.0.9` | yes | cp37–cp312 | |
| `moderngl==5.10.0` | yes | cp37–cp312 | `--bake-texture` only. Needs an OpenGL standalone context. |

**Prebuild in CI for TripoSR:** `torchmcubes`, built against the exact torch 2.11.0+cu128 / cp311 with
`TORCH_CUDA_ARCH_LIST` including `12.0`.

## 6. `huanngzh/MV-Adapter`

**Repo and code.**

| Field | Value |
|---|---|
| Releases | none |
| Pin | `main` head = commit `4277e0018232bac82bb2c103caf0893cedb711be` (2025-06-26) |
| Code archive | `https://codeload.github.com/huanngzh/MV-Adapter/zip/4277e0018232bac82bb2c103caf0893cedb711be`: **verify on download/CI** |
| License | Apache-2.0: https://github.com/huanngzh/MV-Adapter/blob/4277e0018232bac82bb2c103caf0893cedb711be/LICENSE |
| Entry point | `python -m scripts.texture_i2tex --variant sd21 ...` (image-conditioned), or `scripts.texture_t2tex --variant sd21` |

**Adapter weights.** From `huanngzh/mv-adapter` @ `6de4033df6b53366f3c009d22f5ec434bb55e59f`. The card says
`apache-2.0`, not gated. URLs: `https://huggingface.co/huanngzh/mv-adapter/resolve/6de4033df6b53366f3c009d22f5ec434bb55e59f/<file>`.

| File | Used by | Bytes | SHA-256 (LFS) |
|---|---|---|---|
| `mvadapter_ig2mv_sd21.safetensors` | `texture_i2tex --variant sd21` | 708310064 | `7940d6197be614fc6a3483ece1ed37cac850f94375d127ada6ae6464ce9252c3` |
| `mvadapter_tg2mv_sd21.safetensors` | `texture_t2tex --variant sd21` | 510001528 | `12e65dd9e7edac7d2a2b55be01fdf3f0ad42df43adf702dd340041db74878e8b` |

**The SD 2.1 base model** (`base_model = "stabilityai/stable-diffusion-2-1-base"` in both texture scripts).

- **The official repo is gone.** `https://huggingface.co/api/models/stabilityai/stable-diffusion-2-1-base` (and
  `stable-diffusion-2-1`) now answers **401**. HF forum threads report it removed, with no official reason.
- **Two community mirrors answer 200:**
  - `sd2-community/stable-diffusion-2-1-base` @ `4e63672c03103b6c636b8fb4119ba982469b2955`
  - `Manojb/stable-diffusion-2-1-base` @ `0094d483a120f3f33dafbd187ea4aa60d10de75c`
- **The two mirrors agree.** All 28 files have identical sizes and oids (LFS SHA-256 and git blob SHA-1). That is
  corroboration between the mirrors only. Neither can be checked against Stability's original any more.
- **License:** **CreativeML OpenRAIL++-M** (card `license: openrail++`). It is a use-restricted license, not
  Apache-2.0. The mirror carries no LICENSE file; the card links to the now-unreachable Stability copy.
- **This choice is the owner's.** See Blockers.

The MV-Adapter script calls `from_pretrained(base_model)` with **no `variant`**, so as written it loads the fp32 files.
The K4 harness should pass `variant="fp16"` (half the download).

Files at the sd2-community commit (diffusers layout; `safety_checker` is null in `model_index.json`). URLs:
`https://huggingface.co/sd2-community/stable-diffusion-2-1-base/resolve/4e63672c03103b6c636b8fb4119ba982469b2955/<path>`.

| Path | Bytes | SHA-256 |
|---|---|---|
| `feature_extractor/preprocessor_config.json` | 342 | verify (git blob SHA-1 5294955ff7801083f720b34b55d0f1f51313c5c5) |
| `model_index.json` | 543 | verify (git blob SHA-1 0f48b2256e823029112effea0c3586bf369da56c) |
| `scheduler/scheduler_config.json` | 346 | verify (git blob SHA-1 b68a817036d3f5c36537e9c332a42c7e63a9d4e9) |
| `text_encoder/config.json` | 613 | verify (git blob SHA-1 f9ac7c0b3b341525cd1b65e1a715128fee97b25c) |
| `text_encoder/model.fp16.safetensors` | 680821096 | `681c555376658c81dc273f2d737a2aeb23ddb6d1d8e5b3a7064636d359a22668` |
| `text_encoder/model.safetensors` | 1361597018 | `cce6febb0b6d876ee5eb24af35e27e764eb4f9b1d0b7c026c8c3333d4cfc916c` |
| `tokenizer/merges.txt` | 524619 | verify (git blob SHA-1 76e821f1b6f0a9709293c3b6b51ed90980b3166b) |
| `tokenizer/special_tokens_map.json` | 460 | verify (git blob SHA-1 ae0c5be6f35217e51c4c000fd325d8de0294e99c) |
| `tokenizer/tokenizer_config.json` | 807 | verify (git blob SHA-1 65d055d1103982d6ba7cf1c5c876a9413077daf5) |
| `tokenizer/vocab.json` | 1059962 | verify (git blob SHA-1 469be27c5c010538f845f518c4f5e8574c78f7c8) |
| `unet/config.json` | 911 | verify (git blob SHA-1 0fa07f924dabbf7517dc62af845cd31573bc09e3) |
| `unet/diffusion_pytorch_model.fp16.safetensors` | 1731904736 | `28ec9cf3b239c0751c201b1f6fb46b551df5862731b30a37aa1360101cb3fbab` |
| `unet/diffusion_pytorch_model.safetensors` | 3463726498 | `6dfae3e5f7d459b50f4b0850ead945972c75bb0e1897628933e169eb43974214` |
| `vae/config.json` | 553 | verify (git blob SHA-1 9421ac5a7caf02657fa559cffe7c73a47572cd64) |
| `vae/diffusion_pytorch_model.fp16.safetensors` | 167335342 | `3e4c08995484ee61270175e9e7a072b66a6e4eeb5f0c266667fe1f45b90daf9a` |
| `vae/diffusion_pytorch_model.safetensors` | 334643276 | `a1d993488569e928462932c8c38a0760b874d166399b14414135bd9c42df5815` |

| Set | Bytes |
|---|---|
| fp16 LFS set | 2580061174 |
| fp32 LFS set | 5159966792 |

The `.bin`, `.ckpt` and `v2-1_512-*` files are not needed.

**Other models MV-Adapter loads at runtime.** All are needed offline.

**BiRefNet.**

- Loaded as `AutoModelForImageSegmentation.from_pretrained("ZhengPeng7/BiRefNet", trust_remote_code=True)`, which
  **executes Python code from the HF repo**.
- Pin `ZhengPeng7/BiRefNet` @ `e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4`. License MIT.

| File | Bytes | SHA-256 |
|---|---|---|
| `model.safetensors` | 444473596 | `9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154` (LFS) |
| `config.json` | 405 | verify (git blob SHA-1 `06d8fa9d7f2f4c6f1cf0dc6e7bfd194153176a42`) |
| `BiRefNet_config.py` | 298 | verify (git blob SHA-1 `37c8ac58bec2f52dac34204978a7b61b69e3da76`) |
| `birefnet.py` | 91896 | verify (git blob SHA-1 `8dea801e2b56facb8486ba351e6f91c3e664eb6d`) |

The remote code must be pinned, vendored and reviewed, then loaded from a local folder.

**Upscaler and inpainter checkpoints.** The `upscaler_ckpt_path` and `inpaint_ckpt_path` are hard-coded to
`./checkpoints/`. Neither GitHub asset has a `digest`, so both are **verify on download/CI**.

| File | Bytes | URL | License |
|---|---|---|---|
| `RealESRGAN_x2plus.pth` | 67061725 | `https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth` | Real-ESRGAN, BSD-3-Clause |
| `big-lama.pt` | 205669692 | `https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt` | `Sanster/models` has no repo license; upstream LaMa (`advimman/lama`) is Apache-2.0 |

**Total for the MV-Adapter SD2.1 image-to-texture path:** 4005576251 bytes (about 4.0 GB). That is fp16 SD base +
`ig2mv_sd21` + BiRefNet + RealESRGAN + big-lama. It does not include the code, Python or torch.

**Dependencies.** From `requirements.txt` and `setup.py` at the commit. Wheels are in section 7. torch and torchvision
are separate.

| Requirement | Native? | Prebuilt Windows wheel upstream | Notes |
|---|---|---|---|
| `controlnet_aux` | no | py3 | |
| `diffusers` | no | py3 | |
| `transformers` | no | py3 | **conflicts with TripoSR's `==4.35.0` pin.** Use separate site dirs (see Risks). |
| `peft` | no | py3 | |
| `numpy` | yes | cp311 | |
| `huggingface_hub` | no | py3 | |
| `accelerate` | no | py3 | |
| `opencv-python` | yes | cp37-abi3 | |
| `safetensors` | yes | cp310-abi3 | |
| `pillow` | yes | yes | |
| `omegaconf` | no | py3 | |
| `trimesh` | no | py3 | |
| `einops` | no | py3 | |
| `gradio` | no | py3 | demo only, **not needed** |
| `timm` | no | py3 | |
| `kornia` | no | py3 | |
| `scikit-image` | yes | cp311 | |
| `sentencepiece` | yes | cp311 | |
| `git+https://github.com/NVlabs/nvdiffrast.git` | **yes, CUDA** | **none** (not on PyPI; GitHub v0.4.0 has no assets) | see below |
| `pytorch-lightning` | no | py3 | "for training", **not needed** |
| `spandrel==0.4.1` | no | py3 | |
| `open3d` | yes | cp310–cp314 (0.20.0) | MIT |
| `pymeshlab` | yes | cp310–cp314 (2025.7.post1) | **GPL-3.0** (PyPI `GPL3`) |
| `cvcuda_cu12` | yes, CUDA | **none for Windows** | see below |

**nvdiffrast.**

- **Pin:** `v0.4.0` = commit `253ac4fcea7de5f396371124af597e6cc957bfae`.
- **Build mode:** at v0.4.0, `setup.py` builds a `CUDAExtension` ahead of time at install
  (`pip install … --no-build-isolation`). So a wheel prebuilt in CI (for torch 2.11.0+cu128, cp311,
  `TORCH_CUDA_ARCH_LIST` including `12.0`) should not need a compiler on her PC. **Prebuild in CI (K4).**
- **License:** "Nvidia Source Code License (1-Way Commercial)" (GitHub `NOASSERTION`). Section 3.3: *"The Work and
  any derivative works thereof only may be used or intended for use non-commercially … 'non-commercially' means for
  research or evaluation purposes only."* See Blockers.
- **Where it is imported:** `mvadapter/utils/mesh_utils/render.py` and `warp.py`, both at import time through
  `mesh_utils/__init__.py`.

**cvcuda.**

- **No Windows build.** The CV-CUDA README says Python bindings ship "on Linux x86_64 and aarch64 SBSA"; its platform
  badge says "linux-64 | win-64 wsl2". PyPI `cvcuda-cu12==0.19.0` has no `win_amd64` wheel. License Apache-2.0.
- **Where it is needed:** `mvadapter/utils/mesh_utils/uv.py:379`. `uv_padding()` lazily imports `.cv_ops.inpaint_cvc`
  (`cvcuda.inpaint`), and the texture pipeline's default (`uv_padding=True`) reaches it.
  `cv_ops.batch_erode` / `batch_dilate` use `cvcuda.morphology`.
- **Fix:** K4 must replace `cv_ops.py` with an OpenCV (`cv2.inpaint`, `cv2.erode` / `cv2.dilate`) or kornia version.
  This is a patch to upstream code, not a wheel.

## 7. Python embeddable package and wheels

**Pick: Python 3.11.9 (`python-3.11.9-embed-amd64.zip`).**

**Why 3.11:**

- **TripoSR's exact pin forces it.** `transformers==4.35.0` needs `tokenizers<0.15`, and `tokenizers` 0.14.x has
  Windows wheels only up to cp311. 3.11 is the only Python that installs TripoSR's pins unmodified with no compiler.
- **Everything else has cp311 wheels:** torch cu128, open3d, pymeshlab, xatlas, moderngl, Pillow 10.1.0 and
  onnxruntime.
- **3.11.9 is the last 3.11 release with Windows binaries.** Later 3.11.x releases are source-only security releases.
  The latest `3.11.x` folder on python.org/ftp is 3.11.18, but only 3.11.9 has `embed-amd64.zip`.

| Field | Value |
|---|---|
| URL | `https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip` (no redirect) |
| Bytes | 11249023 (python.org API `filesize`, matches `content-length`) |
| SHA-256 | **verify on download/CI**. python.org's release-file API gives `md5_sum` = `6d9aa08531d48fcc261ba667e2df17c4` and an empty `sha256_sum` for this release. |
| Signatures | `…embed-amd64.zip.sigstore` (200) and `.asc` (200) are published. CI should verify the Sigstore bundle, then record the SHA-256. |
| License | PSF-2.0 |

**Alternates.**

| Version | File | Bytes | SHA-256 | Catch |
|---|---|---|---|---|
| 3.13.17 | `https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip` | 11441267 | `9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38` (python.org API `sha256_sum`) | TripoSR pins must be bumped |
| 3.12.10 | `https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip` | 11133606 | MD5 only (`fe8ef205f2e9c3ba44d0cf9954e1abd3`); Sigstore available | TripoSR's `transformers` must be bumped to a version using tokenizers ≥ 0.15, which has cp312 |

The TripoSR bumps for 3.13 would be:

- `Pillow==10.1.0` → 11+ (13.0.0 has cp313)
- `transformers==4.35.0` / `tokenizers 0.14` → newer
- `xatlas==0.0.9` → 0.0.11 (cp313)
- `moderngl==5.10.0` → 5.13.0 (cp313)

**PyTorch.** From the `cu128` index, hashes from the `#sha256=` link fragment. Host:
`download-r2.pytorch.org/whl/cu128/` (`+` URL-encoded as `%2B`). License BSD-3-Clause.

- **Why cu128:** CUDA 12.8 is the CUDA line PyTorch builds for Blackwell (`sm_120`); K4 should confirm
  `torch.cuda.get_arch_list()` includes `sm_120`. model-picker's driver warning already cites "PyTorch CUDA 12.8/12.9".
- **Version:** 2.11.0 is the newest torch on the `cu128` index. The newer `cu130` index has 2.14.x.
- **Pairing:** torchvision 0.26.0 is the release paired with torch 2.11.0. K4 confirms this.

| File | Bytes | SHA-256 |
|---|---|---|
| `torch-2.11.0+cu128-cp311-cp311-win_amd64.whl` | 2753148611 | `90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5` |
| `torchvision-0.26.0+cu128-cp311-cp311-win_amd64.whl` | 9313819 | `d26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3` |
| (alt) `torch-2.11.0+cu128-cp312-cp312-win_amd64.whl` | 2753189216 | `7c78215c3af4f62e63f2b2e360f1722fc719b0853c7ac22666483d9810613a4c` |
| (alt) `torchvision-0.26.0+cu128-cp312-cp312-win_amd64.whl` | 9585013 | `8c0d1c4fbb2c9a4d5d41d0aaa87da20e525bcb2a154ce405725b0be59456804b` |

**Direct-dependency wheels for cp311 / win_amd64.** Each comes from PyPI JSON, with `digests.sha256`.

- **Exact pins** are used where upstream pins a version.
- **Otherwise** the row is the newest release with a cp311-compatible Windows or pure wheel on 2026-11-28.
- **This is not a resolved lock.** Transitive dependencies and version compatibility are K4's job. For example,
  `huggingface-hub 2.5.0` will not satisfy `transformers 4.35.0`.
- **Not listed** (not needed at runtime): `gradio`, `pytorch-lightning`.
- **The two transformers rows are TripoSR's.** The `transformers` 4.35.0 and `tokenizers` 0.14.1 rows are
  TripoSR's exact pins. MV-Adapter's own `transformers`/`tokenizers` versions (needed by current `diffusers`) are
  K4's pick for its separate site dir.

| Package | Version | Wheel | Bytes | SHA-256 |
|---|---|---|---|---|
| `omegaconf` | 2.3.0 | [`omegaconf-2.3.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/e3/94/1843518e420fa3ed6919835845df698c7e27e183cb997394e4a670973a65/omegaconf-2.3.0-py3-none-any.whl) | 79500 | `7b4df175cdb08ba400f45cae3bdcae7ba8365db4d165fc65fd04b050ab63b46b` |
| `Pillow` | 10.1.0 | [`Pillow-10.1.0-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/b1/38/31def4109acd4db10672df6f806b175c0d21458f845ddc0890e43238ba7c/Pillow-10.1.0-cp311-cp311-win_amd64.whl) | 2609067 | `0f7c276c05a9767e877a0b4c5050c8bee6a6d960d7f0c11ebda6b99746068c2a` |
| `einops` | 0.7.0 | [`einops-0.7.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/29/0b/2d1c0ebfd092e25935b86509a9a817159212d82aa43d7fb07eca4eeff2c2/einops-0.7.0-py3-none-any.whl) | 44599 | `0f3096f26b914f465f6ff3c66f5478f9a5e380bb367ffc6493a68143fbbf1fd1` |
| `transformers` | 4.35.0 | [`transformers-4.35.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/9a/06/e4ec2a321e57c03b7e9345d709d554a52c33760e5015fdff0919d9459af0/transformers-4.35.0-py3-none-any.whl) | 7920519 | `45aa9370d7d9ba1c43e6bfa04d7f8b61238497d4b646e573fd95e597fe4040ff` |
| `tokenizers` | 0.14.1 | [`tokenizers-0.14.1-cp311-none-win_amd64.whl`](https://files.pythonhosted.org/packages/c3/29/0d9975fb739bdbefc73b6c23f335ea18e752fe6d2e91f3266a10dc8be140/tokenizers-0.14.1-cp311-none-win_amd64.whl) | 2195953 | `c65d76052561c60e17cb4fa289885ed00a9995d59e97019fac2138bd45142057` |
| `trimesh` | 4.0.5 | [`trimesh-4.0.5-py3-none-any.whl`](https://files.pythonhosted.org/packages/c4/28/f3c55fad13f908fdbedd763ed63bd07f409c32ef40bb0381d6107738fed3/trimesh-4.0.5-py3-none-any.whl) | 688495 | `d139a9108fc7d68a9cd3f5788528eadc20f25a10ae915922b4a2768e0b23d943` |
| `rembg` | 2.0.88 | [`rembg-2.0.88-py3-none-any.whl`](https://files.pythonhosted.org/packages/af/d0/731d0489ce71ab7e4e7971ae41a94ed942c2b459455dd610e162624ad125/rembg-2.0.88-py3-none-any.whl) | 71509 | `f07b5299a8b6a6dbfa65832ee96b44180800a635eb19aa006de8587051ac0385` |
| `onnxruntime` | 1.32.0 | [`onnxruntime-1.32.0-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/07/ff/c797464da311c580ec477077a5c65d7841599a46c35392b5978c0a5ae9a4/onnxruntime-1.32.0-cp311-cp311-win_amd64.whl) | 16695880 | `d7e0c45cc5f456ad7805e6dd256a7662736cda9c2fd17becae194eb3c2f6df72` |
| `huggingface-hub` | 2.5.0 | [`huggingface_hub-2.5.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/2f/fa/918231dbefebfee731685a29f7677c7105bf59901532c416aa333a91959f/huggingface_hub-2.5.0-py3-none-any.whl) | 863578 | `f8565260f2031f5a62301d01d8d80bf6f889390f3c3f1b1cfe6d7e10b5a02db8` |
| `imageio` | 2.38.2 | [`imageio-2.38.2-py3-none-any.whl`](https://files.pythonhosted.org/packages/30/34/7fb055831d4dd5aa9994cc296b61e341f4cd5221c8119b15b0617c721c61/imageio-2.38.2-py3-none-any.whl) | 328689 | `d71174e7af8369a4f73525c5b1c0d2621eb2827ed3cfd7327560be02ac1b4084` |
| `imageio-ffmpeg` | 0.8.2 | [`imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl`](https://files.pythonhosted.org/packages/d9/07/73b19acba7237928a8199c5526d9370b842bf51db457c4cbe835d7d2b9cd/imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl) | 38893844 | `c5d528e1daa9c17c71d7a600c31e1a0983ca739a20dd014159b2b7431b0b1ea7` |
| `xatlas` | 0.0.9 | [`xatlas-0.0.9-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/a0/d1/d24eb80e01386d3658aa1cd15fb8a0f3c741364c498ae9eb5a0a48fcd3d3/xatlas-0.0.9-cp311-cp311-win_amd64.whl) | 193130 | `2b0cfe28f0e9cd9ce96bb95301c11e82034f174ddb5d3b8557ccd278326d1b08` |
| `moderngl` | 5.10.0 | [`moderngl-5.10.0-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/e8/ae/67361866c2845471ee429a94e83add71ddb8a74387218fcfd2bd12dc60f7/moderngl-5.10.0-cp311-cp311-win_amd64.whl) | 104427 | `996e2963df7b9d0d82cedc80e970f4cbf214cc98b09d14cc2681f2e786477367` |
| `diffusers` | 0.43.0 | [`diffusers-0.43.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/6f/11/c07b85f2de44a3b554531e8f6d227082faf4cbd2715b0d35fbe64ae202be/diffusers-0.43.0-py3-none-any.whl) | 6518637 | `8afb8ff1b09d693854de0412d8bdc94fc9e6e6e4efefb2386c616f64a4dc9ac6` |
| `peft` | 0.22.0 | [`peft-0.22.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/60/f2/107e752b64f5636ff92aed4010bad2448d9dd15d9fcf6c1c01b1075dfd76/peft-0.22.0-py3-none-any.whl) | 886740 | `397f09710e3e1b6ad730211468839aa271732b51a50e99d4f44f2a6e8d9a9f0b` |
| `numpy` | 2.4.6 | [`numpy-2.4.6-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/c5/31/7fc6239c12bce7e931463251cca4426c465e1876ba3cc785402ef4dd8f4e/numpy-2.4.6-cp311-cp311-win_amd64.whl) | 12608406 | `1e254a00cdf42b1e4d5b3d68d33af63268d41340d8885df2ab6470f2e1500147` |
| `accelerate` | 1.16.0 | [`accelerate-1.16.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/29/8e/d77aa769cf76472ede10e73e5c27ed22587ff12091fdd7408bc390f41af7/accelerate-1.16.0-py3-none-any.whl) | 389390 | `180885b6d7b05a19dc2dd6f722c5ce930f615e81e9e5f79d3ca910ddb9e6859e` |
| `opencv-python` | 5.1.0.95 | [`opencv_python-5.1.0.95-cp37-abi3-win_amd64.whl`](https://files.pythonhosted.org/packages/b2/40/e8c3938d34f22e629a7c599482360b1cadebc22b3c5b25bbbdccded52624/opencv_python-5.1.0.95-cp37-abi3-win_amd64.whl) | 47965460 | `ab505983b1c1e21e89b5c43bf59cccc805b8aa7981f4385a17812efa63ceccb9` |
| `safetensors` | 0.8.0 | [`safetensors-0.8.0-cp310-abi3-win_amd64.whl`](https://files.pythonhosted.org/packages/1b/6d/3fba214c1e5e0f69991677ec3bc17023f0421776975e1de0c682dca475e2/safetensors-0.8.0-cp310-abi3-win_amd64.whl) | 355540 | `096ec1a98435df7beb08853bb5aa9081a84f23d0adc67ed1a0a10550f608373f` |
| `timm` | 1.0.31 | [`timm-1.0.31-py3-none-any.whl`](https://files.pythonhosted.org/packages/aa/bb/b909b8f0517a8fa00ffb3a9a0ddb20da9dbe3554eb68dfc3c9a2db99db76/timm-1.0.31-py3-none-any.whl) | 2798714 | `5bd50f7d0fe6d09bf9285ac2523234a1b7e6bf075c0be3e7aed09139fcb617c7` |
| `kornia` | 0.9.2 | [`kornia-0.9.2-py3-none-any.whl`](https://files.pythonhosted.org/packages/b9/07/274fef1f0d8e230ef1049a1a1fe89651d090bf5de52a40e4d5e402738290/kornia-0.9.2-py3-none-any.whl) | 2214099 | `3b0340c196106fbdd4cbcd2186abe02e4f16c76c2b5e1a3c5e219c849fdd18db` |
| `scikit-image` | 0.26.0 | [`scikit_image-0.26.0-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/d3/c6/2eeacf173da041a9e388975f54e5c49df750757fcfc3ee293cdbbae1ea0a/scikit_image-0.26.0-cp311-cp311-win_amd64.whl) | 11878486 | `9490360c8d3f9a7e85c8de87daf7c0c66507960cf4947bb9610d1751928721c7` |
| `sentencepiece` | 0.2.3 | [`sentencepiece-0.2.3-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/c1/ed/8c25ed68a0e9380813f880b0bc3d986f232191e0989d035253c8deb8cfbf/sentencepiece-0.2.3-cp311-cp311-win_amd64.whl) | 1653925 | `a01e76cf49a0c1abc527c4e5fd6d3a87a3139a1d3ad2d5761567179a70805cce` |
| `spandrel` | 0.4.1 | [`spandrel-0.4.1-py3-none-any.whl`](https://files.pythonhosted.org/packages/d3/1e/5dce7f0d3eb2aa418bd9cf3e84b2f5d2cf45b1c62488dd139fc93c729cfe/spandrel-0.4.1-py3-none-any.whl) | 305217 | `49a39aa979769749a42203428355bc4840452854d6334ce0d465af46098dd448` |
| `open3d` | 0.20.0 | [`open3d-0.20.0-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/9d/9b/d4138598ab720b1594f9ab6371d52ee0cb413e6b4406d7cb0a7c4994a9b9/open3d-0.20.0-cp311-cp311-win_amd64.whl) | 77478508 | `bb3633fef10b1024cbf10a98f0457de26498b40f93c91b7029865d53e3e7a114` |
| `pymeshlab` | 2025.7.post1 | [`pymeshlab-2025.7.post1-cp311-cp311-win_amd64.whl`](https://files.pythonhosted.org/packages/e6/56/c4383522d9603cca76ad0c1c886014bf6ac4e79df96018e13025c669b068/pymeshlab-2025.7.post1-cp311-cp311-win_amd64.whl) | 55210937 | `3c1b87f3d6e6c8b129311b44f5c75a22df23c969b9d4300843286220a0d2a49c` |
| `controlnet-aux` | 0.0.10 | [`controlnet_aux-0.0.10-py3-none-any.whl`](https://files.pythonhosted.org/packages/51/3b/e1608b5bca98bcdaa2c74286fcc0457f3c0a8c99e25e3e4065c184f92c7f/controlnet_aux-0.0.10-py3-none-any.whl) | 290398 | `cad3480d62c7df1ae569258a659c88d730873323d2adbb9f6f7aebd87917df3b` |
| `pooch` | 1.9.0 | [`pooch-1.9.0-py3-none-any.whl`](https://files.pythonhosted.org/packages/2a/2d/d4bf65e47cea8ff2c794a600c4fd1273a7902f268757c531e0ee9f18aa58/pooch-1.9.0-py3-none-any.whl) | 67175 | `f265597baa9f760d25ceb29d0beb8186c243d6607b0f60b83ecf14078dbc703b` |

Each wheel name links to its `files.pythonhosted.org` URL, taken from the PyPI JSON `url` field.

**No upstream Windows wheel: prebuild in CI (K4).**

| Package | Pin | License | Built against |
|---|---|---|---|
| `torchmcubes` | `tatsy/torchmcubes` HEAD `a9ac95aa329957ba646e7bb057f825f5dfa77f38` | MPL-2.0 | torch 2.11.0+cu128, cp311, `TORCH_CUDA_ARCH_LIST` incl. `12.0` |
| `nvdiffrast` | v0.4.0 `253ac4fcea7de5f396371124af597e6cc957bfae` | NVIDIA Source Code License, non-commercial | same |
| `cvcuda` | none | Apache-2.0 | no Windows build at all. Replace with a `cv_ops.py` patch. |

## Answers to K3 questions

### 1. Does trellis.cpp have a CLI mode, or only a server?

**It has a CLI mode, and it ships in the release zip.**

- **Release workflow:** `.github/workflows/release.yml` at v0.8.1 builds both targets: "Ship both the resident HTTP
  server and the one-shot CLI (issue #15)", then `cmake --build build --target trellis-server trellis-cli`. On
  Windows it copies both `.exe` files into the zip.
- **The zip itself:** its central directory, read by range request, lists `trellis-cli.exe` (2943488 bytes) and
  `trellis-server.exe`.
- **What we do:** run `trellis-cli.exe <in.png> <out.glb> --models <dir> --require-gpu`.
- **No third loopback `fetch` site** is needed in `gate-lint.test.ts`.

### 2. Do the Windows binaries carry `sm_120`?

**Yes by build configuration, for `trellis-cuda-windows-x64.zip` only. Not yet confirmed in the binary itself.**

- **Build matrix:** `release.yml` at v0.8.1 has
  `{ os: windows, backend: cuda, release_backend: cuda, cuda_version: "13.1.0", cuda_archs: "75;80;86;89;90;120", runner: windows-2022, experimental: true }`.
- **Build flag:** the configure step passes `-DCMAKE_CUDA_ARCHITECTURES=${{ matrix.cuda_archs }}`, with the comment
  "ggml rewrites 12x -> 12xa (arch-specific); Blackwell ships SASS-only (120a can't be virtual), so no PTX fallback
  entry here."
- **CI:** the v0.8.1 release run's `windows · cuda` job concluded `success`. It is marked `experimental`
  (continue-on-error), but the asset exists with a digest.
- **Field reports:**
  - Issue #19 (RTX 5090 crash on 0.5.1) was closed after a comment by GitHub user `4waymedia`, who is not the repo
    owner: "Not reproducible on current main (post-v0.8.1) with an RTX 5090 (Windows 11, CUDA 13.3, driver
    617.42)". The reporter confirmed it then worked. That was a post-v0.8.1 build, not the v0.8.1 zip.
  - The README benchmarks an RTX 5060 Ti (Blackwell) on CUDA.
- **Do not pin the `cuda12` zip.** It is built for `60;61;70` only and has **no `sm_120`**.
- **Remaining check (K4/CI smoke):** run `trellis-cli --require-gpu` on a Blackwell runner, or dump the fatbin with
  `cuobjdump --list-elf ggml-cuda.dll` in CI and look for `sm_120a`.
- **CUDA runtime DLLs** are bundled: `cudart64_13.dll`, `cublas64_13.dll` and `cublasLt64_13.dll`, from CUDA 13.1.
  No CUDA toolkit is needed on her PC.
- **Driver needed:** a CUDA 13 driver. The only upstream figure gathered here is CV-CUDA's compatibility table,
  which lists **≥ r580** for its `cu13` builds. Treat that as indicative and confirm against NVIDIA's CUDA 13.1
  release notes.
- **This conflicts with model-picker.** model-picker's floor is `576.57`, which is the CUDA 12.8 level and fits the
  torch path. The trellis tiers need ~580+.

### 3. Which TripoSR and MV-Adapter dependencies need compiling, and their licenses

| Dependency | Used by | Needs compiling | Upstream Windows wheel | License | K4 action |
|---|---|---|---|---|---|
| `torchmcubes` | TripoSR (mesh extraction) | C++/CUDA | none | MPL-2.0 | prebuild in CI |
| `nvdiffrast` | MV-Adapter (render, warp) | CUDA | none | NVIDIA Source Code License, **non-commercial / research or evaluation only** | prebuild in CI, **pending license decision** |
| `cvcuda_cu12` | MV-Adapter (UV padding inpaint, erode/dilate) | n/a | **Linux only** | Apache-2.0 | patch `cv_ops.py` to OpenCV/kornia |
| `tokenizers` 0.14.x | TripoSR (via `transformers==4.35.0`) | Rust | cp37–cp311 only | Apache-2.0 | use Python 3.11, or bump transformers |

**Native packages that do have prebuilt cp311 Windows wheels.** No action needed beyond pinning: torch, torchvision,
numpy, Pillow, opencv-python, safetensors, scikit-image, sentencepiece, open3d (MIT), pymeshlab (**GPL-3.0**), xatlas,
moderngl, onnxruntime and imageio-ffmpeg.

**Not native, but executes downloaded code:** BiRefNet's `trust_remote_code=True` (MIT). Vendor it.

## Download hosts (for the allowlist)

Each of these was seen as the first host or as a redirect target.

| Host | What comes from it |
|---|---|
| `download.blender.org` | Blender. No redirect. |
| `github.com` | redirects to `release-assets.githubusercontent.com` for AutoRemesher, trellis.cpp, u2net, RealESRGAN and big-lama |
| `codeload.github.com` | source archives. This host goes away if CI repackages them. |
| `huggingface.co` | redirects to `us.aws.cdn.hf.co` (`/xet-bridge-us/…`) for LFS files. Small non-LFS files are served from `huggingface.co` directly. The CDN host may vary by region. **Re-check from her region before freezing the list.** |
| `www.python.org` | the embeddable package. No redirect. |
| `download-r2.pytorch.org` | torch and torchvision. This is the URL in the `download.pytorch.org` index. |
| `files.pythonhosted.org` | PyPI wheels |

## Blockers / risks

### Blockers that need an owner decision

1. **SD 2.1 base: the official source is gone.**
   - `stabilityai/stable-diffusion-2-1-base` returns 401. The MV-Adapter SD2.1 tier (`mid-local`, `tight-local`) can
     only download from a community mirror.
   - The two mirrors are byte-identical (`sd2-community`, `Manojb`), but neither can be checked against the original.
   - License: OpenRAIL++-M (use-restricted; the card links its LICENSE-MODEL), not Apache-2.0.
   - **The options:**
     - accept the `sd2-community` mirror at the pinned commit;
     - switch to the SDXL variant (`stabilityai/stable-diffusion-xl-base-1.0` answers 200; SDXL adapters are about
       3.6 GB, and upstream says SDXL needs >10 GB VRAM for ig2mv);
     - drop MV-Adapter.
2. **nvdiffrast license.**
   - Section 3.3 limits use to "research or evaluation purposes only". MV-Adapter imports it at module load for
     rendering.
   - Shipping it in a consumer helper, even a free one for a single player, is outside a plain reading of that clause.
   - **The options:** get the owner's or legal sign-off, or replace the rasterizer (for example a pure-torch or
     moderngl path). The replacement is a large patch.
3. **cvcuda has no Windows build.**
   - MV-Adapter's default texture path fails on Windows until `cv_ops.py` is patched.
   - This is a code change we would maintain against upstream.

### Risks and mismatches (reported, not edited)

4. **model-picker sizes are off.** This sheet edits only itself; the corrections are for `3D-5` / `3D-11`.

   | Item | model-picker | Measured |
   |---|---|---|
   | trellis Q4 weights | 4.2 GB | **6.55 GB** (5.66 GB without birefnet) |
   | trellis Q4 tier | "about 7.5 GB" | 6.55 + 0.72 runtime + 0.41 Blender + 0.02 AutoRemesher + 4.0 MV-Adapter ≈ **11.7 GB**, plus the 2.75 GB torch wheel and other wheels that MV-Adapter needs: **about 15 GB** |
   | trellis Q8 weights | 9.8 GB | **10.0 GB**, plus a 0.72 GB runtime |
   | MV-Adapter | 2.1 GB | **≈ 4.0 GB** (fp16 SD base + adapter + BiRefNet + RealESRGAN + big-lama), plus a shared **2.75 GB torch wheel** and about 0.3 GB of other wheels |
   | TripoSR | 2.2 GB | 1.85 GB weights (with u2net) + 2.75 GB torch + wheels |
   | Blender zip | — | 0.41 GB |

5. **License labels in model-picker are incomplete.**

   | Label | What it leaves out |
   |---|---|
   | "trellis.cpp + trellis2-gguf (MIT, ungated)" | the DINOv3 License part |
   | "MV-Adapter SD2.1 (Apache-2.0)" | the SD base (OpenRAIL++-M), nvdiffrast (non-commercial), pymeshlab (GPL-3.0) |
   | "AutoRemesher (MIT)" | it bundles Qt (LGPL-3.0) |

6. **Driver floor.** trellis CUDA 13.1 needs a newer driver (about R580+) than model-picker's 576.57.
7. **VC++ runtime.**
   - **trellis.cpp:** its `CMakeLists.txt` at v0.8.1 sets no static MSVC runtime (`MSVC_RUNTIME_LIBRARY` / `/MT`
     not found), and its zip ships no `vcruntime140.dll` or `msvcp140.dll`. So the Microsoft VC++ 2015–2022 x64
     redistributable is a likely prerequisite for trellis on her PC.
   - **Blender and AutoRemesher** bundle their own CRT DLLs, confirmed from their central directories.
   - **Python wheels:** unknown.
   - **Check:** K4/CI should run each exe on a clean Windows image. A possible fix is to place the CRT DLLs (from
     Blender's `blender.crt/`, or Microsoft's redistributable) beside `trellis-cli.exe`. That needs a
     redistribution-terms check.
8. **Two Python environments.** TripoSR pins `transformers==4.35.0`, while MV-Adapter is unpinned and current
   `diffusers 0.43` expects a newer transformers. The plan's "one embeddable Python" likely needs **two
   `site-packages` folders** (one per tool) sharing the interpreter and torch.
9. **Hidden network fetches.** These must be pre-seeded, and the harness must set `HF_HUB_OFFLINE=1`,
   `TRANSFORMERS_OFFLINE=1` and the audit hook.

   **Sweep coverage:** all of `mvadapter/**/*.py` was grepped for `from_pretrained`, `hf_hub_download`,
   `torch.hub`, `load_state_dict_from_url` and URLs, plus the TripoSR `tsr/**` sources and `run.py`.

   **Two hits are not on our path:**
   - `mvadapter/schedulers/scheduling_shift_snr.py` fetches the `runwayml/stable-diffusion-v1-5` scheduler config,
     but only in its `__main__` demo block.
   - `mvadapter/systems/*` are training systems.

   **The fetches we must cover:**
   - TripoSR's `facebook/dino-vitb16/config.json`
   - rembg's `u2net.onnx` (skip it with `--no-remove-bg`)
   - MV-Adapter's `ZhengPeng7/BiRefNet` (remote code) and `huanngzh/mv-adapter` adapter
   - the SD base `from_pretrained`
   - `./checkpoints/*.pth`
10. **No-digest assets.** Each needs a one-time CI hash before it enters the manifest: u2net, RealESRGAN, big-lama,
    Python 3.11.9, the codeload source archives and the small HF config files. GitHub codeload zips are not
    guaranteed byte-stable. **Recommendation:** CI repackages the three source trees (`blender-skills/skills`,
    TripoSR, MV-Adapter plus our patches) into release assets of our own with digests.
11. **Unpacked layouts.**
    - Recorded from central directories (zip-bomb bound inputs):

      | Zip | Entries | Unpacked bytes |
      |---|---|---|
      | Blender | 7504 | 945123791 |
      | AutoRemesher | 30 | 54805072 |
      | trellis | 9 | 866002256 |

    - The per-file tree hash for each still has to be produced once in CI.
    - Wheels and source archives have no recorded layout.
12. **Python 3.11 lifetime.** 3.11 is security-only and gets no new Windows binaries. 3.11.9 (2024) is frozen. Plan a
    move to 3.13 (alternate above) once TripoSR's pins are bumped and tested.
13. **trellis Windows CUDA job is `experimental`.** It is continue-on-error upstream, so a future release could ship
    without it. Stay pinned to v0.8.1 until a newer tag's `windows · cuda` job succeeds.
14. **blender-skills ships 104 `.py` files.** Treat them as reference data for prompts only. Never execute them
    outside the `bpy` validator and sandbox.
