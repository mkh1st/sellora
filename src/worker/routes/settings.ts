import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { settingsPatchSchema, type ShopSettings } from '../../shared/settings'
import type { App } from '../env'
import { bizDate } from '../lib/dates'
import { can } from '../middleware/guard'

const columns = {
  shopName: 'shop_name',
  logo: 'logo',
  address: 'address',
  mobile: 'mobile',
  receiptSize: 'receipt_size',
  invoiceTemplate: 'invoice_template',
  invoicePrefix: 'invoice_prefix',
  invoiceFooter: 'invoice_footer',
  timezone: 'timezone',
  locale: 'locale',
  allowNegativeStock: 'allow_negative_stock',
} satisfies Record<keyof ShopSettings, string>

const projection = Object.entries(columns).map(([key, column]) => `${column} AS ${key}`).join(', ')
type SettingsRow = Omit<ShopSettings, 'allowNegativeStock'> & { allowNegativeStock: 0 | 1 }
const dto = (row: SettingsRow): ShopSettings => ({ ...row, allowNegativeStock: row.allowNegativeStock === 1 })
const invalid = { error: 'INVALID_INPUT', message: 'Invalid shop settings' }

export const settings = new Hono<App>()

settings.use('*', can('shop.manage'))

settings.get('/', async c => {
  const row = await c.env.DB.prepare(`SELECT ${projection} FROM tenants WHERE id = ?`)
    .bind(c.var.tenantId).first<SettingsRow>()
  return row ? c.json({ settings: dto(row) }) : c.notFound()
})

settings.patch('/', async (c, next) => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) {
    return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
  }
  await next()
}, bodyLimit({ maxSize: 48 * 1024, onError: c => c.json(invalid, 413) }), async c => {
  if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return c.json(invalid, 400)
  }
  const parsed = safeParse(settingsPatchSchema, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)

  const entries = Object.entries(parsed.output) as [keyof ShopSettings, ShopSettings[keyof ShopSettings]][]
  const assignments = entries.map(([key]) => `${columns[key]} = ?`).join(', ')
  const params = entries.map(([, value]) => typeof value === 'boolean' ? Number(value) : value)
  const tenant = c.var.tenant!
  const row = await c.env.DB.prepare(`
    UPDATE tenants SET ${assignments}
    WHERE id = ? AND status = 'active' AND timezone = ?
      AND subscription_end >= date(?, '-7 days')
      AND EXISTS (
        SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
        WHERE s.id = ? AND s.expires_at > unixepoch() AND s.tenant_id = tenants.id
          AND u.id = ? AND u.role = 'shop_admin' AND u.is_active = 1
      )
    RETURNING ${projection}
  `).bind(...params, c.var.tenantId, tenant.timezone, bizDate(tenant), c.var.sessionId, c.var.user!.id)
    .first<SettingsRow>()
  return row ? c.json({ settings: dto(row) }) : c.json({
    error: 'SETTINGS_CHANGED', message: 'Shop access changed. Reload and try again.',
  }, 409)
})
