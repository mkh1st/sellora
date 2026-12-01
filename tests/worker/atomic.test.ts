import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'

const db = env.DB
const sql = (query: string, ...values: (string | number)[]) => db.prepare(query).bind(...values)
const guard = (predicate: string, ...values: (string | number)[]) =>
  sql(`INSERT INTO rejected_business_actions(reason) SELECT 'stale state' WHERE (${predicate}) IS NOT TRUE`, ...values)

beforeAll(async () => {
  await db.batch([
    sql("INSERT INTO tenants(id,shop_name,subdomain,subscription_end,allow_negative_stock) VALUES (1,'One','one','2099-01-01',0)"),
    sql("INSERT INTO users(id,tenant_id,name,login,password_hash,role) VALUES (1,1,'A','one','fixture','shop_admin'),(2,1,'B','two','fixture','shop_admin')"),
    sql("INSERT INTO products(id,tenant_id,name) VALUES (1,1,'Rice')"),
    sql("INSERT INTO product_variants(id,tenant_id,product_id,stock,stock_value) VALUES (1,1,1,1000,100)"),
    sql("INSERT INTO parties(id,tenant_id,type,customer_category,name,due) VALUES (1,1,'customer','b2c','Customer',100)"),
    sql("INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,biz_date,created_by) VALUES (1,1,1,'in','opening',100,'2026-12-01',1)"),
  ])
})

async function expectOneRejection(first: Promise<unknown>, second: Promise<unknown>) {
  const results = await Promise.allSettled([first, second])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const rejected = results.find(result => result.status === 'rejected')
  expect(String(rejected?.reason)).toContain('business_precondition')
}

