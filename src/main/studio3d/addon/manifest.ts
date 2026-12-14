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
// Owner decisions (Tyler, 2026-11-28, after K3): MV-Adapter is dropped, so no tier needs SD 2.1 or nvdiffrast.
// TripoSR + embeddable Python 3.11.9 (with PyTorch 2.11.0+cu128 sm_120 and the complete Win x64 cp311 wheel
// closure) are pinned in full below for 'tight-local', installed under tools\triposr\ so one AppContainer toolDir
// covers Python, site-packages, TripoSR source, weights, and the offline DINO config.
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
  'raw.githubusercontent.com',
  'huggingface.co',
  'us.aws.cdn.hf.co',
  'www.python.org',
  'download-r2.pytorch.org',
  'files.pythonhosted.org'
]

/** Free space kept on top of the most an install holds at once (plan section 2.1, model.ts enoughDisk). */
export const GB = 1_000_000_000
export function diskCushionBytes(tier: Studio3dTier): number {
  return tier === 'procedural-only' ? 2 * GB : 15 * GB
}

/** trellis.cpp v0.8.1 is built with CUDA 13.1, which needs the R580 driver branch or newer (pin sheet 4, K3 Q2). */
export const TRELLIS_MIN_DRIVER_MAJOR = 580

/** PyTorch 2.11.0+cu128 for Blackwell (sm_120) needs NVIDIA driver 576.57+ (major 576, checked strictly in triposr.ts). */
export const PYTHON_CUDA_MIN_DRIVER_MAJOR = 576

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

const PYTHON_VERSION = '3.11.9'

/** One pinned Win x64 / pure-Python cp311 wheel unpacked into tools\triposr\python\Lib\site-packages\. */
function pyWheel(
  name: string,
  url: string,
  bytes: number,
  sha256: Sha256,
  entries: number,
  unpackedBytes: number,
  treeSha256: Sha256
): AddonManifestFile {
  return {
    name,
    url,
    mirrorUrl: null,
    bytes,
    sha256,
    archive: 'zip',
    unpackTo: 'triposr/python/Lib/site-packages',
    entries,
    unpackedBytes,
    treeSha256,
    pinNote: null
  }
}

