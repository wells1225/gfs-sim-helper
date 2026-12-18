// Her picture, drawn fresh onto a canvas and saved again as a PNG. Drawing keeps only the pixels, so the photo's
// hidden details (where and when it was taken, the camera) never leave this step. The longest side is cut to 1024,
// the largest texture the game uses. No blob: or object URLs: the image is decoded straight from its bytes.
export const LONGEST_SIDE = 1024
const THUMB_SIDE = 320

export interface ReencodedPicture {
  png: Uint8Array
  width: number
  height: number
  /** A small PNG data URL to show her what she picked. */
  thumbnail: string
}

function fit(width: number, height: number, most: number): { width: number; height: number } {
  const scale = Math.min(1, most / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function pngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (blob === null) throw new Error('could not save the picture')
  return new Uint8Array(await blob.arrayBuffer())
}

/** Throws when the bytes are not a picture this PC can open. */
export async function reencodeToPng(bytes: Uint8Array, thumbSide = THUMB_SIDE): Promise<ReencodedPicture> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'from-image' })
  try {
    const size = fit(bitmap.width, bitmap.height, LONGEST_SIDE)
    const canvas = canvasOf(size.width, size.height)
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('no canvas')
    context.drawImage(bitmap, 0, 0, size.width, size.height)
    const thumbSize = fit(size.width, size.height, thumbSide)
    const thumb = canvasOf(thumbSize.width, thumbSize.height)
    thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumbSize.width, thumbSize.height)
    return { png: await pngBytes(canvas), width: size.width, height: size.height, thumbnail: thumb.toDataURL('image/png') }
  } finally {
    bitmap.close()
  }
}
