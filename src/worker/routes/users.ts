import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as v from 'valibot'
import type { App } from '../env'
import { bizDate } from '../lib/dates'
import { hashPassword, verifyPassword } from '../lib/password'
import { can, unauthorized } from '../middleware/guard'

const columns = 'id, name, login, role, is_active AS isActive'
type Staff = { id: number; name: string; login: string; role: string; isActive: number }
const dto = (row: Staff) => ({ ...row, isActive: row.isActive === 1 })
const details = {
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  login: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.maxLength(254),
    v.regex(/^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d{7,15})$/)),
  role: v.picklist(['shop_admin', 'manager', 'salesman']),
}
const password = v.pipe(v.string(), v.minLength(15), v.maxLength(1024), v.check(value => !!value.trim()))
const create = v.strictObject({ ...details, password })
const edit = v.pipe(v.partial(v.strictObject({ ...details, isActive: v.boolean() })),
  v.check(value => Object.keys(value).length > 0))
const reset = v.strictObject({ password })
const change = v.strictObject({ currentPassword: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)), password })
const invalid = { error: 'INVALID_INPUT', message: 'Invalid user details' }
const manage = can('user.manage')

export const users = new Hono<App>()
users.onError((error, c) => {
  if (error.message.includes('UNIQUE constraint failed: users.scope, users.login')) {
    return c.json({ error: 'LOGIN_TAKEN', message: 'This login already exists in the shop' }, 409)
  }
  if (error.message.includes('CHECK constraint failed: business_precondition')) {
    return c.json({ error: 'USERS_CHANGED', message: 'Shop access changed. Reload and try again.' }, 409)
  }
  throw error
})
users.use('*', async (c, next) => {
  if (!c.var.user) return c.json(unauthorized, 401)
  if (!c.var.tenant) return c.notFound()
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) {
      return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
    }
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json(invalid, 400)
    }
  }
  await next()
}, bodyLimit({ maxSize: 8192, onError: c => c.json(invalid, 413) }))

function accessGuard(c: Context<App>, admin: boolean) {
  const { tenant, tenantId, sessionId, user } = c.var
  return c.env.DB.prepare(`
    INSERT INTO rejected_business_actions(reason)
    SELECT 'shop access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t
      JOIN sessions s ON s.tenant_id = t.id
      JOIN users u ON u.id = s.user_id AND u.tenant_id = t.id
      WHERE t.id = ? AND t.status = 'active' AND t.timezone = ?
        AND t.subscription_end >= date(?, '-7 days')
        AND s.id = ? AND s.expires_at > unixepoch() AND u.id = ? AND u.is_active = 1
        AND (? = 0 OR u.role = 'shop_admin')
    )`).bind(tenantId, tenant!.timezone, bizDate(tenant!), sessionId, user!.id, Number(admin))
}

