import type { Studio3dComponentId } from '../../../shared/model.ts'

/** One plain line per tool, shown under its name. */
export const PURPOSE: Readonly<Record<Studio3dComponentId, string>> = {
  blender: 'Cleans up 3D shapes and adds finishes, so they are ready for the game.',
  'blender-skills': 'Building tips Sims Helper reads when it designs a shape from your words.',
  autoremesher: 'Keeps 3D shapes smooth and light, so your game runs fast.',
  'sd-turbo': 'Makes pictures from your words on this PC.',
  'trellis-cpp': 'Turns a picture into a detailed 3D shape, right on your PC.',
  'trellis2-q8': 'What the 3D Model Builder has learned, at full detail.',
  'trellis2-q4': 'What the 3D Model Builder has learned, in a smaller size that suits your PC.',
  triposr: 'Builds simple 3D shapes from a picture while using less of your PC.',
  python: 'Runs the helper programs some 3D tools need.',
  'mv-adapter': 'Paints colors and patterns around every side.',
  'cc0-library': 'Free materials and furniture pieces to build with.'
}

/**
 * The space each tool takes once installed, in bytes, for "Remove 3D Add-on (free X.X GB)". The status channel
 * carries download sizes only; a test keeps this table equal to the main manifest's installed sizes.
 */
export const INSTALLED_BYTES: Readonly<Partial<Record<Studio3dComponentId, number>>> = {
  blender: 945_123_791,
  autoremesher: 54_805_072,
  python: 4_670_802_868,
  triposr: 1_677_334_336,
  'sd-turbo': 5_310_939_798,
  'trellis-cpp': 866_002_256,
  'trellis2-q8': 9_997_159_776,
  'trellis2-q4': 6_546_263_488
}

/** "11.1 GB", "406 MB". Decimal units (1 GB = 1,000,000,000 bytes). */
export function formatSize(bytes: number): string {
  if (bytes <= 0) return '0 MB'
  // From 999.5 MB up, so a size never shows as "1000 MB".
  if (bytes >= 999_500_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`
}
