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

const request = (path = '', method = 'GET', body?: object, session = owner, host = origin, from = host) =>
  exports.default.fetch(host + '/api/purchases' + path, {
    method, headers: { Cookie: session, Origin: from, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

const input = (other: object = {}) => ({
  clientRef: crypto.randomUUID(), supplierId: 11, paid: 0, discount: 1,
  lines: [{ variantId: 1, quantity: 1000, unitPrice: 100 }, { variantId: 1, quantity: 1000, unitPrice: 100 }],
  ...other,
})

type Receipt = { id: number; invoiceNo: number; supplierName: string | null; subtotal: number; discount: number; total: number; paid: number; due: number; status: string; lines: unknown[] }
async function receipt(response: Response, status = 200) {
  expect(response.status, await response.clone().text()).toBe(status)
  return (await response.json<{ purchase: Receipt }>()).purchase
}

const pool = (variantId = 1) => env.DB.prepare('SELECT stock,stock_value AS value FROM product_variants WHERE tenant_id=1 AND id=?').bind(variantId).first()
const balance = () => env.DB.prepare('SELECT due FROM parties WHERE tenant_id=1 AND id=11').first<number>('due')
const nextNo = () => env.DB.prepare('SELECT next_purchase_no FROM tenants WHERE id=1').first<number>('next_purchase_no')

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name) VALUES(200,2,'Other private product')"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,sale_price) VALUES(200,2,200,99)"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,name) VALUES(11,1,'supplier','Wholesaler'),(12,2,'supplier','Private supplier')"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,stock,stock_value) VALUES (21,1,1,'Deficit',-1000,NULL),(22,1,1,'Unknown',1000,NULL),(23,1,1,'Zero',3000,0),(24,1,1,'Empty',0,0)"),
    env.DB.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by)
      VALUES (1,21,'manual_remove',-1000,0,'2026-12-01',2),(1,22,'opening',1000,NULL,'2026-12-01',2),(1,23,'opening',3000,0,'2026-12-01',2)`),
  ])
  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  other = await login('owner', 'http://other.localhost')
})

test('recomputes price, conversion, discount remainder and pooled value; duplicate variants move once', async () => {
  const body = input()
  const result = await receipt(await request('', 'POST', body), 201)
  expect(result).toMatchObject({ invoiceNo: 1, supplierName: 'Wholesaler', subtotal: 200, discount: 1, total: 199, due: 199, paid: 0, status: 'done' })
  expect(result.lines).toMatchObject([
    { variantId: 1, quantity: 1000, baseQuantity: 3000, unitRate: 3000, unitName: 'Box', baseUnitName: 'Piece', discount: 1, costAmount: 99 },
    { variantId: 1, quantity: 1000, baseQuantity: 3000, discount: 0, costAmount: 100 },
  ])
  expect(await pool()).toEqual({ stock: 9000, value: 299 })
  expect(await balance()).toBe(199)
  expect(await env.DB.prepare("SELECT qty,value_delta AS value FROM stock_movements WHERE tenant_id=1 AND invoice_id=? AND type='purchase'").bind(result.id).all())
    .toMatchObject({ results: [{ qty: 6000, value: 199 }] })
  expect(await receipt(await request('', 'POST', body))).toEqual(result)
  expect(await receipt(await request('/' + result.id))).toEqual(result)
  expect(await (await request('/last-price?variantId=1&supplierId=11')).json()).toEqual({ unitPrice: 100 })
  expect(await nextNo()).toBe(2)
  expect((await request('', 'POST', body, manager)).status).toBe(409)
  expect((await request('', 'POST', { ...body, discount: 0 })).status).toBe(409)
  expect((await request('/' + result.id, 'GET', undefined, other, 'http://other.localhost')).status).toBe(404)
  const closed = await receipt(await request('/' + result.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Duplicate stock intake' }))
  expect(closed.status).toBe('void')
  expect(await pool()).toEqual({ stock: 3000, value: 100 })
  expect(await balance()).toBe(0)
})

test('refused and failed writes keep invoice number, balance, replay and inventory unchanged', async () => {
  const before = [await pool(), await nextNo(), await balance()]
  for (const [patch, status] of [
    [{ supplierId: null }, 400],
    [{ supplierId: 12 }, 404],
    [{ lines: [{ variantId: 200, quantity: 1000, unitPrice: 100 }] }, 404],
    [{ discount: 201 }, 400],
    [{ paid: 50, paymentMethod: null }, 400],
  ] as const) expect((await request('', 'POST', input(patch))).status).toBe(status)
  expect((await request('', 'POST', input(), sales)).status).toBe(403)
  expect((await request('', 'POST', input(), owner, origin, 'http://other.localhost')).status).toBe(403)
  expect((await request('/last-price?variantId=1', 'GET', undefined, sales)).status).toBe(403)
  await env.DB.prepare(`CREATE TRIGGER fail_purchase_test BEFORE INSERT ON stock_movements WHEN NEW.type='purchase'
    BEGIN SELECT RAISE(ABORT,'forced rollback'); END`).run()
  const body = input()
  try {
    expect((await request('', 'POST', body)).status).toBe(500)
    expect([await pool(), await nextNo(), await balance()]).toEqual(before)
    expect(await env.DB.prepare("SELECT id FROM invoices WHERE tenant_id=1 AND client_ref=?").bind(body.clientRef).first()).toBeNull()
    expect(await env.DB.prepare("SELECT result_id FROM operation_requests WHERE tenant_id=1 AND client_ref=?").bind(body.clientRef).first()).toBeNull()
  } finally {
    await env.DB.prepare('DROP TRIGGER fail_purchase_test').run()
  }
})

test('prices deficit recovery exactly and distinguishes unknown pools from known zero', async () => {
  const result = await receipt(await request('', 'POST', input({
    discount: 0,
    lines: [21, 22, 23].map(variantId => ({ variantId, quantity: 1000, unitPrice: 100 })),
  })), 201)
  expect(await pool(21)).toEqual({ stock: 2000, value: 67 })
  expect(await pool(22)).toEqual({ stock: 4000, value: null })
  expect(await pool(23)).toEqual({ stock: 6000, value: 100 })
  expect((await request('/' + result.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Insufficient history' })).status).toBe(409)
})

test('allows paid purchase without supplier, refuses paid or subsequently moved voids, and resolves concurrent replay', async () => {
  const body = input({ supplierId: null, discount: 0, paid: 100, paymentMethod: 'cash', lines: [{ variantId: 24, quantity: 1000, unitPrice: 100 }] })
  const responses = await Promise.all([request('', 'POST', body), request('', 'POST', body)])
  expect(responses.map(item => item.status).sort()).toEqual([200, 201])
  const [first, second] = await Promise.all(responses.map(item => receipt(item, item.status)))
  expect(first).toEqual(second)
  expect(await pool(24)).toEqual({ stock: 3000, value: 100 })
  expect((await request('/' + first.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Paid' })).status).toBe(409)
  const unpaid = await receipt(await request('', 'POST', input({ discount: 0, lines: [{ variantId: 24, quantity: 1000, unitPrice: 100 }] })), 201)
  await receipt(await request('', 'POST', input({ discount: 0, lines: [{ variantId: 24, quantity: 1000, unitPrice: 150 }] })), 201)
  expect((await request('/' + unpaid.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Newer intake' })).status).toBe(409)
})

test('terminal cancellation protects the purchase number and stock from a late request', async () => {
  const body = input()
  const before = [await pool(), await balance(), await nextNo()]
  const closed = await request('/recovery', 'POST', { action: 'create', clientRef: body.clientRef })
  expect(closed.status).toBe(200)
  expect(await closed.json()).toEqual({ purchase: null, cancelled: true })
  expect((await request('', 'POST', body)).status).toBe(409)
  expect([await pool(), await balance(), await nextNo()]).toEqual(before)
})
