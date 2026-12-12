import type { MiddlewareHandler } from 'hono'
import type { App, TenantRow } from '../env'
import { bizDate, calendarDaysBetween } from '../lib/dates'
import { unauthorized } from './guard'

export const resolveTenant: MiddlewareHandler<App> = async (c, next) => {
  const { host, user, sessionTenant } = c.var
  const tenant = host.kind === 'tenant'
    ? sessionTenant?.subdomain === host.subdomain ? sessionTenant
      : await c.env.DB.prepare('SELECT id, subdomain, status, subscription_end, timezone FROM tenants WHERE subdomain = ?')
        .bind(host.subdomain).first<TenantRow>()
    : host.kind === 'app' || host.kind === 'root' ? sessionTenant : null

  if (host.kind === 'tenant' && !tenant) {
    return c.json({ error: 'TENANT_NOT_FOUND', message: 'Tenant not found' }, 404)
  }
  const roleAllowed = host.kind === 'admin'
    ? user?.role === 'super_admin'
    : host.kind === 'root'
      ? (user?.role === 'super_admin' && user.tenantId === null) || (user?.tenantId !== null && user?.tenantId === tenant?.id)
      : user?.tenantId !== null && user?.tenantId === tenant?.id
  if (user && !roleAllowed) {
    return c.json(unauthorized, 401)
  }
  if (tenant) {
    const { method, path } = c.req
    const sessionStatus = (method === 'GET' || method === 'HEAD') && path === '/api/auth/me'
    const logout = method === 'POST' && path === '/api/auth/logout'
    const login = method === 'POST' && path === '/api/auth/login'
    if (tenant.status === 'suspended') {
      if (!sessionStatus && !logout) {
        return c.json({ error: 'TENANT_SUSPENDED', message: 'Tenant suspended' }, 403)
      }
      c.header('X-Subscription', 'suspended')
    } else if (!login && !logout) {
      const daysExpired = calendarDaysBetween(tenant.subscription_end, bizDate(tenant))
      if (daysExpired > 7) {
        c.header('X-Subscription', 'read-only')
        if (method !== 'GET' && method !== 'HEAD') {
          return c.json({ error: 'SUBSCRIPTION_EXPIRED', message: 'Subscription expired' }, 402)
        }
      } else if (daysExpired > 0) {
        c.header('X-Subscription', `grace;${8 - daysExpired}`)
      }
    }
  }
  c.set('tenant', tenant)
  c.set('tenantId', tenant?.id ?? null)
  await next()
}