// Embeddable Python 3.11.9 + PyTorch 2.11.0+cu128 (sm_120) + complete Win x64 cp311 wheel closure for TripoSR.
// Every zip/wheel was downloaded, SHA-256 verified against upstream, and cross-checked for exact entries,
// unpackedBytes, and treeSha256 across both addon/zip.ts and an independent Python zipfile pass.
const PYTHON: AddonManifestComponent = {
  id: 'python',
  name: '3D Helper Runtime',
  version: PYTHON_VERSION,
  license: 'PSF-2.0 AND BSD-3-Clause AND MIT AND Apache-2.0 AND MPL-2.0 AND HPND',
  files: [
    {
      name: 'python-3.11.9-embed-amd64.zip',
      url: 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip',
      mirrorUrl: null,
      bytes: 11_249_023,
      sha256: '009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b',
      archive: 'zip',
      unpackTo: 'triposr/python',
      entries: 34,
      unpackedBytes: 21_665_567,
      treeSha256: '459ba9efab2f276c6e05a2a6e74c8aa732dd15757ba7f1964979a1097a6d4095',
      pinNote: null
    },
    pyWheel(
      'torch-2.11.0+cu128-cp311-cp311-win_amd64.whl',
      'https://download-r2.pytorch.org/whl/cu128/torch-2.11.0%2Bcu128-cp311-cp311-win_amd64.whl',
      2_753_148_611,
      '90ef0c2454e5296a9fb021ddd42252e4ce1abe2c0a4988a173ef90a6cded0bf5',
      11_818,
      4_373_242_192,
      'da9882cc413841316691018e8461416daed8ca55c2d5edd71a2fea063a7eb93f'
    ),
    pyWheel(
      'torchvision-0.26.0+cu128-cp311-cp311-win_amd64.whl',
      'https://download-r2.pytorch.org/whl/cu128/torchvision-0.26.0%2Bcu128-cp311-cp311-win_amd64.whl',
      9_313_819,
      'd26091b15cd6e3c74c148d9b68c9a901ad6fb9b0f66fa3ea3ab09f04132a07d3',
      214,
      24_543_486,
      '32336eca286aa829170aab1ade514ca2f31113142e731464c8182429ae99d3fd'
    ),
    pyWheel(
      'certifi-2026.11.20-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl',
      127_913,
      '7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f',
      12,
      232_408,
      '1425e7bc7c2a9e23528325c9e6a5c66934dc87e0d792d7497f80dcba565b148c'
    ),
    pyWheel(
      'charset_normalizer-3.5.3-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/50/92/529dd4a3af41874d0cac3c495ec9622c1457cbe7b8276fa8b767235ab8d2/charset_normalizer-3.5.3-cp311-cp311-win_amd64.whl',
      212_879,
      'cd5422fd4f8a7859846c9289e310dd95c0d1890c31819667942753e510f88f69',
      21,
      571_161,
      '57264d7bf5c06ac0367f98b14af277b660691b44e4f25fc0fbcd130f40f868bd'
    ),
    pyWheel(
      'colorama-0.4.6-py2.py3-none-any.whl',
      'https://files.pythonhosted.org/packages/d1/d6/3965ed04c63042e047cb6a3e6ed1a63a35087b6a609aa3a15ed8ac56c221/colorama-0.4.6-py2.py3-none-any.whl',
      25_335,
      '4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6',
      17,
      77_669,
      '5869f7d7f8be41a0938d21d9af68a8a9b4a5574bd3783928585b6025fda4d99f'
    ),
    pyWheel(
      'einops-0.7.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/29/0b/2d1c0ebfd092e25935b86509a9a817159212d82aa43d7fb07eca4eeff2c2/einops-0.7.0-py3-none-any.whl',
      44_599,
      '0f3096f26b914f465f6ff3c66f5478f9a5e380bb367ffc6493a68143fbbf1fd1',
      24,
      143_364,
      '8b7f9587633d70f9b3bad70488ad507bd24c22ca8110bd4a119b836bb2105985'
    ),
    pyWheel(
      'filelock-4.5.3-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/f5/f4/a6fdaf33401c9dd6de542823fa4855d0d8ec4379c4da841974cbe5264061/filelock-4.5.3-py3-none-any.whl',
      249_744,
      '06886998a31a109eba424856c325ba935bc3a3d4c78e902b64a0179780f33ea9',
      76,
      1_145_633,
      '4755d95969c1a65b65bdbdf852d789570e8cb026e88872c9feb2c4c767b6769e'
    ),
    pyWheel(
      'fsspec-2026.9.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/6c/c0/a98505f18594f1bce828bb159cec0fcf9860562f1a2c85913409fc8f3d9e/fsspec-2026.9.0-py3-none-any.whl',
      221_738,
      '8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f',
      62,
      810_582,
      '4c933a721212fc12947053f5a64f768c501b943b57590f495385add0d3e7d88d'
    ),
    pyWheel(
      'huggingface_hub-0.26.5-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/44/5a/dc6af87c61f89b23439eb95521e4e99862636cfd538ae12fd36be5483e5f/huggingface_hub-0.26.5-py3-none-any.whl',
      447_766,
      'fb7386090bbe892072e64b85f7c4479fd2d65eea5f2543327c970d5169e83924',
      117,
      1_780_579,
      '2acbeecc38081d8df8e44976274beb84455a0f07dbe85849232401869820ea40'
    ),
    pyWheel(
      'idna-3.22-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl',
      70_668,
      '31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4',
      16,
      346_196,
      'b74d47880103c6fc7375de3e4fe4d3350632b3ae20486d4bf891301e89c9ae2c'
    ),
    pyWheel(
      'jinja2-3.1.6-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/62/a1/3d680cbfd5f4b8f15abc1d571870c5fc3e594bb582bc3b64ea099db13e56/jinja2-3.1.6-py3-none-any.whl',
      134_899,
      '85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67',
      31,
      496_892,
      '16a036be8f95ebc504e5b0fd6148ce0e20480aa62b320b35d736c0def02186f4'
    ),
    pyWheel(
      'markupsafe-3.0.4-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/91/89/f2b509f7bf79352e40117824c1070dbeafd4df67031d3fa98165a3134228/markupsafe-3.0.4-cp311-cp311-win_amd64.whl',
      14_328,
      'fdb4ca07ab75ffadab4a8b135ad59cdbb3156b99310f3d565370da74a15d6bd3',
      11,
      35_603,
      '00290d0212b32760b9df9bd9ec24dda71a56b2311e2e47b3d230319b034ba287'
    ),
    pyWheel(
      'mpmath-1.3.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/43/e3/7d92a15f894aa0c9c4b49b8ee9ac9850d6e63b03c9c32c0367a13ae62209/mpmath-1.3.0-py3-none-any.whl',
      536_198,
      'a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c',
      92,
      1_950_197,
      'cc89ae2c3253d9139750a2900260acc29111daf9530891db60b848cc069fa144'
    ),
    pyWheel(
      'networkx-3.6.1-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/9e/c9/b2622292ea83fbb4ec318f5b9ab867d0a28ab43c5717bb85b0a5f6b3b0a4/networkx-3.6.1-py3-none-any.whl',
      2_068_504,
      'd47fbf302e7d9cbbb9e2555a0d267983d2aa476bac30e90dfbe5669bd57f3762',
      601,
      7_038_619,
      '7bed27b6e7937bf589643fcfdcb2b45b5a1743319ccc3ce81db0d33bec1b5846'
    ),
    pyWheel(
      'numpy-2.4.6-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/c5/31/7fc6239c12bce7e931463251cca4426c465e1876ba3cc785402ef4dd8f4e/numpy-2.4.6-cp311-cp311-win_amd64.whl',
      12_608_406,
      '1e254a00cdf42b1e4d5b3d68d33af63268d41340d8885df2ab6470f2e1500147',
      1_184,
      41_811_329,
      '2d1402bde793c1f40580eb95e0012dcf89a0a094e2e3106db2bef9ca5b7241e0'
    ),
    pyWheel(
      'packaging-26.4-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl',
      140_049,
      '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2',
      29,
      533_676,
      'f608a0a1bc8a446296f2d81486896ab4f88e60ffd148754ce525d8df133976e9'
    ),
    pyWheel(
      'Pillow-10.1.0-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/b1/38/31def4109acd4db10672df6f806b175c0d21458f845ddc0890e43238ba7c/Pillow-10.1.0-cp311-cp311-win_amd64.whl',
      2_609_067,
      '0f7c276c05a9767e877a0b4c5050c8bee6a6d960d7f0c11ebda6b99746068c2a',
      107,
      6_337_581,
      'fb276d8b4032868de326296c10df99005f32f119ff3c6ab2b8cb2d0fca9427c9'
    ),
    pyWheel(
      'PyMCubes-0.1.6-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/bd/4c/30cfeb335589ddcb72db0f4f68e5fce703ada8d05e4c2b37b5125bbae1a9/PyMCubes-0.1.6-cp311-cp311-win_amd64.whl',
      50_006,
      '4e326cba1471047567e016c39fa2b4934dd451e9f1feec63a35e23bbcab1d34c',
      11,
      122_380,
      'c2b16542d10b4136eea95e905700fdadf5ab83f8aaaa1569be2d755213197a8d'
    ),
    pyWheel(
      'pyyaml-6.0.4-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/7f/c6/ffe94f3159f3543b1ea1702519e1e0a74a67f3a255c286c1f00d51780b82/pyyaml-6.0.4-cp311-cp311-win_amd64.whl',
      161_819,
      '0db75f402e99c25239003a499c214a61947b4ef5312af34711d4c63e5c179318',
      24,
      488_253,
      '6978de64fbc21cb936beeb32469ab0fe411ef0c0f949882d93ca3596a0ab1fa5'
    ),
    pyWheel(
      'regex-2026.12.10-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/57/ff/f9b2aa94180145d6f07e67b233feeca9bd89ae6936f69daffe441f688fa8/regex-2026.12.10-cp311-cp311-win_amd64.whl',
      285_667,
      '91ce8cbb0180e1a15bdeffa13e5161c1fdffb776c1de7c9e58e681d013816b02',
      10,
      1_231_215,
      '1e61fbc6d830436a283c1603a26594591eca2e4022c1678add99f709d76ef876'
    ),
    pyWheel(
      'requests-2.34.2-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl',
      73_075,
      '2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0',
      26,
      234_397,
      'dae436a8ff34b5e2d8f4e963ec5ec6a8e35b74f379a8cffb0c1d9a7d42be85d8'
    ),
    pyWheel(
      'safetensors-0.8.0-cp310-abi3-win_amd64.whl',
      'https://files.pythonhosted.org/packages/1b/6d/3fba214c1e5e0f69991677ec3bc17023f0421776975e1de0c682dca475e2/safetensors-0.8.0-cp310-abi3-win_amd64.whl',
      355_540,
      '096ec1a98435df7beb08853bb5aa9081a84f23d0adc67ed1a0a10550f608373f',
      15,
      848_323,
      '088d2ce03297d63779d7353469355d2ab54f0e636eaa778191dbbcc63b4e226d'
    ),
    pyWheel(
      'scipy-1.17.1-cp311-cp311-win_amd64.whl',
      'https://files.pythonhosted.org/packages/95/da/0d1df507cf574b3f224ccc3d45244c9a1d732c81dcb26b1e8a766ae271a8/scipy-1.17.1-cp311-cp311-win_amd64.whl',
      36_607_512,
      'd30e57c72013c2a4fe441c2fcb8e77b14e152ad48b5464858e07e2ad9fbfceff',
      1_647,
      110_123_098,
      '7f08b9cd6c95faa365b6873068d4202f52e4cade3dd450fe4dbac893b574caea'
    ),
    pyWheel(
      'setuptools-81.0.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/e1/e3/c164c88b2e5ce7b24d667b9bd83589cf4f3520d97cad01534cd3c4f55fdb/setuptools-81.0.0-py3-none-any.whl',
      1_062_021,
      'fdd925d5c5d9f62e4b74b30d6dd7828ce236fd6ed998a08d81de62ce5a6310d6',
      458,
      3_652_286,
      '60501971e1af7d763e800c236a90335111cfb8994c74031ff142973b7a86363c'
    ),
    pyWheel(
      'sympy-1.14.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/a2/09/77d55d46fd61b4a135c444fc97158ef34a095e5681d0a6c10b75bf356191/sympy-1.14.0-py3-none-any.whl',
      6_299_353,
      'e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5',
      1_570,
      26_841_861,
      'afb9e5009f2836fee3ec62564b7aae2c311b3de91884dcea850d325e04714a16'
    ),
    pyWheel(
      'tokenizers-0.14.1-cp311-none-win_amd64.whl',
      'https://files.pythonhosted.org/packages/c3/29/0d9975fb739bdbefc73b6c23f335ea18e752fe6d2e91f3266a10dc8be140/tokenizers-0.14.1-cp311-none-win_amd64.whl',
      2_195_953,
      'c65d76052561c60e17cb4fa289885ed00a9995d59e97019fac2138bd45142057',
      28,
      6_152_280,
      'be6728df8d9fa33b2c62f03c626c2dd4254025ddc2c8184f1db583b52407ecc4'
    ),
    pyWheel(
      'tqdm-4.70.1-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/a7/03/921a3d3c75785aca9ebfbfcabfbc3a1be12e2ab5265deb026d55a5a3f83e/tqdm-4.70.1-py3-none-any.whl',
      80_199,
      'c293e525e6fef9c20e8728fd4612df02a0aa31bb5fe91ecd93e123b1b7bffa73',
      39,
      233_479,
      '10e320647284173b23eae0347c7c1d8a0691c352909f145e3e1f3d8c7cafc03c'
    ),
    pyWheel(
      'transformers-4.35.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/9a/06/e4ec2a321e57c03b7e9345d709d554a52c33760e5015fdff0919d9459af0/transformers-4.35.0-py3-none-any.whl',
      7_920_519,
      '45aa9370d7d9ba1c43e6bfa04d7f8b61238497d4b646e573fd95e597fe4040ff',
      1_487,
      35_401_937,
      '96163b0de1725a5881c0792e92f683915eee066ecd0acc1fb68219e29174fb67'
    ),
    pyWheel(
      'trimesh-5.2.2-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/65/6a/b762dba087a749a45db73b0dde30c00661f9181dbe3ca4cba1cab28fcdae/trimesh-5.2.2-py3-none-any.whl',
      755_355,
      '579ab2cf8e4eef32d15b2915843f16dac87c8142530c833309c28c3e54dee7c9',
      144,
      2_077_397,
      'f375b3083a19fb79f27934e6e6671c20afe31c5b7f492873b8176111311c6c4c'
    ),
    pyWheel(
      'typing_extensions-4.16.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl',
      45_571,
      '481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8',
      5,
      182_767,
      '4150461bec40ced0e7b4a5bf2cb3bf19d120e0d6b65033ce4661cc2f4c976361'
    ),
    pyWheel(
      'urllib3-2.8.0-py3-none-any.whl',
      'https://files.pythonhosted.org/packages/92/9d/c4e665119135114480843e7ab388fa94d8480650450e6f8e26b70d323a4c/urllib3-2.8.0-py3-none-any.whl',
      135_717,
      '0cf3cae568d36aa9576b28dfb35f11328f1cb974ca7647d9475ebb86c75ac6e3',
      42,
      450_461,
      'f94b9ecbbb9ee74bdf1911db4c13ecb120363ac595f6fd0382a82ac813371cc1'
    )
  ],
  launcher: 'triposr/python/python.exe',
  minNvidiaDriverMajor: PYTHON_CUDA_MIN_DRIVER_MAJOR,
  deferredUntil: null
}

