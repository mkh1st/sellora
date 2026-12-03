import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { grossPurchaseLine, maxPurchaseTotal, newPurchase, recoverPurchase, voidPurchase,
  type Purchase, type PurchaseInput, type PurchaseLine, type PurchaseSummary } from '../../shared/purchases'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { purchaseBaseQuantity, purchaseDiscount, receiveStock, roundedShare, undoStockReceipt } from '../lib/stock'
import { can } from '../middleware/guard'

type Variant = {
  id: number; productName: string; variantName: string; revision: number; stock: number
  stockValue: number | null; unitName: string; baseUnitName: string; unitRate: number
}
type StockWrite = {
  id: number; stock: number; stockValue: number | null; quantity: number
  nextStock: number; nextValue: number | null; delta: number | null
}
type Replay = { id: number; actorId: number; requestHash: string; targetId: number | null }
const createOperation = 'purchase.create'
const voidOperation = 'purchase.void'
const permission = can('purchase.manage')
const invalid = { error: 'INVALID_INPUT', message: 'Invalid purchase details or totals' }
const changed = { error: 'PURCHASE_CHANGED', message: 'Stock, units, supplier, or shop access changed. Review the purchase and try again.' }
const conflict = { error: 'PURCHASE_CONFLICT', message: 'This reference belongs to another purchase action' }
const cancelled = { error: 'PURCHASE_CANCELLED', message: 'This purchase action was cancelled' }
const notVoidable = { error: 'PURCHASE_NOT_VOIDABLE', message: 'This purchase cannot be reversed under the current stock and payment rules' }
const limit = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json(invalid, 413) })
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
const summary = `i.id,i.invoice_no AS invoiceNo,i.party_id AS supplierId,s.name AS supplierName,
  i.subtotal,i.discount,i.total,i.paid,i.due,i.payment_method AS paymentMethod,
  i.status,i.biz_date AS bizDate,i.note,i.void_reason AS voidReason`
const invoiceRows = `FROM invoices i LEFT JOIN parties s ON s.tenant_id=i.tenant_id AND s.id=i.party_id AND s.type='supplier'
  WHERE i.tenant_id=? AND i.type='purchase'`
const unitRate = 'CASE WHEN p.purchase_unit_id IS NULL OR p.purchase_unit_id=p.sale_unit_id THEN 1000 ELSE p.unit_rate END'
const variantsFrom = `FROM product_variants v
  JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id AND p.is_active=1
  JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
  LEFT JOIN catalog_items pu ON pu.tenant_id=p.tenant_id AND pu.id=p.purchase_unit_id AND pu.type='unit'
  WHERE v.tenant_id=? AND v.is_active=1`

export const purchases = new Hono<App>()
purchases.use('*', permission, async (c, next) => {
  if (c.req.method === 'POST') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return c.json(invalid, 400)
  }
  await next()
})

