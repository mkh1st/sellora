import type { MiddlewareHandler } from 'hono'
import type { App, TenantRow } from '../env'

export const resolveTenant: MiddlewareHandler<App> = async (c, next) => {
  const host = c.var.host
  const tenant = host.kind === 'tenant'
    ? await c.env.DB.prepare('SELECT id, subdomain, status, subscription_end, timezone FROM tenants WHERE subdomain = ?')
      .bind(host.subdomain).first<TenantRow>()
    : null
  if (host.kind === 'tenant' && !tenant) {
    return c.json({ error: 'TENANT_NOT_FOUND', message: 'Tenant not found' }, 404)
  }
  c.set('tenant', tenant)
  c.set('tenantId', tenant?.id ?? null)
  await next()
}
