// The 3D add-on's compiled-in manifest (docs/plan/v0.6.0-3d-creator.md section 2.1). The app version is the trust
// root: there is no remote manifest. Every URL, size and SHA-256 here comes from docs/research/studio3d-pins.md
// (Spike K3, 2026-11-28), with two kinds of value that sheet did not have:
//
// - The tree hashes (treeSha256) of the three pinned zips were computed in this PR, on 2026-11-28, not in CI as the
//   sheet planned: each zip was downloaded, its SHA-256 matched to the pin first, and then this PR's own listing and
//   tree code ran over it. Its entry count and unpacked bytes reproduced the sheet's numbers exactly, and the
//   same tree hash came out of a second, independent pass (the system unzip, then shasum on every file).
// - A file the sheet marks "verify on download/CI" has no upstream SHA-256. It keeps sha256 null here (never a made-up
//   value), verify.ts refuses it, and its component is left out of "Install all" until a later PR pins it.
//
// Owner decisions (Tyler, 2026-11-28, after K3): MV-Adapter is dropped, so no tier needs Python, PyTorch, SD 2.1 or
// nvdiffrast. TripoSR waits for K4 (its code archive and wheels are not pinned), so 'tight-local' installs the Blender
// tools only for now.
import type { Sha256, Studio3dComponentId, Studio3dItemId, Studio3dTier } from '../../../shared/model.ts'

/** One file of a component. Like the shared Studio3dManifestFile, but an unpinned value is null, never a sentinel. */
export interface AddonManifestFile {
  name: string // the file's own name: the download part is named after it, and an 'none' file keeps it in tools\
  url: string // https only, on an allowlisted host (ADDON_HOSTS)
  mirrorUrl: string | null
  bytes: number | null // null: not pinned
  sha256: Sha256 | null // null: not pinned ("verify on download/CI" in the pin sheet)
  archive: 'zip' | 'none'
  unpackTo: string // a folder name under addons\studio3d\tools\
  entries: number | null // zip: exact central-directory entry count; null for 'none' or not pinned
  unpackedBytes: number | null // zip: exact sum of every entry's unpacked size; null for 'none' or not pinned
  treeSha256: Sha256 | null // zip: SHA-256 of the sorted "path\tsize\tsha256\n" lines; null for 'none' or not pinned
  pinNote: string | null // why a value is null, for the PR and the next pinning PR; never shown to her
}

export interface AddonManifestComponent {
  id: Studio3dComponentId
  name: string // plain English, shown to her (the setup screen keeps each one's purpose line)
  version: string
  license: string // SPDX expression
  files: readonly AddonManifestFile[]
  launcher: string | null // path under addons\studio3d\tools\ of the exe PR 3D-6 starts; null when nothing is started
  minNvidiaDriverMajor: number | null // the NVIDIA driver branch the component needs, null when it needs none
  deferredUntil: string | null // why it is not offered yet even if pinned (a spike it waits for); null when offered
}

export interface AddonManifest {
  format: 1
  components: readonly AddonManifestComponent[]
  items: Readonly<Record<Studio3dItemId, readonly Studio3dComponentId[]>>
  tiers: Readonly<Record<Studio3dTier, readonly Studio3dComponentId[]>>
}

/** Every host a pinned file is served from, first URL or redirect target (pin sheet, "Download hosts"). */
export const ADDON_HOSTS: readonly string[] = [
  'download.blender.org',
  'github.com',
  'release-assets.githubusercontent.com',
  'huggingface.co',
  'us.aws.cdn.hf.co'
]

/** Free space kept on top of the most an install holds at once (plan section 2.1, model.ts enoughDisk). */
export const GB = 1_000_000_000
export function diskCushionBytes(tier: Studio3dTier): number {
  return tier === 'procedural-only' ? 2 * GB : 15 * GB
}

