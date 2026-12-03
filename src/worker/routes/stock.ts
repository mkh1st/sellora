import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { hasPermission } from '../../shared/roles'
import { adjustStock, recoverStockAdjust, type LowStockItem, type StockHistoryVariant, type StockMovement } from '../../shared/stock'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { adjustStockValue } from '../lib/stock'
import { can } from '../middleware/guard'

type Replay = { resultId: number; actorId: number; requestHash: string; targetId: number | null }
type VariantSnapshot = { id: number; stock: number; stockValue: number | null; variantActive: number; productActive: number; allowNegativeStock: number }
type VariantRow = Omit<StockHistoryVariant, 'isActive'> & { isActive: number }

const adjustOperation = 'stock.adjust'
const invalid = { error: 'INVALID_INPUT', message: 'Invalid stock adjustment details' }
const conflict = { error: 'STOCK_CONFLICT', message: 'This reference belongs to another stock adjustment' }
const cancelled = { error: 'STOCK_CANCELLED', message: 'This stock adjustment was cancelled' }
const changed = { error: 'STOCK_CHANGED', message: 'Stock or shop access changed. Reload and try again.' }
const insufficient = { error: 'INSUFFICIENT_STOCK', message: 'Not enough stock for this adjustment' }
const limit = bodyLimit({ maxSize: 8 * 1024, onError: c => c.json(invalid, 413) })
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0

export const stock = new Hono<App>()

stock.use('*', async (c, next) => {
  if (c.req.method === 'POST') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) {
      return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
    }
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json(invalid, 400)
    }
  }
  await next()
})

