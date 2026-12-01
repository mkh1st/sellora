import type { MiddlewareHandler } from 'hono'
import type { App } from '../env'
import { isShopCode } from '../../shared/shop-code'

export type RequestHost = { kind: 'root' | 'app' | 'admin' } | { kind: 'tenant'; subdomain: string }

export function parseHost(authority: string, rootDomain: string): RequestHost | null {
  const match = /^(\[::1\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(authority)
  if (!match || match[0] !== authority || (match[2] !== undefined && Number(match[2]) > 65535)) return null

  const name = match[1].toLowerCase()
  const root = rootDomain.toLowerCase()
  if (name === root || (root === 'localhost' && (name === '127.0.0.1' || name === '[::1]'))) return { kind: 'root' }
  if (!name.endsWith(`.${root}`)) return null

  const subdomain = name.slice(0, -(root.length + 1))
  if (subdomain === 'www') return { kind: 'root' }
  if (subdomain === 'admin' || subdomain === 'app') return { kind: subdomain }
  if (!isShopCode(subdomain)) return null
  return { kind: 'tenant', subdomain }
}

export const resolveHost: MiddlewareHandler<App> = async (c, next) => {
  const host = parseHost(c.req.header('Host') ?? new URL(c.req.url).host, c.env.ROOT_DOMAIN)
  if (!host) return c.json({ error: 'HOST_NOT_FOUND', message: 'Host not found' }, 404)
  c.set('host', host)
  await next()
}
