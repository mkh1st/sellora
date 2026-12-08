import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'
import type { OwnDashboardData, ShopDashboardData } from '../../src/shared/reports'
import { bizDate } from '../../src/worker/lib/dates'

const origin = 'http://demo.localhost'
const today = bizDate({ timezone: 'Asia/Dhaka' })
const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)

let owner = ''
let manager = ''
let sales = ''
let admin = ''

async function login(identity: string, host = origin) {
  const response = await exports.default.fetch(host + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: host, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: identity + '@example.test', password: 'inventory-local-only' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]
}

const dashReq = (session?: string, host = origin) =>
  exports.default.fetch(host + '/api/dashboard', session ? { headers: { Cookie: session } } : undefined)

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  // Seed hand-computed dashboard scenario in tenant 1 plus shadow rows in tenant 2
  await env.DB.batch([
    // Tenant 2 shadow data on today's date (must never leak into tenant 1)
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(id,tenant_id,name,login,role,password_hash) SELECT 200,2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES(200,2,'customer','b2c','Other Cust',99999)"),
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(200,2,'sale',1,200,50000,0,50000,50000,0,'cash','done','t2-sale-1',?,200)").bind(today),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by) VALUES(200,2,'Rent','Other Rent',88888,'cash','done',?,200)").bind(today),

    // Extra variant in tenant 1 (variant 1 from seed has stock 3000, low_stock 1000, stock_value 100)
    // Variant 10: low stock (500 <= 1000), known value 200
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value,low_stock,is_active) VALUES(10,1,1,'Small',100,500,200,1000,1)"),
    // Inactive low-stock variant (must not count)
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value,low_stock,is_active) VALUES(11,1,1,'Archived',100,0,0,1000,0)"),

    // Parties in tenant 1:
    // Customer 10 (active, due 12000), Customer 11 (archived, due 3000), Supplier 12 (active, due 8500)
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,due,is_active) VALUES(10,1,'customer','b2c','Karim',12000,1),(11,1,'customer','b2b','Old Client',3000,0),(12,1,'supplier',NULL,'Dhaka Pipe',8500,1)"),

    // Tenant 1 sales:
    // Sale 1 (today, owner, cash + due, discounted: subtotal 1000, discount 100, total 900, paid 400 cash, due 500, COGS 300)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(10,1,'sale',1,10,1000,100,900,400,500,'cash','done','d-s1',?,2)").bind(today),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,10,'sale',1,'Tea Default',1000,1000,'Piece','Piece',1000,1000,1000,100,300)"),

    // Sale 2 (today, salesman id=4, digital, subtotal 600, discount 0, total 600, paid 600 digital, due 0, COGS 200)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(11,1,'sale',2,NULL,600,0,600,600,0,'digital','done','d-s2',?,4)").bind(today),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,11,'sale',1,'Tea Default',1000,1000,'Piece','Piece',1000,600,600,0,200)"),

    // Sale 3 (today, VOIDED, must be excluded!)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by,voided_by,voided_at,void_reason) VALUES(12,1,'sale',3,10,5000,0,5000,5000,0,'cash','void','d-s3',?,2,2,unixepoch(),'Test void')").bind(today),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,12,'sale',1,'Tea Default',1000,1000,'Piece','Piece',1000,5000,5000,0,2500)"),

    // Sale 4 (yesterday, salesman id=4, must be excluded from today's totals and salesman own-today recent list)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(13,1,'sale',4,NULL,2000,0,2000,2000,0,'cash','done','d-s4',?,4)").bind(yesterday),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,13,'sale',1,'Tea Default',1000,1000,'Piece','Piece',1000,2000,2000,0,700)"),

    // Expenses today: one done (350), one voided (900 -> replaced by 450), plus one yesterday (1200) -> today total = 350 + 450 = 800 (2 entries)
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by) VALUES(10,1,'Tea','Snacks',350,'cash','done',?,2)").bind(today),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by,voided_by,voided_at,void_reason) VALUES(11,1,'Misc','Wrong',900,'cash','void',?,2,2,unixepoch(),'Typo')").bind(today),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,replaces_id,biz_date,created_by) VALUES(12,1,'Misc','Fixed',450,'digital','done',11,?,2)").bind(today),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by) VALUES(13,1,'Rent','Old rent',1200,'cash','done',?,2)").bind(yesterday),

    // Due collections today: cash payment 700 + digital payment 300 - digital reversal 100 => net 900 (cash 700, digital 200)
    // Plus yesterday cash payment 5000 (excluded), supplier payment today 400 (direction='out', excluded from dueCollected)
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(10,1,10,'in','payment',700,'cash',?,2)").bind(today),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(11,1,10,'in','payment',300,'digital',?,2)").bind(today),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,reverses_id,note,biz_date,created_by) VALUES(12,1,10,'in','reversal',300,'digital',11,'Reversed',?,2)").bind(today),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(13,1,10,'in','payment',200,'digital',?,2)").bind(today),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(14,1,10,'in','payment',5000,'cash',?,2)").bind(yesterday),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(15,1,12,'out','payment',400,'cash',?,2)").bind(today),
  ])

  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  admin = await login('admin', 'http://admin.localhost')
})

