import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as v from 'valibot'
import { isShopCode } from '../../../shared/shop-code'
import type { App } from '../../env'
import { bizDate } from '../../lib/dates'
import { hashPassword } from '../../lib/password'
import { can } from '../../middleware/guard'
import { commitGuard, integer, readBody, tenantColumns as columns } from './platform'
import { subscriptions } from './subscriptions'

type Tenant = {
  id: number
  shopName: string
  subdomain: string
  planType: 'monthly' | 'yearly'
  subscriptionEnd: string
  status: 'active' | 'suspended'
}

const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))
const plan = v.picklist(['monthly', 'yearly'])
const isoDate = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/), v.check(value => {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}))
const createInput = v.strictObject({
  shopName: name,
  subdomain: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.check(isShopCode, 'INVALID_SUBDOMAIN')),
  planType: plan,
  subscriptionEnd: isoDate,
  adminName: name,
  adminLogin: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.maxLength(254),
    v.regex(/^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d{7,15})$/)),
  adminPassword: v.pipe(v.string(), v.minLength(15), v.maxLength(1024), v.check(value => value.trim().length > 0)),
})
const editInput = v.pipe(v.strictObject({ shopName: v.optional(name), planType: v.optional(plan) }),
  v.check(value => value.shopName !== undefined || value.planType !== undefined))
const invalid = { error: 'INVALID_INPUT', message: 'Invalid tenant details' }
const forbidden = { error: 'FORBIDDEN', message: 'Permission denied' }
const selectTenant = (db: D1Database, id: number) =>
  db.prepare(`SELECT ${columns} FROM tenants WHERE id = ?`).bind(id)

export const tenants = new Hono<App>()

tenants.onError((error, c) => {
  if (error.message.includes('UNIQUE constraint failed: tenants.subdomain')) {
    return c.json({ error: 'SUBDOMAIN_TAKEN', message: 'Shop code already exists' }, 409)
  }
  if (error.message.includes('CHECK constraint failed: business_precondition')) return c.json(forbidden, 403)
  throw error
})

tenants.use('*', async (c, next) => {
  if (c.var.host.kind !== 'admin' && c.var.host.kind !== 'root') return c.notFound()
  await next()
}, can('tenant.manage'), async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('Origin') !== new URL(c.req.url).origin) {
    return c.json(forbidden, 403)
  }
  await next()
})

tenants.get('/', async c => {
  const search = (c.req.query('q') ?? '').trim().toLowerCase()
  const status = c.req.query('status') ?? ''
  const after = integer(c.req.query('after') ?? '0')
  const rawExpiring = c.req.query('expiring')
  const expiring = rawExpiring === undefined ? 0 : integer(rawExpiring)
  if (search.length > 120 || (status !== '' && status !== 'active' && status !== 'suspended') ||
    !Number.isFinite(after) || (rawExpiring !== undefined && !(expiring >= 1 && expiring <= 90))) {
    return c.json(invalid, 400)
  }
  const today = bizDate({ timezone: 'Asia/Dhaka' })
  const { results } = await c.env.DB.prepare(`
    SELECT ${columns} FROM tenants
    WHERE id > ? AND (? = '' OR status = ?)
      AND (? = '' OR instr(lower(shop_name), ?) > 0 OR instr(subdomain, ?) > 0)
      AND (? = 0 OR subscription_end BETWEEN ? AND date(?, '+' || ? || ' days'))
    ORDER BY id LIMIT 26
  `).bind(after, status, status, search, search, search, expiring, today, today, expiring).all<Tenant>()
  const page = results.slice(0, 25)
  return c.json({ tenants: page, next: results.length > 25 ? page[24].id : null })
})

tenants.route('/', subscriptions)

tenants.get('/:id', async c => {
  const id = integer(c.req.param('id'))
  if (!(id > 0)) return c.json(invalid, 400)
  const tenant = await selectTenant(c.env.DB, id).first<Tenant>()
  return tenant ? c.json({ tenant }) : c.notFound()
})

