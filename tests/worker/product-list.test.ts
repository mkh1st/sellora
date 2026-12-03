import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Product } from '../../src/shared/products'

const host = 'http://demo.localhost'
const otherHost = 'http://other.localhost'
let owner: string
let salesman: string
let other: string

async function login(login: string, origin = host) {
  const response = await exports.default.fetch(origin + '/api/auth/login', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

function request(path = '', cookie = owner, origin = host, body?: object) {
  return exports.default.fetch(origin + '/api/products' + path, {
    method: body ? 'PATCH' : 'GET',
    headers: { Cookie: cookie, Origin: origin, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
}

type ListProduct = {
  id: number; name: string; isActive: boolean; categoryId: number | null; categoryName: string | null; revision: number
  variants: { id: number; name: string; isActive: boolean; barcode: string | null; salePrice: number; stock: number; lowStock: number }[]
}

async function list(path = '', cookie = owner, origin = host) {
  const response = await request(path, cookie, origin)
  expect(response.status).toBe(200)
  return response.json<{ products: ListProduct[]; next: number | null }>()
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES (2,'Other shop','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(tenant_id,name,login,role,password_hash) SELECT 2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,name) VALUES (100,1,'category','Fasteners'),(101,2,'category','Other stock')"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name,category_id,purchase_price,is_active) VALUES (100,1,'Brass bolt',100,55,1),(101,1,'Archived brass bolt',100,42,0),(102,2,'Other brass bolt',101,77,1)"),
    env.DB.prepare(`INSERT INTO product_variants(id,tenant_id,product_id,name,barcode,sale_price,stock,low_stock,is_active)
      VALUES (100,1,100,'Small','BOLT-001',120,1000,1000,1),(101,1,100,'Large','BOLT-002',230,8000,3000,1),
      (102,1,101,'Default','BOLT-003',500,0,500,1),(103,2,102,'Default','BOLT-001',999,0,500,1)`),
  ])
  owner = await login('owner@example.test')
  salesman = await login('sales@example.test')
  other = await login('owner@example.test', otherHost)
})

test('searches by literal name or exact barcode with category, archive and stock filters', async () => {
  expect((await list('?q=bRASS')).products.map(product => product.id)).toEqual([100, 101])
  expect((await list('?q=BOLT-001')).products.map(product => product.id)).toEqual([100])
  expect((await list('?q=BOLT-001', other, otherHost)).products.map(product => product.id)).toEqual([102])
  expect((await list('?category=100&low=1')).products).toMatchObject([{
    id: 100, name: 'Brass bolt', categoryId: 100, categoryName: 'Fasteners', revision: 0,
    variants: [{ id: 100, salePrice: 120, stock: 1000, lowStock: 1000 }, { id: 101, salePrice: 230 }],
  }])
  expect((await list('?category=101')).products).toEqual([])
  expect((await list('?q=%25')).products).toEqual([])
  for (const query of ['?category=0', '?low=maybe', '?page=0', '?after=1&page=2', '?q=' + 'a'.repeat(121)]) {
    expect((await request(query)).status).toBe(400)
  }
})

test('returns only sale fields and guards and audits the inline price change', async () => {
  const [product] = (await list('?q=BOLT-001', salesman)).products
  expect(Object.keys(product).sort()).toEqual(['categoryId', 'categoryName', 'id', 'isActive', 'name', 'revision', 'variants'])
  expect(Object.keys(product.variants[0]).sort()).toEqual(['barcode', 'id', 'isActive', 'lowStock', 'name', 'salePrice', 'stock'])
  const body = { clientRef: crypto.randomUUID(), revision: product.revision, variants: [{ id: product.variants[0].id, salePrice: 125 }] }
  expect((await request('/100', salesman, host, body)).status).toBe(403)
  expect((await request('/100', other, otherHost, body)).status).toBe(404)
  const patched = await request('/100', owner, host, body)
  expect(patched.status).toBe(200)
  const result = (await patched.json<{ product: Product }>()).product
  expect(result).toMatchObject({ revision: product.revision + 1, variants: [{ salePrice: 125, stock: 1000 }, { salePrice: 230 }] })
  expect((await request('/100', owner, host, body)).status).toBe(200)
  expect((await request('/100', owner, host, { ...body, clientRef: crypto.randomUUID() })).status).toBe(409)
  const audit = await env.DB.prepare(`SELECT data FROM audit_logs
    WHERE tenant_id=1 AND action='variant.sale_price' AND entity_id=100`).all<{ data: string }>()
  expect(audit.results.map(row => JSON.parse(row.data))).toEqual([{ from: 120, to: 125 }])
})

test('paginates a 2,000-product local catalog and finds a late name or barcode', async () => {
  await env.DB.batch([
    env.DB.prepare(`WITH RECURSIVE seed(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seed WHERE n<2000)
      INSERT INTO products(id,tenant_id,name,category_id) SELECT n+1000,1,printf('Bench pipe %04d',n),100 FROM seed`),
    env.DB.prepare(`INSERT INTO product_variants(id,tenant_id,product_id,barcode,sale_price,low_stock)
      SELECT id,tenant_id,id,printf('BENCH-%04d',id-1000),150,1000 FROM products WHERE tenant_id=1 AND id BETWEEN 1001 AND 3000`),
  ])
  const first = await list('?q=bench+pipe')
  expect(first.products).toHaveLength(50)
  expect(first.next).toBe(1050)
  const second = await list('?q=bench+pipe&after=' + first.next)
  expect(second.products.map(item => item.id)).toEqual((await list('?q=bench+pipe&page=2')).products.map(item => item.id))
  expect(second.products[0].id).toBe(1051)
  const search = async (query: string) => {
    const start = performance.now()
    const result = await list(query)
    const elapsed = performance.now() - start
    expect(result.products.map(item => item.id)).toEqual([3000])
    return elapsed
  }
  await search('?q=pipe+2000')
  await search('?q=BENCH-2000')
  const names: number[] = []
  const barcodes: number[] = []
  for (let run = 0; run < 5; run++) {
    names.push(await search('?q=pipe+2000'))
    barcodes.push(await search('?q=BENCH-2000'))
  }
  console.info('2,000-product local Workerd search peak (ms)', {
    name: Math.max(...names).toFixed(1), barcode: Math.max(...barcodes).toFixed(1),
  })
})
