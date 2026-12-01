import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'

const db = env.DB
const run = (sql: string, ...values: (string | number | null)[]) =>
  db.prepare(sql).bind(...values).run()

beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO tenants(id, shop_name, subdomain, subscription_end) VALUES (1,'One','one','2099-01-01'),(2,'Two','two','2099-01-01')"),
    db.prepare("INSERT INTO users(id,tenant_id,name,login,password_hash,role) VALUES (1,NULL,'Root','root','fixture','super_admin'),(2,1,'One','same','fixture','shop_admin'),(3,2,'Two','same','fixture','shop_admin')"),
    db.prepare("INSERT INTO catalog_items(id,tenant_id,type,parent_id,name) VALUES (1,1,'category',NULL,'Food'),(2,1,'unit',NULL,'Piece'),(3,2,'category',NULL,'Food'),(4,1,'attribute',NULL,'Size')"),
    db.prepare("INSERT INTO products(id,tenant_id,name,sale_unit_id) VALUES (1,1,'Rice',2),(2,2,'Oil',NULL)"),
    db.prepare("INSERT INTO product_variants(id,tenant_id,product_id,barcode) VALUES (1,1,1,'123'),(2,2,2,'123')"),
    db.prepare("INSERT INTO parties(id,tenant_id,type,customer_category,name) VALUES (1,1,'customer','b2c','A'),(2,1,'supplier',NULL,'B'),(3,2,'customer','b2c','C')"),
  ])
})

let nextInvoiceNo = 10
const invoice = (opts: {
  tenant?: number; no?: number; ref?: string; party?: number | null; actor?: number
  subtotal?: number; total?: number; due?: number; paid?: number
}) => {
  const no = opts.no ?? nextInvoiceNo++
  return run(
    `INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,total,paid,due,payment_method,client_ref,biz_date,created_by)
     VALUES (?,'sale',?,?,?,?,?,?,?,?, '2026-12-01',?)`,
    opts.tenant ?? 1, no, opts.party ?? null, opts.subtotal ?? 100, opts.total ?? 100,
    opts.paid ?? 100, opts.due ?? 0, opts.paid === 0 ? null : 'cash', opts.ref ?? `sale-${no}`, opts.actor ?? 2,
  )
}

it('rejects contradictory invoice totals', async () => {
  await expect(invoice({ total: 90, paid: 90 })).rejects.toThrow(/CHECK/)
})

it('rejects internally consistent negative and fractional invoice money', async () => {
  await expect(invoice({ subtotal: -100, total: -100, paid: -100 })).rejects.toThrow(/CHECK/)
  await expect(invoice({ subtotal: 1.25, total: 1.25, paid: 1.25 })).rejects.toThrow(/INTEGER/)
})

it('rejects a due without a party and a sale due assigned to a supplier', async () => {
  await expect(invoice({ paid: 0, due: 100 })).rejects.toThrow(/CHECK/)
  await expect(invoice({ paid: 0, due: 100, party: 2 })).rejects.toThrow(/FOREIGN KEY/)
})

it('scopes invoice replay keys to a tenant', async () => {
  await invoice({ no: 1, ref: 'same-key' })
  await expect(invoice({ no: 2, ref: 'same-key' })).rejects.toThrow(/UNIQUE/)
  await invoice({ tenant: 2, actor: 3, ref: 'same-key' })
})

it('rejects invoices with actors or parties from another tenant', async () => {
  await expect(invoice({ no: 3, party: 3 })).rejects.toThrow(/FOREIGN KEY/)
  await expect(invoice({ no: 3, actor: 3 })).rejects.toThrow(/FOREIGN KEY/)
  await expect(invoice({ no: 3, actor: 1 })).rejects.toThrow(/FOREIGN KEY/)
})