const limitBody = bodyLimit({ maxSize: 8192, onError: c => c.json(invalid, 413) })

tenants.post('/', limitBody, async c => {
  const parsed = v.safeParse(createInput, await readBody(c))
  if (!parsed.success) {
    return c.json(parsed.issues.some(issue => issue.message === 'INVALID_SUBDOMAIN')
      ? { error: 'INVALID_SUBDOMAIN', message: 'Shop code is invalid or reserved' }
      : invalid, 400)
  }
  const { shopName, subdomain, planType, subscriptionEnd, adminName, adminLogin, adminPassword } = parsed.output
  const passwordHash = await hashPassword(adminPassword)
  const db = c.env.DB
  const [, created] = await db.batch<Tenant>([
    commitGuard(c),
    db.prepare(`INSERT INTO tenants (shop_name, subdomain, plan_type, subscription_end)
      VALUES (?, ?, ?, ?) RETURNING ${columns}`).bind(shopName, subdomain, planType, subscriptionEnd),
    db.prepare(`INSERT INTO users (tenant_id, name, login, password_hash, role)
      VALUES ((SELECT id FROM tenants WHERE subdomain = ?), ?, ?, ?, 'shop_admin')`)
      .bind(subdomain, adminName, adminLogin, passwordHash),
    db.prepare(`WITH sequence AS MATERIALIZED (
        SELECT last_id FROM catalog_item_sequence WHERE singleton = 1
      )
      INSERT INTO catalog_items (id, tenant_id, type, name)
      SELECT sequence.last_id + defaults.key + 1, t.id, 'unit', defaults.value
      FROM tenants t CROSS JOIN sequence CROSS JOIN json_each(?) defaults WHERE t.subdomain = ?`)
      .bind(JSON.stringify(['pcs', 'kg', 'g', 'litre', 'box', 'dozen', 'feet', 'metre']), subdomain),
    db.prepare(`INSERT INTO audit_logs (user_id, action, entity, entity_id)
      VALUES (?, 'tenant.create', 'tenant', (SELECT id FROM tenants WHERE subdomain = ?))`)
      .bind(c.var.user!.id, subdomain),
  ])
  return c.json({ tenant: created.results[0] }, 201)
})

tenants.patch('/:id', limitBody, async c => {
  const id = integer(c.req.param('id'))
  const parsed = v.safeParse(editInput, await readBody(c))
  if (!(id > 0) || !parsed.success) return c.json(invalid, 400)
  const { shopName, planType } = parsed.output
  const [, updated] = await c.env.DB.batch<Tenant>([
    commitGuard(c),
    c.env.DB.prepare(`UPDATE tenants SET shop_name = coalesce(?, shop_name), plan_type = coalesce(?, plan_type)
      WHERE id = ? RETURNING ${columns}`).bind(shopName ?? null, planType ?? null, id),
  ])
  const tenant = updated.results[0]
  return tenant ? c.json({ tenant }) : c.notFound()
})

tenants.post('/:id/:action{suspend|activate}', async c => {
  const id = integer(c.req.param('id'))
  if (!(id > 0)) return c.json(invalid, 400)
  const action = c.req.param('action')
  const status = action === 'suspend' ? 'suspended' : 'active'
  const db = c.env.DB
  const [, , , selected] = await db.batch<Tenant>([
    commitGuard(c),
    db.prepare(`INSERT INTO audit_logs (user_id, action, entity, entity_id)
      SELECT ?, ?, 'tenant', id FROM tenants WHERE id = ? AND status <> ?`)
      .bind(c.var.user!.id, `tenant.${action}`, id, status),
    db.prepare('UPDATE tenants SET status = ? WHERE id = ? AND status <> ?').bind(status, id, status),
    selectTenant(db, id),
  ])
  const tenant = selected.results[0]
  return tenant ? c.json({ tenant }) : c.notFound()
})