/** trellis.cpp v0.8.1 is built with CUDA 13.1, which needs the R580 driver branch or newer (pin sheet 4, K3 Q2). */
export const TRELLIS_MIN_DRIVER_MAJOR = 580

const VERIFY_ON_DOWNLOAD =
  'verify on download/CI: no upstream SHA-256 (pin sheet). A later PR pins it from a CI-checked copy.'

const BLENDER: AddonManifestComponent = {
  id: 'blender',
  name: 'Portable Blender',
  version: '5.2.5',
  license: 'GPL-2.0-or-later',
  files: [
    {
      name: 'blender-5.2.5-windows-x64.zip',
      url: 'https://download.blender.org/release/Blender5.2/blender-5.2.5-windows-x64.zip',
      mirrorUrl: null,
      bytes: 405_726_688,
      sha256: '1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a',
      archive: 'zip',
      unpackTo: 'blender',
      entries: 7504,
      unpackedBytes: 945_123_791,
      treeSha256: '5965c287f9ce68b4138883f8bf99af0cf11f9cbd0c54f0384fe7adcaf8eeb6c7',
      pinNote: null
    }
  ],
  launcher: 'blender/blender-5.2.5-windows-x64/blender.exe',
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const BLENDER_SKILLS: AddonManifestComponent = {
  id: 'blender-skills',
  name: 'Blender know-how',
  version: 'v1.3.4',
  license: 'MIT',
  files: [
    {
      name: 'blender-skills-11310568838d854fceff28e261e71854c2dab76b.zip',
      url: 'https://codeload.github.com/EL4CTEO/blender-skills/zip/11310568838d854fceff28e261e71854c2dab76b',
      mirrorUrl: null,
      bytes: null,
      sha256: null,
      archive: 'zip',
      unpackTo: 'blender-skills',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: `${VERIFY_ON_DOWNLOAD} GitHub source archives are not promised to stay byte-for-byte the same.`
    }
  ],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const AUTOREMESHER: AddonManifestComponent = {
  id: 'autoremesher',
  name: 'Mesh Smoother',
  version: '1.2.0',
  license: 'MIT AND LGPL-3.0-only',
  files: [
    {
      name: 'autoremesher-1.2.0-win32-x86_64.zip',
      url: 'https://github.com/huxingyi/autoremesher/releases/download/1.2.0/autoremesher-1.2.0-win32-x86_64.zip',
      mirrorUrl: null,
      bytes: 21_529_937,
      sha256: 'f6184622cef84f0bcf032a0474df44e2076f4c10c159f1af0cb7230259af7476',
      archive: 'zip',
      unpackTo: 'autoremesher',
      entries: 30,
      unpackedBytes: 54_805_072,
      treeSha256: 'b4e976bafadaea8c26887b53049fe4549922728cd04a1309e4aab747798cedbc',
      pinNote: null
    }
  ],
  launcher: 'autoremesher/autoremesher.exe',
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const TRELLIS_CPP: AddonManifestComponent = {
  id: 'trellis-cpp',
  name: '3D Model Builder',
  version: 'v0.8.1',
  license: 'MIT',
  files: [
    {
      name: 'trellis-cuda-windows-x64.zip',
      url: 'https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/trellis-cuda-windows-x64.zip',
      mirrorUrl: null,
      bytes: 715_040_905,
      sha256: 'd2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48',
      archive: 'zip',
      unpackTo: 'trellis-cpp',
      entries: 9,
      unpackedBytes: 866_002_256,
      treeSha256: '78f74ba2e30669bd838149866b77ca5cd70cd661959f5ffdbef15164c8a3ee3b',
      pinNote: null
    }
  ],
  launcher: 'trellis-cpp/trellis-cli.exe',
  minNvidiaDriverMajor: TRELLIS_MIN_DRIVER_MAJOR,
  deferredUntil: null
}

const TRELLIS2_COMMIT = 'a57397bd3d351599d9729fc144b3f87c3f87d65b'

/** One trellis2-gguf weight file: a plain file at a pinned Hugging Face commit, kept under its own name. */
function weight(quant: 'q4' | 'q8', name: string, bytes: number, sha256: Sha256): AddonManifestFile {
  return {
    name,
    url: `https://huggingface.co/ilintar/trellis2-gguf/resolve/${TRELLIS2_COMMIT}/${quant}/${name}`,
    mirrorUrl: null,
    bytes,
    sha256,
    archive: 'none',
    unpackTo: `trellis2-${quant}`,
    entries: null,
    unpackedBytes: null,
    treeSha256: null,
    pinNote: null
  }
}

const WEIGHTS_LICENSE = 'MIT AND LicenseRef-DINOv3-License'

const TRELLIS2_Q8: AddonManifestComponent = {
  id: 'trellis2-q8',
  name: 'Model Builder know-how (best detail)',
  version: TRELLIS2_COMMIT,
  license: WEIGHTS_LICENSE,
  files: [
    weight('q8', 'birefnet.gguf', 882_749_024, '10c5dd4dcac904cf81c9a16180eb66f167dd52ab55867f54a44567b0b2babbc1'),
    weight('q8', 'dinov3.gguf', 323_657_920, '0dd4ffd4b46a248f5b7d49c35275d68461fbf73f57ddb4c1fa8afb4f7bb45a0d'),
    weight('q8', 'shape_dec.gguf', 881_361_568, '0de7c7a675022dd8696d526a9279e5a50b2a35c8a79452f434a72dc53d40f169'),
    weight('q8', 'shape_flow_1024.gguf', 1_376_125_952, '997e9fc10ab95fda11c4cd1cbaf425101980ac36a2ef80e9c83e0b9c4bfc9680'),
    weight('q8', 'shape_flow_512.gguf', 1_376_125_952, '29b639f4ff22ded8f91b619376a835f64b9874b0ebcadb9ac6c305195bf5d1f9'),
    weight('q8', 'ss_dec.gguf', 147_379_392, '2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7'),
    weight('q8', 'ss_flow.gguf', 1_376_059_040, 'ea6d8a42b20661a5c6a52e5ffbdc1df7aca9b212792193873b418c69f871422c'),
    weight('q8', 'tex_dec.gguf', 881_344_576, '88b4fced46455e02f316664d5c43584a311921dd9a1cdc1b7b7d981cca9214d4'),
    weight('q8', 'tex_flow_1024.gguf', 1_376_178_176, 'cb2cb3aee74ba09c018f918ed8c146bc7e4f96335b61fa0d1fc1ff1a7811e6da'),
    weight('q8', 'tex_flow_512.gguf', 1_376_178_176, '389a2cbdda59d53b21e5989650d9d36b7ac603266eaef06712cd07a9fc377210')
  ],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const TRELLIS2_Q4: AddonManifestComponent = {
  id: 'trellis2-q4',
  name: 'Model Builder know-how (lighter)',
  version: TRELLIS2_COMMIT,
  license: WEIGHTS_LICENSE,
  files: [
    weight('q4', 'birefnet.gguf', 882_749_024, '10c5dd4dcac904cf81c9a16180eb66f167dd52ab55867f54a44567b0b2babbc1'),
    weight('q4', 'dinov3.gguf', 172_662_976, '6473cf96fd275bf84f5cc0556975a2abaa10b641e4a07101dcad561df1917ef2'),
    weight('q4', 'shape_dec.gguf', 845_423_552, '79a52ddfed3454f724683940c11cfbfcf76c427ab3b7fdeb4c3cfc6d26647de4'),
    weight('q4', 'shape_flow_1024.gguf', 730_520_576, '54e49e3408b9f77bdc85c3f5a400a58a1d9fc091e111986eda7caeaea621b305'),
    weight('q4', 'shape_flow_512.gguf', 730_520_576, 'de7b87a92280035258c94314258e3b8314de39e5f001eac1ada0b4087785fb63'),
    weight('q4', 'ss_dec.gguf', 147_379_392, '2790b5eecb261cc877d9bf175ce2bd6dd48cd65be8c042c5f5bc023dfca01cf7'),
    weight('q4', 'ss_flow.gguf', 730_496_672, 'a43c6393ee4a763a03e382de750d4f62752bacf969940442fd856230e62b88c2'),
    weight('q4', 'tex_dec.gguf', 845_414_272, '20b208e402db907c6800dd4ad486a0d6e927e4511a6ff87fb51049794988927b'),
    weight('q4', 'tex_flow_1024.gguf', 730_548_224, '028d3be82075f8a4d8b4bd08985e1215ac3783ed332dbf7e8fd6535fcdd3d5a8'),
    weight('q4', 'tex_flow_512.gguf', 730_548_224, 'fff7bca6418ad607b8b9ff24034ff63f591d0a9b72f308960bffd6f5cd17390b')
  ],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: null
}

const TRIPOSR_CODE = '107cefdc244c39106fa830359024f6a2f1c78871'
const TRIPOSR_WEIGHTS = '5b521936b01fbe1890f6f9baed0254ab6351c04a'

const TRIPOSR: AddonManifestComponent = {
  id: 'triposr',
  name: 'Lightweight 3D Builder',
  version: TRIPOSR_CODE,
  license: 'MIT',
  files: [
    {
      name: `TripoSR-${TRIPOSR_CODE}.zip`,
      url: `https://codeload.github.com/VAST-AI-Research/TripoSR/zip/${TRIPOSR_CODE}`,
      mirrorUrl: null,
      bytes: null,
      sha256: null,
      archive: 'zip',
      unpackTo: 'triposr',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: VERIFY_ON_DOWNLOAD
    },
    {
      name: 'model.ckpt',
      url: `https://huggingface.co/stabilityai/TripoSR/resolve/${TRIPOSR_WEIGHTS}/model.ckpt`,
      mirrorUrl: null,
      bytes: 1_677_246_742,
      sha256: '429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee',
      archive: 'none',
      unpackTo: 'triposr-weights',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    },
    {
      name: 'config.yaml',
      url: `https://huggingface.co/stabilityai/TripoSR/resolve/${TRIPOSR_WEIGHTS}/config.yaml`,
      mirrorUrl: null,
      bytes: 987,
      sha256: null,
      archive: 'none',
      unpackTo: 'triposr-weights',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: `${VERIFY_ON_DOWNLOAD} Upstream gives only a git blob SHA-1 (fa3e59a701f02679bd1dca02fbaf97306174d291).`
    }
  ],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: 'K4: its Python runtime and wheels are not pinned yet'
}

// Optional, separate from Install all. The official checkpoint is loaded as f16 by sd-cli.
export const SD_TURBO: AddonManifestComponent = {
  id: 'sd-turbo',
  name: 'Local pictures',
  version: 'da52b0f-b261bac6',
  license: 'MIT AND LicenseRef-StabilityAI-Community',
  launcher: 'sd-turbo/sd-cli.exe',
  minNvidiaDriverMajor: null,
  deferredUntil: null,
  files: [
    {
      name: 'sd-master-da52b0f-bin-win-vulkan-x64.zip',
      url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1236-da52b0f/sd-master-da52b0f-bin-win-vulkan-x64.zip',
      mirrorUrl: null,
      bytes: 32_665_606,
      sha256: '9bc3a8b4e4b062d88472936126322059b8e6182545c841d5231fffe9d4ba4984',
      archive: 'zip',
      unpackTo: 'sd-turbo',
      entries: 27,
      unpackedBytes: 96_378_470,
      treeSha256: '049523852e308935c328cda1bf32d41c36fcda765fd33237c77c8eabe94b4719',
      pinNote: null
    },
    {
      name: 'sd_turbo.safetensors',
      url: 'https://huggingface.co/stabilityai/sd-turbo/resolve/b261bac6fd2cf515557d5d0707481eafa0485ec2/sd_turbo.safetensors',
      mirrorUrl: null,
      bytes: 5_214_561_328,
      sha256: '3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549',
      archive: 'none',
      unpackTo: 'sd-turbo',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    }
  ]
}

export const ADDON_MANIFEST: AddonManifest = {
  format: 1,
  // Install order: the Blender tools every tier uses come first, so a cut-off install leaves the most useful part.
  components: [BLENDER, BLENDER_SKILLS, AUTOREMESHER, TRELLIS_CPP, TRELLIS2_Q8, TRELLIS2_Q4, TRIPOSR, SD_TURBO],
  items: {
    'portable-blender': ['blender', 'blender-skills'],
    'portable-blender-core': ['blender', 'blender-skills'],
    'auto-remesher': ['autoremesher'],
    'mv-adapter': [], // dropped (Tyler, 2026-11-28)
    'trellis2-q8': ['trellis-cpp', 'trellis2-q8'],
    'trellis2-q4': ['trellis-cpp', 'trellis2-q4'],
    triposr: ['triposr'],
    'modular-studio': [] // built into the app; its CC0 kits come with PR 3D-13
  },
  tiers: {
    'high-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q8'],
    'mid-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q4'],
    'tight-local': ['blender', 'blender-skills', 'autoremesher'], // TripoSR after K4
    'procedural-only': ['blender', 'blender-skills']
  }
}

export function manifestComponent(id: Studio3dComponentId): AddonManifestComponent | undefined {
  return ADDON_MANIFEST.components.find((component) => component.id === id)
}

/** True when every value verify.ts needs is pinned. An unpinned file is never downloaded. */
export function isFilePinned(file: AddonManifestFile): boolean {
  if (file.bytes === null || file.sha256 === null) return false
  if (file.archive === 'none') return true
  return file.entries !== null && file.unpackedBytes !== null && file.treeSha256 !== null
}

/** Offered to her: pinned in full and not waiting for a spike. */
export function isOffered(component: AddonManifestComponent): boolean {
  return component.deferredUntil === null && component.files.every(isFilePinned)
}

/** The bytes the component downloads, or null when a file's size is not pinned. */
export function downloadBytes(component: AddonManifestComponent): number | null {
  let total = 0
  for (const file of component.files) {
    if (file.bytes === null) return null
    total += file.bytes
  }
  return total
}

/** What stays on the disk once installed: unpacked bytes for a zip, the file itself otherwise. */
export function installedBytes(component: AddonManifestComponent): number | null {
  let total = 0
  for (const file of component.files) {
    const kept = file.archive === 'zip' ? file.unpackedBytes : file.bytes
    if (kept === null) return null
    total += kept
  }
  return total
}

/** The tier's components, in install order. */
export function tierComponents(tier: Studio3dTier, manifest: AddonManifest = ADDON_MANIFEST): AddonManifestComponent[] {
  const wanted = new Set(manifest.tiers[tier])
  return manifest.components.filter((component) => wanted.has(component.id))
}

/**
 * The most these components hold on the disk at once while installing, in order: everything installed so far, plus
 * the one in progress at its peak (its download parts and, for a zip, the unpacked files beside the zip). Unpinned
 * components are left out, since they are never downloaded.
 */
export function peakInstallBytes(components: readonly AddonManifestComponent[]): number {
  let kept = 0
  let peak = 0
  for (const component of components) {
    if (!isOffered(component)) continue
    const download = downloadBytes(component) ?? 0
    const unpacked = component.files.reduce((sum, file) => sum + (file.archive === 'zip' ? (file.unpackedBytes ?? 0) : 0), 0)
    peak = Math.max(peak, kept + download + unpacked)
    kept += installedBytes(component) ?? 0
  }
  return Math.max(peak, kept)
}
