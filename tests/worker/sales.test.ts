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

const posReq = (path: string, session = owner, host = origin) =>
  exports.default.fetch(host + '/api/pos' + path, { headers: { Cookie: session } })

const saleReq = (path = '', method = 'GET', body?: object, session = owner, host = origin, from = host) =>
  exports.default.fetch(host + '/api/sales' + path, {
    method,
    headers: { Cookie: session, Origin: from, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

const pool = (variantId = 1) =>
  env.DB.prepare('SELECT stock,stock_value AS value FROM product_variants WHERE tenant_id=1 AND id=?').bind(variantId).first<{ stock: number; value: number | null }>()

const nextSaleNo = () =>
  env.DB.prepare('SELECT next_sale_no FROM tenants WHERE id=1').first<number>('next_sale_no')

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare('UPDATE tenants SET allow_negative_stock=0 WHERE id=1'),
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,name,name_key) VALUES(200,2,'unit','Piece','piece')"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name,sale_unit_id) VALUES(200,2,'Other Product',200)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,sale_price,stock,stock_value) VALUES(200,2,200,500,5000,1000)"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES(51,1,'customer','b2c','Walk Regular',0),(52,2,'customer','b2c','Other Customer',0)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value) VALUES(61,1,1,'Pack',200,3000,100)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by) VALUES(1,61,'opening',3000,100,'2026-12-01',2)"),
  ])
  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  other = await login('owner', 'http://other.localhost')
})

test('POS catalog returns versioned items and hides unitCost from salesman', async () => {
  const ownerCat = await posReq('/catalog', owner)
  expect(ownerCat.status).toBe(200)
  const ownerData = await ownerCat.json<{ version: string; items: { variantId: number; unitCost?: number | null }[] }>()
  expect(ownerData.items.some(item => item.variantId === 1 && 'unitCost' in item)).toBe(true)

  const cached = await posReq('/catalog?version=' + encodeURIComponent(ownerData.version), owner)
  expect(await cached.json()).toEqual({ version: ownerData.version, unchanged: true })

  const salesCat = await posReq('/catalog', sales)
  expect(salesCat.status).toBe(200)
  const salesData = await salesCat.json<{ items: Record<string, unknown>[] }>()
  expect('unitCost' in salesData.items[0]).toBe(false)
})

