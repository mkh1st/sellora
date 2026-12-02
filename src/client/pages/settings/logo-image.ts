import { imageInfo, logoLimit, logoSideLimit, validLogo } from '../../../shared/logo'

const maxSourceBytes = 10 * 1024 * 1024
const maxSourcePixels = 32 * 1024 * 1024

export async function resizedLogo(file: File) {
  if (!file.size || file.size > maxSourceBytes) throw new Error('Invalid image size')
  const bytes = await file.arrayBuffer()
  const info = imageInfo(new Uint8Array(bytes))
  if (!info || info.width <= 0 || info.height <= 0 || info.width * info.height > maxSourcePixels) {
    throw new Error('Invalid image')
  }

  const image = await createImageBitmap(new Blob([bytes], { type: info.type }))
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image processing is unavailable')
    for (const limit of [logoSideLimit, 192, 128, 96]) {
      const scale = Math.min(1, limit / Math.max(image.width, image.height))
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.85, 0.6]) {
        const encoded = canvas.toDataURL('image/webp', quality)
        if (encoded.length <= logoLimit && encoded.startsWith('data:image/webp;') && validLogo(encoded)) return encoded
      }
    }
    throw new Error('Could not fit logo within the limit')
  } finally {
    image.close()
  }
}
