import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, expect, test } from 'vitest'
import type {
  DueReportResponse,
  ReportSummaryResponse,
  StockValueResponse,
  TopProductsResponse,
} from '../../src/shared/reports'
import { bizDate } from '../../src/worker/lib/dates'

const origin = 'http://demo.localhost'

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

const reportReq = (path: string, session?: string, host = origin) =>
  exports.default.fetch(host + '/api/reports' + path, session ? { headers: { Cookie: session } } : undefined)

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_SEED, 'test_seed_migrations')
  await env.DB.batch([
    // Tenant 2 shadow data on identical golden dates (must never leak into tenant 1)
    env.DB.prepare("INSERT INTO tenants(id,shop_name,subdomain,subscription_end) VALUES(2,'Other','other','2099-01-01')"),
    env.DB.prepare("INSERT INTO users(id,tenant_id,name,login,role,password_hash) SELECT 200,2,name,login,role,password_hash FROM users WHERE id=2"),
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,name) VALUES(200,2,'unit','Piece')"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name,sale_unit_id,purchase_unit_id,unit_rate) VALUES(200,2,'Other Item',200,200,1000)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value,low_stock) VALUES(200,2,200,'Default',500,2000,99999,1000)"),
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES(200,2,'customer','b2c','Other Cust',77777)"),
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(200,2,'sale',1,200,50000,0,50000,50000,0,'cash','done','t2-r-1','2026-01-15',200)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(2,200,'sale',200,'Other Item',1000,1000,'Piece','Piece',1000,50000,50000,0,20000)"),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by) VALUES(200,2,'Rent','Other Rent',99999,'cash','done','2026-01-15',200)"),
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,note,biz_date,created_by) VALUES(2,200,'damage',-1000,-99999,'Other damage','2026-02-05',200)"),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(200,2,200,'in','payment',99999,'cash','2026-01-15',200)"),

    // Tenant 1 catalog & golden products
    env.DB.prepare("INSERT INTO catalog_items(id,tenant_id,type,name) VALUES(30,1,'category','Sanitary')"),
    env.DB.prepare("INSERT INTO products(id,tenant_id,name,category_id,sale_unit_id,purchase_unit_id,unit_rate) VALUES(30,1,'Boxed Bolt',30,2,3,3000),(31,1,'Pipe Elbow',30,2,2,1000),(32,1,'Unknown Valve',NULL,2,2,1000)"),
    env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value,low_stock) VALUES(30,1,30,'Default',100,0,0,1000),(31,1,31,'Default',500,1000,500,2000),(32,1,32,'Default',300,1500,NULL,5000)"),

    // Parties: customer 30 (name triggers CSV formula guard), archived customer 31, supplier 32 (formula name)
    env.DB.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name,mobile,due,is_active) VALUES(30,1,'customer','b2c','=EvilCust','01700000001',500,1),(31,1,'customer','b2b',' +Old Client','01700000002',1500,0),(32,1,'supplier',NULL,'@BadSupplier','01700000003',1000,1)"),

    // Opening due on 2025-12-31
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,biz_date,created_by) VALUES(30,1,30,'in','opening',500,'2025-12-31',2),(31,1,31,'in','opening',1500,'2025-12-31',2)"),

    // Purchase P1 on 2025-12-31: 1 Box (3000 q3) net 100 (subtotal 120, discount 20, total 100, paid 100 cash)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(30,1,'purchase',1,NULL,120,20,100,100,0,'cash','done','r-p1','2025-12-31',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,30,'purchase',30,'Boxed Bolt',3000,1000,'Box','Piece',3000,120,120,20,100)"),

    // Sale S1 on 2025-12-31: Variant 30 (1pc @100, discount 10, COGS 33) + Custom '=CustomItem' (1pc @200, discount 20, COGS NULL)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(31,1,'sale',1,30,300,30,270,70,200,'cash','done','r-s1','2025-12-31',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,31,'sale',30,'Boxed Bolt',1000,1000,'Piece','Piece',1000,100,100,10,33),(1,31,'sale',NULL,'=CustomItem',1000,1000,'Piece','Piece',1000,200,200,20,NULL)"),

    // Sale S2 on 2026-01-15: Variant 30 (1pc @100, COGS 34), digital
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(32,1,'sale',2,NULL,100,0,100,100,0,'digital','done','r-s2','2026-01-15',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,32,'sale',30,'Boxed Bolt',1000,1000,'Piece','Piece',1000,100,100,0,34)"),

    // Sale S4 on 2026-01-15 (oversell Variant 31: 1pc @500, COGS NULL)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(33,1,'sale',3,NULL,500,0,500,500,0,'cash','done','r-s4','2026-01-15',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,33,'sale',31,'Pipe Elbow',1000,1000,'Piece','Piece',1000,500,500,0,NULL)"),

    // Purchase P2 on 2026-01-15 (deficit recovery Variant 31: 3pcs for 1500, paid 100 digital, due 1400)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(34,1,'purchase',2,32,1500,0,1500,100,1400,'digital','done','r-p2','2026-01-15',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,34,'purchase',31,'Pipe Elbow',3000,3000,'Piece','Piece',1000,500,1500,0,1500)"),

    // Sale S3 on 2026-01-20: Variant 30 (final 1pc @100, COGS 33), cash
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by) VALUES(35,1,'sale',4,NULL,100,0,100,100,0,'cash','done','r-s3','2026-01-20',2)"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,35,'sale',30,'Boxed Bolt',1000,1000,'Piece','Piece',1000,100,100,0,33)"),

    // Voided sale & voided purchase on 2026-01-20 (must be excluded everywhere!)
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by,voided_by,voided_at,void_reason) VALUES(36,1,'sale',5,NULL,9000,0,9000,9000,0,'cash','void','r-vs','2026-01-20',2,2,unixepoch(),'Void sale')"),
    env.DB.prepare("INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount) VALUES(1,36,'sale',30,'Boxed Bolt',1000,1000,'Piece','Piece',1000,9000,9000,0,3000)"),
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by,voided_by,voided_at,void_reason) VALUES(37,1,'purchase',3,NULL,8000,0,8000,8000,0,'cash','void','r-vp','2026-01-20',2,2,unixepoch(),'Void purchase')"),

    // Expenses across golden dates (+ voided expense on 2026-01-15)
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by) VALUES(30,1,'Tea','Day0 Tea',100,'cash','done','2025-12-31',2),(31,1,'Power','Bill',250,'digital','done','2026-01-15',2),(33,1,'Rent','Feb Rent',400,'cash','done','2026-02-05',2)"),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by,voided_by,voided_at,void_reason) VALUES(32,1,'Misc','Void Exp',999,'cash','void','2026-01-15',2,2,unixepoch(),'Voided')"),

    // Damage & loss on 2026-02-05 (one known 500, one unknown NULL)
    env.DB.prepare("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,note,biz_date,created_by) VALUES(1,31,'damage',-1000,-500,'Cracked','2026-02-05',2),(1,32,'loss',-500,NULL,'Lost','2026-02-05',2)"),

    // Due payments & reversal across 2026-01-15, 2026-01-20, 2026-02-05
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES(32,1,30,'in','payment',300,'cash','2026-01-15',2),(34,1,30,'in','payment',200,'digital','2026-01-20',2),(35,1,32,'out','payment',400,'digital','2026-02-05',2)"),
    env.DB.prepare("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,reverses_id,note,biz_date,created_by) VALUES(33,1,30,'in','reversal',300,'cash',32,'Bounced','2026-01-20',2)"),
  ])

  owner = await login('owner')
  manager = await login('manager')
  sales = await login('sales')
  admin = await login('admin', 'http://admin.localhost')
})

