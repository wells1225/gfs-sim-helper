export interface WorkAreaSize {
  width: number
  height: number
}

export interface WindowBounds {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

const DEFAULT_WIDTH = 960
const DEFAULT_HEIGHT = 700
const DEFAULT_MIN_WIDTH = 500
const DEFAULT_MIN_HEIGHT = 420

/**
 * Clamp initial and minimum window dimensions to the primary display's usable work area.
 * Prevents high-DPI small screens (e.g. 1366x768 at 150% = 911x464 DIP) from opening
 * taller than the work area and clipping footer buttons or dialogs under the taskbar.
 */
export function clampWindowBounds(workArea: WorkAreaSize): WindowBounds {
  const usableWidth = Number.isFinite(workArea.width) ? Math.max(1, Math.floor(workArea.width)) : DEFAULT_WIDTH
  const usableHeight = Number.isFinite(workArea.height) ? Math.max(1, Math.floor(workArea.height)) : DEFAULT_HEIGHT

  return {
    width: Math.min(DEFAULT_WIDTH, usableWidth),
    height: Math.min(DEFAULT_HEIGHT, usableHeight),
    minWidth: Math.min(DEFAULT_MIN_WIDTH, usableWidth),
    minHeight: Math.min(DEFAULT_MIN_HEIGHT, usableHeight)
  }
}
