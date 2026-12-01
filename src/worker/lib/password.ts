const iterations = 100_000

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await derive(password, salt)
  return `pbkdf2$sha256$${iterations}$${btoa(String.fromCharCode(...salt))}$${btoa(String.fromCharCode(...new Uint8Array(hash)))}`
}

export async function verifyPassword(password: string, stored: string) {
  const match = /^pbkdf2\$sha256\$100000\$([A-Za-z0-9+/]{22}==)\$([A-Za-z0-9+/]{43}=)$/.exec(stored)
  if (!match || match[0] !== stored) return false
  const salt = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0))
  const expected = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0))
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: BufferSource, b: BufferSource): boolean }
  return subtle.timingSafeEqual(await derive(password, salt), expected)
}
