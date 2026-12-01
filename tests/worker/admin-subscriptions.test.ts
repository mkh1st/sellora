import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'

const origin = 'http://admin.localhost'
const password = 'inventory-local-only'
const renewPath = '/admin/tenants/1/subscription'
const payment = { planType: 'monthly', amount: 12345, note: 'Manual receipt' }
const request = (host: string, path: string, method: string, body?: object, cookie?: string, from?: string) =>
  exports.default.fetch(`http://${host}.localhost/api${path}`, {
    method,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(cookie && { Cookie: cookie }),
      ...(from && { Origin: from }),
    },
    body: body && JSON.stringify(body),
  })
const login = (host: string, login: string, shopCode?: string) =>
  request(host, '/auth/login', 'POST', { login, password, shopCode })
const cookieOf = (response: Response) => response.headers.get('Set-Cookie')!.split(';')[0]
let platformCookie: string
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  platformCookie = cookieOf(await login('admin', 'admin@example.test'))
})
afterEach(() => vi.useRealTimers())

const renew = (body: object, path = renewPath, cookie = platformCookie) => request('admin', path, 'POST', body, cookie, origin)
const read = (path = renewPath, cookie = platformCookie) => request('admin', path, 'GET', undefined, cookie)
const endAt = (end: string) => env.DB.prepare('UPDATE tenants SET subscription_end = ? WHERE id = 1').bind(end).run()
const today = (instant: string) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(instant))
}

test('extends paid periods with month-end and leap-year anchors and preserves suspension', async () => {
  today('2026-12-02T00:00:00Z')
  await endAt('2028-01-31')
  await env.DB.prepare("UPDATE tenants SET status = 'suspended' WHERE id = 1").run()
  try {
    const monthly = await renew({ ...payment, clientRef: crypto.randomUUID() })
    expect(monthly.status).toBe(201)
    expect(await monthly.json()).toMatchObject({
      payment: { amount: 12345, periodStart: '2028-01-31', periodEnd: '2028-02-29' },
    })
    const yearly = await renew({ ...payment, planType: 'yearly', clientRef: crypto.randomUUID() })
    expect(yearly.status).toBe(201)
    const recorded = await yearly.json<{ payment: { id: number } }>()
    expect(recorded).toMatchObject({
      payment: { planType: 'yearly', periodStart: '2028-02-29', periodEnd: '2029-02-28' },
    })
    expect(await env.DB.prepare(`SELECT tenant_id, user_id, entity_id,
      json_extract(data, '$.paymentId') AS paymentId FROM audit_logs
      WHERE action = 'subscription.renew' AND entity_id = 1 ORDER BY id DESC LIMIT 1`).first())
      .toEqual({ tenant_id: null, user_id: 1, entity_id: 1, paymentId: recorded.payment.id })
    expect(await env.DB.prepare('SELECT status, subscription_end, plan_type FROM tenants WHERE id = 1').first())
      .toEqual({ status: 'suspended', subscription_end: '2029-02-28', plan_type: 'yearly' })
  } finally {
    await env.DB.prepare("UPDATE tenants SET status = 'active' WHERE id = 1").run()
  }
})

test('starts expired periods at Dhaka today and removes read-only on both hosts', async () => {
  today('2026-12-02T18:00:00Z')
  await endAt('2026-11-01')
  const shop = cookieOf(await login('demo', 'owner@example.test'))
  const app = cookieOf(await login('app', 'owner@example.test', 'demo'))
  expect((await request('demo', '/auth/me', 'GET', undefined, shop)).headers.get('X-Subscription')).toBe('read-only')
  const result = await renew({ ...payment, clientRef: crypto.randomUUID() })
  expect(result.status).toBe(201)
  expect(await result.json()).toMatchObject({ payment: { periodStart: '2026-12-03', periodEnd: '2027-01-03' } })
  for (const [host, session] of [['demo', shop], ['app', app]]) {
    const me = await request(host, '/auth/me', 'GET', undefined, session)
    expect(me.status).toBe(200)
    expect(me.headers.get('X-Subscription')).toBeNull()
  }
})