purchases.onError((error, c) => {
  if (error.message.includes('operation reference closed')) return c.json(cancelled, 409)
  if (error.message.includes('CHECK constraint failed: business_precondition')) {
    return c.json(c.req.path.endsWith('/void') ? notVoidable : changed, 409)
  }
  if (error.message.includes('UNIQUE constraint failed: invoices.tenant_id, invoices.client_ref')) return c.json(conflict, 409)
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

function accessGuard(c: Context<App>, day: ReturnType<typeof businessDay>, needsNegativeStock = false) {
  const { tenantId, tenant, sessionId, user } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'purchase access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end>=date(?,'-7 days')
        AND unixepoch()<? AND s.id=? AND s.expires_at>unixepoch() AND u.id=? AND u.is_active=1
        AND u.role IN ('shop_admin','manager') AND (?=0 OR t.allow_negative_stock=1)
    )`).bind(tenantId, tenant!.timezone, day.day, day.endsAt, sessionId, user!.id, Number(needsNegativeStock))
}

async function findPurchase(c: Context<App>, id: number): Promise<Purchase | null> {
  const { DB: db } = c.env
  const { tenantId } = c.var
  const [invoices, lines] = await db.batch<PurchaseSummary | PurchaseLine>([
    db.prepare(`SELECT ${summary} ${invoiceRows} AND i.id=?`).bind(tenantId, id),
    db.prepare(`SELECT variant_id AS variantId,name,entered_qty AS quantity,qty AS baseQuantity,
      unit_name AS unitName,base_unit_name AS baseUnitName,unit_rate AS unitRate,unit_price AS unitPrice,
      total,discount,cost_amount AS costAmount FROM invoice_items
      WHERE tenant_id=? AND invoice_id=? AND type='purchase' ORDER BY id`).bind(tenantId, id),
  ])
  const invoice = invoices.results[0] as PurchaseSummary | undefined
  return invoice ? { ...invoice, lines: lines.results as PurchaseLine[] } : null
}

function findReplay(c: Context<App>, operation: string, ref: string) {
  return c.env.DB.prepare(`SELECT result_id AS id,actor_id AS actorId,request_hash AS requestHash,target_id AS targetId
    FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?`)
    .bind(c.var.tenantId, operation, ref).first<Replay>()
}

async function replayResponse(c: Context<App>, record: Replay, targetId: number | null, hash?: string) {
  if (record.actorId !== c.var.user!.id || record.targetId !== targetId || (hash && record.requestHash !== hash)) {
    return c.json(conflict, 409)
  }
  return c.json({ purchase: await findPurchase(c, record.id) })
}

async function fingerprint(payload: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

purchases.get('/', async c => {
  const after = c.req.query('after')
  const cursor = after ? idOf(after) : 0
  if (after !== undefined && !cursor) return c.json(invalid, 400)
  const { results } = await c.env.DB.prepare(`SELECT ${summary} ${invoiceRows}
    AND (?=0 OR i.id<?) ORDER BY i.id DESC LIMIT 51`).bind(c.var.tenantId, cursor, cursor).all<PurchaseSummary>()
  const purchases = results.slice(0, 50)
  return c.json({ purchases, next: results.length > 50 ? purchases[49].id : null })
})

purchases.get('/last-price', async c => {
  const id = idOf(c.req.query('variantId') ?? '')
  const supplier = c.req.query('supplierId')
  const supplierId = supplier === undefined ? null : idOf(supplier)
  if (!id || supplierId === 0) return c.json(invalid, 400)
  const db = c.env.DB
  if (supplierId && !(await db.prepare("SELECT id FROM parties WHERE tenant_id=? AND id=? AND type='supplier'")
    .bind(c.var.tenantId, supplierId).first())) return c.notFound()
  const variant = await db.prepare(`SELECT ${unitRate} AS unitRate ${variantsFrom} AND v.id=?`)
    .bind(c.var.tenantId, id).first<{ unitRate: number }>()
  if (!variant) return c.notFound()
  const quote = await db.prepare(`SELECT l.unit_price AS unitPrice,l.unit_rate AS unitRate
    FROM invoice_items l JOIN invoices i ON i.tenant_id=l.tenant_id AND i.type=l.type AND i.id=l.invoice_id
    WHERE l.tenant_id=? AND l.type='purchase' AND l.variant_id=? AND i.status='done' AND (? IS NULL OR i.party_id=?)
    ORDER BY i.id DESC,l.id DESC LIMIT 1`).bind(c.var.tenantId, id, supplierId, supplierId)
    .first<{ unitPrice: number; unitRate: number }>()
  const price = quote ? roundedShare(quote.unitPrice, variant.unitRate, quote.unitRate) : 0
  return c.json({ unitPrice: price > 0 && price <= 1_000_000_000 ? price : null })
})

purchases.get('/recovery', async c => {
  const { action, clientRef, purchaseId } = c.req.query()
  const parsed = safeParse(recoverPurchase, {
    action, clientRef, ...(purchaseId !== undefined && { purchaseId: idOf(purchaseId) }),
  })
  if (!parsed.success) return c.json(invalid, 400)
  const targetId = parsed.output.purchaseId ?? null
  const operation = parsed.output.action === 'create' ? createOperation : voidOperation
  const record = await findReplay(c, operation, parsed.output.clientRef)
  if (record) return replayResponse(c, record, targetId)
  const closure = await operationCancellation(c, operation, parsed.output.clientRef)
  if (closure && closure.targetId !== targetId) return c.json(conflict, 409)
  return closure ? c.json({ purchase: null, cancelled: true }) : c.json({ purchase: null })
})

purchases.post('/recovery', limit, async c => {
  const parsed = safeParse(recoverPurchase, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { action, clientRef, purchaseId } = parsed.output
  if (purchaseId && !await findPurchase(c, purchaseId)) return c.notFound()
  const operation = action === 'create' ? createOperation : voidOperation
  const terminal = await closeOperation(c, operation, clientRef, purchaseId ?? null, accessGuard(c, businessDay(c.var.tenant!)))
  if (terminal.state === 'conflict') return c.json(conflict, 409)
  if (terminal.state === 'committed') return c.json({ purchase: await findPurchase(c, terminal.id) })
  return c.json({ purchase: null, cancelled: true })
})

purchases.get('/:id', async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const purchase = await findPurchase(c, id)
  return purchase ? c.json({ purchase }) : c.notFound()
})

function calculate(input: PurchaseInput, snapshots: Map<number, Variant>) {
  const base = input.lines.map(line => purchaseBaseQuantity(line.quantity, snapshots.get(line.variantId)!.unitRate))
  if (base.some(qty => qty === null)) return null
  const gross = input.lines.map(line => grossPurchaseLine(line.quantity, line.unitPrice))
  const subtotal = gross.reduce((sum, value) => sum + value, 0)
  if (!Number.isSafeInteger(subtotal) || subtotal > maxPurchaseTotal || input.discount > subtotal) return null
  const total = subtotal - input.discount
  if (input.paid > total) return null
  const due = total - input.paid
  if (due > 0 && !input.supplierId) return null
  const discounts = purchaseDiscount(gross, subtotal, input.discount)
  const lines = input.lines.map(({ variantId, quantity, unitPrice }, i) => {
    const { productName, variantName, unitName, baseUnitName, unitRate } = snapshots.get(variantId)!
    return {
      variantId, name: variantName === 'Default' ? productName : productName + ' / ' + variantName,
      quantity, baseQuantity: base[i]!, unitName, baseUnitName, unitRate, unitPrice,
      total: gross[i], discount: discounts[i], costAmount: gross[i] - discounts[i],
    }
  })
  const grouped = new Map<number, { quantity: number; cost: number }>()
  for (const line of lines) {
    const sum = grouped.get(line.variantId) ?? { quantity: 0, cost: 0 }
    sum.quantity += line.baseQuantity
    sum.cost += line.costAmount
    grouped.set(line.variantId, sum)
  }
  const stocks: (StockWrite & Variant)[] = []
  for (const [id, { quantity, cost }] of grouped) {
    const variant = snapshots.get(id)!
    const next = receiveStock(variant.stock, variant.stockValue, quantity, cost)
    if (!next) return null
    stocks.push({ ...variant, quantity, ...next })
  }
  return { subtotal, total, due, lines, stocks }
}

const quoted = (field: string) => `json_extract(e.value,'$.${field}')`

function purchaseStockGuard(c: Context<App>, stocks: StockWrite[]) {
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'purchase variant changed' WHERE EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (
      SELECT 1 ${variantsFrom} AND v.id=${quoted('id')} AND v.stock=${quoted('stock')}
        AND v.stock_value IS ${quoted('stockValue')} AND p.revision=${quoted('revision')}
        AND p.name=${quoted('productName')} AND v.name=${quoted('variantName')}
        AND ${unitRate}=${quoted('unitRate')} AND su.name=${quoted('baseUnitName')}
        AND coalesce(pu.name,su.name)=${quoted('unitName')}
    ))`).bind(JSON.stringify(stocks), c.var.tenantId)
}

