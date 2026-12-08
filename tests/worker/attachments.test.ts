import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'

const origin = 'http://demo.localhost'
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRkQAAAAASUVORK5CYII='), x => x.charCodeAt(0))
let cookie: string
let saleId: number
const request = (path: string, body?: object | Uint8Array<ArrayBuffer>, contentType = 'application/json', ref?: string,
  session = cookie, host = origin) =>
  exports.default.fetch(host + '/api/sales' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: session, Origin: host, 'Content-Type': contentType, ...(ref && { 'X-Client-Ref': ref }) },
    body: body instanceof Uint8Array ? body : body && JSON.stringify(body),
  })

async function signIn(identity: string, host = origin) {
  const login = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST', headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: identity + '@example.test', password: 'inventory-local-only' }),
  })
  expect(login.status).toBe(200)
  return login.headers.get('set-cookie')!.split(';')[0]
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  cookie = await signIn('owner')
  const response = await request('', {
    clientRef: crypto.randomUUID(), lines: [{ variantId: null, name: 'Receipt', quantity: 1000, unitPrice: 100 }],
    discount: 0, subtotal: 100, total: 100, paid: 100, due: 0, paymentMethod: 'cash',
  })
  expect(response.status).toBe(201)
  saleId = (await response.json<{ sale: { id: number } }>()).sale.id
})

test('private photo replay, two-slot race, invalid input and soft removal', async () => {
  const path = '/' + saleId + '/attachments'
  const ref = crypto.randomUUID()
  const upload = (key = crypto.randomUUID()) => request(path, png, 'image/png', key)
  expect((await request(path, new Uint8Array(102401), 'image/png', crypto.randomUUID())).status).toBe(413)
  expect((await request(path, new Uint8Array([1, 2, 3]), 'image/png', crypto.randomUUID())).status).toBe(400)
  expect((await request(path, png, 'image/jpeg', crypto.randomUUID())).status).toBe(400)
  expect((await env.BUCKET.list()).objects).toHaveLength(0)
  const first = await upload(ref)
  expect(first.status).toBe(201)
  const result = await first.json<{ attachment: { id: number } }>()
  expect(await (await upload(ref)).json()).toEqual(result)
  const races = await Promise.all([upload(), upload()])
  expect(races.map(r => r.status).sort()).toEqual([201, 409])
  expect((await env.BUCKET.list({ prefix: 'tenants/1/sales/' })).objects).toHaveLength(2)
  const read = await request(path + '/' + result.attachment.id)
  expect(read.status).toBe(200)
  expect(read.headers.get('Content-Type')).toBe('image/png')
  expect(new Uint8Array(await read.arrayBuffer())).toEqual(png)
  expect((await request(path + '/' + result.attachment.id + '/remove', { reason: 'Wrong receipt' })).status).toBe(200)
  expect((await request(path + '/' + result.attachment.id + '/remove', { reason: 'Wrong receipt' })).status).toBe(200)
  expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_logs WHERE tenant_id=1 AND action='sale.attachment.remove' AND entity_id=?")
    .bind(result.attachment.id).first('n')).toBe(1)
  expect((await request(path + '/' + result.attachment.id)).status).toBe(404)
  expect((await upload()).status).toBe(201)
})

test('photos follow tenant, salesperson and void visibility rules', async () => {
  const salesman = await signIn('sales')
  const input = {
    clientRef: crypto.randomUUID(), lines: [{ variantId: null, name: 'Own receipt', quantity: 1000, unitPrice: 100 }],
    discount: 0, subtotal: 100, total: 100, paid: 100, due: 0, paymentMethod: 'cash',
  }
  const created = await request('', input, 'application/json', undefined, salesman)
  expect(created.status).toBe(201)
  const id = (await created.json<{ sale: { id: number } }>()).sale.id
  const path = '/' + id + '/attachments'
  expect((await request('/' + saleId + '/attachments', png, 'image/png', crypto.randomUUID(), salesman)).status).toBe(404)
  const upload = await request(path, png, 'image/png', crypto.randomUUID(), salesman)
  expect(upload.status).toBe(201)
  const aid = (await upload.json<{ attachment: { id: number } }>()).attachment.id
  const file = path + '/' + aid
  expect((await request(file, undefined, undefined, undefined, '')).status).toBe(401)
  await env.DB.prepare("UPDATE invoices SET biz_date=date(biz_date,'-1 day') WHERE tenant_id=1 AND id=?").bind(id).run()
  expect((await request(file, undefined, undefined, undefined, salesman)).status).toBe(404)
  expect((await request(path, png, 'image/png', crypto.randomUUID(), salesman)).status).toBe(404)
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
  ])
  const otherHost = 'http://other.localhost'
  expect((await request(file, undefined, undefined, undefined, await signIn('owner', otherHost), otherHost)).status).toBe(404)
  await env.DB.prepare("UPDATE invoices SET status='void',voided_by=2,voided_at=unixepoch(),void_reason='Fixture' WHERE tenant_id=1 AND id=?")
    .bind(id).run()
  expect((await request(path, png, 'image/png', crypto.randomUUID())).status).toBe(409)
  expect((await request(file)).status).toBe(200)
})

test('rate-limits valid uploads before writing their object', async () => {
  await env.DB.prepare(`INSERT INTO sale_photo_upload_windows(tenant_id,user_id,minute,attempts)
    VALUES(1,2,unixepoch()/60,20)
    ON CONFLICT(tenant_id,user_id) DO UPDATE SET minute=excluded.minute,attempts=excluded.attempts`).run()
  const before = (await env.BUCKET.list()).objects.length
  expect((await request('/' + saleId + '/attachments', png, 'image/png', crypto.randomUUID())).status).toBe(429)
  expect((await env.BUCKET.list()).objects).toHaveLength(before)
})
