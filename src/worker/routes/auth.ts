import { Hono } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import * as v from 'valibot'
import type { App, SessionUser } from '../env'
import { verifyPassword } from '../lib/password'
import { hashSessionToken, newSessionToken, sessionCookie, sessionLifetime } from '../lib/session'
import { unauthorized } from '../middleware/guard'

const loginInput = v.object({
  login: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(254), v.toLowerCase()),
  password: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  shopCode: v.optional(v.pipe(v.string(), v.trim(), v.toLowerCase(), v.regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/))),
  admin: v.optional(v.boolean()),
})

const invalid = { error: 'INVALID_INPUT', message: 'Invalid login input' }
const credentials = { error: 'INVALID_CREDENTIALS', message: 'Invalid login or password' }
const dummyHash = 'pbkdf2$sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

export const auth = new Hono<App>()

auth.use('*', async (c, next) => {
  const origin = c.req.header('Origin')
  if (c.req.method === 'POST' && origin && origin !== new URL(c.req.url).origin) {
    return c.json({ error: 'FORBIDDEN', message: 'Origin denied' }, 403)
  }
  await next()
})

auth.post('/login', async (c) => {
  if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return c.json(invalid, 400)
  }
  const parsed = v.safeParse(loginInput, await c.req.json().catch(() => null))
  const host = c.var.host
  if (!parsed.success) return c.json(invalid, 400)
  const isAdminLogin = host.kind === 'admin' || (host.kind === 'root' && parsed.output.admin === true && !parsed.output.shopCode)
  if ((host.kind === 'app' || (host.kind === 'root' && !isAdminLogin)) && !parsed.output.shopCode) {
    return c.json(invalid, 400)
  }
  const { login, password, shopCode } = parsed.output
  const db = c.env.DB
  const key = JSON.stringify([c.req.header('CF-Connecting-IP') ?? '', login])
  const attempt = await db.prepare(`
    INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, unixepoch())
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start <= unixepoch() - 900 THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN window_start <= unixepoch() - 900 THEN unixepoch() ELSE window_start END
    WHERE count < 5 OR window_start <= unixepoch() - 900
    RETURNING window_start
  `).bind(key).first<number>('window_start')
  if (attempt === null) return c.json({ error: 'RATE_LIMITED', message: 'Try again later' }, 429)

  const subdomain = host.kind === 'tenant' ? host.subdomain : shopCode
  const user = await db.prepare(`
    SELECT u.id, u.name, u.role, u.tenant_id AS tenantId, u.password_hash AS passwordHash
    FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE u.login = ? AND u.is_active = 1 AND u.scope =
      CASE WHEN ? THEN 0 ELSE (SELECT id FROM tenants WHERE subdomain = ?) END
      AND (u.tenant_id IS NULL OR t.status = 'active')
  `).bind(login, isAdminLogin ? 1 : 0, subdomain ?? null)
    .first<SessionUser & { passwordHash: string }>()
  const matches = await verifyPassword(password, user?.passwordHash ?? dummyHash)
  if (!user || !matches) return c.json(credentials, 401)

  const token = newSessionToken()
  const sessionId = await hashSessionToken(token)
  const createSession = db.prepare(`
    INSERT INTO sessions (id, user_id, tenant_id, expires_at)
    SELECT ?, u.id, u.tenant_id, unixepoch() + ?
    FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id
    WHERE u.id = ? AND u.tenant_id IS ? AND u.is_active = 1 AND u.password_hash = ?
      AND (u.tenant_id IS NULL OR t.status = 'active')
  `).bind(sessionId, sessionLifetime, user.id, user.tenantId, user.passwordHash)
  const resetAttempts = db.prepare(`
    DELETE FROM login_attempts WHERE key = ? AND window_start = ?
      AND EXISTS (SELECT 1 FROM sessions WHERE id = ?)
  `).bind(key, attempt, sessionId)
  const statements = [createSession, resetAttempts]
  if (c.var.sessionId) {
    statements.push(db.prepare('DELETE FROM sessions WHERE id = ? AND EXISTS (SELECT 1 FROM sessions WHERE id = ?)')
      .bind(c.var.sessionId, sessionId))
  }
  const [result] = await db.batch(statements)
  if (!result.meta.changes) return c.json(credentials, 401)
  setCookie(c, 'sid', token, sessionCookie(c.env.ROOT_DOMAIN))
  const { id, name, role, tenantId } = user
  return c.json({ user: { id, name, role, tenantId } })
})

auth.post('/logout', async (c) => {
  if (c.var.sessionId) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(c.var.sessionId).run()
  deleteCookie(c, 'sid', sessionCookie(c.env.ROOT_DOMAIN))
  return c.body(null, 204)
})

auth.get('/me', (c) => c.var.user ? c.json({ user: c.var.user }) : c.json(unauthorized, 401))
