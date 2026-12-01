import type { Context } from 'hono'
import type { App } from '../../env'

export const tenantColumns = 'id, shop_name AS shopName, subdomain, plan_type AS planType, subscription_end AS subscriptionEnd, status'
export const integer = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : NaN

export function commitGuard(c: Context<App>) {
  return c.env.DB.prepare(`
    INSERT INTO rejected_business_actions (reason)
    SELECT 'platform session changed'
    WHERE NOT EXISTS (
      SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > unixepoch() AND s.tenant_id IS NULL
        AND u.id = ? AND u.tenant_id IS NULL AND u.role = 'super_admin' AND u.is_active = 1
    )
  `).bind(c.var.sessionId, c.var.user!.id)
}

export async function readBody(c: Context<App>) {
  if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null
  return c.req.json().catch(() => null)
}