test('completes cash/due sales, splits COGS 33/34/33, logs price overrides and prevents tampered totals', async () => {
  const beforePool = await pool(61)
  const beforeNo = await nextSaleNo()

  // Tampered client totals -> 422 and DB unchanged
  const tampered = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: 61, quantity: 1000, unitPrice: 200 }],
    discount: 0,
    paid: 150,
    paymentMethod: 'cash',
    subtotal: 200,
    total: 150,
    due: 0,
  })
  expect(tampered.status).toBe(422)
  expect(await pool(61)).toEqual(beforePool)
  expect(await nextSaleNo()).toBe(beforeNo)

  // Stale price without explicit override -> 409 PRICE_CHANGED
  const stalePrice = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: 61, quantity: 1000, unitPrice: 180 }],
    discount: 0,
    paid: 180,
    paymentMethod: 'cash',
    subtotal: 180,
    total: 180,
    due: 0,
  })
  expect(stalePrice.status).toBe(409)

  // Due without customer -> 400
  const dueNoCustomer = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: 61, quantity: 1000, unitPrice: 200 }],
    discount: 0,
    paid: 100,
    paymentMethod: 'cash',
    subtotal: 200,
    total: 200,
    due: 100,
  })
  expect(dueNoCustomer.status).toBe(400)

  // 3-line sale of 1 unit each on variant 61 (pool 3000 -> 100 paisa) with price override + partial due
  const ref = crypto.randomUUID()
  const validPayload = {
    clientRef: ref,
    customerId: 51,
    lines: [
      { variantId: 61, quantity: 1000, unitPrice: 200 },
      { variantId: 61, quantity: 1000, unitPrice: 190, priceOverride: true },
      { variantId: 61, quantity: 1000, unitPrice: 200 },
    ],
    discount: 10,
    paid: 400,
    paymentMethod: 'digital' as const,
    subtotal: 590,
    total: 580,
    due: 180,
  }
  const created = await saleReq('', 'POST', validPayload, sales)
  expect(created.status, await created.clone().text()).toBe(201)
  const body = await created.json<{ sale: { id: number; invoiceNo: number; total: number; paid: number; due: number; lines: { costAmount?: number | null }[] }; receipt: { previousDue: number | null; currentDue: number | null } }>()
  expect(body.sale).toMatchObject({ invoiceNo: 1, total: 580, paid: 400, due: 180 })
  expect(body.receipt).toMatchObject({ previousDue: 0, currentDue: 180 })
  // Salesman response omits costAmount
  expect('costAmount' in body.sale.lines[0]).toBe(false)

  // Owner reads same sale and sees exact 34/33/33 in-invoice COGS split (ties in line order)
  const ownerRead = await saleReq('/' + body.sale.id, 'GET', undefined, owner)
  expect(ownerRead.status).toBe(200)
  const ownerBody = await ownerRead.json<{ sale: { lines: { costAmount: number }[] } }>()
  expect(ownerBody.sale.lines.map(l => l.costAmount)).toEqual([34, 33, 33])
  expect(await pool(61)).toEqual({ stock: 0, value: 0 })

  const partyDue = await env.DB.prepare('SELECT due FROM parties WHERE tenant_id=1 AND id=51').first<number>('due')
  expect(partyDue).toBe(180)

  // Double-tap replay returns identical invoice and keeps stock/invoice_no once
  const replay = await saleReq('', 'POST', validPayload, sales)
  expect(replay.status).toBe(200)
  expect((await replay.json<{ sale: { id: number } }>()).sale.id).toBe(body.sale.id)
  expect(await nextSaleNo()).toBe(2)

  // Conflict on different actor or payload
  expect((await saleReq('', 'POST', validPayload, owner)).status).toBe(409)
  expect((await saleReq('', 'POST', { ...validPayload, discount: 0, total: 590, due: 190 }, sales)).status).toBe(409)

  // Audit log recorded price override
  const audit = await env.DB.prepare("SELECT data FROM audit_logs WHERE tenant_id=1 AND action='sale.create' AND entity_id=?").bind(body.sale.id).first<{ data: string }>()
  expect(JSON.parse(audit!.data).priceOverrides).toEqual([{ variantId: 61, catalogPrice: 200, overridePrice: 190 }])
})

test('serializes parallel sales with sequential invoice numbers and enforces negative stock and tenant isolation', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value) VALUES(62,1,1,'ParallelA',100,1000,100),(63,1,1,'ParallelB',100,3000,100),(64,1,1,'ParallelC',100,1000,100)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by) VALUES(1,62,'opening',1000,100,'2026-12-01',2),(1,63,'opening',3000,100,'2026-12-01',2),(1,64,'opening',1000,100,'2026-12-01',2)"),
  ])

  const make = (variantId = 62, qty = 1000) => ({
    clientRef: crypto.randomUUID(),
    lines: [{ variantId, quantity: qty, unitPrice: 100 }],
    discount: 0,
    paid: 100,
    paymentMethod: 'cash' as const,
    subtotal: 100,
    total: 100,
    due: 0,
  })
  // Parallel sales on distinct variants get sequential invoice_no
  const [r1, r2, r3] = await Promise.all([
    saleReq('', 'POST', make(62), owner),
    saleReq('', 'POST', make(63), manager),
    saleReq('', 'POST', make(64), sales),
  ])
  expect([r1.status, r2.status, r3.status]).toEqual([201, 201, 201])
  const results = await Promise.all([r1.json(), r2.json(), r3.json()]) as { sale: { id: number; invoiceNo: number; createdBy: number } }[]
  expect(results.map(d => d.sale.invoiceNo).sort((a, b) => a - b)).toEqual([2, 3, 4])
  expect(await pool(62)).toEqual({ stock: 0, value: 0 })

  // Two more successive sales on variant 63 (remaining 2000 q3 / 67 paisa -> 34 then 33 -> total 33, 34, 33)
  const s2 = await saleReq('', 'POST', make(63), owner)
  const s3 = await saleReq('', 'POST', make(63), owner)
  expect(s2.status).toBe(201)
  expect(s3.status).toBe(201)
  const cogs1 = (results[1] as unknown as { sale: { lines: { costAmount: number }[] } }).sale.lines[0].costAmount
  const cogs2 = (await s2.json<{ sale: { lines: { costAmount: number }[] } }>()).sale.lines[0].costAmount
  const cogs3 = (await s3.json<{ sale: { lines: { costAmount: number }[] } }>()).sale.lines[0].costAmount
  expect([cogs1, cogs2, cogs3]).toEqual([33, 34, 33])
  expect(await pool(63)).toEqual({ stock: 0, value: 0 })

  // Oversell blocked when allow_negative_stock=0
  expect((await saleReq('', 'POST', make(62), owner)).status).toBe(409)

  // Cross-tenant variant/customer -> 404; foreign origin -> 403
  expect((await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: 200, quantity: 1000, unitPrice: 500 }],
    discount: 0, paid: 500, paymentMethod: 'cash', subtotal: 500, total: 500, due: 0,
  }, owner)).status).toBe(404)
  expect((await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    customerId: 52,
    lines: [{ variantId: 1, quantity: 1000, unitPrice: 50 }],
    discount: 0, paid: 50, paymentMethod: 'cash', subtotal: 50, total: 50, due: 0,
  }, owner)).status).toBe(404)
  expect((await saleReq('', 'POST', make(1), owner, origin, 'http://evil.localhost')).status).toBe(403)
  expect((await saleReq('/1', 'GET', undefined, other, 'http://other.localhost')).status).toBe(404)

  // Salesman cannot read manager's sale
  const mgrSale = results.find(d => d.sale.createdBy !== 4)!
  expect((await saleReq('/' + mgrSale.sale.id, 'GET', undefined, sales)).status).toBe(404)
})

