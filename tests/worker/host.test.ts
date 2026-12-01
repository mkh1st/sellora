import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { parseHost } from '../../src/worker/middleware/host'

it.each([
  ['EXAMPLE.com:443', 'root'],
  ['www.example.com', 'root'],
  ['admin.example.com', 'admin'],
  ['app.example.com', 'app'],
  ['Demo-1.example.com', 'tenant'],
])('classifies production host %s', (host, kind) => {
  expect(parseHost(host, 'example.com')?.kind).toBe(kind)
})

it.each(['demo.localhost', 'a.b.example.com', '127.0.0.1', 'demo.example.com:65536', 'demo.example.com.', 'demo.example.com@evil.test'])(
  'rejects unsupported production authority %s',
  host => expect(parseHost(host, 'example.com')).toBeNull(),
)

it.each(['127.0.0.1:5174', '[::1]:5174'])('accepts development loopback %s', host => {
  expect(parseHost(host, 'localhost')).toEqual({ kind: 'root' })
})

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.prepare("INSERT INTO tenants(shop_name,subdomain,subscription_end) VALUES ('Other','other','2099-01-01')").run()
})

it.each(['demo.localhost:5173', 'other.localhost'])('resolves the requested tenant on %s', async host => {
  const response = await exports.default.fetch(`http://${host}/api/health?tenant=other`, {
    headers: { 'X-Forwarded-Host': 'other.localhost', 'X-Tenant-Id': '999' },
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true, tenant: host.split('.')[0] })
})

it('refuses an unknown tenant despite forwarded host and query values', async () => {
  const response = await exports.default.fetch('http://nope.localhost/api/health?tenant=demo', {
    headers: { 'X-Forwarded-Host': 'demo.localhost' },
  })
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ error: 'TENANT_NOT_FOUND' })
})

it.each(['x.demo.localhost', 'static.localhost', 'example.net'])('rejects unsupported API host %s', async host => {
  const response = await exports.default.fetch(`http://${host}/api/health`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ error: 'HOST_NOT_FOUND' })
})
