import { useState } from 'react'
import type { CcItem, CcPackage } from '../../shared/ccinspector.ts'
import { Button } from '../components/ui/button.tsx'
import { fileNameOf } from './copy.ts'

// Only sample pictures already loaded for the visible tiles. Snapshot item objects are
// replaced on page changes, so their tiny signatures can be collected with them.
const pictures = new WeakMap<CcItem, Uint8ClampedArray>()

export function rememberPicture(item: CcItem, image: HTMLImageElement) {
  if (pictures.has(item)) return
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 8
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(image, 0, 0, 8, 8)
    pictures.set(item, ctx.getImageData(0, 0, 8, 8).data)
  } catch {
    // A missing or undecodable picture is never evidence of a match.
  }
}

export function pictureMatches(item: CcItem, page: CcItem[], samples = pictures) {
  const original = samples.get(item)
  if (!original?.length) return []
  return page
    .flatMap((candidate) => {
      const other = samples.get(candidate)
      if (candidate.id === item.id || candidate.kind !== item.kind || other?.length !== original.length) return []
      let difference = 0
      for (let i = 0; i < original.length; i++) difference += Math.abs(original[i]! - other[i]!)
      const distance = difference / original.length
      return distance <= 24 ? [{ candidate, distance }] : []
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
    .map((match) => match.candidate)
}

export function SimilarPictures({
  item,
  page,
  packages,
  onPick
}: {
  item: CcItem
  page: CcItem[]
  packages: Record<string, CcPackage>
  onPick: (item: CcItem) => void
}) {
  const [matches, setMatches] = useState<CcItem[] | null>(null)
  return (
    <div className="space-y-2 text-sm">
      <Button size="sm" variant="outline" onClick={() => setMatches(pictureMatches(item, page))}>
        Find similar pictures on this page
      </Button>
      {matches && (
        <div role="status">
          <p className="text-xs text-muted-foreground">
            {matches.length
              ? 'Similar colors and shapes can belong to different items.'
              : 'No close matches among the pictures loaded on this page.'}
          </p>
          {matches.map((other) => (
            <Button key={other.id} variant="ghost" size="sm" onClick={() => onPick(other)}>
              {other.name ?? fileNameOf(packages[other.packageId]?.relPath ?? 'Custom item')}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
