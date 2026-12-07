import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
let owner: string, manager: string, sales: string, other: string

async function login(identity: string, host = origin) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: identity + '@example.test', password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]
}

const saleReq = (path = '', method = 'GET', body?: object, session = owner, host = origin, from = host) =>
  exports.default.fetch(host + '/api/sales' + path, {
    method,
    headers: { Cookie: session, Origin: from, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

const partyReq = (path: string, method = 'POST', body?: object, session = owner) =>
  exports.default.fetch(origin + '/api/parties' + path, {
    method,
    headers: { Cookie: session, Origin: origin, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

const pool = (variantId: number) =>
  env.DB.prepare('SELECT stock, stock_value AS value FROM product_variants WHERE tenant_id=1 AND id=?')
    .bind(variantId).first<{ stock: number; value: number | null }>()

const partyDue = (partyId: number) =>
  env.DB.prepare('SELECT due FROM parties WHERE tenant_id=1 AND id=?').bind(partyId).first<number>('due')

async function createSale(payload: {
  variantId?: number
  quantity?: number
  unitPrice?: number
  customerId?: number | null
  paid?: number
  paymentMethod?: 'cash' | 'digital' | null
  due?: number
}, session = owner) {
  const quantity = payload.quantity ?? 1000
  const unitPrice = payload.unitPrice ?? 200
  const subtotal = Math.round((quantity * unitPrice) / 1000)
  const paid = payload.paid ?? 0
  const due = payload.due ?? (subtotal - paid)
  const res = await saleReq('', 'POST', {
    clientRef: crypto.randomUUID(),
    customerId: payload.customerId ?? null,
    lines: [{ variantId: payload.variantId ?? 71, quantity, unitPrice }],
    discount: 0,
    paid,
    paymentMethod: paid > 0 ? (payload.paymentMethod ?? 'cash') : null,
    subtotal,
    total: subtotal,
    due,
  }, session)
  expect(res.status, await res.clone().text()).toBe(201)
  return (await res.json<{ sale: { id: number; invoiceNo: number; bizDate: string; total: number; paid: number; due: number; status: string } }>()).sale
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare('UPDATE tenants SET allow_negative_stock=0 WHERE id=1'),
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES(51,1,'customer','b2c','Alice Regular',0),(52,1,'customer','b2b','B2B Hardware',0),(53,2,'customer','b2c','Other Cust',0)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value) VALUES(71,1,1,'VoidA',200,5000,1000),(72,1,1,'VoidB',200,4000,800),(73,1,1,'VoidUnknown',200,3000,NULL),(74,1,1,'VoidSeq',200,5000,1000)"),
    env.DB.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by)
      VALUES(1,71,'opening',5000,1000,'2026-12-01',2),(1,72,'opening',4000,800,'2026-12-01',2),(1,73,'opening',3000,NULL,'2026-12-01',2),(1,74,'opening',5000,1000,'2026-12-01',2)`),
  ])
  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  other = await login('owner', 'http://other.localhost')
})

test('GET /api/sales supports date, party, q, cursor pagination and salesman own-today restriction', async () => {
  const ownerCredit = await createSale({ variantId: 71, customerId: 51, paid: 0 }, owner)
  const salesToday = await createSale({ variantId: 71, customerId: 52, paid: 200 }, sales)
  // Older sale by salesman on 2026-01-01 should be hidden from salesman, visible to owner with date filter
  await env.DB.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,client_ref,biz_date,created_by)
    VALUES(1,'sale',99001,51,100,0,100,100,0,'cash','hist-salesman-old','2026-01-01',4)`).run()

  // Invalid query params -> 400
  expect((await saleReq('?date=2026-99-99')).status).toBe(400)
  expect((await saleReq('?party=abc')).status).toBe(400)
  expect((await saleReq('?after=0')).status).toBe(400)

  // Salesman only sees own today's sales, never owner's or past days
  const salesList = await (await saleReq('', 'GET', undefined, sales)).json<{ sales: { id: number }[]; next: number | null }>()
  expect(salesList.sales.map(s => s.id)).toEqual([salesToday.id])
  const salesOldDate = await (await saleReq('?date=2026-01-01', 'GET', undefined, sales)).json<{ sales: { id: number }[] }>()
  expect(salesOldDate.sales).toEqual([])

  // Owner filters by date, party, and search q (invoice_no and customer name)
  const byOldDate = await (await saleReq('?date=2026-01-01', 'GET', undefined, owner)).json<{ sales: { invoiceNo: number }[] }>()
  expect(byOldDate.sales.map(s => s.invoiceNo)).toEqual([99001])

  const byParty = await (await saleReq('?party=51', 'GET', undefined, owner)).json<{ sales: { id: number }[] }>()
  expect(byParty.sales.some(s => s.id === ownerCredit.id)).toBe(true)
  expect(byParty.sales.some(s => s.id === salesToday.id)).toBe(false)

  const byCustName = await (await saleReq('?q=B2B%20Hardware', 'GET', undefined, owner)).json<{ sales: { id: number }[] }>()
  expect(byCustName.sales.map(s => s.id)).toEqual([salesToday.id])

  const formattedNo = 'INV-' + String(ownerCredit.invoiceNo).padStart(6, '0')
  const byInvNo = await (await saleReq('?q=' + encodeURIComponent(formattedNo), 'GET', undefined, owner)).json<{ sales: { id: number }[] }>()
  expect(byInvNo.sales.map(s => s.id)).toEqual([ownerCredit.id])

  // Cross-tenant GET list returns empty
  expect(await (await saleReq('', 'GET', undefined, other, 'http://other.localhost')).json()).toEqual({ sales: [], next: null })

  // Pagination: seed 51 additional sales for cursor check
  const stmts = []
  for (let i = 0; i < 51; i++) {
    stmts.push(env.DB.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,client_ref,biz_date,created_by)
      VALUES(1,'sale',?,?,100,0,100,100,0,'cash',?,'2026-02-01',2)`).bind(99100 + i, null, 'page-' + i))
  }
  await env.DB.batch(stmts)
  const page1 = await (await saleReq('?date=2026-02-01', 'GET', undefined, owner)).json<{ sales: { id: number }[]; next: number | null }>()
  expect(page1.sales).toHaveLength(50)
  expect(page1.next).toBe(page1.sales[49].id)
  const page2 = await (await saleReq('?date=2026-02-01&after=' + page1.next, 'GET', undefined, owner)).json<{ sales: { id: number }[]; next: number | null }>()
  expect(page2.sales).toHaveLength(1)
  expect(page2.next).toBeNull()
})

test('voids an unpaid credit sale, restores stock & due, enforces replay idempotency and blocks double void', async () => {
  const beforePool = await pool(71)
  const beforeDue = await partyDue(51)
  const creditSale = await createSale({ variantId: 71, quantity: 1000, unitPrice: 200, customerId: 51, paid: 0 }, owner)
  expect(await pool(71)).not.toEqual(beforePool)
  expect(await partyDue(51)).toBe(beforeDue! + 200)

  // Salesman -> 403 and DB unchanged
  const forbidden = await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Denied' }, sales)
  expect(forbidden.status).toBe(403)
  expect(await partyDue(51)).toBe(beforeDue! + 200)

  // Cross-tenant -> 404
  expect((await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Other' }, other, 'http://other.localhost')).status).toBe(404)

  // Valid void by manager
  const voidRef = crypto.randomUUID()
  const voidedRes = await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: voidRef, reason: 'Customer cancelled' }, manager)
  expect(voidedRes.status, await voidedRes.clone().text()).toBe(200)
  const voidedBody = await voidedRes.json<{ sale: { status: string; voidReason: string }; receipt: { previousDue: number; currentDue: number } }>()
  expect(voidedBody.sale.status).toBe('void')
  expect(voidedBody.sale.voidReason).toBe('Customer cancelled')
  expect(voidedBody.receipt.currentDue).toBe(beforeDue! + 200)
  expect(await pool(71)).toEqual(beforePool)
  expect(await partyDue(51)).toBe(beforeDue)

  // Void movement and audit log recorded
  const movement = await env.DB.prepare("SELECT qty, value_delta AS delta, note FROM stock_movements WHERE tenant_id=1 AND invoice_id=? AND type='void' AND invoice_type='sale'")
    .bind(creditSale.id).first<{ qty: number; delta: number; note: string }>()
  expect(movement).toMatchObject({ qty: 1000, note: 'Customer cancelled' })
  expect(movement!.delta).toBeGreaterThan(0)
  const audit = await env.DB.prepare("SELECT data FROM audit_logs WHERE tenant_id=1 AND action='sale.void' AND entity_id=?").bind(creditSale.id).first<{ data: string }>()
  expect(JSON.parse(audit!.data)).toEqual({ reason: 'Customer cancelled' })

  // Replay idempotency: same actor + same clientRef + same reason -> 200
  const replay = await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: voidRef, reason: 'Customer cancelled' }, manager)
  expect(replay.status).toBe(200)
  expect((await replay.json<{ sale: { id: number; status: string } }>()).sale.status).toBe('void')
  expect(await pool(71)).toEqual(beforePool)
  expect(await partyDue(51)).toBe(beforeDue)

  // Conflict on different reason or different actor with same clientRef
  expect((await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: voidRef, reason: 'Different reason' }, manager)).status).toBe(409)
  expect((await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: voidRef, reason: 'Customer cancelled' }, owner)).status).toBe(409)

  // Double void with new clientRef -> 409 SALE_NOT_VOIDABLE
  const doubleVoid = await saleReq('/' + creditSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Again' }, owner)
  expect(doubleVoid.status).toBe(409)
  expect((await doubleVoid.json<{ error: string }>()).error).toBe('SALE_NOT_VOIDABLE')
  expect(await pool(71)).toEqual(beforePool)
  expect(await partyDue(51)).toBe(beforeDue)
})

test('blocks void on paid invoices, allocated/reversed due invoices, subsequent stock movements, and unknown valuation', async () => {
  // 1. Paid invoice -> 409
  const paidSale = await createSale({ variantId: 72, quantity: 1000, unitPrice: 200, paid: 200 }, owner)
  const paidPool = await pool(72)
  const paidVoid = await saleReq('/' + paidSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Paid' }, owner)
  expect(paidVoid.status).toBe(409)
  expect((await paidVoid.json<{ error: string }>()).error).toBe('SALE_NOT_VOIDABLE')
  expect(await pool(72)).toEqual(paidPool)

  // 2. Subsequent movement on variant -> 409
  const firstOn74 = await createSale({ variantId: 74, quantity: 1000, unitPrice: 200, customerId: 52, paid: 0 }, owner)
  const secondOn74 = await createSale({ variantId: 74, quantity: 1000, unitPrice: 200, paid: 200 }, owner)
  const seqPool = await pool(74)
  const due52Before = await partyDue(52)
  const seqVoid = await saleReq('/' + firstOn74.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Stale move' }, owner)
  expect(seqVoid.status).toBe(409)
  expect((await seqVoid.json<{ error: string }>()).error).toBe('SALE_NOT_VOIDABLE')
  expect(await pool(74)).toEqual(seqPool)
  expect(await partyDue(52)).toBe(due52Before)
  expect(secondOn74.id).toBeGreaterThan(firstOn74.id)

  // 3. Allocated due invoice (and after payment reversal!) -> 409
  const payRes = await partyReq('/52/payments', 'POST', {
    clientRef: crypto.randomUUID(),
    amount: 100,
    method: 'cash',
  }, owner)
  expect(payRes.status, await payRes.clone().text()).toBe(201)
  const payment = (await payRes.json<{ transaction: { id: number } }>()).transaction

  // Even if we also test with a fresh variant so stock isn't stale:
  const allocSale = await createSale({ variantId: 72, quantity: 1000, unitPrice: 200, customerId: 52, paid: 0 }, owner)
  const pay2Res = await partyReq('/52/payments', 'POST', {
    clientRef: crypto.randomUUID(),
    amount: 200,
    method: 'cash',
  }, owner)
  expect(pay2Res.status).toBe(201)
  const payment2 = (await pay2Res.json<{ transaction: { id: number } }>()).transaction

  // Active allocation blocks void
  expect((await saleReq('/' + allocSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Allocated' }, owner)).status).toBe(409)

  // Reverse the payment -> still blocks void per plan §6
  const revRes = await partyReq('/52/payments/' + payment2.id + '/reverse', 'POST', {
    clientRef: crypto.randomUUID(),
    reason: 'Bounced',
  }, owner)
  expect(revRes.status, await revRes.clone().text()).toBe(201)
  const afterRevVoid = await saleReq('/' + allocSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'After reversal' }, owner)
  expect(afterRevVoid.status).toBe(409)
  expect((await afterRevVoid.json<{ error: string }>()).error).toBe('SALE_NOT_VOIDABLE')
  expect(payment.id).toBeGreaterThan(0)

  // 4. Unknown valuation (value_delta IS NULL / stock_value IS NULL) -> 409
  const unknownSale = await createSale({ variantId: 73, quantity: 1000, unitPrice: 200, customerId: 51, paid: 0 }, owner)
  const unknownVoid = await saleReq('/' + unknownSale.id + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Unknown cost' }, owner)
  expect(unknownVoid.status).toBe(409)
  expect((await unknownVoid.json<{ error: string }>()).error).toBe('SALE_NOT_VOIDABLE')
})

test('voids a custom-item unpaid invoice without stock movements and enforces void recovery cancellation', async () => {
  const beforeDue = await partyDue(51)
  const customRef = crypto.randomUUID()
  const [{ results: inserted }] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,client_ref,biz_date,created_by)
      VALUES(1,'sale',99500,51,300,0,300,0,300,NULL,?,'2026-12-01',2) RETURNING id`).bind(customRef),
    env.DB.prepare('UPDATE parties SET due=due+300 WHERE tenant_id=1 AND id=51'),
  ])
  const customSaleId = (inserted[0] as { id: number }).id
  await env.DB.prepare(`INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount)
    VALUES(1,?,'sale',NULL,'Custom Delivery Fee',1000,1000,'Piece','Piece',1000,300,300,0,NULL)`).bind(customSaleId).run()

  // Salesman cannot access void recovery
  expect((await saleReq('/recovery?action=void&clientRef=' + crypto.randomUUID() + '&saleId=' + customSaleId, 'GET', undefined, sales)).status).toBe(403)
  expect((await saleReq('/recovery', 'POST', { action: 'void', clientRef: crypto.randomUUID(), saleId: customSaleId }, sales)).status).toBe(403)

  // Terminal cancellation blocks a subsequent void under that clientRef
  const cancelRef = crypto.randomUUID()
  const cancelRes = await saleReq('/recovery', 'POST', { action: 'void', clientRef: cancelRef, saleId: customSaleId }, owner)
  expect(cancelRes.status).toBe(200)
  expect(await cancelRes.json()).toEqual({ sale: null, cancelled: true })
  expect((await saleReq('/' + customSaleId + '/void', 'POST', { clientRef: cancelRef, reason: 'Late' }, owner)).status).toBe(409)

  // Void custom-item invoice succeeds and restores party due
  const voidRes = await saleReq('/' + customSaleId + '/void', 'POST', { clientRef: crypto.randomUUID(), reason: 'Waived custom fee' }, owner)
  expect(voidRes.status, await voidRes.clone().text()).toBe(200)
  const voided = await voidRes.json<{ sale: { status: string; voidReason: string } }>()
  expect(voided.sale.status).toBe('void')
  expect(voided.sale.voidReason).toBe('Waived custom fee')
  expect(await partyDue(51)).toBe(beforeDue)
})
