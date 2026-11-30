# Third-party licenses: 3D Creator

This page covers the third-party parts of the 3D Creator (Studio 3D) only. It does not list the app's whole npm
dependency tree. Every version, URL and license below comes from `docs/research/studio3d-pins.md` (the pin sheet),
`src/main/studio3d/addon/manifest.ts` (the compiled add-on manifest) and `package-lock.json`.

Two ways a part reaches her PC:

- **Bundled:** built into the Sims Helper installer.
- **Downloaded on her click:** fetched by the add-on installer only when she presses Install all, Continue or Update.
  Today every manifest URL is the upstream origin (no mirror URL is set). A file is downloaded only when its size and
  SHA-256 are pinned, and is checked against them before use. The app does not modify these files. Each one runs as a separate program (or is read as data), and none
  is linked into the app.

## Summary

| Part | Pinned version | License | How it arrives | Status |
|---|---|---|---|---|
| Three.js (`three`) | 0.187.0 | MIT | Bundled (built into the app's 3D viewer) | in use |
| Portable Blender | 5.2.5 LTS | GPL-2.0-or-later (plus bundled libraries' own licenses) | Downloaded on her click | offered |
| blender-skills (`EL4CTEO/blender-skills`) | v1.3.4 @ `11310568838d854fceff28e261e71854c2dab76b` | MIT | Would be downloaded on her click | listed, not offered yet (its size and SHA-256 are not pinned) |
| AutoRemesher (`huxingyi/autoremesher`) | 1.2.0 @ `d9ef96bd72f0b134dd7e51acf5904f32a5679704` | MIT; its Qt 5.15.2 runtime is LGPL-3.0 | Downloaded on her click | offered |
| trellis.cpp (`pwilkin/trellis.cpp`) | v0.8.1 @ `c0bed38c1578f7e36e3e50c8ff1e38fa0d47583f` | MIT | Downloaded on her click | offered |
| trellis2-gguf weights, Q4 and Q8 (`ilintar/trellis2-gguf`) | HF @ `a57397bd3d351599d9729fc144b3f87c3f87d65b` | MIT (TRELLIS.2 flows and decoders) + DINOv3 License (`dinov3.gguf`) + MIT (`birefnet.gguf`) | Downloaded on her click | offered |
| TripoSR (`VAST-AI-Research/TripoSR`) code and weights | code @ `107cefdc244c39106fa830359024f6a2f1c78871`, weights @ `5b521936b01fbe1890f6f9baed0254ab6351c04a` | MIT | Would be downloaded on her click | pinned, not offered yet (waits on K4: its Python runtime and wheels are not pinned) |
| CC0 material library and Modular builder kit | the app's own recipes | CC0 1.0 (our own dedication) | Bundled | in use |
| Poly Haven and AmbientCG assets | none pinned or used in this repo | CC0 1.0 | not shipped | see below |

## Three.js

- Version 0.187.0 from npm (`package-lock.json` records `"license": "MIT"`).
- Used by the renderer's 3D viewer (`src/renderer/studio3d/viewer/`). Vite bundles it into the app, so it ships inside
  the installer. It sits under `devDependencies` only because the renderer is bundled at build time.
- MIT: the copyright notice and license text must be kept with the bundled copy.

## Portable Blender 5.2.5 LTS

- File: `blender-5.2.5-windows-x64.zip`, from `https://download.blender.org/release/Blender5.2/blender-5.2.5-windows-x64.zip`
  (blender.org's own download host, no redirect). SHA-256 `1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a`,
  as published in `https://download.blender.org/release/Blender5.2/blender-5.2.5.sha256`.
- License: GPL-2.0-or-later. `COPYING` at tag `v5.2.5` points to `doc/license/GPL-license.txt`, and
  `doc/license/SPDX-license-identifiers.txt` maps it to GPL-2.0-or-later. The bundled libraries keep their own
  licenses (the `doc/license/` folder lists Apache-2.0, BSD-2/3, BSL-1.0, GPL-3.0-or-later, LGPL-2.1, MIT, MPL-2.0
  and Zlib).
- How the app uses it: downloaded unmodified from blender.org when she clicks, unpacked into the add-on folder, and
  started as a separate program (`blender.exe` in background mode with a Python script). The app does not link to
  Blender or ship Blender code inside itself.
- Source: the corresponding source for this exact release is tag `v5.2.5`
  (`5f2fd03c4701bff02694e06c861d9a4658155710`) of Blender's repository:
  https://github.com/blender/blender/blob/v5.2.5/COPYING and https://github.com/blender/blender/tree/v5.2.5/doc/license.
  The app does not redistribute the Blender binary itself: her PC downloads it straight from blender.org. The tag
  above is listed so she, or anyone she passes it to, can find the matching source.

## blender-skills v1.3.4

- From `https://codeload.github.com/EL4CTEO/blender-skills/zip/11310568838d854fceff28e261e71854c2dab76b`.
- License: MIT (https://github.com/EL4CTEO/blender-skills/blob/11310568838d854fceff28e261e71854c2dab76b/LICENSE).
- Used as reference text for prompts only. Its `.py` files are never run outside the `bpy` checker and sandbox.
- **Not offered yet.** The manifest lists it, but GitHub source archives have no published digest, so its size and
  SHA-256 are still unpinned ("verify on download/CI" in the pin sheet). An unpinned file is never downloaded.

## AutoRemesher 1.2.0

- From `https://github.com/huxingyi/autoremesher/releases/download/1.2.0/autoremesher-1.2.0-win32-x86_64.zip`.
  SHA-256 `f6184622cef84f0bcf032a0474df44e2076f4c10c159f1af0cb7230259af7476`.
- License: MIT (https://github.com/huxingyi/autoremesher/blob/d9ef96bd72f0b134dd7e51acf5904f32a5679704/LICENSE).
  The manifest records it as `MIT AND LGPL-3.0-only`.
- **Qt runtime (LGPL-3.0):** the release zip ships Qt 5.15.2 as separate DLLs, dynamically linked by
  `autoremesher.exe`. Under the LGPL she may replace those DLLs with her own build of a compatible Qt (the relink
  right). The app does not modify or merge them.
- Other code vendored in its source under `thirdparty/`, each with its own LICENSE at that commit: TBB (Apache-2.0),
  Eigen (MPL-2.0), meshoptimizer (MIT), QtAwesome, QtWaitingSpinner and isotropicremesher.
- Run as a separate command-line program.

## trellis.cpp v0.8.1 and the trellis2-gguf weights

- Runtime from `https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/trellis-cuda-windows-x64.zip`.
  SHA-256 `d2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48`. License: MIT
  (https://github.com/pwilkin/trellis.cpp/blob/v0.8.1/LICENSE). Run as a separate program (`trellis-cli.exe`).
- Weights from `https://huggingface.co/ilintar/trellis2-gguf/resolve/a57397bd3d351599d9729fc144b3f87c3f87d65b/<q4|q8>/<file>.gguf`
  (10 files per quantization, each pinned by SHA-256 in the manifest). The Hugging Face repo is not gated, and its
  card says `license: other` and defers to the source models:

  | Part | Source model | License |
  |---|---|---|
  | flows and decoders | `microsoft/TRELLIS.2-4B` and `microsoft/TRELLIS-image-large` | MIT |
  | `dinov3.gguf` (image encoder) | `timm/vit_large_patch16_dinov3.lvd1689m` | DINOv3 License: https://ai.meta.com/resources/models-and-libraries/dinov3-license |
  | `birefnet.gguf` (background removal) | `ZhengPeng7/BiRefNet` | MIT |

- **The pin sheet notes the DINOv3 License terms were not reviewed.** Read the linked license before calling this
  part cleared. The manifest records the weights as `MIT AND LicenseRef-DINOv3-License`.

## TripoSR

- Code from `https://codeload.github.com/VAST-AI-Research/TripoSR/zip/107cefdc244c39106fa830359024f6a2f1c78871`,
  license MIT (https://github.com/VAST-AI-Research/TripoSR/blob/107cefdc244c39106fa830359024f6a2f1c78871/LICENSE).
- Weights from `https://huggingface.co/stabilityai/TripoSR/resolve/5b521936b01fbe1890f6f9baed0254ab6351c04a/model.ckpt`
  (and `config.yaml`), license MIT.
- **Not offered yet.** The manifest holds it back until its Python runtime and wheels are pinned (spike K4). Those
  wheels carry their own licenses (listed in the pin sheet) and must be added here when TripoSR ships.

## CC0 material library and Modular builder kit

- The Describe it material library (`src/main/studio3d/engine/materials.ts`) is the app's own: plain Principled BSDF
  numbers and, for a few, one procedural texture node. Its file header dedicates it to the public domain (CC0 1.0).
  It has no image files and downloads nothing.
- The Modular builder kit (`src/renderer/studio3d/builder/kit.ts`) builds parametric shapes with flat colours in
  TypeScript. No download, no third-party asset.

## Poly Haven and AmbientCG assets (CC0 1.0)

- Assets from Poly Haven and AmbientCG are released under CC0 1.0 (public domain dedication): no attribution is
  required, and they may be copied, changed and shared freely.
- **No Poly Haven or AmbientCG file is pinned, named or used anywhere in this repo today.** The `cc0-library`
  component id exists in `src/shared/model.ts`, but no manifest component uses it, and the pin sheet has no entry for
  it. If such assets are added, put each one (source URL, file, SHA-256) in the pin sheet and on this page, and say
  whether it is bundled or downloaded on her click.

## Not shipped

- **MV-Adapter** and its Stable Diffusion 2.1 base were dropped (Tyler, 2026-11-28): the manifest maps the
  `mv-adapter` item to nothing. The pin sheet still records their licenses (Apache-2.0 code, CreativeML
  OpenRAIL++-M base, and nvdiffrast's non-commercial NVIDIA Source Code License) for reference.
