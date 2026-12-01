import type { MiddlewareHandler } from 'hono'
import type { App } from '../env'
import { hasPermission, type Permission } from '../../shared/roles'

export const unauthorized = { error: 'UNAUTHORIZED', message: 'Authentication required' }

export function can(permission: Permission): MiddlewareHandler<App> {
  return async (c, next) => {
    if (!c.var.user) return c.json(unauthorized, 401)
    if (!hasPermission(c.var.user.role, permission)) {
      return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
    }
    await next()
  }
}
