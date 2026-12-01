import type { MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { App, SessionUser, TenantRow } from '../env'
import { hashSessionToken, sessionCookie, sessionLifetime } from '../lib/session'

type SessionRow = SessionUser & Omit<TenantRow, 'id'>

export const authenticate: MiddlewareHandler<App> = async (c, next) => {
  c.set('user', null)
  c.set('sessionId', null)
  c.set('sessionTenant', null)
  if (c.var.host.kind !== 'root') {
    const token = getCookie(c, 'sid')
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const sessionId = await hashSessionToken(token)
      const row = await c.env.DB.prepare(`
        SELECT u.id, u.name, u.role, u.tenant_id AS tenantId,
               t.subdomain, t.status, t.subscription_end, t.timezone
        FROM sessions s JOIN users u ON u.id = s.user_id AND u.tenant_id IS s.tenant_id
        LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE s.id = ? AND s.expires_at > unixepoch() AND u.is_active = 1
      `).bind(sessionId).first<SessionRow>()
      if (row) {
        const { id, name, role, tenantId, subdomain, status, subscription_end, timezone } = row
        c.set('user', { id, name, role, tenantId })
        c.set('sessionId', sessionId)
        if (tenantId !== null) c.set('sessionTenant', { id: tenantId, subdomain, status, subscription_end, timezone })
      }
    }
  }
  await next()
}

export const refreshSession: MiddlewareHandler<App> = async (c, next) => {
  await next()
  if (c.var.tenant?.status === 'suspended') return
  if (!c.var.sessionId || c.req.path === '/api/auth/login' || c.req.path === '/api/auth/logout' || c.res.status >= 400) return
  const result = await c.env.DB.prepare('UPDATE sessions SET expires_at = unixepoch() + ? WHERE id = ? AND expires_at > unixepoch()')
    .bind(sessionLifetime, c.var.sessionId).run()
  if (result.meta.changes) setCookie(c, 'sid', getCookie(c, 'sid')!, sessionCookie(c.env.ROOT_DOMAIN))
}
