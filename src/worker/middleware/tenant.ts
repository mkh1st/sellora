import type { MiddlewareHandler } from 'hono'
import type { App, TenantRow } from '../env'
import { unauthorized } from './guard'

export const resolveTenant: MiddlewareHandler<App> = async (c, next) => {
  const { host, user, sessionTenant } = c.var
  const tenant = host.kind === 'tenant'
    ? sessionTenant?.subdomain === host.subdomain ? sessionTenant
      : await c.env.DB.prepare('SELECT id, subdomain, status, subscription_end, timezone FROM tenants WHERE subdomain = ?')
        .bind(host.subdomain).first<TenantRow>()
    : host.kind === 'app' ? sessionTenant : null

  if (host.kind === 'tenant' && !tenant) {
    return c.json({ error: 'TENANT_NOT_FOUND', message: 'Tenant not found' }, 404)
  }
  if (user && (host.kind === 'admin' ? user.role !== 'super_admin' : user.tenantId === null || user.tenantId !== tenant?.id)) {
    return c.json(unauthorized, 401)
  }
  if (tenant?.status === 'suspended' && c.req.path !== '/api/auth/logout') {
    return c.json({ error: 'TENANT_SUSPENDED', message: 'Tenant suspended' }, 403)
  }
  c.set('tenant', tenant)
  c.set('tenantId', tenant?.id ?? null)
  await next()
}
