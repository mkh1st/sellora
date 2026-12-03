import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { productPurchaseUnitCost } from '../../src/shared/products'

const origin = 'http://demo.localhost'
const otherOrigin = 'http://other.localhost'
let owner: string, manager: string, sales: string, other: string

async function login(login: string, host = origin) {
  const result = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST', headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password: 'inventory-local-only' }),
  })
  expect(result.status).toBe(200)
  return result.headers.get('Set-Cookie')!.split(';')[0]
}

const request = (cookie: string, path = '', method = 'GET', body?: object, host = origin, originHeader = host) =>
  exports.default.fetch(host + '/api/products' + path, {
    method, headers: { Cookie: cookie, Origin: originHeader, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
const input = (extra: object = {}) => ({
  clientRef: crypto.randomUUID(), name: 'Ground coffee', saleUnitId: 2, purchaseUnitId: 3,
  unitRate: 3000, purchasePrice: 100, variants: [{ salePrice: 55, openingStock: 3000, openingValue: 100 }], ...extra,
})
type TestProduct = { id: number; revision: number; isActive: boolean; purchasePrice?: number | null; variants: { id: number; name: string; stock: number }[] }
async function product(response: Response, status = 200) {
  expect(response.status, await response.clone().text()).toBe(status)
  return (await response.json<{ product: TestProduct }>()).product
}
const count = (table: 'products' | 'stock_movements' | 'operation_requests' | 'product_variants') =>
  env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE tenant_id=1`).first<number>('n')

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other Shop','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,name) VALUES (100,2,'unit','Other unit'),(101,2,'category','Other category'),(102,2,'brand','Other brand'),(103,1,'attribute','Color'),(104,1,'attribute','Finish')"),
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,parent_id,name) VALUES (105,1,'attribute_value',103,'Red'),(106,1,'attribute_value',103,'Blue'),(107,1,'attribute_value',104,'Matte')"),
  ])
  owner = await login('owner@example.test')
  manager = await login('manager@example.test')
  sales = await login('sales@example.test')
  other = await login('owner@example.test', otherOrigin)
})

test('creates one Default variant and reconciles exact opening stock and value', async () => {
  const created = await product(await request(owner, '', 'POST', input()), 201)
  expect(created).toMatchObject({ purchasePrice: 100, variants: [{ name: 'Default', stock: 3000 }] })
  expect(created.variants).toHaveLength(1)
  const stored = await env.DB.prepare(`SELECT v.stock,v.stock_value AS stockValue,
    sum(m.qty) AS movementQty,sum(m.value_delta) AS movementValue,min(m.type) AS kind
    FROM product_variants v JOIN stock_movements m ON m.tenant_id=v.tenant_id AND m.variant_id=v.id
    WHERE v.tenant_id=1 AND v.id=?`).bind(created.variants[0].id).first()
  expect(stored).toEqual({ stock: 3000, stockValue: 100, movementQty: 3000, movementValue: 100, kind: 'opening' })

  const uncertain = await product(await request(owner, '', 'POST', input({ variants: [{ salePrice: 99, openingStock: 500 }] })), 201)
  expect(await env.DB.prepare(`SELECT v.stock_value AS stockValue,m.value_delta AS movementValue
    FROM product_variants v JOIN stock_movements m ON m.tenant_id=v.tenant_id AND m.variant_id=v.id
    WHERE v.tenant_id=1 AND v.id=?`).bind(uncertain.variants[0].id).first()).toEqual({ stockValue: null, movementValue: null })
})

test('accepts the exact opening valuation bound and rejects excess or a same-unit conversion', async () => {
  expect(productPurchaseUnitCost(100, 3000)).toBe(33)
  expect(productPurchaseUnitCost(101, 3000)).toBe(34)
  expect(productPurchaseUnitCost(1, 2000)).toBe(1)
  expect(productPurchaseUnitCost(1_000_000_000, 1)).toBe(1_000_000_000_000)
  const valued = await product(await request(owner, '', 'POST', input({
    variants: [{ salePrice: 99, openingStock: 1_000_000_000, openingValue: 1_000_000_000_000 }],
  })), 201)
  expect(await env.DB.prepare('SELECT stock_value FROM product_variants WHERE tenant_id=1 AND id=?')
    .bind(valued.variants[0].id).first('stock_value')).toBe(1_000_000_000_000)
  expect((await request(owner, '', 'POST', input({
    variants: [{ salePrice: 99, openingStock: 1, openingValue: 1_000_000_000_001 }],
  }))).status).toBe(400)
  expect((await request(owner, '', 'POST', input({ purchaseUnitId: null }))).status).toBe(400)
  expect((await request(owner, '', 'POST', input({ purchaseUnitId: 2 }))).status).toBe(400)
  expect((await request(owner, '/' + valued.id, 'PATCH', {
    revision: valued.revision, clientRef: crypto.randomUUID(), purchaseUnitId: null,
  })).status).toBe(400)
})

test('isolates reads and referenced catalog IDs, permissions, price fields, and write origins', async () => {
  const before = await count('products')
  for (const fields of [{ saleUnitId: 100 }, { categoryId: 101 }, { brandId: 102 }, { purchaseUnitId: 100 }]) {
    expect((await request(owner, '', 'POST', input(fields))).status).toBe(404)
  }
  expect((await request(sales, '', 'POST', input())).status).toBe(403)
  expect((await request(owner, '', 'POST', input(), origin, otherOrigin)).status).toBe(403)
  expect((await request(other, '/1', 'GET', undefined, otherOrigin)).status).toBe(404)
  expect((await request(other, '/1', 'PATCH', { revision: 0, clientRef: crypto.randomUUID(), name: 'Wrong' }, otherOrigin)).status).toBe(404)
  expect(await count('products')).toBe(before)
  expect(await product(await request(sales, '/1'))).not.toHaveProperty('purchasePrice')
  expect(await product(await request(manager, '/1'))).toHaveProperty('purchasePrice', null)
})

test('blocks duplicate attribute combinations and rolls back late opening failures', async () => {
  const values = [{ attributeId: 103, valueId: 105 }, { attributeId: 104, valueId: 107 }]
  const before = await Promise.all([count('products'), count('product_variants'), count('stock_movements'), count('operation_requests')])
  const duplicate = await request(owner, '', 'POST', input({
    variants: [{ name: 'Red matte', salePrice: 99, values }, { name: 'Same combination', salePrice: 100, values: [...values].reverse() }],
  }))
  expect(duplicate.status).toBe(409)
  expect((await request(owner, '', 'POST', input({
    variants: [{ name: 'Wrong parent', salePrice: 99, values: [{ attributeId: 104, valueId: 105 }] }],
  }))).status).toBe(404)
  await env.DB.exec("CREATE TRIGGER test_opening_failure BEFORE INSERT ON stock_movements WHEN NEW.tenant_id=1 BEGIN SELECT RAISE(ABORT,'test opening failure'); END")
  try {
    expect((await request(owner, '', 'POST', input())).status).toBe(500)
  } finally {
    await env.DB.exec('DROP TRIGGER test_opening_failure')
  }
  expect(await Promise.all([count('products'), count('product_variants'), count('stock_movements'), count('operation_requests')])).toEqual(before)
})

test('replays concurrent create, rejects mismatches and exposes only the actors own create result', async () => {
  const body = input()
  const responses = await Promise.all([request(owner, '', 'POST', body), request(owner, '', 'POST', body)])
  expect(responses.map(result => result.status).sort()).toEqual([200, 201])
  const [first, second] = await Promise.all(responses.map(result => product(result, result.status)))
  expect(first).toEqual(second)
  expect((await request(owner, '', 'POST', { ...body, name: 'Different request' })).status).toBe(409)
  expect((await request(manager, '/creation?clientRef=' + body.clientRef)).status).toBe(409)
  expect(await product(await request(owner, '/creation?clientRef=' + body.clientRef))).toEqual(first)
  expect(await (await request(other, '/creation?clientRef=' + body.clientRef, 'GET', undefined, otherOrigin)).json()).toEqual({ product: null })
})

test('audits edited prices, detects stale edits, preserves base unit and archives without deleting history', async () => {
  const created = await product(await request(owner, '', 'POST', input()), 201)
  const path = '/' + created.id
  const refused = await request(owner, path, 'PATCH', { revision: created.revision, clientRef: crypto.randomUUID(), saleUnitId: 3, unitRate: 1000 })
  expect(refused.status).toBe(409)
  const body = { revision: created.revision, clientRef: crypto.randomUUID(), purchasePrice: 120, variants: [{ id: created.variants[0].id, salePrice: 75 }] }
  const edited = await product(await request(owner, path, 'PATCH', body))
  expect(edited).toMatchObject({ purchasePrice: 120, revision: created.revision + 1, variants: [{ salePrice: 75, stock: 3000 }] })
  expect(await (await request(owner, path, 'PATCH', { ...body, clientRef: crypto.randomUUID() })).json()).toMatchObject({ error: 'PRODUCT_CHANGED' })
  expect(await product(await request(owner, path, 'PATCH', body))).toEqual(edited)
  const audit = await env.DB.prepare("SELECT action,data FROM audit_logs WHERE tenant_id=1 AND ((entity='product_variant' AND entity_id=?) OR (entity='product' AND entity_id=?)) ORDER BY action")
    .bind(created.variants[0].id, created.id).all<{ action: string; data: string }>()
  expect(audit.results.map(row => [row.action, JSON.parse(row.data)])).toEqual([
    ['product.purchase_price', { from: 100, to: 120 }], ['variant.sale_price', { from: 55, to: 75 }],
  ])
  expect((await request(owner, path, 'DELETE')).status).toBe(204)
  expect(await product(await request(owner, path))).toMatchObject({ isActive: false, variants: [{ stock: 3000 }] })
})

test('serializes concurrent revision changes and appends a variant exactly once on replay', async () => {
  const created = await product(await request(owner, '', 'POST', input()), 201)
  const path = '/' + created.id
  const body = {
    revision: created.revision, clientRef: crypto.randomUUID(),
    variants: [{ name: 'Red', salePrice: 80, barcode: 'edit-red', openingStock: 2000, openingValue: 90,
      values: [{ attributeId: 103, valueId: 105 }] }],
  }
  const responses = await Promise.all([
    request(owner, path, 'PATCH', body),
    request(owner, path, 'PATCH', body),
  ])
  const [one, two] = await Promise.all(responses.map(result => product(result)))
  expect(one).toEqual(two)
  expect(one.variants).toMatchObject([
    { name: 'Default', stock: 3000 },
    { name: 'Red', stock: 2000, values: [{ attributeId: 103, valueId: 105 }] },
  ])
  const opened = await env.DB.prepare("SELECT sum(qty) AS q,sum(value_delta) AS val,count(*) AS n FROM stock_movements WHERE tenant_id=1 AND variant_id=? AND type='opening'")
    .bind(one.variants[1].id).first()
  expect(opened).toEqual({ q: 2000, val: 90, n: 1 })
  const check = '/creation?clientRef=' + body.clientRef + '&productId=' + created.id
  expect(await product(await request(owner, check))).toEqual(one)
  const parallel = await Promise.all(['First title', 'Second title'].map(name => request(owner, path, 'PATCH', {
    revision: one.revision, clientRef: crypto.randomUUID(), name,
  })))
  expect(parallel.map(result => result.status).sort()).toEqual([200, 409])
})

test('cancellation settles a pending reference before any late opening write', async () => {
  const requestBody = input({ name: 'Cancelled opening' })
  const pending = { clientRef: requestBody.clientRef }
  const before = [await count('products'), await count('product_variants'), await count('stock_movements')]
  const cancelled = await request(owner, '/creation', 'POST', pending)
  expect(cancelled.status).toBe(200)
  expect(await cancelled.json()).toMatchObject({ product: null, cancelled: true })
  const old = await request(owner, '', 'POST', requestBody)
  expect(old.status).toBe(409)
  expect(await old.json()).toMatchObject({ error: 'OPERATION_CANCELLED' })
  expect([await count('products'), await count('product_variants'), await count('stock_movements')]).toEqual(before)
  const retry = { ...requestBody, clientRef: crypto.randomUUID() }
  expect((await request(manager, '/creation', 'POST', { clientRef: retry.clientRef })).status).toBe(200)
  const saved = await product(await request(owner, '', 'POST', retry), 201)
  const closeResult = await request(owner, '/creation', 'POST', { clientRef: retry.clientRef })
  expect((await product(closeResult)).id).toBe(saved.id)
})