const TRIPOSR_CODE = '107cefdc244c39106fa830359024f6a2f1c78871'
const TRIPOSR_WEIGHTS = '5b521936b01fbe1890f6f9baed0254ab6351c04a'
const DINO_VITB16_COMMIT = 'f205d5d8e640a89a2b8ef0369670dfc37cc07fc2'

/** One immutable git-commit-pinned TripoSR source file from raw.githubusercontent.com. */
function triposrSource(relPath: string, unpackTo: string, bytes: number, sha256: Sha256): AddonManifestFile {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1)
  return {
    name,
    url: `https://raw.githubusercontent.com/VAST-AI-Research/TripoSR/${TRIPOSR_CODE}/${relPath}`,
    mirrorUrl: null,
    bytes,
    sha256,
    archive: 'none',
    unpackTo,
    entries: null,
    unpackedBytes: null,
    treeSha256: null,
    pinNote: null
  }
}

const TRIPOSR: AddonManifestComponent = {
  id: 'triposr',
  name: 'Lightweight 3D Builder',
  version: TRIPOSR_CODE,
  license: 'MIT AND Apache-2.0',
  files: [
    triposrSource('LICENSE', 'triposr/tsr', 1_080, 'ade0a66629bdd7e01e46b3296b3851cff0fd27989bca53da470ad6e96ed620fb'),
    triposrSource('tsr/system.py', 'triposr/tsr', 6_608, '7aec93e421394ad7c746b6d63a0189532b57b26af9a199fc75ac3bb7c993c94f'),
    triposrSource('tsr/utils.py', 'triposr/tsr', 15_172, 'd9d1a645fef7ea489615bff3471fd01a4941a2c0e138c5dff5daae619563279b'),
    triposrSource('tsr/models/isosurface.py', 'triposr/tsr/models', 1_926, '94c9a2ec27f8fe3c2fb57558ef28be253eb77074d2c171d49a41cf73d95d6f5e'),
    triposrSource('tsr/models/nerf_renderer.py', 'triposr/tsr/models', 5_673, 'afe8c12c964078b2c6bb3922d2e30969aa59f7edbacb8cb73d2c3df839dc785f'),
    triposrSource('tsr/models/network_utils.py', 'triposr/tsr/models', 3_473, 'b3d48e86be9ca3f3abc1bfd774f640fd350e4365843d804e2a3145e7692e1419'),
    triposrSource('tsr/models/tokenizers/image.py', 'triposr/tsr/models/tokenizers', 2_116, 'f6da23124dfabe6a1f8d0d27693d0cece6574de68be15487a77781b6a9d73195'),
    triposrSource('tsr/models/tokenizers/triplane.py', 'triposr/tsr/models/tokenizers', 1_237, '44811fbd53013d6f49e229ecfd0717f89dd8ebeb71608aeb1f8e5ed1d5e8e378'),
    triposrSource('tsr/models/transformer/attention.py', 'triposr/tsr/models/transformer', 26_341, '347c1a707257cb4eb664ebe9ecd16db7b6006131e74925c049245d2c0101ba7e'),
    triposrSource(
      'tsr/models/transformer/basic_transformer_block.py',
      'triposr/tsr/models/transformer',
      13_202,
      'ced8ce4c5c5bbc13368130bc15dee1717cc6bc7f35699f64d03aeec185b1198e'
    ),
    triposrSource(
      'tsr/models/transformer/transformer_1d.py',
      'triposr/tsr/models/transformer',
      9_325,
      'fd83a71d59d04ef0a45dbadcc63f9d56d354ebc011a40f5589eb1786a1dd15f4'
    ),
    {
      name: 'model.ckpt',
      url: `https://huggingface.co/stabilityai/TripoSR/resolve/${TRIPOSR_WEIGHTS}/model.ckpt`,
      mirrorUrl: null,
      bytes: 1_677_246_742,
      sha256: '429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee',
      archive: 'none',
      unpackTo: 'triposr/weights',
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
      sha256: '74ca708ce086bf68e97709ea6b3d91f14717921c04691e84043f0eb8fcc68e62',
      archive: 'none',
      unpackTo: 'triposr/weights',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    },
    {
      name: 'config.json',
      url: `https://huggingface.co/facebook/dino-vitb16/resolve/${DINO_VITB16_COMMIT}/config.json`,
      mirrorUrl: null,
      bytes: 454,
      sha256: 'b87c0270b97db085fd82cf114a761fd0f62ae7914fbd407c752a2260646b689c',
      archive: 'none',
      unpackTo: 'triposr/weights/dino-vitb16',
      entries: null,
      unpackedBytes: null,
      treeSha256: null,
      pinNote: null
    }
  ],
  launcher: null,
  minNvidiaDriverMajor: null,
  deferredUntil: null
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
  components: [BLENDER, BLENDER_SKILLS, AUTOREMESHER, TRELLIS_CPP, TRELLIS2_Q8, TRELLIS2_Q4, PYTHON, TRIPOSR, SD_TURBO],
  items: {
    'portable-blender': ['blender', 'blender-skills'],
    'portable-blender-core': ['blender', 'blender-skills'],
    'auto-remesher': ['autoremesher'],
    'mv-adapter': [], // dropped (Tyler, 2026-11-28)
    'trellis2-q8': ['trellis-cpp', 'trellis2-q8'],
    'trellis2-q4': ['trellis-cpp', 'trellis2-q4'],
    triposr: ['python', 'triposr'],
    'modular-studio': [] // built into the app; its CC0 kits come with PR 3D-13
  },
  tiers: {
    'high-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q8'],
    'mid-local': ['blender', 'blender-skills', 'autoremesher', 'trellis-cpp', 'trellis2-q4'],
    'tight-local': ['blender', 'blender-skills', 'autoremesher', 'python', 'triposr'],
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
