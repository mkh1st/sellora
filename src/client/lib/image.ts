import { imageInfo } from '../../shared/logo'
import { salePhotoBytes, salePhotoSide } from '../../shared/sale-photos'

export type PhotoDraft = { ref: string; blob: Blob }

export async function prepareSalePhoto(file: File): Promise<PhotoDraft> {
  if (!file.size || file.size > 15 * 1024 * 1024) throw new Error('Invalid photo size')
  const bytes = await file.arrayBuffer()
  const info = imageInfo(new Uint8Array(bytes))
  if (!info || !info.width || !info.height || info.width * info.height > 48_000_000) throw new Error('Invalid photo')
  const bitmap = await createImageBitmap(new Blob([bytes], { type: info.type }))
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Photo processing unavailable')
    const encode = (type: string, quality: number) =>
      new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality))
    let smallest: Blob | undefined
    for (const edge of [salePhotoSide, 800]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.6, 0.45, 0.3]) {
        let encoded = await encode('image/webp', quality)
        if (encoded?.type !== 'image/webp') encoded = await encode('image/jpeg', quality)
        if (!encoded?.size) continue
        if (encoded.size <= 50 * 1024) return { ref: crypto.randomUUID(), blob: encoded }
        if (!smallest || encoded.size < smallest.size) smallest = encoded
      }
    }
    if (smallest && smallest.size <= salePhotoBytes) return { ref: crypto.randomUUID(), blob: smallest }
    throw new Error('Could not compress photo')
  } finally {
    bitmap.close()
  }
}
