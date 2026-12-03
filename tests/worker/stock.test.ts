import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
let owner: string, manager: string, sales: string, other: string

async function login(identity: string, host = origin) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST', headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: identity + '@example.test', password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]
}

const request = (path: string, method = 'GET', body?: object, session = owner, host = origin, from = host) =>
  exports.default.fetch(host + '/api/stock' + path, {
    method, headers: { Cookie: session, Origin: from, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

const pool = (variantId = 1) =>
  env.DB.prepare('SELECT stock,stock_value AS value FROM product_variants WHERE tenant_id=1 AND id=?').bind(variantId).first<{ stock: number; value: number | null }>()

const movementSum = (variantId = 1) =>
  env.DB.prepare('SELECT coalesce(sum(qty),0) AS total FROM stock_movements WHERE tenant_id=1 AND variant_id=?').bind(variantId).first<number>('total')

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("UPDATE tenants SET allow_negative_stock=0 WHERE id=1"),
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name) VALUES(200,2,'Other private product')"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,sale_price) VALUES(200,2,200,99)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,stock,stock_value,is_active) VALUES(30,1,1,'Archived',1000,100,0)"),
  ])
  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  other = await login('owner', 'http://other.localhost')
})

test('records damage, loss and manual adjustments with weighted-average valuation, audit and stock invariant', async () => {
  const first = await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'damage', quantity: 1000, reason: 'Broken seal',
  }, manager)
  expect(first.status, await first.clone().text()).toBe(201)
  expect(await first.json()).toMatchObject({
    variant: { id: 1, stock: 2000, stockValue: 67 },
    movement: { type: 'damage', qty: -1000, valueDelta: -33, note: 'Broken seal' },
  })

  const second = await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'loss', quantity: 1000, reason: 'Missing in count',
  })
  expect(second.status).toBe(201)
  expect(await second.json()).toMatchObject({
    variant: { id: 1, stock: 1000, stockValue: 33 },
    movement: { type: 'loss', qty: -1000, valueDelta: -34, note: 'Missing in count' },
  })

  const third = await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'manual_remove', quantity: 1000, reason: 'Sample given',
  })
  expect(third.status).toBe(201)
  expect(await third.json()).toMatchObject({
    variant: { id: 1, stock: 0, stockValue: 0 },
    movement: { type: 'manual_remove', qty: -1000, valueDelta: -33, note: 'Sample given' },
  })

  const addKnownRef = crypto.randomUUID()
  const addKnownBody = {
    clientRef: addKnownRef, variantId: 1, type: 'manual_add', quantity: 2000, value: 200, reason: 'Found crate',
  }
  const fourth = await request('/adjust', 'POST', addKnownBody)
  expect(fourth.status).toBe(201)
  const fourthJson = await fourth.json()
  expect(fourthJson).toMatchObject({
    variant: { id: 1, stock: 2000, stockValue: 200 },
    movement: { type: 'manual_add', qty: 2000, valueDelta: 200, note: 'Found crate' },
  })

  // Idempotent replay for same actor and payload; conflict for different actor or payload
  const replay = await request('/adjust', 'POST', addKnownBody)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual(fourthJson)
  expect((await request('/adjust', 'POST', addKnownBody, manager)).status).toBe(409)
  expect((await request('/adjust', 'POST', { ...addKnownBody, quantity: 1000 })).status).toBe(409)

  // Unknown value manual_add makes pool unknown until exhausted
  const fifth = await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'manual_add', quantity: 1000, value: null, reason: 'Unpriced return',
  })
  expect(fifth.status).toBe(201)
  expect(await fifth.json()).toMatchObject({
    variant: { id: 1, stock: 3000, stockValue: null },
    movement: { type: 'manual_add', qty: 1000, valueDelta: null, note: 'Unpriced return' },
  })

  expect(await pool(1)).toEqual({ stock: 3000, value: null })
  expect(await movementSum(1)).toBe(3000)

  const audits = await env.DB.prepare("SELECT action,entity,entity_id,data FROM audit_logs WHERE tenant_id=1 AND action='stock.adjust' ORDER BY id").all<{ action: string; entity: string; entity_id: number; data: string }>()
  expect(audits.results.length).toBe(5)
  expect(JSON.parse(audits.results[0].data)).toMatchObject({
    type: 'damage', qty: -1000, valueDelta: -33, reason: 'Broken seal', beforeStock: 3000, afterStock: 2000,
  })
})