test('golden multi-year summary reconciles exact 33/34/33 COGS, discounts, reversals, and day/month/year totals', async () => {
  const [dayRes, monthRes, yearRes] = await Promise.all([
    reportReq('/summary?from=2025-12-31&to=2026-02-05&group=day', owner),
    reportReq('/summary?from=2025-12-31&to=2026-02-05&group=month', manager),
    reportReq('/summary?from=2025-12-31&to=2026-02-05&group=year', owner),
  ])
  expect(dayRes.status).toBe(200)
  expect(monthRes.status).toBe(200)
  expect(yearRes.status).toBe(200)

  const dayData = await dayRes.json<ReportSummaryResponse>()
  const monthData = await monthRes.json<ReportSummaryResponse>()
  const yearData = await yearRes.json<ReportSummaryResponse>()

  const expectedTotals = {
    salesCount: 4,
    salesSubtotal: 1000,
    salesDiscount: 30,
    salesTotal: 970,
    salesPaid: 770,
    salesDue: 200,
    salesCash: 670,
    salesDigital: 100,
    purchasesCount: 2,
    purchasesTotal: 1600,
    purchasesPaid: 200,
    purchasesDue: 1400,
    purchasesCash: 100,
    purchasesDigital: 100,
    expensesCount: 3,
    expensesTotal: 750,
    expensesCash: 500,
    expensesDigital: 250,
    knownCogs: 100,
    unknownCostLineCount: 2,
    unknownCostSalesTotal: 680,
    costIncomplete: true,
    lossCount: 2,
    lossTotal: 500,
    unknownLossCount: 1,
    lossIncomplete: true,
    grossProfit: 870,
    netProfit: -380,
    profitIncomplete: true,
    dueCollected: 200,
    dueCollectedCash: 0,
    dueCollectedDigital: 200,
    supplierPaid: 400,
    supplierPaidCash: 0,
    supplierPaidDigital: 400,
    cashIn: 670,
    digitalIn: 300,
    cashOut: 600,
    digitalOut: 750,
    netCash: 70,
    netDigital: -450,
  }

  expect(dayData.totals).toEqual(expectedTotals)
  expect(monthData.totals).toEqual(expectedTotals)
  expect(yearData.totals).toEqual(expectedTotals)

  expect(dayData.rows.map(r => r.bucket)).toEqual(['2025-12-31', '2026-01-15', '2026-01-20', '2026-02-05'])
  expect(dayData.rows[0]).toMatchObject({
    bucket: '2025-12-31',
    salesTotal: 270,
    salesDiscount: 30,
    knownCogs: 33,
    grossProfit: 237,
    expensesTotal: 100,
    netProfit: 137,
    costIncomplete: true,
    cashIn: 70,
    cashOut: 200,
    netCash: -130,
  })
  expect(dayData.rows[1]).toMatchObject({
    bucket: '2026-01-15',
    salesTotal: 600,
    knownCogs: 34,
    grossProfit: 566,
    dueCollectedCash: 300,
    cashIn: 800,
    digitalOut: 350,
    netProfit: 316,
  })
  expect(dayData.rows[2]).toMatchObject({
    bucket: '2026-01-20',
    salesTotal: 100,
    knownCogs: 33,
    grossProfit: 67,
    netProfit: 67,
    costIncomplete: false,
    dueCollected: -100,
    dueCollectedCash: -300,
    dueCollectedDigital: 200,
    cashIn: -200,
    digitalIn: 200,
  })
  expect(dayData.rows[3]).toMatchObject({
    bucket: '2026-02-05',
    expensesTotal: 400,
    lossCount: 2,
    lossTotal: 500,
    unknownLossCount: 1,
    lossIncomplete: true,
    netProfit: -900,
    supplierPaidDigital: 400,
    netCash: -400,
    netDigital: -400,
  })

  expect(monthData.rows.map(r => r.bucket)).toEqual(['2025-12', '2026-01', '2026-02'])
  expect(yearData.rows.map(r => r.bucket)).toEqual(['2025', '2026'])
  expect(yearData.rows[1]).toMatchObject({
    bucket: '2026',
    salesTotal: 700,
    knownCogs: 67,
    grossProfit: 633,
    netProfit: -517,
  })
})

