import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
function request(path: string, cookie?: string, method = 'GET', body?: object, from = origin) {
  return exports.default.fetch(origin + '/api' + path, {
    method,
    headers: { Origin: from, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
}

async function login(account: string) {
  const response = await request('/auth/login', undefined, 'POST', {
    login: `${account}@example.test`, password: 'inventory-local-only',
  })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

const customer = () => ({
  type: 'customer', customerCategory: 'b2b', name: 'River Traders',
  mobile: '01700000000', address: 'Market Road', openingDue: 12005, clientRef: crypto.randomUUID(),
})

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name) VALUES (900,2,'customer','b2c','Private Other')"),
  ])
})

test('party creation, opening entry and replay reconcile with invoices and payments', async () => {
  const owner = await login('owner')
  const input = customer()
  const results = await Promise.all([
    request('/parties', owner, 'POST', input),
    request('/parties', owner, 'POST', input),
  ])
  expect(results.map(response => response.status).sort()).toEqual([200, 201])
  const { party } = await results[0].json<{ party: { id: number; due: number } }>()
  expect(await results[1].json()).toMatchObject({ party })
  expect(party.due).toBe(12005)
  expect(await env.DB.prepare("SELECT direction, amount, payment_method FROM due_transactions WHERE tenant_id=1 AND party_id=? AND kind='opening'")
    .bind(party.id).all()).toMatchObject({ results: [{ direction: 'in', amount: 12005, payment_method: null }] })
  expect((await request(`/parties/creation?type=customer&clientRef=${input.clientRef}`, owner)).status).toBe(200)
  expect((await request('/parties', owner, 'POST', { ...input, openingDue: 1 })).status).toBe(409)
  expect((await request('/parties', await login('manager'), 'POST', input)).status).toBe(409)

  await env.DB.batch([
    env.DB.prepare(`INSERT INTO invoices
      (tenant_id,type,invoice_no,party_id,subtotal,total,due,client_ref,biz_date,created_by)
      VALUES (1,'sale',42,?,2000,2000,2000,'party-test-invoice','2026-12-02',2)`).bind(party.id),
    env.DB.prepare(`INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by)
      VALUES (1,?,'in','payment',500,'cash','2026-12-02',2)`).bind(party.id),
    env.DB.prepare(`INSERT INTO due_allocations(tenant_id,party_id,payment_id,amount,opening_id)
      SELECT 1, ?, last_insert_rowid(), 500, id FROM due_transactions WHERE tenant_id=1 AND party_id=? AND kind='opening'`).bind(party.id, party.id),
    env.DB.prepare('UPDATE parties SET due=due+2000-500 WHERE tenant_id=1 AND id=?').bind(party.id),
  ])
  const reconciled = await env.DB.prepare(`SELECT (
    SELECT sum(due) FROM invoices WHERE tenant_id=1 AND party_id=? AND status='done'
  ) + sum(CASE kind WHEN 'payment' THEN -amount ELSE amount END) AS due
  FROM due_transactions WHERE tenant_id=1 AND party_id=?`).bind(party.id, party.id).first('due')
  expect(reconciled).toBe(13505)
  expect(await (await request(`/parties/${party.id}`, owner)).json()).toMatchObject({ party: { due: reconciled } })
})

test('ledger failure rolls back the party and replay key, and retries can succeed', async () => {
  const owner = await login('owner')
  const input = { ...customer(), type: 'supplier', customerCategory: null, name: 'Retry Supplier' }
  await env.DB.prepare(`CREATE TRIGGER reject_opening BEFORE INSERT ON due_transactions
    WHEN NEW.kind = 'opening' BEGIN SELECT RAISE(ABORT, 'fixture opening failure'); END`).run()
  try {
    expect((await request('/parties', owner, 'POST', input)).status).toBe(500)
    expect(await env.DB.prepare("SELECT id FROM parties WHERE tenant_id=1 AND name='Retry Supplier'").first()).toBeNull()
    expect(await env.DB.prepare('SELECT result_id FROM operation_requests WHERE tenant_id=1 AND client_ref=?')
      .bind(input.clientRef).first()).toBeNull()
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_opening').run()
  }
  expect((await request('/parties', owner, 'POST', input)).status).toBe(201)
  expect(await env.DB.prepare("SELECT direction FROM due_transactions WHERE tenant_id=1 AND party_type='supplier'").first('direction')).toBe('out')
})

test('permissions, origin, filters, duplicates and archived details stay scoped', async () => {
  const owner = await login('owner')
  const sales = await login('sales')
  const input = { ...customer(), name: 'Shared Phone', openingDue: 0 }
  expect((await request('/parties', owner, 'POST', { ...input, openingDue: 1.5 })).status).toBe(400)
  expect((await request('/parties', owner, 'POST', { ...input, tenantId: 2 })).status).toBe(400)
  expect((await request('/parties', sales, 'POST', input, 'http://other.localhost')).status).toBe(403)
  expect((await request('/parties?type=supplier', sales)).status).toBe(403)
  expect((await request('/parties', sales, 'POST', { ...input, type: 'supplier', customerCategory: null })).status).toBe(403)
  expect((await request('/parties', sales, 'POST', { ...input, openingDue: 1 })).status).toBe(403)
  expect((await request('/parties/900', owner)).status).toBe(404)
  expect((await request('/parties/900', owner, 'PATCH', { name: 'Cross tenant' })).status).toBe(404)
  expect((await request('/parties/900', owner, 'DELETE')).status).toBe(404)
  const result = await request('/parties', sales, 'POST', input)
  expect(result.status).toBe(201)
  const { party } = await result.json<{ party: { id: number } }>()
  const duplicate = await request('/parties', sales, 'POST', { ...input, clientRef: crypto.randomUUID() })
  expect(duplicate.status).toBe(201)
  expect(await duplicate.json()).toMatchObject({ duplicateMobile: true })
  expect((await request(`/parties/${party.id}`, sales, 'PATCH', { name: 'No permission' })).status).toBe(403)
  expect((await request(`/parties/${party.id}`, owner, 'PATCH', { due: 5 })).status).toBe(400)
  expect((await request(`/parties/${party.id}`, owner, 'PATCH', { name: 'New name', mobile: null })).status).toBe(200)
  expect(await (await request('/parties?q=Shared%20Phone&hasDue=true', owner)).json()).toMatchObject({ parties: [] })
  expect(await (await request('/parties?q=01700000000', owner)).json()).toMatchObject({
    parties: expect.arrayContaining([expect.objectContaining({ name: 'Shared Phone' })]),
  })
  expect((await request(`/parties/${party.id}`, owner, 'DELETE')).status).toBe(204)
  expect(await (await request('/parties?q=New%20name', owner)).json()).toMatchObject({ parties: [] })
  expect(await (await request(`/parties/${party.id}`, owner)).json()).toMatchObject({ party: { isActive: false } })
  expect(await (await request('/parties?q=New%20name&status=archived', owner)).json()).toMatchObject({
    parties: [expect.objectContaining({ isActive: false })],
  })
})
