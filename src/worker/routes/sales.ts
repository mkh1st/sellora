import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { hasPermission } from '../../shared/roles'
import { grossSaleLine, maxSaleTotal, newSale, recoverSale,
  type Sale, type SaleInput, type SaleLine, type SaleReceiptShop, type SaleSummary } from '../../shared/sales'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { apportionByWeight, sellStock } from '../lib/stock'
import { can } from '../middleware/guard'

type VariantSnapshot = {
  id: number
  productName: string
  variantName: string
  unitName: string
  salePrice: number
  stock: number
  stockValue: number | null
  allowNegativeStock: number
}
type StockWrite = {
  id: number
  stock: number
  stockValue: number | null
  salePrice: number
  checkPrice: boolean
  unitName: string
  qty: number
  nextStock: number
  nextValue: number | null
  delta: number | null
}
type Replay = { id: number; actorId: number; requestHash: string; targetId: number | null }

const createOperation = 'sale.create'
const voidOperation = 'sale.void'
const invalid = { error: 'INVALID_INPUT', message: 'Invalid sale details' }
const totalMismatch = { error: 'TOTAL_MISMATCH', message: 'Sale totals do not match line items' }
const priceChanged = { error: 'PRICE_CHANGED', message: 'Product prices changed. Refresh the catalog and review totals.' }
const customerRequired = { error: 'CUSTOMER_REQUIRED', message: 'Choose a customer when an amount is due' }
const insufficient = { error: 'INSUFFICIENT_STOCK', message: 'Not enough stock to complete this sale' }
const changed = { error: 'SALE_CHANGED', message: 'Stock, customer, price, or shop access changed. Review and try again.' }
const conflict = { error: 'SALE_CONFLICT', message: 'This reference belongs to another sale action' }
const cancelled = { error: 'SALE_CANCELLED', message: 'This sale action was cancelled' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const limit = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json(invalid, 413) })
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0
const quoted = (field: string) => `json_extract(e.value,'$.${field}')`

export const sales = new Hono<App>()

sales.use('*', can('pos.sell'), async (c, next) => {
  if (c.req.method === 'POST') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json(denied, 403)
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return c.json(invalid, 400)
  }
  await next()
})

sales.onError((error, c) => {
  if (error.message.includes('operation reference closed')) return c.json(cancelled, 409)
  if (error.message.includes('CHECK constraint failed: business_precondition')) return c.json(changed, 409)
  if (error.message.includes('UNIQUE constraint failed: invoices.tenant_id, invoices.client_ref')) return c.json(conflict, 409)
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

function accessGuard(c: Context<App>, day: ReturnType<typeof businessDay>, needsNegativeStock = false) {
  const { tenantId, tenant, sessionId, user } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'sale access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end>=date(?,'-7 days')
        AND unixepoch()<? AND s.id=? AND s.expires_at>unixepoch() AND u.id=? AND u.is_active=1
        AND u.role IN ('shop_admin','manager','salesman') AND (?=0 OR t.allow_negative_stock=1)
    )`).bind(tenantId, tenant!.timezone, day.day, day.endsAt, sessionId, user!.id, Number(needsNegativeStock))
}

function customerGuard(c: Context<App>, customerId: number, dueChange: number, active: boolean) {
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'sale customer balance changed' WHERE NOT EXISTS (
      SELECT 1 FROM parties p WHERE p.tenant_id=?1 AND p.id=?2 AND p.type='customer' AND (?3=0 OR p.is_active=1)
        AND p.due+?4 BETWEEN 0 AND ?5
        AND p.due=coalesce((SELECT sum(i.due) FROM invoices i
          WHERE i.tenant_id=?1 AND i.party_id=?2 AND i.type='sale' AND i.status='done'),0)
          +coalesce((SELECT sum(CASE d.kind WHEN 'payment' THEN -d.amount ELSE d.amount END)
            FROM due_transactions d WHERE d.tenant_id=?1 AND d.party_id=?2),0)
    )`).bind(c.var.tenantId, customerId, Number(active), dueChange, maxSaleTotal)
}