test('due, stock-value, and top-products endpoints return accurate tenant-scoped aggregates', async () => {
  const dueAll = await (await reportReq('/due?type=all', owner)).json<DueReportResponse>()
  expect(dueAll.totals).toEqual({
    receivable: 2000,
    receivableCount: 2,
    payable: 1000,
    payableCount: 1,
  })
  expect(dueAll.items.map(i => [i.id, i.due, i.isActive])).toEqual([
    [31, 1500, false],
    [32, 1000, true],
    [30, 500, true],
  ])

  const dueSuppliers = await (await reportReq('/due?type=supplier', owner)).json<DueReportResponse>()
  expect(dueSuppliers.items.map(i => i.id)).toEqual([32])

  const svAll = await (await reportReq('/stock-value', owner)).json<StockValueResponse>()
  expect(svAll.totals).toEqual({
    variantCount: 4, // seed variant 1 + variants 30, 31, 32
    knownStockValue: 600, // seed 100 + variant 31 500
    unknownValueCount: 1, // variant 32 (stock 1500, value NULL)
    negativeStockCount: 0,
    zeroStockCount: 1, // variant 30
    lowStockCount: 3, // variants 30, 31, 32 (seed variant 1 has stock 3000 > low 1000)
    valuationIncomplete: true,
  })

  const svCat = await (await reportReq('/stock-value?category=30', owner)).json<StockValueResponse>()
  expect(svCat.totals.variantCount).toBe(2)
  expect(svCat.totals.knownStockValue).toBe(500)
  expect(svCat.totals.valuationIncomplete).toBe(false)
  expect(svCat.items[0]).toMatchObject({
    variantId: 31,
    stock: 1000,
    stockValue: 500,
    avgUnitCost: 500,
    retailValue: 500,
  })

  const topRev = await (await reportReq('/top-products?from=2025-12-31&to=2026-02-05&sort=revenue', owner)).json<TopProductsResponse>()
  expect(topRev.items).toEqual([
    { variantId: 31, productId: 31, name: 'Pipe Elbow', unitName: 'Piece', qty: 1000, grossSales: 500, discount: 0, netSales: 500, knownCogs: 0, grossProfit: 500, costIncomplete: true, invoiceCount: 1 },
    { variantId: 30, productId: 30, name: 'Boxed Bolt', unitName: 'Piece', qty: 3000, grossSales: 300, discount: 10, netSales: 290, knownCogs: 100, grossProfit: 190, costIncomplete: false, invoiceCount: 3 },
    { variantId: null, productId: null, name: '=CustomItem', unitName: 'Piece', qty: 1000, grossSales: 200, discount: 20, netSales: 180, knownCogs: 0, grossProfit: 180, costIncomplete: true, invoiceCount: 1 },
  ])

  const topQty = await (await reportReq('/top-products?from=2025-12-31&to=2026-02-05&sort=qty', owner)).json<TopProductsResponse>()
  expect(topQty.items[0].variantId).toBe(30)
})