function writeStock(c: Context<App>, stocks: StockWrite[], operation: string, ref: string, day: string, note: string | null) {
  const db = c.env.DB
  const scope = c.var.tenantId
  const payload = JSON.stringify(stocks)
  const type = operation === createOperation ? 'purchase' : 'void'
  return [
    db.prepare(`UPDATE product_variants AS v SET stock=${quoted('nextStock')},stock_value=${quoted('nextValue')},updated_at=unixepoch()
      FROM json_each(?) e WHERE v.tenant_id=? AND v.id=${quoted('id')}`).bind(payload, scope),
    db.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,note,biz_date,created_by)
      SELECT o.tenant_id,${quoted('id')},?,${quoted('quantity')},${quoted('delta')},o.result_id,'purchase',?,?,o.actor_id
      FROM operation_requests o JOIN json_each(?) e
      WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`).bind(type, note, day, payload, scope, operation, ref),
  ]
}

function supplierGuard(c: Context<App>, supplierId: number, dueChange: number, active: boolean) {
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'purchase supplier balance changed' WHERE NOT EXISTS (
      SELECT 1 FROM parties p WHERE p.tenant_id=?1 AND p.id=?2 AND p.type='supplier' AND (?3=0 OR p.is_active=1)
        AND p.due+?4 BETWEEN 0 AND ?5
        AND p.due=coalesce((SELECT sum(i.due) FROM invoices i
          WHERE i.tenant_id=?1 AND i.party_id=?2 AND i.type='purchase' AND i.status='done'),0)
          +coalesce((SELECT sum(CASE d.kind WHEN 'payment' THEN -d.amount ELSE d.amount END)
            FROM due_transactions d WHERE d.tenant_id=?1 AND d.party_id=?2),0)
    )`).bind(c.var.tenantId, supplierId, Number(active), dueChange, maxPurchaseTotal)
}

