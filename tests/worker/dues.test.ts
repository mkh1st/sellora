import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
function request(path: string, cookie?: string, method = 'GET', data?: object, source = origin) {
  return exports.default.fetch(origin + '/api' + path, {
    method,
    headers: { Origin: source, ...(cookie && { Cookie: cookie }), ...(data && { 'Content-Type': 'application/json' }) },
    body: data && JSON.stringify(data),
  })
}

async function login(account = 'owner') {
  const result = await request('/auth/login', undefined, 'POST', {
    login: `${account}@example.test`, password: 'inventory-local-only',
  })
  expect(result.status).toBe(200)
  return result.headers.get('Set-Cookie')!.split(';')[0]
}

const payment = (amount: number) => ({ amount, method: 'cash', clientRef: crypto.randomUUID() })
const endpoint = (id: number) => `/parties/${id}/payments`

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other','other','2099-01-01')"),
    env.DB.prepare(`INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES
      (10,1,'customer','b2c','Customer',1000),(11,1,'supplier',NULL,'Supplier',500),
      (12,2,'customer','b2c','Private',1),(20,1,'customer','b2b','Allocation',900),
      (21,1,'customer','b2c','Archive',500)`),
    env.DB.prepare('UPDATE parties SET is_active=0 WHERE tenant_id=1 AND id=21'),
    env.DB.prepare(`INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,biz_date,created_by) VALUES
      (1,10,'in','opening',1000,'2026-01-01',2),(1,11,'out','opening',500,'2026-01-01',2),
      (1,20,'in','opening',200,'2026-01-01',2),(1,21,'in','opening',500,'2026-01-01',2)`),
    env.DB.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,total,due,client_ref,biz_date,created_by)
      VALUES (1,'sale',1,20,700,700,700,'fixture-due-invoice','2026-01-02',2)`),
  ])
})

test('concurrent distinct collections cannot overpay, and identical retry returns the recorded payment', async () => {
  const owner = await login()
  const inputs = [payment(700), payment(700)]
  const responses = await Promise.all(inputs.map(input => request(endpoint(10), owner, 'POST', input)))
  expect(responses.map(response => response.status).sort()).toEqual([201, 409])
  const success = responses.findIndex(response => response.status === 201)
  const { transaction } = await responses[success].json<{ transaction: { id: number } }>()
  const retry = await request(endpoint(10), owner, 'POST', inputs[success])
  expect(retry.status).toBe(200)
  expect(await retry.json()).toMatchObject({ transaction })
  expect((await request(endpoint(10), owner, 'POST', { ...inputs[success], amount: 100 })).status).toBe(409)
  expect((await request(endpoint(10), await login('sales'), 'POST', inputs[success])).status).toBe(409)
  expect(await env.DB.prepare("SELECT due FROM parties WHERE tenant_id=1 AND id=10").first('due')).toBe(300)
  expect(await env.DB.prepare("SELECT count(*) AS total FROM due_transactions WHERE tenant_id=1 AND party_id=10 AND kind='payment'").first('total')).toBe(1)
})

test('payment allocates earliest debt first, reversal restores it and statement matches cached balance', async () => {
  const owner = await login()
  const created = await request(endpoint(20), owner, 'POST', { ...payment(500), method: 'digital', note: 'Transfer' })
  expect(created.status).toBe(201)
  const { transaction } = await created.json<{ transaction: { id: number } }>()
  const allocated = await env.DB.prepare(`SELECT amount, opening_id IS NOT NULL AS opening
    FROM due_allocations WHERE tenant_id=1 AND party_id=20 AND payment_id=? ORDER BY id`).bind(transaction.id).all()
  expect(allocated.results).toEqual([{ amount: 200, opening: 1 }, { amount: 300, opening: 0 }])
  const path = `${endpoint(20)}/${transaction.id}/reverse`
  const reversal = { reason: 'Wrong ledger entry', clientRef: crypto.randomUUID() }
  expect((await request(path, await login('sales'), 'POST', reversal)).status).toBe(403)
  expect((await request(path, owner, 'POST', reversal)).status).toBe(201)
  expect((await request(path, owner, 'POST', reversal)).status).toBe(200)
  expect((await request(path, owner, 'POST', { ...reversal, clientRef: crypto.randomUUID() })).status).toBe(409)
  expect((await request(endpoint(20), owner, 'POST', payment(800))).status).toBe(201)
  const statement = await request('/parties/20/statement', owner)
  expect(statement.status).toBe(200)
  expect(await statement.json()).toMatchObject({
    closingBalance: 100, party: { due: 100 },
    entries: expect.arrayContaining([
      expect.objectContaining({ kind: 'opening', change: 200 }),
      expect.objectContaining({ kind: 'invoice', change: 700 }),
      expect.objectContaining({ kind: 'reversal', change: 500, reversesId: transaction.id }),
      expect.objectContaining({ kind: 'payment', change: -800, balance: 100 }),
    ]),
  })
  expect(await env.DB.prepare("SELECT count(*) AS total FROM audit_logs WHERE tenant_id=1 AND action='party.payment.reverse'").first('total')).toBe(1)
})

test('supplier payment rollback and scoped, strict write checks', async () => {
  const owner = await login()
  const sales = await login('sales')
  const input = payment(250)
  expect((await request(endpoint(11), sales, 'POST', input)).status).toBe(404)
  expect((await request('/parties/11/statement', sales)).status).toBe(404)
  expect((await request(endpoint(12), owner, 'POST', input)).status).toBe(404)
  expect((await request('/parties/12/statement', owner)).status).toBe(404)
  expect((await request(endpoint(11), owner, 'POST', input, 'http://other.localhost')).status).toBe(403)
  expect((await request(endpoint(11), owner, 'POST', { ...input, amount: 1.5 })).status).toBe(400)
  expect((await request(endpoint(11), owner, 'POST', { ...input, tenantId: 2 })).status).toBe(400)
  await env.DB.prepare(`CREATE TRIGGER reject_test_allocation BEFORE INSERT ON due_allocations
    BEGIN SELECT RAISE(ABORT, 'fixture allocation failure'); END`).run()
  try {
    expect((await request(endpoint(11), owner, 'POST', input)).status).toBe(500)
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_test_allocation').run()
  }
  expect(await env.DB.prepare('SELECT due FROM parties WHERE tenant_id=1 AND id=11').first('due')).toBe(500)
  expect((await request(`/parties/11/payment-operation?kind=payment&clientRef=${input.clientRef}`, owner)).status).toBe(200)
  expect((await request(endpoint(11), owner, 'POST', input)).status).toBe(201)
  expect(await env.DB.prepare("SELECT direction FROM due_transactions WHERE tenant_id=1 AND party_id=11 AND kind='payment'").first('direction')).toBe('out')
})

test('cancellation is terminal only for its actor and party, or returns the payment that already won', async () => {
  const owner = await login()
  const manager = await login('manager')
  const input = payment(25)
  const cancel = (id: number, ref = input.clientRef, actor = owner) => request(
    `/parties/${id}/payment-operation/cancel`, actor, 'POST', { kind: 'payment', clientRef: ref },
  )

  const closed = await cancel(21)
  expect(closed.status).toBe(200)
  expect(await closed.json()).toEqual({ transaction: null, cancelled: true })
  expect(await (await request(endpoint(21), owner, 'POST', input)).json()).toMatchObject({ error: 'PAYMENT_CANCELLED' })
  expect(await (await request(endpoint(10), owner, 'POST', input)).json()).toMatchObject({ error: 'PAYMENT_CONFLICT' })
  expect((await request(`/parties/10/payment-operation?kind=payment&clientRef=${input.clientRef}`, owner)).status).toBe(409)
  expect(await (await request(`/parties/21/payment-operation?kind=payment&clientRef=${input.clientRef}`, owner)).json())
    .toEqual({ transaction: null, cancelled: true })
  expect(await (await request(`/parties/21/payment-operation?kind=payment&clientRef=${input.clientRef}`, manager)).json())
    .toEqual({ transaction: null })
  expect((await request(endpoint(21), manager, 'POST', input)).status).toBe(201)

  const competing = payment(30)
  const [posted, outcome] = await Promise.all([
    request(endpoint(21), owner, 'POST', competing), cancel(21, competing.clientRef),
  ])
  expect(outcome.status).toBe(200)
  if (posted.status === 201) {
    expect(await outcome.json()).toEqual(await posted.json())
    expect((await cancel(21, competing.clientRef, manager)).status).toBe(409)
  } else {
    expect(posted.status).toBe(409)
    expect(await outcome.json()).toEqual({ transaction: null, cancelled: true })
  }
})

test('archived debt remains payable and statement watermark detects offsetting writes across pages', async () => {
  const owner = await login()
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,biz_date,created_by)
      WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<51)
      SELECT 1,21,'in','opening',1,'2026-01-02',2 FROM rows`),
    env.DB.prepare('UPDATE parties SET due=due+51 WHERE tenant_id=1 AND id=21'),
  ])
  const before = await (await request('/parties/21/statement', owner)).json<{ closingBalance: number; eventCount: number; next: string }>()
  expect(before.next).toBeTruthy()
  const posted = await request(endpoint(21), owner, 'POST', payment(1))
  expect(posted.status).toBe(201)
  const { transaction } = await posted.json<{ transaction: { id: number } }>()
  expect((await request(`${endpoint(21)}/${transaction.id}/reverse`, owner, 'POST', {
    clientRef: crypto.randomUUID(), reason: 'Fixture correction',
  })).status).toBe(201)
  const older = await request(`/parties/21/statement?before=${before.next}`, owner)
  expect(await older.json()).toMatchObject({ closingBalance: before.closingBalance, eventCount: before.eventCount + 2,
    party: { isActive: false } })
})
