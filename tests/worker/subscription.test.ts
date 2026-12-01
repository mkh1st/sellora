import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'

const request = (host: string, path: string, init?: RequestInit) =>
  exports.default.fetch(`http://${host}.localhost/api${path}`, init)
const login = (host: string) => request(host, '/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ login: 'owner@example.test', password: 'inventory-local-only', shopCode: 'demo' }),
})
const setEnd = (date: string) => env.DB.prepare('UPDATE tenants SET subscription_end = ? WHERE subdomain = ?')
  .bind(date, 'demo').run()

beforeAll(() => applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations'))
afterEach(() => vi.useRealTimers())

test('subscription gates business writes at Dhaka midnight after seven full grace days', async () => {
  await setEnd('2026-12-01')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-01T17:59:59Z'))
  expect((await request('demo', '/health')).headers.get('X-Subscription')).toBeNull()
  vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))
  expect((await request('demo', '/health')).headers.get('X-Subscription')).toBe('grace;7')
  expect((await request('demo', '/health', { method: 'POST' })).status).toBe(404)
  vi.setSystemTime(new Date('2026-12-08T17:59:59Z'))
  expect((await request('demo', '/health')).headers.get('X-Subscription')).toBe('grace;1')
  vi.setSystemTime(new Date('2026-12-08T18:00:00Z'))
  const read = await request('demo', '/health')
  expect(read.status).toBe(200)
  expect(read.headers.get('X-Subscription')).toBe('read-only')
  const write = await request('demo', '/health', { method: 'POST' })
  expect(write.status).toBe(402)
  expect(await write.json()).toMatchObject({ error: 'SUBSCRIPTION_EXPIRED' })
  expect((await request('admin', '/health', { method: 'POST' })).status).toBe(404)
})

test.each(['demo', 'app'])('%s supports sessions during read-only and suspension', async (host) => {
  await setEnd('2000-01-01')
  const response = await login(host)
  expect(response.status).toBe(200)
  const headers = { cookie: response.headers.get('set-cookie')!.split(';')[0] }
  expect((await request(host, '/auth/me', { headers })).headers.get('X-Subscription')).toBe('read-only')
  expect((await request(host, '/health', { method: 'PATCH', headers })).status).toBe(402)
  expect((await request(host, '/auth/logout', { method: 'POST', headers })).status).toBe(204)
  const second = await login(host)
  expect(second.status).toBe(200)
  headers.cookie = second.headers.get('set-cookie')!.split(';')[0]
  await env.DB.prepare("UPDATE tenants SET status = 'suspended' WHERE subdomain = 'demo'").run()
  try {
    const me = await request(host, '/auth/me', { headers })
    expect(me.status).toBe(200)
    expect(me.headers.get('X-Subscription')).toBe('suspended')
    expect(me.headers.get('Set-Cookie')).toBeNull()
    expect((await request(host, '/health', { headers })).status).toBe(403)
    expect((await request(host, '/health', { method: 'POST', headers })).status).toBe(403)
    expect((await request(host, '/auth/logout', { method: 'POST', headers })).status).toBe(204)
    expect((await request(host, '/auth/me', { headers })).status).toBe(401)
    expect((await login(host)).status).toBe(host === 'demo' ? 403 : 401)
  } finally {
    await env.DB.prepare("UPDATE tenants SET status = 'active' WHERE subdomain = 'demo'").run()
  }
})