it('rolls back the invoice, number, stock movement and audit for the losing sale', async () => {
  const sale = (ref: string) => db.batch([
    sql('UPDATE tenants SET next_sale_no=next_sale_no+1 WHERE id=1'),
    guard(`EXISTS (SELECT 1 FROM product_variants v JOIN tenants t ON t.id=v.tenant_id
      JOIN users u ON u.tenant_id=t.id AND u.id=1
      WHERE v.tenant_id=1 AND v.id=1 AND v.stock>=1000 AND v.stock_value=100 AND v.is_active=1
      AND t.status='active' AND u.role='shop_admin' AND u.is_active=1)`),
    sql(`INSERT INTO invoices(tenant_id,type,invoice_no,subtotal,total,paid,payment_method,client_ref,biz_date,created_by)
         SELECT 1,'sale',next_sale_no-1,100,100,100,'cash',?,'2026-12-01',1 FROM tenants WHERE id=1`, ref),
    sql(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,biz_date,created_by)
         SELECT 1,1,'sale',-1000,-100,id,'sale','2026-12-01',1 FROM invoices WHERE tenant_id=1 AND client_ref=?`, ref),
    sql('UPDATE product_variants SET stock=stock-1000,stock_value=0 WHERE tenant_id=1 AND id=1'),
    sql("INSERT INTO audit_logs(tenant_id,user_id,action,entity) VALUES (1,1,'sale.post','invoice')"),
  ])
  await expectOneRejection(sale('first'), sale('second'))
  expect(await sql(`SELECT next_sale_no, (SELECT COUNT(*) FROM invoices) AS invoices,
      (SELECT SUM(qty) FROM stock_movements) AS movement,
      (SELECT stock FROM product_variants WHERE id=1) AS stock,
      (SELECT COUNT(*) FROM audit_logs WHERE action='sale.post') AS audits
      FROM tenants WHERE id=1`).first()).toEqual({ next_sale_no: 2, invoices: 1, movement: -1000, stock: 0, audits: 1 })
})

it('applies only one of two competing payments against the last due', async () => {
  const payment = (id: number) => db.batch([
    guard('EXISTS (SELECT 1 FROM parties WHERE tenant_id=1 AND id=1 AND due>=100)'),
    sql(`INSERT INTO due_transactions(id,tenant_id,party_id,direction,kind,amount,payment_method,biz_date,created_by)
         VALUES (?,1,1,'in','payment',100,'cash','2026-12-01',1)`, id),
    sql('INSERT INTO due_allocations(tenant_id,party_id,payment_id,opening_id,amount) VALUES (1,1,?,1,100)', id),
    sql('UPDATE parties SET due=due-100 WHERE tenant_id=1 AND id=1'),
  ])
  await expectOneRejection(payment(2), payment(3))
  expect(await sql(`SELECT due, (SELECT COUNT(*) FROM due_transactions WHERE kind='payment') AS payments,
    (SELECT SUM(amount) FROM due_allocations) AS allocated FROM parties WHERE id=1`).first())
    .toEqual({ due: 0, payments: 1, allocated: 100 })
})

it('voids an eligible invoice and reverses its stock once under concurrent requests', async () => {
  await db.batch([
    sql(`INSERT INTO invoices(id,tenant_id,type,invoice_no,party_id,subtotal,total,due,client_ref,biz_date,created_by)
         VALUES (20,1,'sale',20,1,100,100,100,'void-me','2026-12-01',1)`),
    sql('UPDATE parties SET due=100 WHERE tenant_id=1 AND id=1'),
    sql("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,biz_date,created_by) VALUES (1,1,'sale',-1000,-100,20,'sale','2026-12-01',1)"),
  ])
  const voidSale = () => db.batch([
    guard(`EXISTS (SELECT 1 FROM invoices WHERE tenant_id=1 AND id=20 AND status='done' AND paid=0)
      AND NOT EXISTS (SELECT 1 FROM due_allocations WHERE tenant_id=1 AND invoice_id=20)
      AND EXISTS (SELECT 1 FROM parties WHERE tenant_id=1 AND id=1 AND due>=100)`),
    sql("UPDATE invoices SET status='void',voided_by=1,voided_at=unixepoch(),void_reason='Mistake' WHERE tenant_id=1 AND id=20"),
    sql('UPDATE parties SET due=due-100 WHERE tenant_id=1 AND id=1'),
    sql('UPDATE product_variants SET stock=1000,stock_value=100 WHERE tenant_id=1 AND id=1'),
    sql("INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,biz_date,created_by) VALUES (1,1,'void',1000,100,20,'sale','2026-12-01',1)"),
    sql("INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id) VALUES (1,1,'sale.void','invoice',20)"),
  ])
  await expectOneRejection(voidSale(), voidSale())
  expect(await sql(`SELECT status,
    (SELECT COUNT(*) FROM stock_movements WHERE tenant_id=1 AND invoice_id=20 AND type='void') AS reversals,
    (SELECT COUNT(*) FROM audit_logs WHERE tenant_id=1 AND entity_id=20) AS audits,
    (SELECT due FROM parties WHERE id=1) AS due,
    (SELECT stock FROM product_variants WHERE id=1) AS stock FROM invoices WHERE id=20`).first())
    .toEqual({ status: 'void', reversals: 1, audits: 1, due: 0, stock: 1000 })
})

it('keeps one active administrator through concurrent deactivations', async () => {
  const deactivate = (id: number) => db.batch([
    guard("EXISTS (SELECT 1 FROM users WHERE tenant_id=1 AND id<>? AND role='shop_admin' AND is_active=1)", id),
    sql('UPDATE users SET is_active=0 WHERE tenant_id=1 AND id=?', id),
    sql("INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id) VALUES (1,1,'user.deactivate','user',?)", id),
  ])
  await expectOneRejection(deactivate(1), deactivate(2))
  expect(await sql(`SELECT (SELECT COUNT(*) FROM users WHERE tenant_id=1 AND is_active=1) AS active,
    (SELECT COUNT(*) FROM audit_logs WHERE action='user.deactivate') AS audits`).first())
    .toEqual({ active: 1, audits: 1 })
})

it('rolls back earlier counters and snapshots if a later statement fails', async () => {
  const before = await sql('SELECT next_purchase_no FROM tenants WHERE id=1').first()
  await expect(db.batch([
    sql('UPDATE tenants SET next_purchase_no=next_purchase_no+1 WHERE id=1'),
    sql("INSERT INTO audit_logs(tenant_id,user_id,action,entity) VALUES (1,1,'purchase.post','invoice')"),
    sql("INSERT INTO expenses(tenant_id,title,amount,biz_date,created_by) VALUES (1,'Invalid',-1,'2026-12-01',1)"),
  ])).rejects.toThrow(/CHECK/)
  expect(await sql('SELECT next_purchase_no FROM tenants WHERE id=1').first()).toEqual(before)
  expect(await sql("SELECT COUNT(*) AS count FROM audit_logs WHERE action='purchase.post'").first('count')).toBe(0)
})

it('rolls back a duplicate write and keeps the original operation identity', async () => {
  const expense = (id: number, actor: number, hash: string) => db.batch([
    sql(`INSERT INTO expenses(id,tenant_id,title,amount,biz_date,created_by)
      VALUES (?,1,'Supplies',100,'2026-12-01',?)`, id, actor),
    sql(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
      VALUES (1,'expense.add','same-ref',?,?,?)`, actor, hash, id),
  ])
  const originalHash = 'a'.repeat(64)
  await expense(1, 1, originalHash)
  await expect(expense(2, 1, originalHash)).rejects.toThrow(/UNIQUE/)
  await expect(expense(3, 2, 'b'.repeat(64))).rejects.toThrow(/UNIQUE/)
  expect(await sql(`SELECT r.actor_id,r.request_hash,r.result_id,e.amount,
    (SELECT COUNT(*) FROM expenses WHERE tenant_id=1) AS expenses
    FROM operation_requests r JOIN expenses e ON (r.tenant_id,r.result_id)=(e.tenant_id,e.id)
    WHERE r.tenant_id=1 AND r.operation='expense.add' AND r.client_ref='same-ref'`).first())
    .toEqual({ actor_id: 1, request_hash: originalHash, result_id: 1, amount: 100, expenses: 1 })
})