test('blocks salesman adjustments, foreign origins, cross-tenant ids and negative stock when disabled', async () => {
  const beforePool = await pool(1)
  const beforeMoves = await env.DB.prepare('SELECT count(*) AS count FROM stock_movements WHERE tenant_id=1 AND variant_id=1').first<number>('count')
  const beforeAudits = await env.DB.prepare("SELECT count(*) AS count FROM audit_logs WHERE tenant_id=1 AND action='stock.adjust'").first<number>('count')

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'loss', quantity: 1000, reason: 'Unauthorized',
  }, sales)).status).toBe(403)

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'loss', quantity: 1000, reason: 'CSRF',
  }, owner, origin, 'http://evil.localhost')).status).toBe(403)

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 200, type: 'loss', quantity: 1000, reason: 'Wrong shop',
  }, owner)).status).toBe(404)

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 30, type: 'loss', quantity: 500, reason: 'Archived variant',
  }, owner)).status).toBe(404)

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'loss', quantity: 1000, value: 50, reason: 'Value not allowed on loss',
  }, owner)).status).toBe(400)

  expect((await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 1, type: 'manual_remove', quantity: 9999, reason: 'Too much',
  }, owner)).status).toBe(409)

  expect(await pool(1)).toEqual(beforePool)
  expect(await env.DB.prepare('SELECT count(*) AS count FROM stock_movements WHERE tenant_id=1 AND variant_id=1').first<number>('count')).toBe(beforeMoves)
  expect(await env.DB.prepare("SELECT count(*) AS count FROM audit_logs WHERE tenant_id=1 AND action='stock.adjust'").first<number>('count')).toBe(beforeAudits)
})

test('serializes concurrent removals and respects allow_negative_stock override', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,stock,stock_value) VALUES(31,1,1,'Limited',1000,100)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by) VALUES(1,31,'opening',1000,100,'2026-12-01',2)"),
  ])
  const [a, b] = await Promise.all([
    request('/adjust', 'POST', { clientRef: crypto.randomUUID(), variantId: 31, type: 'loss', quantity: 1000, reason: 'First' }, owner),
    request('/adjust', 'POST', { clientRef: crypto.randomUUID(), variantId: 31, type: 'loss', quantity: 1000, reason: 'Second' }, manager),
  ])
  expect([a.status, b.status].sort()).toEqual([201, 409])
  expect(await pool(31)).toEqual({ stock: 0, value: 0 })
  expect(await movementSum(31)).toBe(0)

  // Enable allow_negative_stock on tenant 1
  await env.DB.prepare('UPDATE tenants SET allow_negative_stock=1 WHERE id=1').run()
  const neg = await request('/adjust', 'POST', {
    clientRef: crypto.randomUUID(), variantId: 31, type: 'damage', quantity: 500, reason: 'Negative allowed',
  }, owner)
  expect(neg.status).toBe(201)
  expect(await neg.json()).toMatchObject({ variant: { id: 31, stock: -500, stockValue: null }, movement: { qty: -500, valueDelta: 0 } })
  await env.DB.prepare('UPDATE tenants SET allow_negative_stock=0 WHERE id=1').run()
})

test('lists paginated stock history and hides cost fields from salesman', async () => {
  const adminHistory = await request('/1/history')
  expect(adminHistory.status).toBe(200)
  const adminData = await adminHistory.json<{ variant: { stock: number; stockValue?: number | null }; movements: { id: number; valueDelta?: number | null }[]; next: number | null }>()
  expect(adminData.variant.stock).toBe(3000)
  expect('stockValue' in adminData.variant).toBe(true)
  expect(adminData.movements.length).toBeGreaterThanOrEqual(5)
  expect('valueDelta' in adminData.movements[0]).toBe(true)

  const salesHistory = await request('/1/history', 'GET', undefined, sales)
  expect(salesHistory.status).toBe(200)
  const salesData = await salesHistory.json<{ variant: Record<string, unknown>; movements: Record<string, unknown>[] }>()
  expect('stockValue' in salesData.variant).toBe(false)
  expect('valueDelta' in salesData.movements[0]).toBe(false)

  expect((await request('/1/history', 'GET', undefined, other, 'http://other.localhost')).status).toBe(404)
})

