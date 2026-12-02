export const logoLimit = 40 * 1024
export const logoSideLimit = 256

type ImageType = 'image/png' | 'image/jpeg' | 'image/webp'
type ImageInfo = { type: ImageType; width: number; height: number }

export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const matches = (offset: number, signature: number[]) =>
    signature.every((byte, index) => bytes[offset + index] === byte)

  if (bytes.length >= 45 && matches(0, [137, 80, 78, 71, 13, 10, 26, 10]) &&
    view.getUint32(8) === 13 && matches(12, [73, 72, 68, 82]) &&
    matches(bytes.length - 12, [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])) {
    let offset = 33
    let data = false
    while (offset < bytes.length - 12) {
      if (offset + 12 > bytes.length - 12) return
      const size = view.getUint32(offset)
      const next = offset + 12 + size
      if (next > bytes.length - 12) return
      if (size > 0 && matches(offset + 4, [73, 68, 65, 84])) data = true
      offset = next
    }
    if (data) return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
  }

  if (bytes.length >= 25 && matches(0, [82, 73, 70, 70]) && matches(8, [87, 69, 66, 80]) &&
    view.getUint32(4, true) + 8 === bytes.length) {
    let canvas: ImageInfo | undefined
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const start = offset + 8
      const size = view.getUint32(offset + 4, true)
      const next = start + size + (size % 2)
      if (next > bytes.length) return
      let image: ImageInfo | undefined
      if (size > 5 && matches(offset, [86, 80, 56, 76]) && bytes[start] === 47) {
        const dimensions = view.getUint32(start + 1, true)
        image = { type: 'image/webp', width: (dimensions & 0x3fff) + 1, height: ((dimensions >> 14) & 0x3fff) + 1 }
      } else if (size > 10 && matches(offset, [86, 80, 56, 32]) && matches(start + 3, [157, 1, 42])) {
        image = { type: 'image/webp', width: view.getUint16(start + 6, true) & 0x3fff, height: view.getUint16(start + 8, true) & 0x3fff }
      } else if (offset === 12 && size === 10 && matches(offset, [86, 80, 56, 88])) {
        const dimension = (at: number) => 1 + bytes[at] + bytes[at + 1] * 256 + bytes[at + 2] * 65536
        canvas = { type: 'image/webp', width: dimension(start + 4), height: dimension(start + 7) }
      }
      if (image) return !canvas || (canvas.width === image.width && canvas.height === image.height) ? image : undefined
      offset = next
    }
  }

  if (matches(0, [255, 216]) && matches(bytes.length - 2, [255, 217])) {
    let start = 2
    let frame: ImageInfo | undefined
    while (start + 3 < bytes.length && bytes[start] === 255) {
      const marker = bytes[start + 1]
      if (marker === 255) {
        start++
        continue
      }
      const length = view.getUint16(start + 2)
      const next = start + 2 + length
      if (length < 2 || next > bytes.length - 2) break
      if (marker === 218) return length >= 6 && next < bytes.length - 2 ? frame : undefined
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker) && length >= 8) {
        frame = { type: 'image/jpeg', height: view.getUint16(start + 5), width: view.getUint16(start + 7) }
      }
      start = next
    }
  }
}

export function validLogo(value: string) {
  if (value.length > logoLimit) return false
  const parsed = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!parsed || parsed[0] !== value || parsed[2].length % 4 !== 0) return false
  const decoded = atob(parsed[2])
  if (btoa(decoded) !== parsed[2]) return false
  const image = imageInfo(Uint8Array.from(decoded, char => char.charCodeAt(0)))
  return image?.type === parsed[1] && image.width > 0 && image.height > 0 &&
    image.width <= logoSideLimit && image.height <= logoSideLimit
}
