import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'

const owner = 'owner@example.test'
const origin = 'http://demo.localhost'
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH1sAAAAASUVORK5CYII='

async function cookieFor(login: string, host = origin, shopCode?: string) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: host },
    body: JSON.stringify({ login, password: 'inventory-local-only', shopCode }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

const read = (cookie: string, host = origin) => exports.default.fetch(host + '/api/settings', { headers: { Cookie: cookie } })
function patch(cookie: string, body: object, requestOrigin: string | null = origin, host = origin) {
  return exports.default.fetch(host + '/api/settings', {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', ...(requestOrigin && { Origin: requestOrigin }) },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants (id, shop_name, subdomain, subscription_end) VALUES (2, 'Other Shop', 'other', '2099-01-01')"),
    env.DB.prepare(`INSERT INTO users (tenant_id, name, login, password_hash, role)
      SELECT 2, 'Other Owner', login, password_hash, role FROM users WHERE id = 2`),
  ])
})

test('reads explicit fields and saves partial settings only for the session tenant', async () => {
  const host = 'http://app.localhost'
  const cookie = await cookieFor(owner, host, 'demo')
  const initial = await read(cookie, host)
  expect(initial.status).toBe(200)
  const original = (await initial.json<{ settings: Record<string, unknown> }>()).settings
  expect(Object.keys(original).sort()).toEqual([
    'address', 'allowNegativeStock', 'invoiceFooter', 'invoicePrefix', 'invoiceTemplate', 'locale', 'logo',
    'mobile', 'receiptSize', 'shopName', 'timezone',
  ])
  expect(original.shopName).toBe('Demo Shop')

  const changed = {
    shopName: '  Riverside Shop  ',
    address: 'Market Lane', mobile: '+8801712345678', receiptSize: '58mm',
    invoiceTemplate: 'compact', invoicePrefix: 'POS-1', invoiceFooter: 'Come again',
    timezone: 'Asia/Kathmandu', locale: 'en', allowNegativeStock: false, logo: tinyPng,
  }
  const updated = await patch(cookie, changed, host, host)
  expect(updated.status).toBe(200)
  expect(await updated.json()).toEqual({ settings: { ...changed, shopName: 'Riverside Shop' } })
  expect(await (await read(cookie, host)).json()).toEqual({ settings: { ...changed, shopName: 'Riverside Shop' } })
  const other = await cookieFor(owner, host, 'other')
  expect((await (await read(other, host)).json<{ settings: { shopName: string } }>()).settings.shopName).toBe('Other Shop')
  expect((await read(cookie, 'http://other.localhost')).status).toBe(401)
  expect((await patch(cookie, { logo: null, address: null }, host, host)).status).toBe(200)
  expect(await env.DB.prepare('SELECT logo, address, mobile FROM tenants WHERE id=1').first()).toEqual({
    logo: null, address: null, mobile: changed.mobile,
  })
})

test('rejects unsupported input, origins and protected fields without changing the tenant row', async () => {
  const cookie = await cookieFor(owner)
  const snapshot = () => env.DB.prepare('SELECT * FROM tenants WHERE id=1').first()
  const before = await snapshot()
  const png = atob(tinyPng.split(',')[1])
  const oversizedDimensions = 'data:image/png;base64,' + btoa(png.slice(0, 16) + '\x00\x00\x01\x01' + png.slice(20))
  const missingPixels = 'data:image/png;base64,' + btoa(png.slice(0, 33) + png.slice(-12))
  for (const invalid of [
    {}, { tenantId: 2 }, { status: 'suspended' }, { subscriptionEnd: '2099-01-01' }, { subdomain: 'other' },
    { timezone: 'Mars/Olympus' }, { receiptSize: '100mm' }, { allowNegativeStock: 1 },
    { logo: 'data:image/svg+xml;base64,PHN2Zz4=' }, { logo: 'data:image/png;base64,AAAA' },
    { logo: tinyPng + '\n' }, { logo: oversizedDimensions }, { logo: missingPixels },
    { logo: 'data:image/png;base64,' + 'A'.repeat(41_000) },
  ]) {
    expect((await patch(cookie, invalid)).status).toBe(400)
    expect(await snapshot()).toEqual(before)
  }
  for (const denied of [null, 'http://app.localhost', 'null']) {
    expect((await patch(cookie, { shopName: 'Changed' }, denied)).status).toBe(403)
    expect(await snapshot()).toEqual(before)
  }
})

test('denies manager and salesman reads and writes and respects the subscription gate', async () => {
  for (const role of ['manager', 'sales']) {
    const cookie = await cookieFor(`${role}@example.test`)
    expect((await read(cookie)).status).toBe(403)
    expect((await patch(cookie, { shopName: 'Denied' })).status).toBe(403)
  }
  const cookie = await cookieFor(owner, 'http://other.localhost')
  await env.DB.prepare("UPDATE tenants SET subscription_end = '2020-01-01' WHERE id = 2").run()
  expect((await read(cookie, 'http://other.localhost')).status).toBe(200)
  expect((await patch(cookie, { shopName: 'Expired' }, 'http://other.localhost', 'http://other.localhost')).status).toBe(402)
  expect(await env.DB.prepare('SELECT shop_name FROM tenants WHERE id=2').first('shop_name')).toBe('Other Shop')
})