test('lists active low-stock variants ordered by deficit, hides cost from salesman and isolates tenants', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO products(id,tenant_id,name,sale_unit_id,purchase_price) VALUES(40,1,'Low Valve',2,450)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,stock,low_stock) VALUES(41,1,40,'Half Inch',1000,2000),(42,1,40,'Inactive Low',0,2000)"),
    env.DB.prepare("UPDATE product_variants SET is_active=0 WHERE tenant_id=1 AND id=42"),
    env.DB.prepare("UPDATE product_variants SET low_stock=5000 WHERE tenant_id=1 AND id=1"),
    env.DB.prepare("UPDATE product_variants SET low_stock=5000 WHERE tenant_id=2 AND id=200"),
  ])

  const ownerRes = await request('/low')
  expect(ownerRes.status).toBe(200)
  const ownerData = await ownerRes.json<{ count: number; items: { variantId: number; purchasePrice: number | null }[] }>()
  const ids = ownerData.items.map(item => item.variantId)
  expect(ids).toContain(1)
  expect(ids).toContain(41)
  expect(ids).not.toContain(42)
  expect(ids).not.toContain(200)
  expect(ownerData.count).toBeGreaterThanOrEqual(2)
  expect(ownerData.items.find(item => item.variantId === 41)?.purchasePrice).toBe(450)

  const salesRes = await request('/low', 'GET', undefined, sales)
  expect(salesRes.status).toBe(200)
  const salesData = await salesRes.json<{ items: Record<string, unknown>[] }>()
  const salesItem = salesData.items.find(item => item.variantId === 41)
  expect(salesItem).toBeDefined()
  expect('purchasePrice' in salesItem!).toBe(false)

  // Paginate beyond 50 low-stock items
  const extraStmts = Array.from({ length: 50 }, (_, index) =>
    env.DB.prepare('INSERT INTO product_variants(id,tenant_id,product_id,name,stock,low_stock) VALUES(?,1,40,?,0,1000)')
      .bind(100 + index, 'Low-' + index))
  await env.DB.batch(extraStmts)

  const page1 = await request('/low?page=1')
  expect(page1.status).toBe(200)
  const p1 = await page1.json<{ items: { variantId: number }[]; count: number; nextPage: number | null }>()
  expect(p1.items.length).toBe(50)
  expect(p1.count).toBeGreaterThanOrEqual(52)
  expect(p1.nextPage).toBe(2)

  const page2 = await request('/low?page=2')
  expect(page2.status).toBe(200)
  const p2 = await page2.json<{ items: { variantId: number }[]; count: number; nextPage: number | null }>()
  expect(p2.items.length).toBeGreaterThanOrEqual(2)
  expect(p2.nextPage).toBeNull()
  const allPagedIds = new Set([...p1.items, ...p2.items].map(item => item.variantId))
  expect(allPagedIds.size).toBe(p1.items.length + p2.items.length)
  expect((await request('/low?page=0')).status).toBe(400)
})

test('supports adjustment recovery lookup, cancellation before late write, and actor/target conflict', async () => {
  const ref = crypto.randomUUID()
  expect((await request(`/adjust/recovery?clientRef=${encodeURIComponent(ref)}&variantId=1`)).status).toBe(200)
  const checkBefore = await (await request(`/adjust/recovery?clientRef=${encodeURIComponent(ref)}&variantId=1`)).json<{ movement: unknown }>()
  expect(checkBefore.movement).toBeNull()

  const cancelRes = await request('/adjust/recovery', 'POST', { clientRef: ref, variantId: 1 })
  expect(cancelRes.status).toBe(200)
  expect(await cancelRes.json()).toEqual({ movement: null, cancelled: true })

  // Late write under cancelled ref fails with 409 STOCK_CANCELLED without touching stock
  const before = await pool(1)
  const late = await request('/adjust', 'POST', {
    clientRef: ref, variantId: 1, type: 'manual_add', quantity: 1000, value: 100, reason: 'Late retry',
  })
  expect(late.status).toBe(409)
  expect(await late.json()).toMatchObject({ error: 'STOCK_CANCELLED' })
  expect(await pool(1)).toEqual(before)

  // Committed adjustment can be recovered via GET and POST recovery
  const committedRef = crypto.randomUUID()
  const created = await request('/adjust', 'POST', {
    clientRef: committedRef, variantId: 1, type: 'manual_add', quantity: 500, value: 50, reason: 'Recoverable add',
  })
  expect(created.status).toBe(201)
  const createdBody = await created.json<{ movement: { id: number } }>()
  const getRec = await request(`/adjust/recovery?clientRef=${encodeURIComponent(committedRef)}&variantId=1`)
  expect(getRec.status).toBe(200)
  expect(await getRec.json()).toMatchObject({ movement: { id: createdBody.movement.id } })
  expect((await request('/adjust/recovery', 'POST', { clientRef: committedRef, variantId: 1 }, manager)).status).toBe(409)
  expect((await request('/adjust/recovery', 'POST', { clientRef: committedRef, variantId: 41 })).status).toBe(409)
})
