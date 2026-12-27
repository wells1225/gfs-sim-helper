# Third-party licenses: 3D Creator

This page covers the third-party parts of the 3D Creator (Studio 3D) only. It does not list the app's whole npm
dependency tree. Every version, URL and license below comes from `docs/research/studio3d-pins.md` (the pin sheet),
`src/main/studio3d/addon/manifest.ts` (the compiled add-on manifest) and `package-lock.json`.

Two ways a part reaches her PC:

- **Bundled:** built into the Sims Helper installer.
- **Downloaded on her click:** fetched by the add-on installer only when she presses Install all, Continue or Update,
  or chooses the separate Local pictures download.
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
| TripoSR (`VAST-AI-Research/TripoSR`) code, weights and DINO config | code @ `107cefdc244c39106fa830359024f6a2f1c78871`, weights @ `5b521936b01fbe1890f6f9baed0254ab6351c04a`, config @ `f205d5d8e640a89a2b8ef0369670dfc37cc07fc2` | `MIT AND Apache-2.0` | Downloaded on her click | offered for `tight-local` |
| 3D Helper Runtime (`python`) | Python 3.11.9, PyTorch 2.11.0+cu128, torchvision 0.26.0+cu128 and [other wheels](#3d-helper-runtime) | `PSF-2.0 AND BSD-3-Clause AND MIT AND Apache-2.0 AND MPL-2.0 AND HPND` | Downloaded on her click | offered for `tight-local` |
| SD-Turbo (`sd-turbo`, Local pictures) | `da52b0f-b261bac6` | `MIT AND LicenseRef-StabilityAI-Community` | Downloaded on her click | offered (optional, separate from Install all) |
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

The Lightweight 3D Builder (`triposr`) and its 3D Helper Runtime (`python`) are offered together for
`tight-local`. Both download on her click. The manifest records TripoSR as `MIT AND Apache-2.0`.

- Code from `https://raw.githubusercontent.com/VAST-AI-Research/TripoSR/107cefdc244c39106fa830359024f6a2f1c78871/<path>`.
  The installer downloads ten Python files and the [MIT license](https://github.com/VAST-AI-Research/TripoSR/blob/107cefdc244c39106fa830359024f6a2f1c78871/LICENSE)
  individually, each pinned by SHA-256.
- Weights from `https://huggingface.co/stabilityai/TripoSR/resolve/5b521936b01fbe1890f6f9baed0254ab6351c04a/model.ckpt`
  (and `config.yaml`), license MIT.
- Offline image encoder configuration from `https://huggingface.co/facebook/dino-vitb16/resolve/f205d5d8e640a89a2b8ef0369670dfc37cc07fc2/config.json`
  (Apache-2.0). Only the configuration comes from `facebook/dino-vitb16`. The encoder weights are in `model.ckpt`.

## 3D Helper Runtime

The runtime includes embeddable Python 3.11.9 (PSF-2.0) from
`https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip`,
SHA-256 `009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b`.
PyTorch 2.11.0+cu128 and torchvision 0.26.0+cu128 come from `download-r2.pytorch.org` under BSD-3-Clause.
The remaining wheels come from `files.pythonhosted.org`.

Each wheel keeps its own license. The [manifest](../src/main/studio3d/addon/manifest.ts) records the combined
runtime licenses as `PSF-2.0 AND BSD-3-Clause AND MIT AND Apache-2.0 AND MPL-2.0 AND HPND` and pins the
following 31 wheels for Windows x64 with CPython 3.11 (`cp311`).

| Wheel | SHA-256 |
|---|---|
| `torch-2.11.0+cu128-cp311-cp311-win_amd64.whl` | `90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5` |
| `torchvision-0.26.0+cu128-cp311-cp311-win_amd64.whl` | `d26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3` |
| `certifi-2026.11.20-py3-none-any.whl` | `7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f` |
| `charset_normalizer-3.5.3-cp311-cp311-win_amd64.whl` | `cd5422fd4f8a7859846c9289e310dd95c0d1890c31819667942753e510f88f69` |
| `colorama-0.4.6-py2.py3-none-any.whl` | `4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6` |
| `einops-0.7.0-py3-none-any.whl` | `0f3096f26b914f465f6ff3c66f5478f9a5e380bb367ffc6493a68143fbbf1fd1` |
| `filelock-4.5.3-py3-none-any.whl` | `06886998a31a109eba424856c325ba935bc3a3d4c78e902b64a0179780f33ea9` |
| `fsspec-2026.9.0-py3-none-any.whl` | `8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f` |
| `huggingface_hub-0.26.5-py3-none-any.whl` | `fb7386090bbe892072e64b85f7c4479fd2d65eea5f2543327c970d5169e83924` |
| `idna-3.22-py3-none-any.whl` | `31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4` |
| `jinja2-3.1.6-py3-none-any.whl` | `85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67` |
| `markupsafe-3.0.4-cp311-cp311-win_amd64.whl` | `fdb4ca07ab75ffadab4a8b135ad59cdbb3156b99310f3d565370da74a15d6bd3` |
| `mpmath-1.3.0-py3-none-any.whl` | `a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c` |
| `networkx-3.6.1-py3-none-any.whl` | `d47fbf302e7d9cbbb9e2555a0d267983d2aa476bac30e90dfbe5669bd57f3762` |
| `numpy-2.4.6-cp311-cp311-win_amd64.whl` | `1e254a00cdf42b1e4d5b3d68d33af63268d41340d8885df2ab6470f2e1500147` |
| `packaging-26.4-py3-none-any.whl` | `81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2` |
| `Pillow-10.1.0-cp311-cp311-win_amd64.whl` | `0f7c276c05a9767e877a0b4c5050c8bee6a6d960d7f0c11ebda6b99746068c2a` |
| `PyMCubes-0.1.6-cp311-cp311-win_amd64.whl` | `4e326cba1471047567e016c39fa2b4934dd451e9f1feec63a35e23bbcab1d34c` |
| `pyyaml-6.0.4-cp311-cp311-win_amd64.whl` | `0db75f402e99c25239003a499c214a61947b4ef5312af34711d4c63e5c179318` |
| `regex-2026.12.10-cp311-cp311-win_amd64.whl` | `91ce8cbb0180e1a15bdeffa13e5161c1fdffb776c1de7c9e58e681d013816b02` |
| `requests-2.34.2-py3-none-any.whl` | `2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0` |
| `safetensors-0.8.0-cp310-abi3-win_amd64.whl` | `096ec1a98435df7beb08853bb5aa9081a84f23d0adc67ed1a0a10550f608373f` |
| `scipy-1.17.1-cp311-cp311-win_amd64.whl` | `d30e57c72013c2a4fe441c2fcb8e77b14e152ad48b5464858e07e2ad9fbfceff` |
| `setuptools-81.0.0-py3-none-any.whl` | `fdd925d5c5d9f62e4b74b30d6dd7828ce236fd6ed998a08d81de62ce5a6310d6` |
| `sympy-1.14.0-py3-none-any.whl` | `e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5` |
| `tokenizers-0.14.1-cp311-none-win_amd64.whl` | `c65d76052561c60e17cb4fa289885ed00a9995d59e97019fac2138bd45142057` |
| `tqdm-4.70.1-py3-none-any.whl` | `c293e525e6fef9c20e8728fd4612df02a0aa31bb5fe91ecd93e123b1b7bffa73` |
| `transformers-4.35.0-py3-none-any.whl` | `45aa9370d7d9ba1c43e6bfa04d7f8b61238497d4b646e573fd95e597fe4040ff` |
| `trimesh-5.2.2-py3-none-any.whl` | `579ab2cf8e4eef32d15b2915843f16dac87c8142530c833309c28c3e54dee7c9` |
| `typing_extensions-4.16.0-py3-none-any.whl` | `481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8` |
| `urllib3-2.8.0-py3-none-any.whl` | `0cf3cae568d36aa9576b28dfb35f11328f1cb974ca7647d9475ebb86c75ac6e3` |

## SD-Turbo (Local pictures)

Local pictures (`sd-turbo`, version `da52b0f-b261bac6`) is an optional download. She chooses it separately
from Install all. The manifest records `MIT AND LicenseRef-StabilityAI-Community`.

- The `leejet/stable-diffusion.cpp` runtime (MIT), release `master-1236-da52b0f`, comes from
  `https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1236-da52b0f/sd-master-da52b0f-bin-win-vulkan-x64.zip`.
  SHA-256 `9bc3a8b4e4b062d88472936126322059b8e6182545c841d5231fffe9d4ba4984`.
- The `stabilityai/sd-turbo` checkpoint (Stability AI Community License), commit `b261bac6fd2cf515557d5d0707481eafa0485ec2`, comes from
  `https://huggingface.co/stabilityai/sd-turbo/resolve/b261bac6fd2cf515557d5d0707481eafa0485ec2/sd_turbo.safetensors`.
  SHA-256 `3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549`.
  The app runs `sd-cli.exe` as a separate program to load the checkpoint.

**Review the Stability AI Community License terms before any commercial use or monetization.**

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