async function fingerprint(payload: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function findReplay(c: Context<App>, operation: string, ref: string) {
  return c.env.DB.prepare(`SELECT result_id AS id,actor_id AS actorId,request_hash AS requestHash,target_id AS targetId
    FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?`)
    .bind(c.var.tenantId, operation, ref).first<Replay>()
}

async function findSale(c: Context<App>, id: number): Promise<{ sale: Sale; receipt: SaleReceiptShop } | null> {
  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const canAll = hasPermission(user!.role, 'reports.view')
  const canCost = hasPermission(user!.role, 'cost.view')
  const day = businessDay(tenant!).day
  const [invoices, lines, shops] = await db.batch<SaleSummary | SaleLine | Omit<SaleReceiptShop, 'previousDue' | 'currentDue'> & { currentDue: number | null }>([
    db.prepare(`SELECT i.id,i.invoice_no AS invoiceNo,i.party_id AS customerId,p.name AS customerName,
      p.mobile AS customerMobile,p.address AS customerAddress,
      i.subtotal,i.discount,i.total,i.paid,i.due,i.payment_method AS paymentMethod,
      i.status,i.biz_date AS bizDate,i.note,i.void_reason AS voidReason,
      i.created_by AS createdBy,u.name AS actorName,i.created_at AS createdAt
      FROM invoices i
      JOIN users u ON u.tenant_id=i.tenant_id AND u.id=i.created_by
      LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
      WHERE i.tenant_id=? AND i.type='sale' AND i.id=? AND (?=1 OR (i.created_by=? AND i.biz_date=?))`)
      .bind(tenantId, id, Number(canAll), user!.id, day),
    db.prepare(`SELECT id,variant_id AS variantId,name,entered_qty AS quantity,qty AS baseQuantity,
      unit_name AS unitName,base_unit_name AS baseUnitName,unit_rate AS unitRate,unit_price AS unitPrice,
      total,discount,cost_amount AS costAmount FROM invoice_items
      WHERE tenant_id=? AND invoice_id=? AND type='sale' ORDER BY id`).bind(tenantId, id),
    db.prepare(`SELECT t.shop_name AS shopName,t.logo,t.address,t.mobile,t.receipt_size AS receiptSize,
      t.invoice_template AS invoiceTemplate,t.invoice_prefix AS invoicePrefix,t.invoice_footer AS invoiceFooter,
      (SELECT p.due FROM parties p JOIN invoices i ON i.tenant_id=p.tenant_id AND i.party_id=p.id
        WHERE i.tenant_id=t.id AND i.id=? AND p.type='customer') AS currentDue
      FROM tenants t WHERE t.id=?`).bind(id, tenantId),
  ])
  const invoice = invoices.results[0] as SaleSummary | undefined
  const shopRow = shops.results[0] as (Omit<SaleReceiptShop, 'previousDue' | 'currentDue'> & { currentDue: number | null }) | undefined
  if (!invoice || !shopRow) return null
  const saleLines = (lines.results as SaleLine[]).map(({ costAmount, ...rest }) =>
    canCost ? { ...rest, costAmount } : rest)
  const currentDue = shopRow.currentDue
  const previousDue = currentDue !== null
    ? Math.max(0, currentDue - (invoice.status === 'done' ? invoice.due : 0))
    : null
  return {
    sale: { ...invoice, lines: saleLines },
    receipt: { ...shopRow, currentDue, previousDue },
  }
}

async function replayResponse(c: Context<App>, record: Replay, targetId: number | null, hash?: string) {
  if (record.actorId !== c.var.user!.id || record.targetId !== targetId || (hash && record.requestHash !== hash)) {
    return c.json(conflict, 409)
  }
  const found = await findSale(c, record.id)
  return found ? c.json(found) : c.notFound()
}

sales.get('/recovery', async c => {
  const { action, clientRef, saleId } = c.req.query()
  const parsed = safeParse(recoverSale, {
    action,
    clientRef,
    ...(saleId !== undefined && { saleId: idOf(saleId) }),
  })
  if (!parsed.success) return c.json(invalid, 400)
  const targetId = parsed.output.saleId ?? null
  const operation = parsed.output.action === 'create' ? createOperation : voidOperation
  const record = await findReplay(c, operation, parsed.output.clientRef)
  if (record) return replayResponse(c, record, targetId)
  const closure = await operationCancellation(c, operation, parsed.output.clientRef)
  if (closure && closure.targetId !== targetId) return c.json(conflict, 409)
  return closure ? c.json({ sale: null, cancelled: true }) : c.json({ sale: null })
})

sales.post('/recovery', limit, async c => {
  const parsed = safeParse(recoverSale, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { action, clientRef, saleId } = parsed.output
  if (saleId && !(await findSale(c, saleId))) return c.notFound()
  const operation = action === 'create' ? createOperation : voidOperation
  const terminal = await closeOperation(c, operation, clientRef, saleId ?? null, accessGuard(c, businessDay(c.var.tenant!)))
  if (terminal.state === 'conflict') return c.json(conflict, 409)
  if (terminal.state === 'committed') {
    const found = await findSale(c, terminal.id)
    return found ? c.json(found) : c.notFound()
  }
  return c.json({ sale: null, cancelled: true })
})

sales.get('/:id', async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const found = await findSale(c, id)
  return found ? c.json(found) : c.notFound()
})

sales.post('/', limit, async c => {
  const parsed = safeParse(newSale, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const input: SaleInput = parsed.output
  const { clientRef, customerId = null, discount, paid, paymentMethod = null, note } = input

  if (input.discount > input.subtotal || input.paid > input.total) return c.json(totalMismatch, 422)
  if (input.due > 0 && !customerId) return c.json(customerRequired, 400)

  const hash = await fingerprint([
    customerId, discount, paid, paymentMethod, note || null, input.subtotal, input.total, input.due,
    input.lines.map(line => [
      line.variantId,
      line.name ?? null,
      line.unitName ?? null,
      line.quantity,
      line.unitPrice,
      Boolean(line.priceOverride),
    ]),
  ])
  const prior = await findReplay(c, createOperation, clientRef)
  if (prior) return replayResponse(c, prior, null, hash)
  const closure = await operationCancellation(c, createOperation, clientRef)
  if (closure) return c.json(closure.targetId === null ? cancelled : conflict, 409)

  const canChangePrice = hasPermission(c.var.user!.role, 'pos.changePrice')
  if (input.lines.some(line => line.priceOverride) && !canChangePrice) {
    return c.json(denied, 403)
  }

  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const variantIds = [...new Set(input.lines.flatMap(line => line.variantId !== null ? [line.variantId] : []))]
  const { results } = variantIds.length > 0
    ? await db.prepare(`
        SELECT v.id, p.name AS productName, v.name AS variantName, su.name AS unitName,
          v.sale_price AS salePrice, v.stock, v.stock_value AS stockValue, t.allow_negative_stock AS allowNegativeStock
        FROM product_variants v
        JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id AND p.is_active=1
        JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
        JOIN tenants t ON t.id=v.tenant_id
        WHERE v.tenant_id=? AND v.is_active=1 AND v.id IN (SELECT value FROM json_each(?))
      `).bind(tenantId, JSON.stringify(variantIds)).all<VariantSnapshot>()
    : { results: [] as VariantSnapshot[] }
  if (results.length !== variantIds.length) return c.notFound()

  const snapshots = new Map(results.map(row => [row.id, row]))
  const priceOverrides: { variantId: number; catalogPrice: number; overridePrice: number }[] = []
  const resolvedLines = input.lines.map(line => {
    if (line.variantId === null) {
      return { ...line, unitPrice: line.unitPrice, snap: null as VariantSnapshot | null }
    }
    const snap = snapshots.get(line.variantId)!
    if (!line.priceOverride && line.unitPrice !== snap.salePrice) {
      return null
    }
    if (line.priceOverride && line.unitPrice !== snap.salePrice) {
      priceOverrides.push({ variantId: line.variantId, catalogPrice: snap.salePrice, overridePrice: line.unitPrice })
    }
    const unitPrice = line.priceOverride ? line.unitPrice : snap.salePrice
    return { ...line, unitPrice, snap: snap as VariantSnapshot | null }
  })
  if (resolvedLines.some(line => line === null)) {
    const committed = await findReplay(c, createOperation, clientRef)
    return committed ? replayResponse(c, committed, null, hash) : c.json(priceChanged, 409)
  }
  const checkedLines = resolvedLines as NonNullable<typeof resolvedLines[number]>[]

  const gross = checkedLines.map(line => grossSaleLine(line.quantity, line.unitPrice))
  const computedSubtotal = gross.reduce((sum, value) => sum + value, 0)
  if (!Number.isSafeInteger(computedSubtotal) || computedSubtotal > maxSaleTotal) return c.json(invalid, 400)
  if (discount > computedSubtotal) return c.json(totalMismatch, 422)
  const computedTotal = computedSubtotal - discount
  if (paid > computedTotal) return c.json(totalMismatch, 422)
  const computedDue = computedTotal - paid

  if (input.subtotal !== computedSubtotal || input.total !== computedTotal || input.due !== computedDue) {
    return c.json(totalMismatch, 422)
  }
  if (computedDue > 0 && !customerId) return c.json(customerRequired, 400)

  if (customerId !== null) {
    const party = await db.prepare("SELECT id FROM parties WHERE tenant_id=? AND id=? AND type='customer' AND is_active=1")
      .bind(tenantId, customerId).first()
    if (!party) return c.notFound()
  }

  const grouped = new Map<number, { qty: number; lineIndexes: number[] }>()
  checkedLines.forEach((line, index) => {
    if (line.variantId === null) return
    const entry = grouped.get(line.variantId) ?? { qty: 0, lineIndexes: [] }
    entry.qty += line.quantity
    entry.lineIndexes.push(index)
    grouped.set(line.variantId, entry)
  })

  const lineDiscounts = apportionByWeight(discount, gross)
  const lineCosts: (number | null)[] = checkedLines.map(() => null)
  const stocks: StockWrite[] = []
  let needsNegative = false

  for (const [variantId, { qty, lineIndexes }] of grouped) {
    if (qty > maxSaleTotal) return c.json(invalid, 400)
    const snap = snapshots.get(variantId)!
    const calc = sellStock(snap.stock, snap.stockValue, qty)
    if (!calc) return c.json(invalid, 400)
    if (calc.nextStock < 0) {
      if (!snap.allowNegativeStock) return c.json(insufficient, 409)
      needsNegative = true
    }
    if (calc.costTotal !== null) {
      const shares = apportionByWeight(calc.costTotal, lineIndexes.map(i => checkedLines[i].quantity))
      lineIndexes.forEach((lineIndex, shareIndex) => {
        lineCosts[lineIndex] = shares[shareIndex]
      })
    }
    const checkPrice = lineIndexes.some(i => !checkedLines[i].priceOverride)
    stocks.push({
      id: variantId,
      stock: snap.stock,
      stockValue: snap.stockValue,
      salePrice: snap.salePrice,
      checkPrice,
      unitName: snap.unitName,
      qty: -qty,
      nextStock: calc.nextStock,
      nextValue: calc.nextValue,
      delta: calc.delta,
    })
  }

  const invoiceLines = checkedLines.map((line, index) => {
    if (line.variantId === null) {
      return {
        variantId: null,
        name: line.name!,
        quantity: line.quantity,
        unitName: line.unitName ?? 'pcs',
        unitPrice: line.unitPrice,
        total: gross[index],
        discount: lineDiscounts[index],
        costAmount: null,
      }
    }
    const snap = line.snap!
    return {
      variantId: line.variantId,
      name: snap.variantName === 'Default' ? snap.productName : `${snap.productName} / ${snap.variantName}`,
      quantity: line.quantity,
      unitName: snap.unitName,
      unitPrice: line.unitPrice,
      total: gross[index],
      discount: lineDiscounts[index],
      costAmount: lineCosts[index],
    }
  })

  const day = businessDay(tenant!)
  try {
    const stocksJson = JSON.stringify(stocks)
    const guards = [
      accessGuard(c, day, needsNegative),
      ...(stocks.length > 0 ? [db.prepare(`INSERT INTO rejected_business_actions(reason)
        SELECT 'sale variant changed' WHERE EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (
          SELECT 1 FROM product_variants v
          JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id AND p.is_active=1
          JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
          WHERE v.tenant_id=? AND v.id=${quoted('id')} AND v.is_active=1
            AND v.stock=${quoted('stock')} AND v.stock_value IS ${quoted('stockValue')}
            AND (${quoted('checkPrice')}=0 OR v.sale_price=${quoted('salePrice')})
            AND su.name=${quoted('unitName')}
        ))`).bind(stocksJson, tenantId)] : []),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'sale counter exhausted'
        FROM tenants WHERE id=? AND next_sale_no>=?`).bind(tenantId, maxSaleTotal),
      ...(customerId !== null ? [customerGuard(c, customerId, computedDue, true)] : []),
    ]

    const stockStatements = stocks.length > 0 ? [
      db.prepare(`UPDATE product_variants AS v SET stock=${quoted('nextStock')},stock_value=${quoted('nextValue')},updated_at=unixepoch()
        FROM json_each(?) e WHERE v.tenant_id=? AND v.id=${quoted('id')}`).bind(stocksJson, tenantId),
      db.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,note,biz_date,created_by)
        SELECT o.tenant_id,${quoted('id')},'sale',${quoted('qty')},${quoted('delta')},o.result_id,'sale',NULL,?,o.actor_id
        FROM operation_requests o JOIN json_each(?) e
        WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`).bind(day.day, stocksJson, tenantId, createOperation, clientRef),
    ] : []

    const auditStatements = priceOverrides.length > 0 || discount > 0
      ? [db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
          SELECT ?,?,'sale.create','invoice',o.result_id,?
          FROM operation_requests o WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`)
          .bind(tenantId, user!.id, JSON.stringify({ discount, priceOverrides }), tenantId, createOperation, clientRef)]
      : []

    const results = await db.batch<{ id: number }>([
      ...guards,
      db.prepare(`INSERT INTO invoices(tenant_id,type,invoice_no,party_id,subtotal,discount,total,paid,due,payment_method,note,client_ref,biz_date,created_by)
        SELECT id,'sale',next_sale_no,?,?,?,?,?,?,?,?,?,?,? FROM tenants WHERE id=? RETURNING id`)
        .bind(customerId, computedSubtotal, discount, computedTotal, paid, computedDue, paymentMethod, note || null,
          clientRef, day.day, user!.id, tenantId),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
        VALUES(?,?,?,?,?,last_insert_rowid())`).bind(tenantId, createOperation, clientRef, user!.id, hash),
      ...(customerId !== null && computedDue > 0
        ? [db.prepare("UPDATE parties SET due=due+? WHERE tenant_id=? AND id=? AND type='customer'")
            .bind(computedDue, tenantId, customerId)]
        : []),
      db.prepare(`INSERT INTO invoice_items(tenant_id,invoice_id,type,variant_id,name,qty,entered_qty,unit_name,base_unit_name,unit_rate,unit_price,total,discount,cost_amount)
        SELECT o.tenant_id,o.result_id,'sale',${quoted('variantId')},${quoted('name')},${quoted('quantity')},${quoted('quantity')},
          ${quoted('unitName')},${quoted('unitName')},1000,${quoted('unitPrice')},${quoted('total')},${quoted('discount')},${quoted('costAmount')}
        FROM operation_requests o JOIN json_each(?) e
        WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=? ORDER BY e.key`)
        .bind(JSON.stringify(invoiceLines), tenantId, createOperation, clientRef),
      ...stockStatements,
      db.prepare('UPDATE tenants SET next_sale_no=next_sale_no+1 WHERE id=?').bind(tenantId),
      ...auditStatements,
    ])

    const invoiceId = results[guards.length].results[0].id
    const found = await findSale(c, invoiceId)
    return c.json(found, 201)
  } catch (error) {
    const committed = await findReplay(c, createOperation, clientRef)
    if (committed) return replayResponse(c, committed, null, hash)
    throw error
  }
})