test('supports custom item sales, mixed stocked+custom lines with apportioned discount, and replay name conflict', async () => {
  // Missing name on custom item -> 400
  const missingName = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: null, quantity: 1000, unitPrice: 500 }],
    discount: 0, paid: 500, paymentMethod: 'cash', subtotal: 500, total: 500, due: 0,
  }, sales)
  expect(missingName.status).toBe(400)

  // Custom-only sale (by salesman) creates invoice + invoice_items (variant_id NULL, cost_amount NULL) with ZERO stock_movements
  const customRef = crypto.randomUUID()
  const customPayload = {
    clientRef: customRef,
    lines: [{ variantId: null, name: 'Packing Service', quantity: 2000, unitPrice: 1500 }],
    discount: 0,
    paid: 3000,
    paymentMethod: 'cash' as const,
    subtotal: 3000,
    total: 3000,
    due: 0,
  }
  const customRes = await saleReq('', 'POST', customPayload, sales)
  expect(customRes.status, await customRes.clone().text()).toBe(201)
  const customBody = await customRes.json<{ sale: { id: number; lines: { variantId: number | null; name: string; unitName: string; baseUnitName: string; unitRate: number; total: number }[] } }>()
  expect(customBody.sale.lines[0]).toMatchObject({
    variantId: null,
    name: 'Packing Service',
    unitName: 'pcs',
    baseUnitName: 'pcs',
    unitRate: 1000,
    total: 3000,
  })

  const customRow = await env.DB.prepare(
    'SELECT variant_id AS variantId, name, unit_name AS unitName, base_unit_name AS baseUnitName, unit_rate AS unitRate, cost_amount AS costAmount FROM invoice_items WHERE tenant_id=1 AND invoice_id=?'
  ).bind(customBody.sale.id).first()
  expect(customRow).toEqual({
    variantId: null,
    name: 'Packing Service',
    unitName: 'pcs',
    baseUnitName: 'pcs',
    unitRate: 1000,
    costAmount: null,
  })
  const customMoves = await env.DB.prepare(
    'SELECT count(*) AS cnt FROM stock_movements WHERE tenant_id=1 AND invoice_id=?'
  ).bind(customBody.sale.id).first<number>('cnt')
  expect(customMoves).toBe(0)

  // Replay with identical payload -> 200; replay with different custom line name -> 409
  const customReplay = await saleReq('', 'POST', customPayload, sales)
  expect(customReplay.status).toBe(200)
  const nameConflict = await saleReq('', 'POST', {
    ...customPayload,
    lines: [{ variantId: null, name: 'Different Service', quantity: 2000, unitPrice: 1500 }],
  }, sales)
  expect(nameConflict.status).toBe(409)

  // Mixed stocked + custom lines with discount apportioned by gross weight
  await env.DB.batch([
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value) VALUES(65,1,1,'Mixed',200,2000,80)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by) VALUES(1,65,'opening',2000,80,'2026-12-01',2)"),
  ])
  const mixedRes = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    lines: [
      { variantId: 65, quantity: 1000, unitPrice: 200 },
      { variantId: null, name: 'Custom Wrap', unitName: 'Roll', quantity: 1000, unitPrice: 400 },
    ],
    discount: 30,
    paid: 570,
    paymentMethod: 'cash' as const,
    subtotal: 600,
    total: 570,
    due: 0,
  }, owner)
  expect(mixedRes.status, await mixedRes.clone().text()).toBe(201)
  const mixedBody = await mixedRes.json<{ sale: { id: number; lines: { variantId: number | null; name: string; unitName: string; discount: number; costAmount: number | null }[] } }>()
  expect(mixedBody.sale.lines).toEqual([
    expect.objectContaining({ variantId: 65, discount: 10, costAmount: 40 }),
    expect.objectContaining({ variantId: null, name: 'Custom Wrap', unitName: 'Roll', discount: 20, costAmount: null }),
  ])
  const mixedMoves = await env.DB.prepare(
    'SELECT variant_id AS variantId, qty, value_delta AS valueDelta FROM stock_movements WHERE tenant_id=1 AND invoice_id=?'
  ).bind(mixedBody.sale.id).all()
  expect(mixedMoves.results).toEqual([{ variantId: 65, qty: -1000, valueDelta: -40 }])
  expect(await pool(65)).toEqual({ stock: 1000, value: 40 })
})