it('keeps platform logins unique and sessions bound to their user scope', async () => {
  await expect(run("INSERT INTO users(name,login,password_hash,role) VALUES ('Another','root','fixture','super_admin')")).rejects.toThrow(/UNIQUE/)
  const session = (tenant: number | null, user: number) =>
    run("INSERT INTO sessions(id,tenant_id,user_id,expires_at) VALUES (?, ?, ?, unixepoch()+60)", String(user).repeat(64), tenant, user)
  await expect(session(2, 2)).rejects.toThrow(/FOREIGN KEY/)
  await expect(session(null, 2)).rejects.toThrow(/FOREIGN KEY/)
  await expect(session(1, 1)).rejects.toThrow(/FOREIGN KEY/)
  await session(1, 2)
  await session(null, 1)
})

it('keeps barcodes tenant-local and variant names unique within each product', async () => {
  await expect(run("INSERT INTO product_variants(tenant_id,product_id,name,barcode) VALUES (1,1,'Other','123')")).rejects.toThrow(/UNIQUE/)
  await expect(run("INSERT INTO product_variants(tenant_id,product_id,name) VALUES (1,1,'default')")).rejects.toThrow(/UNIQUE/)
  await expect(run("INSERT INTO product_variants(tenant_id,product_id,name) VALUES (1,2,'Foreign')")).rejects.toThrow(/FOREIGN KEY/)
  await run("INSERT INTO product_variants(tenant_id,product_id,name) VALUES (1,1,'Large')")
})

it('rejects mismatched catalog types and cross-tenant parents', async () => {
  await expect(run("UPDATE products SET category_id=2 WHERE id=1")).rejects.toThrow(/FOREIGN KEY/)
  await expect(run("UPDATE products SET category_id=3 WHERE id=1")).rejects.toThrow(/FOREIGN KEY/)
  await expect(run("INSERT INTO catalog_items(tenant_id,type,parent_id,name) VALUES (1,'attribute_value',1,'Invalid')")).rejects.toThrow(/FOREIGN KEY/)
  await expect(run("INSERT INTO catalog_items(tenant_id,type,name) VALUES (1,'attribute_value','Orphan')")).rejects.toThrow(/CHECK/)
  await run("INSERT INTO catalog_items(tenant_id,type,parent_id,name) VALUES (1,'attribute_value',4,'Small')")
  await run("UPDATE products SET category_id=1 WHERE id=1")
})

it('retains exact purchase quantity, price and value without reinterpreting units', async () => {
  await run("INSERT INTO invoices(id,tenant_id,type,invoice_no,subtotal,total,paid,payment_method,client_ref,biz_date,created_by) VALUES (100,1,'purchase',1,100,100,100,'cash','box','2026-12-01',2)")
  const line = (baseQty: number, total: number) => run(
    `INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,cost_amount)
     VALUES (1,100,'purchase',1,'Rice',?,1000,'Box','Piece',3000,100,?,100)`, baseQty, total,
  )
  await expect(line(2999, 100)).rejects.toThrow(/CHECK/)
  await expect(line(3000, 99)).rejects.toThrow(/CHECK/)
  await line(3000, 100)
  await expect(run('UPDATE products SET sale_unit_id=NULL WHERE id=1')).rejects.toThrow(/base unit/i)
  await expect(run('DELETE FROM product_variants WHERE id=1')).rejects.toThrow(/FOREIGN KEY/)
  await run('UPDATE product_variants SET is_active=0 WHERE id=1')
  expect(await db.prepare('SELECT qty,entered_qty,unit_price,unit_rate,cost_amount FROM invoice_items WHERE invoice_id=100').first())
    .toEqual({ qty: 3000, entered_qty: 1000, unit_price: 100, unit_rate: 3000, cost_amount: 100 })
})

it('distinguishes a known zero cost from unknown stock value', async () => {
  await expect(run('UPDATE product_variants SET stock=-1,stock_value=0 WHERE id=2')).rejects.toThrow(/CHECK/)
  await run('UPDATE product_variants SET stock=-1,stock_value=NULL WHERE id=2')
  await expect(run('UPDATE product_variants SET stock=0 WHERE id=2')).rejects.toThrow(/CHECK/)
  await run('UPDATE product_variants SET stock=0,stock_value=0 WHERE id=2')
})

