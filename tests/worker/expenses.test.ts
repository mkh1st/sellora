import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'
import { bizDate } from '../../src/worker/lib/dates'

const origin = 'http://demo.localhost'
const day = bizDate({ timezone: 'Asia/Dhaka' })

function request(path: string, cookie?: string, method = 'GET', body?: object, from = origin) {
  return exports.default.fetch(origin + '/api' + path, {
    method,
    headers: { Origin: from, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
}

async function login(account: string) {
  const response = await request('/auth/login', undefined, 'POST', {
    login: account + '@example.test', password: 'inventory-local-only',
  })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

function expense(title = 'Delivery fees') {
  return { title, category: 'Transport', amount: 25005, paymentMethod: 'digital', clientRef: crypto.randomUUID() }
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(id,tenant_id,role,name,login,password_hash) SELECT 900,2,role,name,login,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,title,amount,biz_date,created_by) VALUES (900,2,'Private cost',99999,'2026-03-15',900)"),
  ])
})

test('add-only salesman creates and resolves their own expense without listing records', async () => {
  const sales = await login('sales')
  const owner = await login('owner')
  const input = expense()
  const both = await Promise.all([request('/expenses', sales, 'POST', input), request('/expenses', sales, 'POST', input)])
  expect(both.map(response => response.status).sort()).toEqual([200, 201])
  const saved = await both[0].json<{ id: number }>()
  expect(await both[1].json()).toEqual(saved)
  expect(Object.keys(saved)).toEqual(['id'])
  expect((await request('/expenses', sales)).status).toBe(403)
  expect((await request('/expenses/pending?action=create&clientRef=' + input.clientRef, owner)).status).toBe(404)
  expect(await (await request('/expenses/pending?action=create&clientRef=' + input.clientRef, sales)).json()).toEqual(saved)
  expect((await request('/expenses', owner, 'POST', input)).status).toBe(409)
  expect((await request('/expenses', sales, 'POST', { ...input, amount: 1 })).status).toBe(409)
  expect((await request('/expenses/' + saved.id + '/void', sales, 'POST', { reason: 'Duplicate', clientRef: crypto.randomUUID() })).status).toBe(403)
  expect(await env.DB.prepare('SELECT biz_date FROM expenses WHERE tenant_id=1 AND id=?').bind(saved.id).first('biz_date')).toBe(day)
})

test('daily totals and monthly history reflect corrections and voids, with tenant isolation', async () => {
  const owner = await login('owner')
  const input = expense('Local expense')
  const original = await (await request('/expenses', owner, 'POST', input)).json<{ id: number }>()
  const correction = { ...expense('Updated expense'), amount: 1210, reason: 'Wrong value' }
  const responses = await Promise.all([1, 2].map(() => request('/expenses/' + original.id, owner, 'PATCH', correction)))
  expect(responses.map(response => response.status).sort()).toEqual([200, 201])
  const replacement = await responses[0].json<{ id: number }>()
  expect(await env.DB.prepare('SELECT status, replaces_id AS replaces FROM expenses WHERE tenant_id=1 AND id=?').bind(replacement.id).first())
    .toEqual({ status: 'done', replaces: original.id })
  const list = await (await request('/expenses?date=' + day, owner)).json<{ total: number; expenses: { id: number; amount: number; status: string }[] }>()
  expect(list.expenses).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: original.id, status: 'void' }),
    expect.objectContaining({ id: replacement.id, status: 'done' }),
  ]))
  expect(list.total).toBe(list.expenses.filter(row => row.status === 'done').reduce((sum, row) => sum + row.amount, 0))
  expect((await request('/expenses?date=2026-03', owner)).status).toBe(200)
  expect(await (await request('/expenses?date=2026-03-15', owner)).json()).toMatchObject({ total: 0, expenses: [] })
  expect((await request('/expenses/900', owner, 'PATCH', { ...correction, clientRef: crypto.randomUUID() })).status).toBe(404)
  const historical = await (await request('/expenses', owner, 'POST', { ...expense('Historical'), bizDate: '2026-03-15' })).json<{ id: number }>()
  expect((await request('/expenses/' + historical.id, owner, 'PATCH', { ...correction, clientRef: crypto.randomUUID() })).status).toBe(409)
  const voidBody = { reason: 'Duplicate charge', clientRef: crypto.randomUUID() }
  expect((await request('/expenses/' + historical.id + '/void', owner, 'POST', voidBody)).status).toBe(200)
  expect((await request('/expenses/' + historical.id + '/void', owner, 'POST', voidBody)).status).toBe(200)
  expect(await (await request('/expenses?date=2026-03-15', owner)).json()).toMatchObject({ total: 0, expenses: [{ status: 'void' }] })
})