test('changes catalog version on same-second opposing stock moves and keeps salesman recovery valid after midnight', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value) VALUES(66,1,1,'OppA',200,2000,100),(67,1,1,'OppB',200,2000,100)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by) VALUES(1,66,'opening',2000,100,'2026-12-01',2),(1,67,'opening',2000,100,'2026-12-01',2)"),
  ])
  const beforeCat = await posReq('/catalog', owner)
  const beforeData = await beforeCat.json<{ version: string }>()

  // Opposing stock adjustments on two different variants in the exact same second (same count & aggregate sum)
  await env.DB.batch([
    env.DB.prepare('UPDATE product_variants SET stock=stock+1000, updated_at=unixepoch() WHERE tenant_id=1 AND id=66'),
    env.DB.prepare('UPDATE product_variants SET stock=stock-1000, updated_at=unixepoch() WHERE tenant_id=1 AND id=67'),
  ])

  const afterSameSec = await posReq('/catalog?version=' + encodeURIComponent(beforeData.version), owner)
  expect(afterSameSec.status).toBe(200)
  const afterData = await afterSameSec.json<{ version: string; unchanged?: boolean; items?: unknown[] }>()
  expect(afterData.unchanged).toBeUndefined()
  expect(afterData.version).not.toBe(beforeData.version)
  expect(Array.isArray(afterData.items)).toBe(true)

  // Salesman commits a sale, then tenant day rolls over (yesterday's biz_date):
  // ordinary GET /api/sales/:id is still 404 own-today, while actor-bound recovery & replay still return 200
  const overnightRef = crypto.randomUUID()
  const overnightPayload = {
    clientRef: overnightRef,
    lines: [{ variantId: null, name: 'Late Delivery', quantity: 1000, unitPrice: 500 }],
    discount: 0,
    paid: 500,
    paymentMethod: 'cash' as const,
    subtotal: 500,
    total: 500,
    due: 0,
  }
  const created = await saleReq('', 'POST', overnightPayload, sales)
  expect(created.status).toBe(201)
  const createdBody = await created.json<{ sale: { id: number } }>()

  await env.DB.prepare("UPDATE invoices SET biz_date='2020-01-01' WHERE tenant_id=1 AND id=?")
    .bind(createdBody.sale.id).run()

  expect((await saleReq('/' + createdBody.sale.id, 'GET', undefined, sales)).status).toBe(404)

  const getRecovery = await saleReq(`/recovery?action=create&clientRef=${overnightRef}`, 'GET', undefined, sales)
  expect(getRecovery.status).toBe(200)
  expect((await getRecovery.json<{ sale: { id: number } }>()).sale.id).toBe(createdBody.sale.id)

  const postRecovery = await saleReq('/recovery', 'POST', { action: 'create', clientRef: overnightRef }, sales)
  expect(postRecovery.status).toBe(200)
  expect((await postRecovery.json<{ sale: { id: number } }>()).sale.id).toBe(createdBody.sale.id)

  const replay = await saleReq('', 'POST', overnightPayload, sales)
  expect(replay.status).toBe(200)
  expect((await replay.json<{ sale: { id: number } }>()).sale.id).toBe(createdBody.sale.id)
})

