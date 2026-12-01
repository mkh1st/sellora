import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'

const adminOrigin = 'http://admin.localhost'
const payload = {
  shopName: 'Stationery House', subdomain: ' Stationery-Shop ', planType: 'monthly',
  subscriptionEnd: '2099-03-01', adminName: 'Shop Owner', adminLogin: ' OWNER@EXAMPLE.TEST ',
  adminPassword: 'stationery-local-password',
}

const request = (host: string, path: string, method = 'GET', body?: object, cookie?: string, origin?: string) =>
  exports.default.fetch(`http://${host}.localhost/api${path}`, {
    method,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(cookie && { Cookie: cookie }),
      ...(origin && { Origin: origin }),
    },
    body: body && JSON.stringify(body),
  })
const login = (host: string, login: string, password: string, shopCode?: string) =>
  request(host, '/auth/login', 'POST', { login, password, shopCode })
const cookieOf = (response: Response) => response.headers.get('Set-Cookie')!.split(';')[0]

let platformCookie: string
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  platformCookie = cookieOf(await login('admin', 'admin@example.test', 'inventory-local-only'))
})

const path = '/admin/tenants'
const admin = (suffix = '', method = 'GET', body?: object) =>
  request('admin', path + suffix, method, body, platformCookie, adminOrigin)

test('requires a platform session on the admin host and exact origin for writes', async () => {
  expect((await request('admin', path)).status).toBe(401)
  const shopCookie = cookieOf(await login('demo', 'owner@example.test', 'inventory-local-only'))
  expect((await request('demo', path, 'GET', undefined, shopCookie)).status).toBe(404)
  for (const origin of [undefined, 'http://demo.localhost']) {
    expect((await request('admin', path, 'POST', payload, platformCookie, origin)).status).toBe(403)
  }
  expect(await env.DB.prepare("SELECT id FROM tenants WHERE subdomain = 'stationery-shop'").first()).toBeNull()
})

test('creates one usable normalized shop and owner, handles races, edits and audits transitions', async () => {
  const responses = await Promise.all([admin('', 'POST', payload), admin('', 'POST', payload)])
  expect(responses.map(r => r.status).sort()).toEqual([201, 409])
  const { tenant } = await responses.find(r => r.status === 201)!.json<{ tenant: { id: number } }>()
  const id = tenant.id
  expect(tenant).toEqual({
    id, shopName: payload.shopName, subdomain: 'stationery-shop', planType: 'monthly',
    status: 'active', subscriptionEnd: payload.subscriptionEnd,
  })
  const shop = await login('stationery-shop', 'owner@example.test', payload.adminPassword)
  const app = await login('app', 'owner@example.test', payload.adminPassword, 'stationery-shop')
  for (const response of [shop, app]) {
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { tenantId: id, role: 'shop_admin' } })
  }
  expect((await admin(`/${id}`, 'PATCH', { shopName: 'Paper House', planType: 'yearly' })).status).toBe(200)
  expect(await (await admin('?q=paper&status=active')).json()).toMatchObject({
    tenants: [{ id, shopName: 'Paper House', planType: 'yearly' }],
  })
  for (let repeat = 0; repeat < 2; repeat++) {
    expect((await admin(`/${id}/suspend`, 'POST')).status).toBe(200)
  }
  expect((await login('stationery-shop', 'owner@example.test', payload.adminPassword)).status).toBe(403)
  expect((await login('app', 'owner@example.test', payload.adminPassword, 'stationery-shop')).status).toBe(401)
  expect((await request('app', '/health', 'GET', undefined, cookieOf(app))).status).toBe(403)
  expect((await admin(`/${id}/activate`, 'POST')).status).toBe(200)
  expect((await login('stationery-shop', 'owner@example.test', payload.adminPassword)).status).toBe(200)
  const audit = await env.DB.prepare('SELECT action, tenant_id, data FROM audit_logs WHERE entity_id = ? ORDER BY id').bind(id).all()
  expect(audit.results).toEqual(['tenant.create', 'tenant.suspend', 'tenant.activate']
    .map(action => ({ action, tenant_id: null, data: null })))
})

test('rejects reserved names and invalid dates and rolls back an owner insert failure', async () => {
  const reserved = await admin('', 'POST', { ...payload, subdomain: ' Admin ' })
  expect(reserved.status).toBe(400)
  expect(await reserved.json()).toMatchObject({ error: 'INVALID_SUBDOMAIN' })
  expect((await admin('', 'POST', { ...payload, subscriptionEnd: '2099-02-30' })).status).toBe(400)
  expect((await admin('', 'POST', { ...payload, adminPassword: ' '.repeat(15) })).status).toBe(400)
  await env.DB.prepare(`CREATE TRIGGER reject_fixture_owner BEFORE INSERT ON users
    WHEN NEW.login = 'rollback@example.test' BEGIN SELECT RAISE(ABORT, 'fixture owner failure'); END`).run()
  try {
    const result = await admin('', 'POST', { ...payload, subdomain: 'rollback-shop', adminLogin: 'rollback@example.test' })
    expect(result.status).toBe(500)
    expect(await result.json()).toEqual({ error: 'INTERNAL_ERROR', message: 'Internal server error' })
    expect(await env.DB.prepare("SELECT id FROM tenants WHERE subdomain = 'rollback-shop'").first()).toBeNull()
    expect(await env.DB.prepare("SELECT id FROM users WHERE login = 'rollback@example.test'").first()).toBeNull()
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_fixture_owner').run()
  }
})

test('lists bounded pages and filters by the platform calendar and tenant status', async () => {
  await env.DB.prepare(`WITH RECURSIVE numbers(n) AS (
    VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 26
  )
  INSERT INTO tenants (shop_name, subdomain, subscription_end, status)
  SELECT 'Minute ' || n, 'minute-' || n, date('now', '+6 hours', '+1 day'),
    CASE WHEN n = 26 THEN 'suspended' ELSE 'active' END FROM numbers`).run()
  const first = await (await admin('?q=minute-&expiring=2')).json<{ tenants: { id: number }[]; next: number }>()
  expect(first.tenants).toHaveLength(25)
  expect(first.next).toBe(first.tenants.at(-1)?.id)
  expect(await (await admin(`?q=minute-&expiring=2&after=${first.next}`)).json()).toMatchObject({
    tenants: [{ subdomain: 'minute-26', status: 'suspended' }], next: null,
  })
  expect(await (await admin('?q=minute-&status=suspended')).json()).toMatchObject({
    tenants: [{ subdomain: 'minute-26' }],
  })
  expect((await admin('/99999')).status).toBe(404)
  expect((await admin('?expiring=-1')).status).toBe(400)
  expect((await admin('?after=1e2')).status).toBe(400)
})

test('rolls back a status audit when a transaction precondition rejects the update', async () => {
  await env.DB.prepare(`CREATE TRIGGER reject_demo_status BEFORE UPDATE OF status ON tenants
    WHEN OLD.subdomain = 'demo'
    BEGIN INSERT INTO rejected_business_actions (reason) VALUES ('fixture denied'); END`).run()
  try {
    expect((await admin('/1/suspend', 'POST')).status).toBe(403)
    expect(await env.DB.prepare('SELECT status FROM tenants WHERE id = 1').first('status')).toBe('active')
    expect(await env.DB.prepare("SELECT id FROM audit_logs WHERE entity_id = 1 AND action = 'tenant.suspend'").first()).toBeNull()
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_demo_status').run()
  }
})