test('invalid requests and an interrupted correction leave expense, audit and replay unchanged', async () => {
  const owner = await login('owner')
  expect((await request('/expenses', owner, 'POST', { ...expense(), amount: 0.5 })).status).toBe(400)
  expect((await request('/expenses', owner, 'POST', { ...expense(), bizDate: '2026-02-30' })).status).toBe(400)
  expect((await request('/expenses', owner, 'POST', expense(), 'http://other.localhost')).status).toBe(403)
  const { id } = await (await request('/expenses', owner, 'POST', expense())).json<{ id: number }>()
  const body = { ...expense('Rollback test'), reason: 'Wrong amount' }
  await env.DB.prepare("CREATE TRIGGER reject_expense_audit BEFORE INSERT ON audit_logs WHEN NEW.action='expense.correct' BEGIN SELECT RAISE(ABORT,'audit fixture'); END").run()
  try {
    expect((await request('/expenses/' + id, owner, 'PATCH', body)).status).toBe(500)
    expect(await env.DB.prepare('SELECT status FROM expenses WHERE tenant_id=1 AND id=?').bind(id).first('status')).toBe('done')
    expect(await env.DB.prepare('SELECT id FROM expenses WHERE tenant_id=1 AND replaces_id=?').bind(id).first()).toBeNull()
    expect(await env.DB.prepare('SELECT result_id FROM operation_requests WHERE tenant_id=1 AND client_ref=?').bind(body.clientRef).first()).toBeNull()
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_expense_audit').run()
  }
  expect((await request('/expenses/' + id, owner, 'PATCH', body)).status).toBe(201)
})

test('closing a pending expense checks the winning result and prevents late writes', async () => {
  const owner = await login('owner')
  const sales = await login('sales')
  const pending = expense('Closed transport cost')
  const close = { action: 'create', clientRef: pending.clientRef }
  const response = await request('/expenses/close', owner, 'POST', close)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ state: 'closed' })
  expect(await (await request('/expenses/pending?action=create&clientRef=' + pending.clientRef, owner)).json())
    .toEqual({ id: null, closed: true })
  expect((await request('/expenses', owner, 'POST', pending)).status).toBe(409)
  expect(await env.DB.prepare('SELECT id FROM expenses WHERE tenant_id=1 AND title=?').bind(pending.title).first()).toBeNull()
  expect((await request('/expenses', sales, 'POST', pending)).status).toBe(201)
  expect((await request('/expenses/close', owner, 'POST', close)).status).toBe(409)
  expect(await (await request('/expenses/close', sales, 'POST', close)).json())
    .toEqual({ state: 'committed', id: expect.any(Number) })
})

