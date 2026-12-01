import type { CookieOptions } from 'hono/utils/cookie'

export const sessionLifetime = 30 * 24 * 60 * 60

export const sessionCookie = (rootDomain: string): CookieOptions => ({
  path: '/',
  httpOnly: true,
  secure: rootDomain.toLowerCase() !== 'localhost',
  sameSite: 'Lax',
  maxAge: sessionLifetime,
})

export function newSessionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export async function hashSessionToken(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