it('links payments to their original party and preserves a single full reversal', async () => {
  await invoice({ no: 20, party: 1, paid: 0, due: 100 })
  await invoice({ no: 21, party: 3, tenant: 2, actor: 3, paid: 0, due: 100 })
  await run("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by) VALUES (30,1,1,'in','payment',100,'cash','2026-12-01',2)")
  const allocate = (tenant: number, invoiceNo: number) => run(
    `INSERT INTO due_allocations(tenant_id,party_id,payment_id,invoice_id,amount)
     VALUES (1,1,30,(SELECT id FROM invoices WHERE tenant_id=? AND invoice_no=?),100)`, tenant, invoiceNo,
  )
  await expect(allocate(2, 21)).rejects.toThrow(/FOREIGN KEY/)
  await allocate(1, 20)
  const reverse = (amount: number, method: string) => run(
    `INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,payment_method,reverses_id,note,biz_date,created_by)
     VALUES (1,1,'in','reversal',?,?,30,'Mistake','2026-12-01',2)`, amount, method,
  )
  await expect(reverse(99, 'cash')).rejects.toThrow(/FOREIGN KEY/)
  await expect(reverse(100, 'digital')).rejects.toThrow(/FOREIGN KEY/)
  await reverse(100, 'cash')
  await expect(reverse(100, 'cash')).rejects.toThrow(/UNIQUE/)
  expect(await db.prepare(`SELECT t.kind,t.amount,a.amount AS original_allocation
    FROM due_transactions t JOIN due_allocations a ON (t.tenant_id,t.reverses_id)=(a.tenant_id,a.payment_id)
    WHERE t.tenant_id=1 AND t.reverses_id=30`).first())
    .toEqual({ kind: 'reversal', amount: 100, original_allocation: 100 })
})

it('requires an attributable void before a same-day expense replacement', async () => {
  await run("INSERT INTO expenses(id,tenant_id,title,amount,biz_date,created_by) VALUES (40,1,'Rent',100,'2026-12-01',2)")
  const replace = (date: string) => run(
    "INSERT INTO expenses(tenant_id,title,amount,biz_date,created_by,replaces_id) VALUES (1,'Rent',120,?,2,40)", date,
  )
  await expect(replace('2026-12-01')).rejects.toThrow(/FOREIGN KEY/)
  await expect(run("UPDATE expenses SET status='void' WHERE id=40")).rejects.toThrow(/CHECK/)
  await run("UPDATE expenses SET status='void',voided_by=2,voided_at=unixepoch(),void_reason='Correction' WHERE id=40")
  await expect(replace('2026-12-02')).rejects.toThrow(/FOREIGN KEY/)
  await replace('2026-12-01')
  await expect(replace('2026-12-01')).rejects.toThrow(/UNIQUE/)
  expect(await db.prepare("SELECT amount FROM expenses WHERE tenant_id=1 AND status='done'").first('amount')).toBe(120)
})

it('reserves platform subscription writes and renewal replay keys for platform actors', async () => {
  const renew = (actor: number) => run(
    `INSERT INTO subscription_payments(tenant_id,plan_type,period_start,period_end,created_by)
     VALUES (1,'monthly','2026-12-01','2027-01-01',?)`, actor,
  )
  await expect(renew(2)).rejects.toThrow(/FOREIGN KEY/)
  const renewal = await renew(1)
  const replay = (actor: number, operation: string) => run(
    'INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id) VALUES (1,?,?,?,?,?)',
    operation, 'renewal-ref', actor, 'a'.repeat(64), renewal.meta.last_row_id,
  )
  await expect(replay(2, 'subscription.renew')).rejects.toThrow(/FOREIGN KEY/)
  await expect(replay(1, 'expense.add')).rejects.toThrow(/FOREIGN KEY/)
  await replay(1, 'subscription.renew')
})

it('keeps D1 foreign keys intact', async () => {
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
})