test('khata ranges match reports, split cash, and force a salesman to their own today', async () => {
  const owner = await login('owner')
  const sales = await login('sales')
  const date = new Date(day)
  const offset = (days: number) => new Date(+date + days * 86400000).toISOString().slice(0, 10)
  const starts = { today: day, week: offset(-((date.getUTCDay() + 1) % 7)), month: day.slice(0, 8) + '01' }
  const read = async (range: string, cookie = owner) => {
    const response = await request('/expenses?range=' + range, cookie)
    expect(response.status).toBe(200)
    return response.json<{ range: string; through: string; total: number; cash: number; categories: string[]; expenses: { title: string }[] }>()
  }
  const before = { today: await read('today'), week: await read('week'), month: await read('month') }
  const rows = [[day, 100, 'cash'], [starts.week, 200, 'digital'], [starts.month, 400, 'cash'], [offset(-40), 800, 'cash'], [offset(1), 1600, 'cash']] as const
  for (const [bizDate, amount, paymentMethod] of rows) {
    expect((await request('/expenses', owner, 'POST', { ...expense('Ranged'), bizDate, amount, paymentMethod })).status).toBe(201)
  }
  for (const range of ['today', 'week', 'month'] as const) {
    const added = rows.filter(([bizDate]) => bizDate >= starts[range] && bizDate <= day)
    const sum = (list: typeof added) => list.reduce((total, [, amount]) => total + amount, 0)
    const page = await read(range)
    expect(page).toMatchObject({
      range, through: day, total: before[range].total + sum(added),
      cash: before[range].cash + sum(added.filter(([, , method]) => method === 'cash')),
    })
    const report = await request('/reports/summary?from=' + starts[range] + '&to=' + day, owner)
    expect(await report.json()).toMatchObject({ totals: { expensesTotal: page.total } })
  }

  const mine = { ...expense('Salesman tea'), category: 'Salesman only', amount: 55, paymentMethod: 'cash' }
  expect((await request('/expenses', sales, 'POST', mine)).status).toBe(201)
  expect((await request('/expenses', sales, 'POST', mine)).status).toBe(200)
  const own = await read('month', sales)
  expect(own.range).toBe('today')
  expect(own.expenses.filter(row => row.title === 'Salesman tea')).toHaveLength(1)
  expect(own.expenses.some(row => row.title === 'Ranged')).toBe(false)
  expect(own.categories).not.toContain('General')
  const ownSum = await env.DB.prepare(`SELECT sum(amount) AS n FROM expenses WHERE tenant_id=1 AND status='done'
    AND biz_date=? AND created_by=(SELECT id FROM users WHERE tenant_id=1 AND login='sales@example.test')`).bind(day).first('n')
  expect(own.total).toBe(ownSum)

  expect((await request('/expenses?range=year', owner)).status).toBe(400)
  expect((await request('/expenses?range=today&date=' + day, owner)).status).toBe(400)
  expect((await request('/expenses?date=' + day, sales)).status).toBe(403)
  expect((await request('/expenses?range=today')).status).toBe(401)
})

test('expense receipt photo stays private and a retry keeps one copy', async () => {
  const owner = await login('owner')
  const sales = await login('sales')
  const created = await request('/expenses', owner, 'POST', expense('Expense with receipt'))
  const { id } = await created.json<{ id: number }>()
  const path = '/expenses/' + id + '/photo'
  const image = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRkQAAAAASUVORK5CYII='), byte => byte.charCodeAt(0))
  const upload = (cookie: string, body = image, from = origin) => exports.default.fetch(origin + '/api' + path, {
    method: 'POST', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'image/png' }, body,
  })
  expect((await upload(owner, image, 'http://other.localhost')).status).toBe(403)
  expect((await upload(sales)).status).toBe(404)
  expect((await upload(owner, new Uint8Array(102401))).status).toBe(413)
  expect((await upload(owner, new Uint8Array([1, 2, 3]))).status).toBe(400)
  expect((await upload(owner)).status).toBe(201)
  expect((await upload(owner)).status).toBe(200)
  expect((await request(path, sales)).status).toBe(404)
  const photo = await request(path, owner)
  expect(photo.headers.get('Cache-Control')).toBe('private, no-store')
  expect(new Uint8Array(await photo.arrayBuffer())).toEqual(image)
  expect((await env.BUCKET.list({ prefix: 'tenants/1/expenses/' + id + '/' })).objects).toHaveLength(1)
  const page = await (await request('/expenses?range=today', owner)).json<{ expenses: { id: number; hasPhoto: boolean }[] }>()
  expect(page.expenses).toContainEqual(expect.objectContaining({ id, hasPhoto: true }))
})