test('CSV export formats decimals and neutralizes spreadsheet formulas while preserving negative numbers', async () => {
  const sumCsvRes = await reportReq('/csv?kind=summary&from=2025-12-31&to=2026-02-05&group=day', owner)
  expect(sumCsvRes.status).toBe(200)
  expect(sumCsvRes.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
  expect(sumCsvRes.headers.get('Content-Disposition')).toContain('attachment; filename="sellora-summary-')
  expect(sumCsvRes.headers.get('Cache-Control')).toBe('no-store')
  expect(sumCsvRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
  const sumCsv = await sumCsvRes.text()
  expect(sumCsv).toContain('"2026-02-05","0","0.00","0.00","0.00","0.00","4.00","0.00","no","5.00","yes","0.00","-9.00"')

  const dueCsvRes = await reportReq('/csv?kind=due&type=all', owner)
  expect(dueCsvRes.status).toBe(200)
  expect(dueCsvRes.headers.get('X-CSV-Truncated')).toBeNull()
  const dueCsv = await dueCsvRes.text()
  expect(dueCsv).toContain('"\'=EvilCust"')
  expect(dueCsv).toContain('"\' +Old Client"')
  expect(dueCsv).toContain('"\'@BadSupplier"')

  const topCsv = await (await reportReq('/csv?kind=top-products&from=2025-12-31&to=2026-02-05&sort=revenue', owner)).text()
  expect(topCsv).toContain('"\'=CustomItem"')

  const stockCsvRes = await reportReq('/csv?kind=stock-value', owner)
  expect(stockCsvRes.status).toBe(200)
  expect(await stockCsvRes.text()).toContain('"Unknown Valve"')
})

test('enforces permissions, bounds validation, and tenant status gates across all report endpoints', async () => {
  const routes = [
    '/summary?from=2026-01-01&to=2026-01-31&group=day',
    '/due?type=all',
    '/stock-value',
    '/top-products?from=2026-01-01&to=2026-01-31',
    '/csv?kind=summary&from=2026-01-01&to=2026-01-31&group=day',
  ]
  for (const path of routes) {
    expect((await reportReq(path, undefined)).status).toBe(401)
    expect((await reportReq(path, sales)).status).toBe(403)
    expect((await reportReq(path, admin, 'http://admin.localhost')).status).toBe(403)
  }

  expect((await reportReq('/summary?from=2026-02-30&to=2026-03-01&group=day', owner)).status).toBe(400)
  expect((await reportReq('/summary?from=2026-02-10&to=2026-01-10&group=day', owner)).status).toBe(400)
  expect((await reportReq('/summary?from=2025-01-01&to=2026-06-01&group=day', owner)).status).toBe(400)
  expect((await reportReq('/summary?from=2020-01-01&to=2026-01-01&group=month', owner)).status).toBe(400)
  expect((await reportReq('/summary?from=2010-01-01&to=2026-01-01&group=year', owner)).status).toBe(400)
  expect((await reportReq('/due?type=bogus', owner)).status).toBe(400)
  expect((await reportReq('/stock-value?category=abc', owner)).status).toBe(400)
  expect((await reportReq('/top-products?limit=51', owner)).status).toBe(400)
  expect((await reportReq('/csv?kind=bogus', owner)).status).toBe(400)

  // Read-only expired shop allows report GETs
  await env.DB.prepare("UPDATE tenants SET subscription_end='2020-01-01' WHERE id=1").run()
  expect((await reportReq('/summary?from=2025-12-31&to=2026-02-05&group=year', owner)).status).toBe(200)

  // Suspended shop denies report GETs
  await env.DB.prepare("UPDATE tenants SET status='suspended' WHERE id=1").run()
  expect((await reportReq('/summary?from=2025-12-31&to=2026-02-05&group=year', owner)).status).toBe(403)
})

test('groups by tenant biz_date rather than UTC created_at, honors tenant timezone defaults, and returns 422 on overflow', async () => {
  await env.DB.prepare("UPDATE tenants SET status='active', subscription_end='2099-01-01' WHERE id=1").run()
  const prevUtcDayTs = Math.floor(Date.parse('2026-03-09T20:00:00Z') / 1000)
  await env.DB.batch([
    env.DB.prepare("INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,status,client_ref,biz_date,created_by,created_at) VALUES(38,1,'sale',6,NULL,250,0,250,250,0,'cash','done','r-tz-1','2026-03-10',2,?)").bind(prevUtcDayTs),
    env.DB.prepare("INSERT INTO expenses(id,tenant_id,category,title,amount,payment_method,status,biz_date,created_by,created_at) VALUES(34,1,'Tea','Late Tea',100,'cash','done','2026-03-10',2,?)").bind(prevUtcDayTs),
  ])

  const tzRes = await reportReq('/summary?from=2026-03-09&to=2026-03-10&group=day', owner)
  expect(tzRes.status).toBe(200)
  const tzBody = await tzRes.json<ReportSummaryResponse>()
  expect(tzBody.rows.map(r => r.bucket)).toEqual(['2026-03-10'])
  expect(tzBody.rows[0].salesTotal).toBe(250)
  expect(tzBody.rows[0].expensesTotal).toBe(100)

  const kiritimati = bizDate({ timezone: 'Pacific/Kiritimati' })
  const niue = bizDate({ timezone: 'Pacific/Niue' })
  expect(kiritimati).not.toBe(niue)

  await env.DB.prepare("UPDATE tenants SET timezone='Pacific/Kiritimati' WHERE id=2").run()
  const otherOwner = await login('owner', 'http://other.localhost')
  const defRes1 = await reportReq('/summary', otherOwner, 'http://other.localhost')
  expect(defRes1.status).toBe(200)
  const defBody1 = await defRes1.json<ReportSummaryResponse>()
  expect(defBody1.from).toBe(kiritimati)
  expect(defBody1.to).toBe(kiritimati)
  expect(defBody1.bizDate).toBe(kiritimati)

  await env.DB.prepare("UPDATE tenants SET timezone='Pacific/Niue' WHERE id=2").run()
  const defRes2 = await reportReq('/summary', otherOwner, 'http://other.localhost')
  expect(defRes2.status).toBe(200)
  const defBody2 = await defRes2.json<ReportSummaryResponse>()
  expect(defBody2.from).toBe(niue)
  expect(defBody2.bizDate).toBe(niue)
  expect(defBody2.bizDate).not.toBe(defBody1.bizDate)

  // Trigger AggregateOverflowError -> 422 AGGREGATE_OVERFLOW (isolated on tenant 2)
  await env.DB.prepare("INSERT INTO product_variants(id,tenant_id,product_id,name,sale_price,stock,stock_value,low_stock) VALUES(201,2,200,'Overflow',1000000000,1000000000000,0,0)").run()
  const overflowRes = await reportReq('/stock-value', otherOwner, 'http://other.localhost')
  expect(overflowRes.status).toBe(422)
  expect(await overflowRes.json()).toMatchObject({ error: 'AGGREGATE_OVERFLOW' })
})