test('serializes distinct renewals and deduplicates concurrent replay by actor and payload', async () => {
  today('2026-12-02T00:00:00Z')
  await endAt('2027-01-31')
  const first = { ...payment, clientRef: crypto.randomUUID() }
  const second = { ...payment, clientRef: crypto.randomUUID() }
  const results = await Promise.all([renew(first), renew(first), renew(second)])
  expect(results.map(result => result.status).sort()).toEqual([200, 201, 201])
  const original = await results[0].json<{ payment: { id: number } }>()
  expect(await results[1].json()).toEqual(original)
  expect(await (await read(`${renewPath}?clientRef=${first.clientRef}`)).json()).toEqual(original)
  expect((await renew({ ...first, amount: 42 })).status).toBe(409)
  expect(await env.DB.prepare('SELECT subscription_end FROM tenants WHERE id = 1').first('subscription_end')).toBe('2027-03-31')
  const owner = await env.DB.prepare("SELECT password_hash FROM users WHERE login = 'admin@example.test'").first<string>('password_hash')
  await env.DB.prepare("INSERT INTO users(name,login,password_hash,role) VALUES ('Other','other-platform@example.test',?,'super_admin')")
    .bind(owner).run()
  const other = cookieOf(await login('admin', 'other-platform@example.test'))
  expect((await renew(first, renewPath, other)).status).toBe(409)
  expect((await read(`${renewPath}?clientRef=${first.clientRef}`, other)).status).toBe(409)
})

test('rejects non-platform access, malformed amount and origin, and rolls back on audit failure', async () => {
  const body = { ...payment, clientRef: crypto.randomUUID() }
  expect((await request('admin', renewPath, 'GET')).status).toBe(401)
  const shop = cookieOf(await login('demo', 'owner@example.test'))
  expect((await request('demo', renewPath, 'GET', undefined, shop)).status).toBe(404)
  expect((await request('admin', renewPath, 'POST', body, platformCookie, 'http://demo.localhost')).status).toBe(403)
  expect((await renew({ ...body, amount: 1.25 })).status).toBe(400)
  const prior = await env.DB.prepare('SELECT subscription_end FROM tenants WHERE id = 1').first('subscription_end')
  const count = (table: 'subscription_payments' | 'audit_logs') =>
    env.DB.prepare(`SELECT count(*) AS total FROM ${table}`).first('total')
  const paymentsBefore = await count('subscription_payments')
  const auditsBefore = await count('audit_logs')
  await env.DB.prepare(`CREATE TRIGGER reject_renewal_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action = 'subscription.renew' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`).run()
  try {
    expect((await renew(body)).status).toBe(500)
    expect(await (await read(`${renewPath}?clientRef=${body.clientRef}`)).json()).toEqual({ payment: null })
    expect(await env.DB.prepare('SELECT subscription_end FROM tenants WHERE id = 1').first('subscription_end')).toBe(prior)
    expect(await count('subscription_payments')).toBe(paymentsBefore)
    expect(await count('audit_logs')).toBe(auditsBefore)
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_renewal_audit').run()
  }
})

test('dashboard classifies inclusive grace and seven-day expiry, and history stays scoped', async () => {
  today('2026-12-02T18:00:00Z')
  await endAt('2026-12-10')
  await env.DB.prepare(`INSERT INTO tenants(shop_name,subdomain,subscription_end,status) VALUES
    ('Grace','grace-fixture','2026-11-26','active'),
    ('Expired','expired-fixture','2026-11-25','active'),
    ('Suspended','suspended-fixture','2026-12-05','suspended')`).run()
  await env.DB.prepare(`INSERT INTO tenants(shop_name,subdomain,subscription_end,timezone)
    VALUES ('Different timezone','timezone-fixture','2026-12-02','America/New_York')`).run()
  expect(await (await read('/admin/tenants/dashboard')).json()).toMatchObject({
    counts: { active: 2, grace: 1, expired: 1, suspended: 1 },
    expiring: [{ subdomain: 'timezone-fixture' }, { id: 1, subscriptionEnd: '2026-12-10' }],
  })
  expect(await (await read('/admin/tenants/2/subscription')).json()).toEqual({ payments: [], next: null })
  const renewal = await renew({ ...payment, clientRef: crypto.randomUUID() })
  expect(renewal.status).toBe(201)
  const { payment: recorded } = await renewal.json<{ payment: { id: number } }>()
  const history = await (await read()).json<{ payments: { id: number }[]; next: number | null }>()
  expect(history.payments[0]).toEqual(recorded)
  expect(history.payments.map(row => row.id)).toEqual([...history.payments.map(row => row.id)].sort((a, b) => b - a))
})