test('shop_admin and manager receive exact hand-computed today totals excluding voids and yesterday', async () => {
  for (const session of [owner, manager]) {
    const res = await dashReq(session)
    expect(res.status).toBe(200)
    const body = await res.json<ShopDashboardData>()
    expect(body).toMatchObject({
      scope: 'shop',
      bizDate: today,
      today: {
        salesCount: 2,
        salesTotal: 1500,
        salesCash: 400,
        salesDigital: 600,
        salesDue: 500,
        knownCogs: 500,
        grossProfit: 1000,
        costIncomplete: false,
        unknownCostLineCount: 0,
        expensesTotal: 800,
        expensesCount: 2,
        dueCollected: 900,
        dueCollectedCash: 700,
        dueCollectedDigital: 200,
        cashIn: 1100,
        digitalIn: 800,
      },
      totals: {
        receivable: 15000,
        payable: 8500,
        lowStockCount: 1,
      },
    })
    expect(body.recentSales.map(s => s.invoiceNo)).toEqual([4, 2, 1])
    expect(body.recentSales[0].displayNo).toBe('INV-000004')
    expect(body.recentSales.some(s => s.invoiceNo === 3)).toBe(false)
  }
})

test('salesman sees only own today sales and zero profit/cost/expense/balance keys', async () => {
  const res = await dashReq(sales)
  expect(res.status).toBe(200)
  const body = await res.json<OwnDashboardData & Record<string, unknown>>()
  expect(body).toEqual({
    scope: 'own',
    bizDate: today,
    today: {
      salesCount: 1,
      salesTotal: 600,
      salesCash: 0,
      salesDigital: 600,
      salesDue: 0,
    },
    totals: {
      lowStockCount: 1,
    },
    recentSales: [
      expect.objectContaining({
        id: 11,
        invoiceNo: 2,
        displayNo: 'INV-000002',
        total: 600,
        bizDate: today,
      }),
    ],
  })
  const todayObj = body.today as Record<string, unknown>
  for (const forbidden of ['grossProfit', 'knownCogs', 'costIncomplete', 'unknownCostLineCount', 'expensesTotal', 'expensesCount', 'dueCollected', 'cashIn', 'digitalIn']) {
    expect(forbidden in todayObj).toBe(false)
  }
  const totalsObj = body.totals as Record<string, unknown>
  expect('receivable' in totalsObj).toBe(false)
  expect('payable' in totalsObj).toBe(false)
})

test('flags incomplete COGS when custom item with unknown cost is sold today', async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(14,1,'sale',5,NULL,750,0,750,750,0,'cash','done','d-s5',?,2)").bind(today),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,14,'sale',NULL,'Custom Fitting',1000,1000,'Piece','Piece',1000,750,750,0,NULL)"),
  ])

  const res = await dashReq(owner)
  expect(res.status).toBe(200)
  const body = await res.json<ShopDashboardData>()
  expect(body.today.salesCount).toBe(3)
  expect(body.today.salesTotal).toBe(2250)
  expect(body.today.knownCogs).toBe(500)
  expect(body.today.grossProfit).toBe(1750)
  expect(body.today.costIncomplete).toBe(true)
  expect(body.today.unknownCostLineCount).toBe(1)
})

test('uses each tenant configured timezone for bizDate', async () => {
  const kiritimati = bizDate({ timezone: 'Pacific/Kiritimati' })
  const niue = bizDate({ timezone: 'Pacific/Niue' })
  expect(kiritimati).not.toBe(niue)

  await env.DB.prepare("UPDATE tenants SET timezone='Pacific/Kiritimati' WHERE id=2").run()
  const otherOwner = await login('owner', 'http://other.localhost')
  const kiritimatiRes = await dashReq(otherOwner, 'http://other.localhost')
  expect(kiritimatiRes.status).toBe(200)
  const kiritimatiBody = await kiritimatiRes.json<ShopDashboardData>()
  expect(kiritimatiBody.bizDate).toBe(kiritimati)

  await env.DB.prepare("UPDATE tenants SET timezone='Pacific/Niue' WHERE id=2").run()
  const niueRes = await dashReq(otherOwner, 'http://other.localhost')
  expect(niueRes.status).toBe(200)
  const niueBody = await niueRes.json<ShopDashboardData>()
  expect(niueBody.bizDate).toBe(niue)
  expect(niueBody.bizDate).not.toBe(kiritimatiBody.bizDate)
})

test('enforces auth, role scope, and tenant status gates', async () => {
  expect((await dashReq(undefined)).status).toBe(401)
  expect((await dashReq(admin, 'http://admin.localhost')).status).toBe(403)

  // Read-only expired shop still allows GET /api/dashboard
  await env.DB.prepare("UPDATE tenants SET subscription_end='2020-01-01' WHERE id=1").run()
  const readOnlyRes = await dashReq(owner)
  expect(readOnlyRes.status).toBe(200)

  // Suspended shop denies GET /api/dashboard with 403 TENANT_SUSPENDED
  await env.DB.prepare("UPDATE tenants SET status='suspended' WHERE id=1").run()
  const suspendedRes = await dashReq(owner)
  expect(suspendedRes.status).toBe(403)
  expect(await suspendedRes.json()).toMatchObject({ error: 'TENANT_SUSPENDED' })
})
