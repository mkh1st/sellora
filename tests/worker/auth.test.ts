import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'
import { hasPermission } from '../../src/shared/roles'
import { hashPassword, verifyPassword } from '../../src/worker/lib/password'
import { hashSessionToken, sessionCookie } from '../../src/worker/lib/session'

const password = 'inventory-local-only'
const login = (host: string, body: object) => exports.default.fetch(
  `http://${host}.localhost/api/auth/login`,
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
)
const me = (host: string, cookie: string) => exports.default.fetch(
  `http://${host}.localhost/api/auth/me`, { headers: { cookie } },
)

beforeAll(async () => {
  await env.DB.exec("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(1,'Demo','demo','2099-01-01'),(2,'Other','other','2099-01-01')")
  await env.DB.prepare("INSERT INTO users(id,tenant_id,name,login,password_hash,role,is_active) VALUES(?,?,?,?,?,?,?)")
    .bind(1, 1, 'Owner', 'owner@example.test', 'pbkdf2$sha256$100000$/aPmTcjYZPBQXFz1z+WjjQ==$W7Rs4co7GSgKTarT35dejFCuaUvfH3mbBYuxDrl4oSo=', 'shop_admin', 1).run()
  await env.DB.prepare(`INSERT INTO users(id,tenant_id,name,login,password_hash,role,is_active)
    SELECT 2,NULL,'Platform','admin@example.test',password_hash,'super_admin',1 FROM users WHERE id=1
    UNION ALL SELECT 3,1,'Inactive','inactive@example.test',password_hash,'salesman',0 FROM users WHERE id=1`).run()
})

test('creates a scoped session and deletes it on logout', async () => {
  const response = await login('demo', { login: 'Owner@example.test', password })
  expect(response.status).toBe(200)
  const header = response.headers.get('set-cookie')!
  expect(header).toMatch(/HttpOnly/i)
  expect(header).toMatch(/SameSite=Lax/i)
  expect(header).not.toMatch(/Domain=/i)
  const cookie = header.split(';')[0]
  expect(await (await me('demo', cookie)).json()).toEqual({
    user: { id: 1, name: 'Owner', role: 'shop_admin', tenantId: 1 },
  })
  expect((await me('other', cookie)).status).toBe(401)
  const logout = await exports.default.fetch('http://demo.localhost/api/auth/logout', {
    method: 'POST', headers: { cookie },
  })
  expect(logout.status).toBe(204)
  expect(await env.DB.prepare('SELECT count(*) AS total FROM sessions WHERE user_id = 1').first('total')).toBe(0)
  expect((await me('demo', cookie)).status).toBe(401)
})

test('uses shop code on app and reserves admin host for platform users', async () => {
  expect((await login('app', { login: 'owner@example.test', password })).status).toBe(400)
  expect((await login('app', { login: 'owner@example.test', password, shopCode: 'demo' })).status).toBe(200)
  expect((await login('admin', { login: 'owner@example.test', password })).status).toBe(401)
  expect((await login('demo', { login: 'admin@example.test', password })).status).toBe(401)
  expect((await login('admin', { login: 'admin@example.test', password })).status).toBe(200)
})

test('uses the same credential error and limits normalized login after five failures', async () => {
  await env.DB.prepare('DELETE FROM login_attempts').run()
  const unknown = await login('demo', { login: 'missing@example.test', password })
  const inactive = await login('demo', { login: 'inactive@example.test', password })
  expect(unknown.status).toBe(401)
  expect(inactive.status).toBe(401)
  const expected = await unknown.json()
  expect(await inactive.json()).toEqual(expected)
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await login('demo', { login: ' Owner@Example.Test ', password: 'wrong' })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual(expected)
  }
  expect((await login('demo', { login: 'owner@example.test', password })).status).toBe(429)
})

test('derives salted password hashes, denies unsupported roles and secures production cookies', async () => {
  const first = await hashPassword(password)
  expect(await hashPassword(password)).not.toBe(first)
  expect(await verifyPassword(password, first)).toBe(true)
  expect(await verifyPassword('wrong', first)).toBe(false)
  expect(await verifyPassword(password, 'malformed')).toBe(false)
  expect(hasPermission('salesman', 'pos.sell')).toBe(true)
  expect(hasPermission('salesman', 'cost.view')).toBe(false)
  expect(hasPermission('manager', 'user.manage')).toBe(false)
  expect(hasPermission('super_admin', 'tenant.manage')).toBe(true)
  expect(hasPermission('toString', 'tenant.manage')).toBe(false)
  expect(sessionCookie('shops.example.test')).toMatchObject({ secure: true, path: '/' })
})

test('persists only the session digest, slides expiry and refuses expired sessions', async () => {
  await env.DB.prepare('DELETE FROM login_attempts').run()
  expect((await login('demo', { login: 'owner@example.test', password: 'wrong' })).status).toBe(401)
  const response = await login('demo', { login: 'owner@example.test', password })
  expect(response.status).toBe(200)
  expect(await env.DB.prepare('SELECT count(*) AS total FROM login_attempts').first('total')).toBe(0)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]
  const token = cookie.slice(4)
  const digest = await hashSessionToken(token)
  expect(await env.DB.prepare('SELECT id FROM sessions WHERE id = ?').bind(token).first()).toBeNull()
  await env.DB.prepare('UPDATE sessions SET expires_at = unixepoch() + 120 WHERE id = ?').bind(digest).run()
  const renewed = await me('demo', cookie)
  expect(renewed.status).toBe(200)
  expect(renewed.headers.get('set-cookie')).toContain('Max-Age=2592000')
  expect(await env.DB.prepare('SELECT expires_at - created_at AS duration FROM sessions WHERE id = ?')
    .bind(digest).first<number>('duration')).toBeGreaterThan(2_500_000)
  await env.DB.prepare('UPDATE sessions SET created_at = unixepoch() - 100, expires_at = unixepoch() - 1 WHERE id = ?')
    .bind(digest).run()
  expect((await me('demo', cookie)).status).toBe(401)
})

test('supports single-host root login for shopCode tenants and super_admin', async () => {
  await env.DB.prepare('DELETE FROM login_attempts').run()
  const rootLogin = (body: object) => exports.default.fetch('http://localhost/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  expect((await rootLogin({ login: 'owner@example.test', password })).status).toBe(400)
  const shopRes = await rootLogin({ login: 'owner@example.test', password, shopCode: 'demo' })
  expect(shopRes.status).toBe(200)
  const shopCookie = shopRes.headers.get('set-cookie')!.split(';')[0]
  expect(await (await exports.default.fetch('http://localhost/api/auth/me', { headers: { cookie: shopCookie } })).json()).toEqual({
    user: { id: 1, name: 'Owner', role: 'shop_admin', tenantId: 1 },
  })
  expect((await exports.default.fetch('http://localhost/api/admin/tenants', { headers: { cookie: shopCookie } })).status).toBe(403)

  const adminRes = await rootLogin({ login: 'admin@example.test', password, admin: true })
  expect(adminRes.status).toBe(200)
  const adminCookie = adminRes.headers.get('set-cookie')!.split(';')[0]
  expect(await (await exports.default.fetch('http://localhost/api/auth/me', { headers: { cookie: adminCookie } })).json()).toEqual({
    user: { id: 2, name: 'Platform', role: 'super_admin', tenantId: null },
  })
  expect((await exports.default.fetch('http://localhost/api/admin/tenants', { headers: { cookie: adminCookie } })).status).toBe(200)
})
