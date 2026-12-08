import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
let owner: string, sales: string, other: string

async function login(identity: string, host = origin) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST', headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: identity + '@example.test', password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]
}

const saleReq = (path = '', method = 'GET', body?: object, session = owner, host = origin) =>
  exports.default.fetch(host + '/api/sales' + path, {
    method,
    headers: { Cookie: session, Origin: host, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
  ])
  owner = await login('owner')
  sales = await login('sales')
  other = await login('owner', 'http://other.localhost')
})

test('period totals cover all matching completed sales and keep salesman scope', async () => {
  const input = {
    clientRef: crypto.randomUUID(),
    lines: [{ variantId: null, name: 'Instant sale', quantity: 1000, unitPrice: 125 }],
    discount: 0, paid: 125, paymentMethod: 'cash', subtotal: 125, total: 125, due: 0,
  }
  const response = await saleReq('', 'POST', input, sales)
  expect(response.status).toBe(201)
  const { sale } = await response.json<{ sale: { id: number } }>()
  expect(await env.DB.prepare('SELECT variant_id, qty, entered_qty, cost_amount FROM invoice_items WHERE tenant_id=1 AND invoice_id=?')
    .bind(sale.id).all().then(result => result.results)).toEqual([{ variant_id: null, qty: 1000, entered_qty: 1000, cost_amount: null }])
  expect(await env.DB.prepare('SELECT count(*) AS count FROM stock_movements WHERE tenant_id=1 AND invoice_id=?')
    .bind(sale.id).first('count')).toBe(0)
  expect(await (await saleReq('', 'POST', input, sales)).json()).toMatchObject({ sale: { id: sale.id } })
  expect(await (await saleReq('/recovery?action=create&clientRef=' + input.clientRef, 'GET', undefined, sales)).json())
    .toMatchObject({ sale: { id: sale.id } })
  const otherSale = await saleReq('', 'POST', { ...input, clientRef: crypto.randomUUID() }, other, 'http://other.localhost')
  expect(otherSale.status).toBe(201)
  const ownerSale = await saleReq('', 'POST', {
    ...input, clientRef: crypto.randomUUID(), lines: [{ variantId: 1, quantity: 1000, unitPrice: 50 }],
    subtotal: 50, total: 50, paid: 50,
  })
  expect(ownerSale.status).toBe(201)
  const dashboard = await exports.default.fetch(origin + '/api/dashboard', { headers: { Cookie: owner } })
  expect(await dashboard.json()).toMatchObject({ today: { salesCount: 2, salesTotal: 175, costIncomplete: true } })

  const snapshot = async () => {
    const tables = ['invoices', 'invoice_items', 'stock_movements', 'product_variants', 'sale_receipts',
      'operation_requests', 'operation_cancellations', 'audit_logs']
    return (await env.DB.batch([
      ...tables.map(table => env.DB.prepare('SELECT * FROM ' + table + ' WHERE tenant_id=1')),
      env.DB.prepare('SELECT next_sale_no FROM tenants WHERE id=1'),
    ])).map(result => result.results)
  }
  const before = await snapshot()
  for (const amount of [0, -1, 0.5, 1_000_000_001]) {
    const invalid = await saleReq('', 'POST', {
      ...input, clientRef: crypto.randomUUID(), lines: [{ ...input.lines[0], unitPrice: amount }],
      subtotal: amount, total: amount, paid: amount,
    })
    expect(invalid.status).toBe(400)
  }
  expect(await snapshot()).toEqual(before)
  for (const range of ['today', 'week', 'month']) {
    const list = await saleReq('?range=' + range + '&after=' + sale.id)
    expect(await list.json()).toMatchObject({
      sales: [],
      totals: { count: 2, total: 175, paid: 175, due: 0, cash: 175, digital: 0 },
    })
  }
  expect(await (await saleReq('?range=month', 'GET', undefined, sales)).json()).toMatchObject({
    range: 'today',
    sales: [{ id: sale.id, firstLineName: 'Instant sale', lineCount: 1 }],
    totals: { count: 1, total: 125 },
  })
  expect((await saleReq('/' + sale.id, 'GET', undefined, other, 'http://other.localhost')).status).toBe(404)
  expect((await saleReq('?range=year')).status).toBe(400)

  const today = await env.DB.prepare('SELECT biz_date FROM invoices WHERE tenant_id=1 AND id=?')
    .bind(sale.id).first<string>('biz_date')
  expect(today).toBeTruthy()
  const date = new Date(today!)
  const dateOffset = (offset: number) => new Date(+date + offset * 86400000).toISOString().slice(0, 10)
  const saturday = dateOffset(-((date.getUTCDay() + 1) % 7))
  const monthStart = today!.slice(0, 8) + '01'
  const fixtures = [
    [today!, 75, 'void'],
    [saturday, 300, 'done'],
    [monthStart, 500, 'done'],
    [dateOffset(-32), 900, 'done'],
  ] as const
  for (const [day, amount, status] of fixtures) {
    const added = await env.DB.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,subtotal,total,paid,
      payment_method,client_ref,biz_date,created_by,status,voided_by,voided_at,void_reason)
      VALUES(1,'sale',100 + (SELECT count(*) FROM invoices WHERE tenant_id=1),?,?,?,'digital',?,?,2,?,
        CASE WHEN ?='void' THEN 2 END, CASE WHEN ?='void' THEN unixepoch() END, CASE WHEN ?='void' THEN 'Fixture' END)`)
      .bind(amount, amount, amount, crypto.randomUUID(), day, status, status, status, status).run()
    expect(added.success).toBe(true)
  }
  for (const [range, starts] of [['today', today!], ['week', saturday], ['month', monthStart]]) {
    const completed = fixtures.filter(([day, , status]) => status === 'done' && day >= starts)
    const digital = completed.reduce((total, [, amount]) => total + amount, 0)
    const list = await saleReq('?range=' + range)
    expect(await list.json()).toMatchObject({
      sales: expect.arrayContaining([
        expect.objectContaining({ status: 'void' }),
        expect.objectContaining({ firstLineName: 'Tea', lineCount: 1, total: 50 }),
        expect.objectContaining({ firstLineName: 'Instant sale', lineCount: 1, total: 125 }),
      ]),
      totals: { count: 2 + completed.length, total: 175 + digital, cash: 175, digital },
    })
    const report = await exports.default.fetch(origin + '/api/reports/summary?from=' + starts + '&to=' + today,
      { headers: { Cookie: owner } })
    expect(await report.json()).toMatchObject({ totals: { salesTotal: 175 + digital, costIncomplete: true } })
  }
})