stock.onError((error, c) => {
  if (error.message.includes('operation reference closed')) return c.json(cancelled, 409)
  if (error.message.includes('CHECK constraint failed: business_precondition')) return c.json(changed, 409)
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

function accessGuard(c: Context<App>, day: ReturnType<typeof businessDay>, needsNegativeStock: boolean) {
  const { tenantId, tenant, sessionId, user } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'stock adjust access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end>=date(?,'-7 days')
        AND unixepoch()<? AND s.id=? AND s.expires_at>unixepoch() AND u.id=? AND u.is_active=1
        AND u.role IN ('shop_admin','manager') AND (?=0 OR t.allow_negative_stock=1)
    )`).bind(tenantId, tenant!.timezone, day.day, day.endsAt, sessionId, user!.id, Number(needsNegativeStock))
}

async function fingerprint(payload: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function findReplay(c: Context<App>, clientRef: string) {
  return c.env.DB.prepare(`SELECT result_id AS resultId,actor_id AS actorId,request_hash AS requestHash,target_id AS targetId
    FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?`)
    .bind(c.var.tenantId, adjustOperation, clientRef).first<Replay>()
}

async function movementResponse(c: Context<App>, movementId: number, variantId: number) {
  const canCost = hasPermission(c.var.user!.role, 'cost.view')
  const [movementRow, variantRow] = await c.env.DB.batch<StockMovement | { id: number; stock: number; stockValue: number | null }>([
    c.env.DB.prepare(`SELECT m.id,m.variant_id AS variantId,m.type,m.qty,m.value_delta AS valueDelta,
      m.invoice_id AS invoiceId,m.invoice_type AS invoiceType,m.note,m.biz_date AS bizDate,
      m.created_by AS createdBy,u.name AS actorName,m.created_at AS createdAt
      FROM stock_movements m JOIN users u ON u.tenant_id=m.tenant_id AND u.id=m.created_by
      WHERE m.tenant_id=? AND m.id=?`).bind(c.var.tenantId, movementId),
    c.env.DB.prepare(`SELECT id,stock,stock_value AS stockValue FROM product_variants WHERE tenant_id=? AND id=?`)
      .bind(c.var.tenantId, variantId),
  ])
  const movement = movementRow.results[0] as StockMovement | undefined
  const variant = variantRow.results[0] as { id: number; stock: number; stockValue: number | null } | undefined
  if (!movement || !variant) return null
  const { valueDelta, ...visibleMovement } = movement
  const { stockValue, ...visibleVariant } = variant
  return {
    movement: canCost ? movement : visibleMovement,
    variant: canCost ? variant : visibleVariant,
  }
}

async function replayResponse(c: Context<App>, record: Replay, variantId: number, hash?: string) {
  if (record.actorId !== c.var.user!.id || record.targetId !== variantId || (hash && record.requestHash !== hash)) {
    return c.json(conflict, 409)
  }
  const result = await movementResponse(c, record.resultId, variantId)
  return result ? c.json(result) : c.notFound()
}

stock.get('/adjust/recovery', can('stock.adjust'), async c => {
  const { clientRef, variantId } = c.req.query()
  const parsed = safeParse(recoverStockAdjust, {
    clientRef,
    variantId: variantId !== undefined ? idOf(variantId) : 0,
  })
  if (!parsed.success) return c.json(invalid, 400)
  const prior = await findReplay(c, parsed.output.clientRef)
  if (prior) return replayResponse(c, prior, parsed.output.variantId)
  const closure = await operationCancellation(c, adjustOperation, parsed.output.clientRef)
  if (closure && closure.targetId !== parsed.output.variantId) return c.json(conflict, 409)
  return closure ? c.json({ movement: null, cancelled: true }) : c.json({ movement: null })
})

stock.post('/adjust/recovery', can('stock.adjust'), limit, async c => {
  const parsed = safeParse(recoverStockAdjust, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { clientRef, variantId } = parsed.output
  const exists = await c.env.DB.prepare('SELECT id FROM product_variants WHERE tenant_id=? AND id=?')
    .bind(c.var.tenantId, variantId).first()
  if (!exists) return c.notFound()
  const terminal = await closeOperation(c, adjustOperation, clientRef, variantId, accessGuard(c, businessDay(c.var.tenant!), false))
  if (terminal.state === 'conflict') return c.json(conflict, 409)
  if (terminal.state === 'committed') {
    const payload = await movementResponse(c, terminal.id, variantId)
    return payload ? c.json(payload) : c.notFound()
  }
  return c.json({ movement: null, cancelled: true })
})

stock.post('/adjust', can('stock.adjust'), limit, async c => {
  const parsed = safeParse(adjustStock, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { clientRef, variantId, type, quantity, value, reason } = parsed.output
  const hash = await fingerprint([variantId, type, quantity, value ?? null, reason])
  const prior = await findReplay(c, clientRef)
  if (prior) return replayResponse(c, prior, variantId, hash)
  const closure = await operationCancellation(c, adjustOperation, clientRef)
  if (closure) return c.json(closure.targetId === variantId ? cancelled : conflict, 409)

  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const snapshot = await db.prepare(`SELECT v.id,v.stock,v.stock_value AS stockValue,v.is_active AS variantActive,p.is_active AS productActive,
    t.allow_negative_stock AS allowNegativeStock
    FROM product_variants v JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
    JOIN tenants t ON t.id=v.tenant_id
    WHERE v.tenant_id=? AND v.id=?`).bind(tenantId, variantId).first<VariantSnapshot>()
  if (!snapshot || snapshot.variantActive !== 1 || snapshot.productActive !== 1) return c.notFound()

  const calc = adjustStockValue(snapshot.stock, snapshot.stockValue, type, quantity, value)
  if (!calc) return c.json(invalid, 400)
  const needsNegative = calc.nextStock < 0
  if (needsNegative && !snapshot.allowNegativeStock) return c.json(insufficient, 409)

  const day = businessDay(tenant!)
  try {
    const guards = [
      accessGuard(c, day, needsNegative),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'stock changed' WHERE NOT EXISTS (
        SELECT 1 FROM product_variants v JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
        WHERE v.tenant_id=? AND v.id=? AND v.is_active=1 AND p.is_active=1 AND v.stock=? AND v.stock_value IS ?
      )`).bind(tenantId, variantId, snapshot.stock, snapshot.stockValue),
    ]
    const auditData = JSON.stringify({
      type, qty: calc.signedQty, valueDelta: calc.delta, reason, beforeStock: snapshot.stock, afterStock: calc.nextStock,
    })
    const results = await db.batch<{ id: number }>([
      ...guards,
      db.prepare(`UPDATE product_variants SET stock=?,stock_value=?,updated_at=unixepoch() WHERE tenant_id=? AND id=?`)
        .bind(calc.nextStock, calc.nextValue, tenantId, variantId),
      db.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,note,biz_date,created_by)
        VALUES(?,?,?,?,?,?,?,?) RETURNING id`)
        .bind(tenantId, variantId, type, calc.signedQty, calc.delta, reason, day.day, user!.id),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,target_id,request_hash,result_id)
        VALUES(?,?,?,?,?,?,last_insert_rowid())`)
        .bind(tenantId, adjustOperation, clientRef, user!.id, variantId, hash),
      db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data) VALUES(?,?,?,?,?,?)`)
        .bind(tenantId, user!.id, adjustOperation, 'product_variant', variantId, auditData),
    ])
    const movementId = results[guards.length + 1].results[0].id
    const payload = await movementResponse(c, movementId, variantId)
    return c.json(payload, 201)
  } catch (error) {
    const committed = await findReplay(c, clientRef)
    if (committed) return replayResponse(c, committed, variantId, hash)
    throw error
  }
})

stock.get('/low', can('catalog.view'), async c => {
  const page = c.req.query('page')
  const pageNumber = page === undefined ? 1 : idOf(page)
  if (!pageNumber || pageNumber > 1000) return c.json(invalid, 400)
  const tenantId = c.var.tenantId
  const canCost = hasPermission(c.var.user!.role, 'cost.view')
  const [countRow, listResult] = await c.env.DB.batch<{ count: number } | LowStockItem>([
    c.env.DB.prepare(`SELECT count(*) AS count
      FROM product_variants v
      JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
      WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND v.stock<=v.low_stock`).bind(tenantId),
    c.env.DB.prepare(`SELECT v.id AS variantId,v.product_id AS productId,p.name AS productName,
      v.name AS variantName,v.barcode,su.name AS unitName,coalesce(pu.name,su.name) AS purchaseUnitName,
      CASE WHEN p.purchase_unit_id IS NULL OR p.purchase_unit_id=p.sale_unit_id THEN 1000 ELSE p.unit_rate END AS unitRate,
      v.stock,v.low_stock AS lowStock,p.purchase_price AS purchasePrice,p.revision AS productRevision
      FROM product_variants v
      JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
      JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
      LEFT JOIN catalog_items pu ON pu.tenant_id=p.tenant_id AND pu.id=p.purchase_unit_id AND pu.type='unit'
      WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND v.stock<=v.low_stock
      ORDER BY (v.stock - v.low_stock) ASC, v.id ASC LIMIT 51 OFFSET ?`).bind(tenantId, (pageNumber - 1) * 50),
  ])
  const count = (countRow.results[0] as { count: number } | undefined)?.count ?? 0
  const rows = listResult.results as LowStockItem[]
  const items = rows.slice(0, 50).map(({ purchasePrice, ...item }) =>
    canCost ? { ...item, purchasePrice } : item)
  return c.json({ items, count, nextPage: rows.length > 50 ? pageNumber + 1 : null })
})

stock.get('/:variantId/history', can('catalog.view'), async c => {
  const variantId = idOf(c.req.param('variantId'))
  const after = c.req.query('after')
  const cursor = after !== undefined ? idOf(after) : 0
  if (!variantId || (after !== undefined && !cursor)) return c.json(invalid, 400)

  const tenantId = c.var.tenantId
  const canCost = hasPermission(c.var.user!.role, 'cost.view')
  const [variantResult, movementsResult] = await c.env.DB.batch<VariantRow | StockMovement>([
    c.env.DB.prepare(`SELECT v.id,v.product_id AS productId,p.name AS productName,v.name,su.name AS unitName,
      v.stock,v.low_stock AS lowStock,v.stock_value AS stockValue,
      (v.is_active=1 AND p.is_active=1) AS isActive
      FROM product_variants v
      JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
      JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
      WHERE v.tenant_id=? AND v.id=?`).bind(tenantId, variantId),
    c.env.DB.prepare(`SELECT m.id,m.variant_id AS variantId,m.type,m.qty,m.value_delta AS valueDelta,
      m.invoice_id AS invoiceId,m.invoice_type AS invoiceType,m.note,m.biz_date AS bizDate,
      m.created_by AS createdBy,u.name AS actorName,m.created_at AS createdAt
      FROM stock_movements m
      JOIN users u ON u.tenant_id=m.tenant_id AND u.id=m.created_by
      WHERE m.tenant_id=? AND m.variant_id=? AND (?=0 OR m.id<?)
      ORDER BY m.id DESC LIMIT 51`).bind(tenantId, variantId, cursor, cursor),
  ])

  const row = variantResult.results[0] as VariantRow | undefined
  if (!row) return c.notFound()
  const { stockValue, ...visibleVariant } = row
  const variant: StockHistoryVariant = {
    ...(canCost ? row : visibleVariant),
    isActive: row.isActive === 1,
  }
  const rows = movementsResult.results as StockMovement[]
  const movements = rows.slice(0, 50).map(m => {
    if (canCost) return m
    const { valueDelta: _v, ...rest } = m
    return rest
  })
  return c.json({
    variant,
    movements,
    next: rows.length > 50 ? movements[49].id : null,
  })
})