test('snapshots receipt shop, customer, and due balances at sale time while keeping void status live', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,mobile,address,due) VALUES(59,1,'customer','b2c','Nadia','01700000001','Old Lane',300)"),
    env.DB.prepare("INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,biz_date,created_by) VALUES(1,59,'in','opening',300,'2026-12-01',2)"),
  ])

  const saleRes = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    customerId: 59,
    lines: [{ variantId: null, name: 'Snapshot Service', quantity: 1000, unitPrice: 700 }],
    discount: 0,
    paid: 0,
    paymentMethod: null,
    subtotal: 700,
    total: 700,
    due: 700,
  }, owner)
  expect(saleRes.status, await saleRes.clone().text()).toBe(201)
  const initial = await saleRes.json<{
    sale: { id: number; status: string; customerName: string | null; customerMobile: string | null; customerAddress: string | null }
    receipt: { shopName: string; invoicePrefix: string; receiptSize: string; invoiceTemplate: string; previousDue: number | null; currentDue: number | null }
  }>()
  expect(initial.receipt.previousDue).toBe(300)
  expect(initial.receipt.currentDue).toBe(1000)
  expect(initial.sale.customerName).toBe('Nadia')

  // Mutate shop settings, invoice prefix, customer profile, and customer due AFTER sale issuance
  expect((await exports.default.fetch(origin + '/api/settings', {
    method: 'PATCH',
    headers: { Cookie: owner, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Renamed Store',
      invoicePrefix: 'NEW',
      receiptSize: '58mm',
      invoiceTemplate: 'compact',
      invoiceFooter: 'Updated footer',
    }),
  })).status).toBe(200)

  await env.DB.batch([
    env.DB.prepare("UPDATE parties SET name='Nadia Begum', mobile='01999999999', address='New Avenue', due=800 WHERE tenant_id=1 AND id=59"),
    env.DB.prepare("INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(1,59,'in','payment',200,'cash','2026-12-01',2)"),
  ])

  const reprintRes = await saleReq('/' + initial.sale.id, 'GET', undefined, owner)
  expect(reprintRes.status).toBe(200)
  const reprint = await reprintRes.json<typeof initial>()
  expect(reprint.sale.customerName).toBe('Nadia')
  expect(reprint.sale.customerMobile).toBe('01700000001')
  expect(reprint.sale.customerAddress).toBe('Old Lane')
  expect(reprint.receipt).toMatchObject({
    shopName: initial.receipt.shopName,
    invoicePrefix: initial.receipt.invoicePrefix,
    receiptSize: initial.receipt.receiptSize,
    invoiceTemplate: initial.receipt.invoiceTemplate,
    previousDue: 300,
    currentDue: 1000,
  })

  // Voiding the sale updates status/voidReason live even though receipt snapshot stays immutable
  const voidRes = await saleReq(`/${initial.sale.id}/void`, 'POST', {
    clientRef: crypto.randomUUID(),
    reason: 'Returned item',
  }, owner)
  expect(voidRes.status, await voidRes.clone().text()).toBe(200)
  const voided = await (await saleReq('/' + initial.sale.id, 'GET', undefined, owner)).json<{
    sale: { status: string; voidReason: string | null }
    receipt: { invoicePrefix: string; previousDue: number | null; currentDue: number | null }
  }>()
  expect(voided.sale.status).toBe('void')
  expect(voided.sale.voidReason).toBe('Returned item')
  expect(voided.receipt.invoicePrefix).toBe(initial.receipt.invoicePrefix)
  expect(voided.receipt.previousDue).toBe(300)
  expect(voided.receipt.currentDue).toBe(1000)
})