purchases.post('/', limit, async c => {
  const parsed = safeParse(newPurchase, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const input = parsed.output
  const { clientRef, supplierId = null, discount, paid, paymentMethod = null, note } = input
  const hash = await fingerprint([supplierId, discount, paid, paymentMethod, note || null,
    input.lines.map(line => [line.variantId, line.quantity, line.unitPrice, line.productRevision ?? null])])
  const prior = await findReplay(c, createOperation, clientRef)
  if (prior) return replayResponse(c, prior, null, hash)
  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const variantIds = [...new Set(input.lines.map(line => line.variantId))]
  const { results } = await db.prepare(`SELECT v.id,v.name AS variantName,p.name AS productName,p.revision,v.stock,
    v.stock_value AS stockValue,coalesce(pu.name,su.name) AS unitName,su.name AS baseUnitName,${unitRate} AS unitRate
    ${variantsFrom} AND v.id IN (SELECT value FROM json_each(?))`).bind(tenantId, JSON.stringify(variantIds)).all<Variant>()
  if (results.length !== variantIds.length) return c.notFound()
  const snapshots = new Map(results.map(variant => [variant.id, variant]))
  if (input.lines.some(line => line.productRevision !== undefined && line.productRevision !== snapshots.get(line.variantId)!.revision)) {
    const committed = await findReplay(c, createOperation, clientRef)
    return committed ? replayResponse(c, committed, null, hash) : c.json(changed, 409)
  }
  const prepared = calculate(input, snapshots)
  if (!prepared) return c.json(invalid, 400)
  if (supplierId && !(await db.prepare("SELECT id FROM parties WHERE tenant_id=? AND id=? AND type='supplier' AND is_active=1")
    .bind(tenantId, supplierId).first())) return c.notFound()
  const day = businessDay(tenant!)
  try {
    const guards = [accessGuard(c, day), purchaseStockGuard(c, prepared.stocks),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'purchase counter exhausted'
        FROM tenants WHERE id=? AND next_purchase_no>=?`).bind(tenantId, maxPurchaseTotal),
      ...(supplierId ? [supplierGuard(c, supplierId, prepared.due, true)] : []),
    ]
    const results = await db.batch<{ id: number }>([
      ...guards,
      db.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,note,client_ref,biz_date,created_by)
        SELECT id,'purchase',next_purchase_no,?,?,?,?,?,?,?,?,?,?,? FROM tenants WHERE id=? RETURNING id`)
        .bind(supplierId, prepared.subtotal, discount, prepared.total, paid, prepared.due, paymentMethod, note || null,
          clientRef, day.day, user!.id, tenantId),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
        VALUES(?,?,?,?,?,last_insert_rowid())`).bind(tenantId, createOperation, clientRef, user!.id, hash),
      ...(supplierId ? [db.prepare("UPDATE parties SET due=due+? WHERE tenant_id=? AND id=? AND type='supplier'")
        .bind(prepared.due, tenantId, supplierId)] : []),
      db.prepare(`INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount)
        SELECT o.tenant_id,o.result_id,'purchase',${['variantId','name','baseQuantity','quantity','unitName','baseUnitName',
          'unitRate','unitPrice','total','discount','costAmount'].map(quoted).join(',')}
        FROM operation_requests o JOIN json_each(?) e WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=? ORDER BY e.key`)
        .bind(JSON.stringify(prepared.lines), tenantId, createOperation, clientRef),
      ...writeStock(c, prepared.stocks, createOperation, clientRef, day.day, null),
      db.prepare('UPDATE tenants SET next_purchase_no=next_purchase_no+1 WHERE id=?').bind(tenantId),
    ])
    return c.json({ purchase: await findPurchase(c, results[guards.length].results[0].id) }, 201)
  } catch (error) {
    const committed = await findReplay(c, createOperation, clientRef)
    if (committed) return replayResponse(c, committed, null, hash)
    throw error
  }
})

purchases.post('/:id/void', limit, async c => {
  const id = idOf(c.req.param('id'))
  const parsed = safeParse(voidPurchase, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  const { clientRef, reason } = parsed.output
  const hash = await fingerprint([id, reason])
  const recorded = await findReplay(c, voidOperation, clientRef)
  if (recorded) return replayResponse(c, recorded, id, hash)
  const invoice = await findPurchase(c, id)
  if (!invoice) return c.notFound()
  async function refuse() {
    const latest = await findReplay(c, voidOperation, clientRef)
    return latest ? replayResponse(c, latest, id, hash) : c.json(notVoidable, 409)
  }
  if (invoice.paid || invoice.status !== 'done') return refuse()
  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const { results } = await db.prepare(`SELECT m.id AS movementId,v.id,v.stock,v.stock_value AS stockValue,m.qty,m.value_delta AS delta
    FROM stock_movements m JOIN product_variants v ON v.tenant_id=m.tenant_id AND v.id=m.variant_id
    WHERE m.tenant_id=? AND m.type='purchase' AND m.invoice_type='purchase' AND m.invoice_id=?`).bind(tenantId, id)
    .all<{ movementId: number; id: number; stock: number; stockValue: number | null; qty: number; delta: number | null }>()
  const totals = new Map<number, number>()
  for (const line of invoice.lines) totals.set(line.variantId, (totals.get(line.variantId) ?? 0) + line.baseQuantity)
  if (!results.length || results.length !== totals.size || results.some(row => totals.get(row.id) !== row.qty)) return refuse()
  const stocks: (StockWrite & { movementId: number })[] = []
  for (const row of results) {
    const undone = undoStockReceipt(row.stock, row.stockValue, row.qty, row.delta)
    if (!undone) return refuse()
    stocks.push({ movementId: row.movementId, id: row.id, stock: row.stock, stockValue: row.stockValue, quantity: -row.qty, ...undone })
  }
  const day = businessDay(tenant!)
  try {
    await db.batch([
      accessGuard(c, day, stocks.some(row => row.nextStock < 0)),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'purchase settled or reversed'
        WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i.tenant_id=? AND i.type='purchase' AND i.id=?
          AND i.status='done' AND i.paid=0 AND i.due=? AND i.party_id IS ?
          AND NOT EXISTS(SELECT 1 FROM due_allocations a WHERE a.tenant_id=i.tenant_id AND a.party_id=i.party_id AND a.invoice_id=i.id))`)
        .bind(tenantId, id, invoice.due, invoice.supplierId),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'purchase movement is no longer latest'
        WHERE EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (
          SELECT 1 FROM product_variants v WHERE v.tenant_id=? AND v.id=${quoted('id')}
            AND v.stock=${quoted('stock')} AND v.stock_value IS ${quoted('stockValue')}
            AND ${quoted('movementId')}=(SELECT max(id) FROM stock_movements m
              WHERE m.tenant_id=v.tenant_id AND m.variant_id=v.id)))`).bind(JSON.stringify(stocks), tenantId),
      ...(invoice.supplierId ? [supplierGuard(c, invoice.supplierId, -invoice.due, false)] : []),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
        VALUES(?,?,?,?,?,?,?)`).bind(tenantId, voidOperation, clientRef, user!.id, hash, id, id),
      db.prepare(`UPDATE invoices SET status='void',voided_by=?,voided_at=unixepoch(),void_reason=?
        WHERE tenant_id=? AND type='purchase' AND id=?`).bind(user!.id, reason, tenantId, id),
      ...writeStock(c, stocks, voidOperation, clientRef, day.day, reason),
      ...(invoice.supplierId ? [db.prepare("UPDATE parties SET due=due-? WHERE tenant_id=? AND id=? AND type='supplier'")
        .bind(invoice.due, tenantId, invoice.supplierId)] : []),
      db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
        VALUES(?,?,'purchase.void','invoice',?,json_object('reason',?))`).bind(tenantId, user!.id, id, reason),
    ])
    return c.json({ purchase: await findPurchase(c, id) })
  } catch (error) {
    const committed = await findReplay(c, voidOperation, clientRef)
    if (committed) return replayResponse(c, committed, id, hash)
    throw error
  }
})