const accountId = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
const account = (db: D1Database, tenantId: number | null, id: number) =>
  db.prepare(`SELECT ${columns} FROM users WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).first<Staff>()
const revoke = (db: D1Database, tenantId: number | null, id: number) =>
  db.prepare('DELETE FROM sessions WHERE tenant_id = ? AND user_id = ?').bind(tenantId, id)

users.get('/', manage, async c => {
  const { results } = await c.env.DB.prepare(`SELECT ${columns} FROM users WHERE tenant_id = ? ORDER BY id`)
    .bind(c.var.tenantId).all<Staff>()
  return c.json({ users: results.map(dto) })
})

users.post('/', manage, async c => {
  const parsed = v.safeParse(create, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { name, login, role, password: secret } = parsed.output
  const hash = await hashPassword(secret)
  const [, result] = await c.env.DB.batch<Staff>([
    accessGuard(c, true),
    c.env.DB.prepare(`INSERT INTO users (tenant_id, name, login, role, password_hash)
      VALUES (?, ?, ?, ?, ?) RETURNING ${columns}`).bind(c.var.tenantId, name, login, role, hash),
  ])
  return c.json({ user: dto(result.results[0]) }, 201)
})

users.patch('/:id', manage, async c => {
  const id = accountId(c.req.param('id'))
  const parsed = v.safeParse(edit, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  const db = c.env.DB
  const tenantId = c.var.tenantId
  const old = await account(db, tenantId, id)
  if (!old) return c.notFound()
  const role = parsed.output.role ?? old.role
  const active = parsed.output.isActive === undefined ? old.isActive : Number(parsed.output.isActive)
  const removesAdmin = old.role === 'shop_admin' && old.isActive === 1 && (role !== 'shop_admin' || active === 0)
  const adminCount = db.prepare("SELECT count(*) AS total FROM users WHERE tenant_id = ? AND role = 'shop_admin' AND is_active = 1")
    .bind(tenantId)
  if (removesAdmin && await adminCount.first<number>('total') === 1) {
    return c.json({ error: 'LAST_ADMIN', message: 'The shop must keep one active administrator' }, 409)
  }
  const statements = [
    accessGuard(c, true),
    db.prepare(`INSERT INTO rejected_business_actions(reason)
      SELECT 'user changed' WHERE NOT EXISTS (
        SELECT 1 FROM users WHERE tenant_id = ? AND id = ? AND role = ? AND is_active = ?
      ) OR (? = 1 AND 1 >= (
        SELECT count(*) FROM users WHERE tenant_id = ? AND role = 'shop_admin' AND is_active = 1
      ))`).bind(tenantId, id, old.role, old.isActive, Number(removesAdmin), tenantId),
    db.prepare(`UPDATE users SET name = coalesce(?, name), login = coalesce(?, login), role = ?, is_active = ?
      WHERE tenant_id = ? AND id = ? RETURNING ${columns}`)
      .bind(parsed.output.name ?? null, parsed.output.login ?? null, role, active, tenantId, id),
  ]
  if (role !== old.role || active !== old.isActive) {
    statements.push(
      revoke(db, tenantId, id),
      db.prepare(`INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, data)
        VALUES (?, ?, ?, 'user', ?, json_object('fromRole', ?, 'toRole', ?, 'fromActive', ?, 'toActive', ?))`)
        .bind(tenantId, c.var.user!.id, role !== old.role ? 'user.role' : 'user.status', id, old.role, role, old.isActive, active),
    )
  }
  const [, , result] = await db.batch<Staff>(statements)
  return c.json({ user: dto(result.results[0]) })
})

users.post('/me/password', async c => {
  const parsed = v.safeParse(change, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const db = c.env.DB
  const { tenantId, user } = c.var
  const id = user!.id
  const key = JSON.stringify(['change-password', tenantId, id])
  const attempt = await db.prepare(`INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, unixepoch())
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start <= unixepoch() - 900 THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN window_start <= unixepoch() - 900 THEN unixepoch() ELSE window_start END
    WHERE count < 5 OR window_start <= unixepoch() - 900 RETURNING key`).bind(key).first()
  if (!attempt) return c.json({ error: 'RATE_LIMITED', message: 'Try again later' }, 429)
  const old = await db.prepare('SELECT password_hash FROM users WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, id).first<string>('password_hash')
  if (!old || !(await verifyPassword(parsed.output.currentPassword, old))) {
    return c.json({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect' }, 401)
  }
  const hash = await hashPassword(parsed.output.password)
  await db.batch([
    accessGuard(c, false),
    db.prepare(`INSERT INTO rejected_business_actions(reason)
      SELECT 'password changed' WHERE NOT EXISTS (
        SELECT 1 FROM users WHERE tenant_id = ? AND id = ? AND password_hash = ?
      )`).bind(tenantId, id, old),
    db.prepare('UPDATE users SET password_hash = ? WHERE tenant_id = ? AND id = ?').bind(hash, tenantId, id),
    revoke(db, tenantId, id),
    db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key),
  ])
  return c.body(null, 204)
})

users.post('/:id/password', manage, async c => {
  const id = accountId(c.req.param('id'))
  const parsed = v.safeParse(reset, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  if (id === c.var.user!.id) return c.json({
    error: 'USE_SELF_PASSWORD_CHANGE', message: 'Use Change password for your own account',
  }, 400)
  const db = c.env.DB
  const tenantId = c.var.tenantId
  if (!(await account(db, tenantId, id))) return c.notFound()
  const hash = await hashPassword(parsed.output.password)
  await db.batch([
    accessGuard(c, true),
    db.prepare('UPDATE users SET password_hash = ? WHERE tenant_id = ? AND id = ?').bind(hash, tenantId, id),
    revoke(db, tenantId, id),
  ])
  return c.body(null, 204)
})
