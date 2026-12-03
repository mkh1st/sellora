export type Intent = { ref: string; hash: string }
export function parseDecimal(value: string, digits: number) {
  const text = value.trim().replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
  if (!new RegExp('^\\d{1,12}(?:\\.\\d{1,' + digits + '})?$').test(text)) return NaN
  const [whole, fraction = ''] = text.split('.')
  const integer = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0'))
  return Number.isSafeInteger(integer) ? integer : NaN
}

export function storedIntent(key: string): Intent | null {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || !('ref' in value) || !('hash' in value) ||
    typeof value.ref !== 'string' || typeof value.hash !== 'string') throw new Error('Invalid recovery data')
  return { ref: value.ref, hash: value.hash }
}

export async function fingerprint(ref: string, body: object) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([ref, body])))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
