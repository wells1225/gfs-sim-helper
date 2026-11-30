// Her color touch-up, drawn into the already re-encoded PNG. Drawing again keeps only the pixels, as reencode.ts
// does, so nothing but the picture itself leaves this step.
import { toneFilter, type PhotoTone } from './words.ts'

/** The PNG with her color touch-up drawn in. 'natural' gives the same bytes back. Throws when it can't draw. */
export async function adjustPng(png: Uint8Array, tone: PhotoTone): Promise<Uint8Array> {
  const filter = toneFilter(tone)
  if (filter === 'none') return png
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('no canvas')
    context.filter = filter
    context.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (blob === null) throw new Error('could not save the picture')
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bitmap.close()
  }
}
