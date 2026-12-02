import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { CatalogItem } from '../../src/shared/catalog'

const origin = 'http://demo.localhost'
const otherOrigin = 'http://other.localhost'
const platformOrigin = 'http://admin.localhost'

async function login(host: string, login: string) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: host },
    body: JSON.stringify({ login, password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

function request(cookie: string, path = '', method = 'GET', body?: object, host = origin, requestOrigin = host) {
  return exports.default.fetch(host + '/api/catalog' + path, {
    method,
    headers: { Cookie: cookie, Origin: requestOrigin, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
}

async function created(response: Response) {
  expect(response.status).toBe(201)
  return (await response.json<{ item: CatalogItem }>()).item
}

let owner: string, other: string, manager: string, sales: string
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants (id, shop_name, subdomain, subscription_end) VALUES (2, 'Other Shop', 'other', '2099-01-01')"),
    env.DB.prepare(`INSERT INTO users (tenant_id, name, login, password_hash, role)
      SELECT 2, 'Other Owner', login, password_hash, role FROM users WHERE id = 2`),
  ])
  owner = await login(origin, 'owner@example.test')
  manager = await login(origin, 'manager@example.test')
  sales = await login(origin, 'sales@example.test')
  other = await login(otherOrigin, 'owner@example.test')
})

test('manages catalog items and rejects duplicate names within each type and parent', async () => {
  const brand = await created(await request(manager, '', 'POST', { type: 'brand', name: '  Harbor  ', clientRef: crypto.randomUUID() }))
  expect(brand).toEqual({ id: expect.any(Number), name: 'Harbor', type: 'brand', parentId: null })
  const first = await request(manager, '', 'POST', { type: 'brand', name: 'hARBOR', clientRef: crypto.randomUUID() })
  expect(first.status).toBe(409)
  expect(await first.json()).toMatchObject({ error: 'DUPLICATE_NAME' })
  expect(await created(await request(manager, '', 'POST', { type: 'category', name: 'Harbor', clientRef: crypto.randomUUID() })))
    .toMatchObject({ type: 'category', name: 'Harbor' })

  const renamed = await request(manager, '/' + brand.id, 'PATCH', { name: 'River' })
  expect(renamed.status).toBe(200)
  expect(await renamed.json()).toEqual({ item: { ...brand, name: 'River' } })
  expect(await (await request(sales, '?type=brand')).json()).toEqual({ items: [{ ...brand, name: 'River' }] })
  expect((await request(manager, '/' + brand.id, 'DELETE')).status).toBe(204)
  expect(await (await request(sales, '?type=brand')).json()).toEqual({ items: [] })
})

test('rejects Unicode case and accent-normalization duplicates, including legacy names', async () => {
  await env.DB.prepare("INSERT INTO catalog_items (tenant_id, type, name) VALUES (1, 'brand', 'Étoile')").run()
  const existing = await request(owner, '', 'POST', { type: 'brand', name: 'e\u0301TOILE', clientRef: crypto.randomUUID() })
  expect(existing.status).toBe(409)
  await created(await request(owner, '', 'POST', { type: 'category', name: 'À la carte', clientRef: crypto.randomUUID() }))
  const duplicate = await request(owner, '', 'POST', { type: 'category', name: 'a\u0300 LA CARTE', clientRef: crypto.randomUUID() })
  expect(duplicate.status).toBe(409)
})

test('blocks catalog deletion while referenced by products, children or variant values', async () => {
  const category = await request(owner, '/1', 'DELETE')
  expect(category.status).toBe(409)
  expect(await category.json()).toMatchObject({ error: 'IN_USE' })
  for (const id of [2, 3]) expect((await request(owner, '/' + id, 'DELETE')).status).toBe(409)
  const attr = await created(await request(owner, '', 'POST', { type: 'attribute', name: 'Color', clientRef: crypto.randomUUID() }))
  const otherAttr = await created(await request(owner, '', 'POST', { type: 'attribute', name: 'Finish', clientRef: crypto.randomUUID() }))
  const red = await created(await request(owner, '', 'POST', { type: 'attribute_value', name: 'Red', parentId: attr.id, clientRef: crypto.randomUUID() }))
  await created(await request(owner, '', 'POST', { type: 'attribute_value', name: 'Red', parentId: otherAttr.id, clientRef: crypto.randomUUID() }))
  const duplicate = await request(owner, '', 'POST', { type: 'attribute_value', name: 'RED', parentId: attr.id, clientRef: crypto.randomUUID() })
  expect(duplicate.status).toBe(409)
  const values = await request(sales, '?type=attribute_value&parentId=' + attr.id)
  expect(await values.json()).toEqual({ items: [red] })
  expect((await request(owner, '/' + attr.id, 'DELETE')).status).toBe(409)
  await env.DB.prepare('INSERT INTO variant_attribute_values (tenant_id, variant_id, attribute_id, value_id) VALUES (1, 1, ?, ?)')
    .bind(attr.id, red.id).run()
  const protectedValue = await request(owner, '/' + red.id, 'DELETE')
  expect(protectedValue.status).toBe(409)
  expect(await protectedValue.json()).toMatchObject({ error: 'IN_USE' })
})

test('isolates list, writes and attribute parents across tenants', async () => {
  const attr = await created(await request(other, '', 'POST', { type: 'attribute', name: 'Other attribute', clientRef: crypto.randomUUID() }, otherOrigin))
  expect(await (await request(owner, '?type=attribute')).json()).not.toMatchObject({ items: expect.arrayContaining([attr]) })
  for (const [method, body] of [['PATCH', { name: 'Refused' }], ['DELETE', undefined]] as const) {
    expect((await request(owner, '/' + String(attr.id), method, body)).status).toBe(404)
  }
  expect((await request(owner, '?type=attribute_value&parentId=' + attr.id)).status).toBe(404)
  expect((await request(owner, '', 'POST', { type: 'attribute_value', parentId: attr.id, name: 'Refused', clientRef: crypto.randomUUID() })).status).toBe(404)
  expect((await request(owner, '', 'POST', { type: 'attribute_value', parentId: 1, name: 'Refused', clientRef: crypto.randomUUID() })).status).toBe(404)
  expect(await (await request(other, '?type=attribute', 'GET', undefined, otherOrigin)).json()).toEqual({ items: [attr] })
})

test('validates writes, denies viewers and rejects foreign origins', async () => {
  const input = { name: 'Refused', type: 'brand', clientRef: crypto.randomUUID() }
  expect((await request(sales, '', 'POST', input)).status).toBe(403)
  expect((await request(sales, '/1', 'PATCH', { name: 'Refused' })).status).toBe(403)
  expect((await request(sales, '/1', 'DELETE')).status).toBe(403)
  expect((await request(owner, '/1', 'DELETE', undefined, origin, otherOrigin)).status).toBe(403)
  for (const body of [
    { ...input, tenantId: 2 }, { ...input, type: 'unknown' }, { ...input, name: '   ' },
    { ...input, parentId: 1 }, { ...input, type: 'attribute_value' }, { ...input, name: 'A\u0000B' },
  ]) expect((await request(owner, '', 'POST', body)).status).toBe(400)
  expect((await request(owner, '?type=unknown')).status).toBe(400)
  expect((await request(owner, '/1', 'PATCH', { type: 'brand', name: 'Refused' })).status).toBe(400)
  expect(await env.DB.prepare("SELECT count(*) FROM catalog_items WHERE tenant_id = 1 AND name = 'Refused'").first('count(*)')).toBe(0)
})

test('recovers a concurrent create retry and rejects reuse by another actor or with different input', async () => {
  const input = { name: 'Retry catalog', type: 'brand', clientRef: crypto.randomUUID() }
  const [a, b] = await Promise.all([request(owner, '', 'POST', input), request(owner, '', 'POST', input)])
  expect([a.status, b.status].sort()).toEqual([200, 201])
  const result = await a.json<{ item: CatalogItem }>()
  expect(await b.json()).toEqual(result)
  expect((await request(owner, '', 'POST', { ...input, name: 'Mismatched' })).status).toBe(409)
  expect((await request(manager, '', 'POST', input)).status).toBe(409)
  expect((await request(owner, '/' + result.item.id, 'DELETE')).status).toBe(204)
  const replacement = await created(await request(owner, '', 'POST', { ...input, clientRef: crypto.randomUUID() }))
  expect(replacement.id).toBeGreaterThan(result.item.id)
  expect((await request(owner, '', 'POST', input)).status).toBe(410)
})

test('seeds standard units only for the newly provisioned shop', async () => {
  const platform = await login(platformOrigin, 'admin@example.test')
  const response = await exports.default.fetch(platformOrigin + '/api/admin/tenants', {
    method: 'POST',
    headers: { Cookie: platform, Origin: platformOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Unit Fixture', subdomain: 'unit-fixture', planType: 'monthly', subscriptionEnd: '2099-01-01',
      adminName: 'Unit Owner', adminLogin: 'units@example.test', adminPassword: 'inventory-local-only',
    }),
  })
  expect(response.status).toBe(201)
  const host = 'http://unit-fixture.localhost'
  const admin = await login(host, 'units@example.test')
  const rows = await request(admin, '?type=unit', 'GET', undefined, host)
  expect((await rows.json<{ items: CatalogItem[] }>()).items.map(item => item.name))
    .toEqual(['box', 'dozen', 'feet', 'g', 'kg', 'litre', 'metre', 'pcs'])
  expect(await (await request(other, '?type=unit', 'GET', undefined, otherOrigin)).json()).toEqual({ items: [] })
})
