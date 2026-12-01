import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.prepare("INSERT INTO tenants(shop_name,subdomain,subscription_end) VALUES ('Other','other','2099-01-01')").run()
  await env.BUCKET.put('tenants/1/logo.webp', new Uint8Array([1, 2, 3, 4]), {
    httpMetadata: { contentType: 'image/webp' },
  })
})

it('serves a tenant-scoped file with security headers', async () => {
  const response = await exports.default.fetch('http://demo.localhost/files/logo.webp')
  expect(response.status).toBe(200)
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
  expect(response.headers.get('Content-Type')).toBe('image/webp')
  expect(response.headers.get('ETag')).toBeTruthy()
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})

it('blocks cross-tenant access to another tenant file', async () => {
  const response = await exports.default.fetch('http://other.localhost/files/logo.webp')
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({ error: 'NOT_FOUND', message: 'Not found' })
})

it.each([
  ['http://demo.localhost/files/missing.webp', 'NOT_FOUND'],
  ['http://demo.localhost/files/..', 'NOT_FOUND'],
  ['http://demo.localhost/files/.', 'NOT_FOUND'],
  ['http://nope.localhost/files/logo.webp', 'TENANT_NOT_FOUND'],
  ['http://localhost/files/logo.webp', 'NOT_FOUND'],
  ['http://app.localhost/files/logo.webp', 'NOT_FOUND'],
])('returns 404 for %s', async (url, code) => {
  const response = await exports.default.fetch(url)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ error: code })
})
