import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
const password = 'inventory-local-only'
const replacement = 'replacement-local-only'
function request(path: string, method = 'GET', body?: object, cookie?: string, from: string | null = origin) {
  return exports.default.fetch(origin + '/api' + path, {
    method, headers: { ...(from && { Origin: from }), 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  })
}
const login = (login: string, value = password) => request('/auth/login', 'POST', { login, password: value })
function cookie(response: Response) {
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other','other','2099-01-01')"),
    env.DB.prepare(`INSERT INTO users(id,tenant_id,name,login,password_hash,role)
      SELECT 100,2,'Other Owner',login,password_hash,role FROM users WHERE id=2`),
  ])
})

test('scopes administration, rejects platform roles and revokes reset and deactivated sessions', async () => {
  const owner = cookie(await login('owner@example.test'))
  const manager = cookie(await login('manager@example.test'))
  expect((await request('/users', 'GET', undefined, manager)).status).toBe(403)
  expect((await request('/users/3', 'PATCH', { role: 'shop_admin' }, manager)).status).toBe(403)
  expect((await request('/users/1', 'PATCH', { name: 'Denied' }, owner)).status).toBe(404)
  expect((await request('/users/100', 'PATCH', { name: 'Denied' }, owner)).status).toBe(404)
  expect((await request('/users/100/password', 'POST', { password: replacement }, owner)).status).toBe(404)
  expect((await request('/users/2/password', 'POST', { password: replacement }, owner)).status).toBe(400)
  const input = { name: 'Counter Staff', login: ' STAFF@EXAMPLE.TEST ', password, role: 'salesman' }
  expect((await request('/users', 'POST', { ...input, role: 'super_admin' }, owner)).status).toBe(400)
  const created = await request('/users', 'POST', input, owner)
  expect(created.status).toBe(201)
  expect((await request('/users', 'POST', input, owner)).status).toBe(409)
  const { user } = await created.json<{ user: { id: number } }>()
  expect(user).toEqual({ id: user.id, name: input.name, login: 'staff@example.test', role: 'salesman', isActive: true })
  const staff = cookie(await login('staff@example.test'))
  for (const denied of [null, 'http://other.localhost']) {
    expect((await request(`/users/${user.id}/password`, 'POST', { password: replacement }, owner, denied)).status).toBe(403)
    expect((await request('/auth/me', 'GET', undefined, staff)).status).toBe(200)
  }
  expect((await request(`/users/${user.id}/password`, 'POST', { password: replacement }, owner)).status).toBe(204)
  expect((await request('/auth/me', 'GET', undefined, staff)).status).toBe(401)
  const fresh = cookie(await login('staff@example.test', replacement))
  expect((await request(`/users/${user.id}`, 'PATCH', { isActive: false }, owner)).status).toBe(200)
  expect((await request('/auth/me', 'GET', undefined, fresh)).status).toBe(401)
  expect(await (await request(`/users/${user.id}`, 'PATCH', { name: 'New name' }, owner)).json())
    .toMatchObject({ user: { name: 'New name', isActive: false } })
})

test('a staff member changes their own password only with the current credential', async () => {
  const staff = cookie(await login('sales@example.test'))
  expect((await request('/users/me/password', 'POST', { currentPassword: 'wrong', password: replacement }, staff)).status).toBe(401)
  expect((await request('/users/me/password', 'POST', { currentPassword: password, password: replacement }, staff)).status).toBe(204)
  expect((await request('/auth/me', 'GET', undefined, staff)).status).toBe(401)
  cookie(await login('sales@example.test', replacement))
})

test('parallel demotions leave one active shop admin and one audit entry', async () => {
  const owner = cookie(await login('owner@example.test'))
  expect((await request('/users/2', 'PATCH', { isActive: false }, owner)).status).toBe(409)
  const created = await request('/users', 'POST', { name: 'Second', login: 'second@example.test', password, role: 'shop_admin' }, owner)
  expect(created.status).toBe(201)
  const { user } = await created.json<{ user: { id: number } }>()
  const second = cookie(await login('second@example.test'))
  const results = await Promise.all([
    request(`/users/${user.id}`, 'PATCH', { role: 'manager' }, owner),
    request('/users/2', 'PATCH', { role: 'manager' }, second),
  ])
  expect(results.filter(r => r.status === 200)).toHaveLength(1)
  expect([401, 409]).toContain(results.find(r => r.status !== 200)?.status)
  expect((await request('/auth/me', 'GET', undefined, results[0].status === 200 ? second : owner)).status).toBe(401)
  expect(await env.DB.prepare("SELECT count(*) AS count FROM users WHERE tenant_id=1 AND role='shop_admin' AND is_active=1").first('count')).toBe(1)
  expect(await env.DB.prepare("SELECT count(*) AS count FROM audit_logs WHERE tenant_id=1 AND action='user.role'").first('count')).toBe(1)
})

test('rolled-back role changes keep both the role and its existing session', async () => {
  const activeAdmin = await env.DB.prepare("SELECT login FROM users WHERE tenant_id=1 AND role='shop_admin' AND is_active=1")
    .first<string>('login')
  const admin = cookie(await login(activeAdmin!))
  const manager = cookie(await login('manager@example.test'))
  await env.DB.prepare(`CREATE TRIGGER reject_role_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action = 'user.role' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`).run()
  try {
    expect((await request('/users/3', 'PATCH', { role: 'salesman' }, admin)).status).toBe(500)
    expect(await env.DB.prepare('SELECT role FROM users WHERE tenant_id=1 AND id=3').first('role')).toBe('manager')
    expect((await request('/auth/me', 'GET', undefined, manager)).status).toBe(200)
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_role_audit').run()
  }
})
