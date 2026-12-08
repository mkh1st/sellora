import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { catalogReference } from '../../shared/catalog'
import { imageInfo } from '../../shared/logo'
import { salePhotoBytes, salePhotoSide, type SalePhoto } from '../../shared/sale-photos'
import { hasPermission } from '../../shared/roles'
import { grossSaleLine, maxSaleTotal, newSale, recoverSale, saleRanges, voidSale,
  type KhataHistory, type KhataSale, type Sale, type SaleInput, type SaleLine, type SaleRange, type SaleReceiptShop, type SaleSummary } from '../../shared/sales'
import type { App } from '../env'
import { bizDate, businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { apportionByWeight, sellStock, undoSaleStock } from '../lib/stock'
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
const notVoidable = { error: 'SALE_NOT_VOIDABLE', message: 'This sale cannot be voided under the current stock and payment rules' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const limit = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json(invalid, 413) })
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0
const photoFields = 'id, bytes, width, height'
const photoTooLarge = { error: 'ATTACHMENT_TOO_LARGE', message: 'Photo exceeds 100 KB' }
const photoLimit = { error: 'ATTACHMENT_LIMIT', message: 'A sale can have up to two photos' }
const photoBody = bodyLimit({ maxSize: salePhotoBytes, onError: c => c.json(photoTooLarge, 413) })
const quoted = (field: string) => `json_extract(e.value,'$.${field}')`
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value
}

export const sales = new Hono<App>()

sales.use('*', can('pos.sell'), async (c, next) => {
  if (c.req.method === 'POST') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json(denied, 403)
    const isPhotoUpload = /\/\d+\/attachments$/.test(c.req.path)
    if (!isPhotoUpload && c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return c.json(invalid, 400)
  }
  await next()
})

sales.onError((error, c) => {
  if (error.message.includes('operation reference closed')) return c.json(cancelled, 409)
  if (error.message.includes('CHECK constraint failed: business_precondition')) {
    return c.json(c.req.path.endsWith('/void') ? notVoidable : changed, 409)
  }
  if (error.message.includes('UNIQUE constraint failed: invoices.tenant_id, invoices.client_ref')) return c.json(conflict, 409)
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

function accessGuard(c: Context<App>, day: ReturnType<typeof businessDay>, needsNegativeStock = false, allowSalesman = true) {
  const { tenantId, tenant, sessionId, user } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'sale access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end>=date(?,'-7 days')
        AND unixepoch()<? AND s.id=? AND s.expires_at>unixepoch() AND u.id=? AND u.is_active=1
        AND (u.role IN ('shop_admin','manager') OR (?=1 AND u.role='salesman'))
        AND (?=0 OR t.allow_negative_stock=1)
    )`).bind(tenantId, tenant!.timezone, day.day, day.endsAt, sessionId, user!.id, Number(allowSalesman), Number(needsNegativeStock))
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

async function findSale(c: Context<App>, id: number, recovery = false): Promise<{ sale: Sale; receipt: SaleReceiptShop } | null> {
  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var
  const canAll = hasPermission(user!.role, 'reports.view')
  const canCost = hasPermission(user!.role, 'cost.view')
  const day = businessDay(tenant!).day
  const [invoices, lines, shops] = await db.batch<SaleSummary | SaleLine | SaleReceiptShop & { hasSnapshot: number }>([
    db.prepare(`SELECT i.id,i.invoice_no AS invoiceNo,i.party_id AS customerId,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_name ELSE p.name END AS customerName,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_mobile ELSE p.mobile END AS customerMobile,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_address ELSE p.address END AS customerAddress,
      i.subtotal,i.discount,i.total,i.paid,i.due,i.payment_method AS paymentMethod,
      i.status,i.biz_date AS bizDate,i.note,i.void_reason AS voidReason,
      i.created_by AS createdBy,u.name AS actorName,i.created_at AS createdAt
      FROM invoices i
      JOIN users u ON u.tenant_id=i.tenant_id AND u.id=i.created_by
      LEFT JOIN sale_receipts sr ON sr.tenant_id=i.tenant_id AND sr.invoice_id=i.id
      LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
      WHERE i.tenant_id=? AND i.type='sale' AND i.id=? AND (?=1 OR (i.created_by=? AND (?=1 OR i.biz_date=?)))`)
      .bind(tenantId, id, Number(canAll), user!.id, Number(recovery), day),
    db.prepare(`SELECT id,variant_id AS variantId,name,entered_qty AS quantity,qty AS baseQuantity,
      unit_name AS unitName,base_unit_name AS baseUnitName,unit_rate AS unitRate,unit_price AS unitPrice,
      total,discount,cost_amount AS costAmount FROM invoice_items
      WHERE tenant_id=? AND invoice_id=? AND type='sale' ORDER BY id`).bind(tenantId, id),
    db.prepare(`SELECT
      coalesce(sr.shop_name,t.shop_name) AS shopName,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.logo ELSE t.logo END AS logo,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.address ELSE t.address END AS address,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.mobile ELSE t.mobile END AS mobile,
      coalesce(sr.receipt_size,t.receipt_size) AS receiptSize,
      coalesce(sr.invoice_template,t.invoice_template) AS invoiceTemplate,
      coalesce(sr.invoice_prefix,t.invoice_prefix) AS invoicePrefix,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.invoice_footer ELSE t.invoice_footer END AS invoiceFooter,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.previous_due ELSE NULL END AS previousDue,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.current_due ELSE p.due END AS currentDue,
      (sr.invoice_id IS NOT NULL) AS hasSnapshot
      FROM invoices i
      JOIN tenants t ON t.id=i.tenant_id
      LEFT JOIN sale_receipts sr ON sr.tenant_id=i.tenant_id AND sr.invoice_id=i.id
      LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
      WHERE i.tenant_id=? AND i.type='sale' AND i.id=?`).bind(tenantId, id),
  ])
  const invoice = invoices.results[0] as SaleSummary | undefined
  const shopRow = shops.results[0] as (SaleReceiptShop & { hasSnapshot: number }) | undefined
  if (!invoice || !shopRow) return null
  const saleLines = (lines.results as SaleLine[]).map(({ costAmount, ...rest }) =>
    canCost ? { ...rest, costAmount } : rest)
  const { hasSnapshot, ...receipt } = shopRow
  if (!hasSnapshot) {
    receipt.previousDue = receipt.currentDue !== null
      ? Math.max(0, receipt.currentDue - (invoice.status === 'done' ? invoice.due : 0))
      : null
  }
  return {
    sale: { ...invoice, lines: saleLines },
    receipt,
  }
}

async function replayResponse(c: Context<App>, record: Replay, targetId: number | null, hash?: string) {
  if (record.actorId !== c.var.user!.id || record.targetId !== targetId || (hash && record.requestHash !== hash)) {
    return c.json(conflict, 409)
  }
  const found = await findSale(c, record.id, true)
  return found ? c.json(found) : c.notFound()
}

sales.get('/', async c => {
  const date = c.req.query('date')
  const range = c.req.query('range') as SaleRange | undefined
  const partyRaw = c.req.query('party')
  const partyId = partyRaw !== undefined ? idOf(partyRaw) : null
  const q = (c.req.query('q') ?? '').trim()
  const after = c.req.query('after')
  const cursor = after !== undefined ? idOf(after) : 0
  if ((date !== undefined && !validDate(date)) || (range !== undefined && !saleRanges.includes(range)) ||
    (partyRaw !== undefined && !partyId) || q.length > 120 || (after !== undefined && !cursor)) {
    return c.json(invalid, 400)
  }
  const { tenantId, tenant, user } = c.var
  const canAll = hasPermission(user!.role, 'reports.view')
  const day = bizDate(tenant!)
  const where = `FROM invoices i
    JOIN tenants t ON t.id=i.tenant_id
    JOIN users u ON u.tenant_id=i.tenant_id AND u.id=i.created_by
    LEFT JOIN sale_receipts sr ON sr.tenant_id=i.tenant_id AND sr.invoice_id=i.id
    LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
    WHERE i.tenant_id=? AND i.type='sale'
      AND (?=1 OR (i.created_by=? AND i.biz_date=?))
      AND (? IS NULL OR i.biz_date=?)
      AND (? IS NULL OR i.party_id=?)
      AND (?='' OR instr(cast(i.invoice_no AS TEXT),?)>0
        OR instr(lower(printf('%s-%06d',coalesce(sr.invoice_prefix,t.invoice_prefix),i.invoice_no)),lower(?))>0
        OR instr(lower(coalesce(sr.customer_name,p.name,'')),lower(?))>0)`
  const params = [tenantId, Number(canAll), user!.id, day, date ?? null, date ?? null, partyId, partyId, q, q, q, q]
  if (range) {
    const effective = canAll ? range : 'today'
    const start = new Date(day)
    if (effective === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 1) % 7)
    if (effective === 'month') start.setUTCDate(1)
    const matching = where + ' AND i.biz_date BETWEEN ? AND ?'
    const bounds = [...params, start.toISOString().slice(0, 10), day]
    const [page, sums] = await c.env.DB.batch<KhataSale | KhataHistory['totals']>([
      c.env.DB.prepare(`SELECT i.id,i.invoice_no AS invoiceNo,i.biz_date AS bizDate,i.total,i.status,
        (SELECT l.name FROM invoice_items l WHERE l.tenant_id=i.tenant_id AND l.invoice_id=i.id
          AND l.type='sale' ORDER BY l.id LIMIT 1) AS firstLineName,
        (SELECT count(*) FROM invoice_items l WHERE l.tenant_id=i.tenant_id AND l.invoice_id=i.id
          AND l.type='sale') AS lineCount
        ${matching} AND (?=0 OR i.id<?) ORDER BY i.id DESC LIMIT 51`).bind(...bounds, cursor, cursor),
      c.env.DB.prepare(`SELECT count(*) AS count,coalesce(sum(i.total),0) AS total,
        coalesce(sum(i.paid),0) AS paid,coalesce(sum(i.due),0) AS due,
        coalesce(sum(i.paid) FILTER (WHERE i.payment_method='cash'),0) AS cash,
        coalesce(sum(i.paid) FILTER (WHERE i.payment_method='digital'),0) AS digital
        ${matching} AND i.status='done'`).bind(...bounds),
    ])
    const rows = page.results.slice(0, 50) as KhataSale[]
    const totals = sums.results[0] as KhataHistory['totals']
    if (Object.values(totals).some(total => !Number.isSafeInteger(total))) {
      return c.json({ error: 'TOTAL_OUT_OF_RANGE', message: 'Sales totals exceed the supported range' }, 422)
    }
    return c.json({
      sales: rows, next: page.results.length > 50 ? rows[49].id : null, range: effective, through: day, totals,
    } satisfies KhataHistory)
  }
  const { results } = await c.env.DB.prepare(`SELECT i.id,i.invoice_no AS invoiceNo,i.party_id AS customerId,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_name ELSE p.name END AS customerName,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_mobile ELSE p.mobile END AS customerMobile,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_address ELSE p.address END AS customerAddress,
      i.subtotal,i.discount,i.total,i.paid,i.due,i.payment_method AS paymentMethod,
      i.status,i.biz_date AS bizDate,i.note,i.void_reason AS voidReason,
      i.created_by AS createdBy,u.name AS actorName,i.created_at AS createdAt
    ${where}
      AND (?=0 OR i.id<?)
    ORDER BY i.id DESC LIMIT 51`)
    .bind(...params, cursor, cursor)
    .all<SaleSummary>()
  const rows = results.slice(0, 50)
  return c.json({ sales: rows, next: results.length > 50 ? rows[49].id : null })
})

sales.get('/recovery', async c => {
  const { action, clientRef, saleId } = c.req.query()
  const parsed = safeParse(recoverSale, {
    action,
    clientRef,
    ...(saleId !== undefined && { saleId: idOf(saleId) }),
  })
  if (!parsed.success) return c.json(invalid, 400)
  if (parsed.output.action === 'void' && !hasPermission(c.var.user!.role, 'pos.void')) return c.json(denied, 403)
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
  if (action === 'void' && !hasPermission(c.var.user!.role, 'pos.void')) return c.json(denied, 403)
  if (saleId && !(await findSale(c, saleId, true))) return c.notFound()
  const operation = action === 'create' ? createOperation : voidOperation
  const terminal = await closeOperation(c, operation, clientRef, saleId ?? null, accessGuard(c, businessDay(c.var.tenant!), false, action === 'create'))
  if (terminal.state === 'conflict') return c.json(conflict, 409)
  if (terminal.state === 'committed') {
    const found = await findSale(c, terminal.id, true)
    return found ? c.json(found) : c.notFound()
  }
  return c.json({ sale: null, cancelled: true })
})

sales.get('/:id', async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const found = await findSale(c, id)
  if (!found) return c.notFound()
  const photos = await c.env.DB.prepare(`SELECT ${photoFields} FROM sale_attachments
    WHERE tenant_id=? AND invoice_id=? AND removed_at IS NULL ORDER BY id`).bind(c.var.tenantId, id).all<SalePhoto>()
  return c.json({ ...found, attachments: photos.results })
})

function photoSale(c: Context<App>, id: number, day: string) {
  return c.env.DB.prepare(`SELECT i.status FROM invoices i
    JOIN users u ON u.tenant_id=i.tenant_id AND u.id=?2 AND u.is_active=1
    WHERE i.tenant_id=?1 AND i.id=?3 AND i.type='sale'
      AND (u.role IN ('shop_admin','manager') OR (u.role='salesman' AND i.created_by=u.id AND i.biz_date=?4))`)
    .bind(c.var.tenantId, c.var.user!.id, id, day)
}

function photoWriteGuard(c: Context<App>, id: number, day: string) {
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'sale photo access changed' WHERE NOT EXISTS (
      SELECT 1 FROM invoices i JOIN users u ON u.tenant_id=i.tenant_id AND u.id=?2
      WHERE i.tenant_id=?1 AND i.id=?3 AND i.type='sale' AND i.status='done'
        AND (u.role IN ('shop_admin','manager') OR (u.role='salesman' AND i.created_by=u.id AND i.biz_date=?4))
    )`).bind(c.var.tenantId, c.var.user!.id, id, day)
}

sales.post('/:id/attachments', photoBody, async c => {
  const id = idOf(c.req.param('id'))
  const ref = safeParse(catalogReference, c.req.header('X-Client-Ref'))
  if (!id || !ref.success) return c.json(invalid, 400)
  const { DB: db, BUCKET: bucket } = c.env
  const { tenantId, tenant, user } = c.var
  const day = businessDay(tenant!)
  const sale = await photoSale(c, id, day.day).first<{ status: string }>()
  if (!sale) return c.notFound()
  if (sale.status !== 'done') return c.json(changed, 409)
  const body = await c.req.arrayBuffer().catch(() => null)
  if (!body) return c.json(invalid, 400)
  if (body.byteLength > salePhotoBytes) return c.json(photoTooLarge, 413)
  const info = imageInfo(new Uint8Array(body))
  const declared = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (!info || info.type !== declared || !info.width || !info.height ||
    info.width > salePhotoSide || info.height > salePhotoSide) return c.json(invalid, 400)
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  type PhotoReplay = SalePhoto & { invoiceId: number; hash: string; removedAt: number | null }
  const replay = () => db.prepare(`SELECT ${photoFields},invoice_id AS invoiceId,request_hash AS hash,removed_at AS removedAt
    FROM sale_attachments WHERE tenant_id=? AND created_by=? AND client_ref=?`)
    .bind(tenantId, user!.id, ref.output).first<PhotoReplay>()
  function replayResponse(row: PhotoReplay) {
    if (row.invoiceId !== id || row.hash !== hash || row.removedAt !== null) return c.json(conflict, 409)
    return c.json({ attachment: { id: row.id, bytes: row.bytes, width: row.width, height: row.height } })
  }
  const existing = await replay()
  if (existing) return replayResponse(existing)
  const allowance = await db.prepare(`INSERT INTO sale_photo_upload_windows(tenant_id,user_id,minute,attempts)
      VALUES(?,?,unixepoch()/60,1)
    ON CONFLICT(tenant_id,user_id) DO UPDATE SET minute=excluded.minute,
      attempts=CASE WHEN minute=excluded.minute THEN attempts+1 ELSE 1 END
    WHERE minute<>excluded.minute OR attempts<20 RETURNING attempts`)
    .bind(tenantId, user!.id).first()
  if (!allowance) return c.json({ error: 'RATE_LIMITED', message: 'Try again in a minute' }, 429)
  const ext = info.type === 'image/jpeg' ? 'jpg' : info.type.slice(6)
  const key = `tenants/${tenantId}/sales/${id}/${crypto.randomUUID()}.${ext}`
  try {
    await bucket.put(key, body, { httpMetadata: { contentType: info.type } })
  } catch (error) {
    await bucket.delete(key).catch(() => undefined)
    throw error
  }
  try {
    const [, , inserted] = await db.batch([
      accessGuard(c, day),
      photoWriteGuard(c, id, day.day),
      db.prepare(`INSERT INTO sale_attachments(tenant_id,invoice_id,r2_key,content_type,bytes,width,height,
        client_ref,request_hash,created_by) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING ${photoFields}`)
        .bind(tenantId, id, key, info.type, body.byteLength, info.width, info.height, ref.output, hash, user!.id),
      db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id)
        SELECT tenant_id,created_by,'sale.attachment.add','sale_attachment',id
        FROM sale_attachments WHERE tenant_id=? AND r2_key=?`).bind(tenantId, key),
    ])
    return c.json({ attachment: inserted.results[0] as SalePhoto }, 201)
  } catch (error) {
    // Confirm whether D1 committed before deleting an object after an ambiguous failure.
    const saved = await db.prepare(`SELECT ${photoFields} FROM sale_attachments WHERE tenant_id=? AND r2_key=?`)
      .bind(tenantId, key).first<SalePhoto>()
    if (saved) return c.json({ attachment: saved })
    await bucket.delete(key).catch(() => undefined)
    const raced = await replay()
    if (raced) return replayResponse(raced)
    if (error instanceof Error && error.message.includes('sale attachment limit')) return c.json(photoLimit, 409)
    throw error
  }
})

sales.get('/:id/attachments/:aid', async c => {
  const id = idOf(c.req.param('id'))
  const aid = idOf(c.req.param('aid'))
  const { tenantId, tenant } = c.var
  if (!id || !aid || !await photoSale(c, id, bizDate(tenant!)).first()) return c.notFound()
  const photo = await c.env.DB.prepare(`SELECT r2_key AS key,content_type AS type FROM sale_attachments
    WHERE tenant_id=? AND invoice_id=? AND id=? AND removed_at IS NULL`)
    .bind(tenantId, id, aid).first<{ key: string; type: string }>()
  if (!photo) return c.notFound()
  const object = await c.env.BUCKET.get(photo.key)
  if (!object) return c.notFound()
  return c.body(object.body, 200, {
    'Content-Type': photo.type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
})

sales.post('/:id/attachments/:aid/remove', limit, async c => {
  const id = idOf(c.req.param('id'))
  const aid = idOf(c.req.param('aid'))
  const payload = await c.req.json<{ reason?: unknown }>().catch(() => null)
  const reason = typeof payload?.reason === 'string' ? payload.reason.trim() : ''
  if (!id || !aid || !reason || reason.length > 500) return c.json(invalid, 400)
  const { tenantId, tenant, user } = c.var
  const day = businessDay(tenant!)
  const sale = await photoSale(c, id, day.day).first<{ status: string }>()
  if (!sale) return c.notFound()
  if (sale.status !== 'done') return c.json(changed, 409)
  const db = c.env.DB
  const [, , updated] = await db.batch([
    accessGuard(c, day),
    photoWriteGuard(c, id, day.day),
    db.prepare(`UPDATE sale_attachments SET removed_by=?,removed_at=unixepoch(),remove_reason=?
      WHERE tenant_id=? AND invoice_id=? AND id=? AND removed_at IS NULL RETURNING id`)
      .bind(user!.id, reason, tenantId, id, aid),
    db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
      SELECT ?,?,'sale.attachment.remove','sale_attachment',?,json_object('reason',?) WHERE changes()=1`)
      .bind(tenantId, user!.id, aid, reason),
  ])
  if (updated.results.length) return c.json({ removed: true })
  const removed = await db.prepare(`SELECT id FROM sale_attachments
    WHERE tenant_id=? AND invoice_id=? AND id=? AND removed_by=? AND remove_reason=?`)
    .bind(tenantId, id, aid, user!.id, reason).first()
  return removed ? c.json({ removed: true }) : c.notFound()
})

sales.post('/:id/void', can('pos.void'), limit, async c => {
  const id = idOf(c.req.param('id'))
  const parsed = safeParse(voidSale, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  const { clientRef, reason } = parsed.output
  const hash = await fingerprint([id, reason])
  const recorded = await findReplay(c, voidOperation, clientRef)
  if (recorded) return replayResponse(c, recorded, id, hash)
  const closure = await operationCancellation(c, voidOperation, clientRef)
  if (closure) return c.json(closure.targetId === id ? cancelled : conflict, 409)

  const found = await findSale(c, id)
  if (!found) return c.notFound()
  const invoice = found.sale

  async function refuse() {
    const latest = await findReplay(c, voidOperation, clientRef)
    return latest ? replayResponse(c, latest, id, hash) : c.json(notVoidable, 409)
  }

  if (invoice.paid !== 0 || invoice.status !== 'done') return refuse()

  const { DB: db } = c.env
  const { tenantId, tenant, user } = c.var

  const { results } = await db.prepare(`SELECT m.id AS movementId,v.id,v.stock,v.stock_value AS stockValue,m.qty,m.value_delta AS delta
    FROM stock_movements m JOIN product_variants v ON v.tenant_id=m.tenant_id AND v.id=m.variant_id
    WHERE m.tenant_id=? AND m.type='sale' AND m.invoice_type='sale' AND m.invoice_id=?`)
    .bind(tenantId, id)
    .all<{ movementId: number; id: number; stock: number; stockValue: number | null; qty: number; delta: number | null }>()

  const totals = new Map<number, number>()
  for (const line of invoice.lines) {
    if (line.variantId !== null) {
      totals.set(line.variantId, (totals.get(line.variantId) ?? 0) + line.baseQuantity)
    }
  }
  if (results.length !== totals.size || results.some(row => totals.get(row.id) !== -row.qty)) return refuse()

  const stocks: {
    movementId: number
    id: number
    stock: number
    stockValue: number | null
    nextStock: number
    nextValue: number
    qty: number
    delta: number
  }[] = []
  for (const row of results) {
    const undone = undoSaleStock(row.stock, row.stockValue, row.qty, row.delta)
    if (!undone) return refuse()
    stocks.push({ movementId: row.movementId, id: row.id, stock: row.stock, stockValue: row.stockValue, ...undone })
  }

  const stocksJson = JSON.stringify(stocks)
  const day = businessDay(tenant!)
  try {
    await db.batch([
      accessGuard(c, day, false, false),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'sale settled or reversed'
        WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i.tenant_id=? AND i.type='sale' AND i.id=?
          AND i.status='done' AND i.paid=0 AND i.due=? AND i.party_id IS ?
          AND NOT EXISTS(SELECT 1 FROM due_allocations a WHERE a.tenant_id=i.tenant_id AND a.party_id=i.party_id AND a.invoice_id=i.id))`)
        .bind(tenantId, id, invoice.due, invoice.customerId),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'sale movement is no longer latest'
        WHERE EXISTS (SELECT 1 FROM json_each(?) e WHERE NOT EXISTS (
          SELECT 1 FROM product_variants v WHERE v.tenant_id=? AND v.id=${quoted('id')}
            AND v.stock=${quoted('stock')} AND v.stock_value IS ${quoted('stockValue')}
            AND ${quoted('movementId')}=(SELECT max(id) FROM stock_movements m
              WHERE m.tenant_id=v.tenant_id AND m.variant_id=v.id)))`).bind(stocksJson, tenantId),
      ...(invoice.customerId !== null ? [customerGuard(c, invoice.customerId, -invoice.due, false)] : []),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
        VALUES(?,?,?,?,?,?,?)`).bind(tenantId, voidOperation, clientRef, user!.id, hash, id, id),
      db.prepare(`UPDATE invoices SET status='void',voided_by=?,voided_at=unixepoch(),void_reason=?
        WHERE tenant_id=? AND type='sale' AND id=?`).bind(user!.id, reason, tenantId, id),
      db.prepare(`UPDATE product_variants AS v SET stock=${quoted('nextStock')},stock_value=${quoted('nextValue')},updated_at=unixepoch()
        FROM json_each(?) e WHERE v.tenant_id=? AND v.id=${quoted('id')}`).bind(stocksJson, tenantId),
      db.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,invoice_id,invoice_type,note,biz_date,created_by)
        SELECT o.tenant_id,${quoted('id')},'void',${quoted('qty')},${quoted('delta')},?,'sale',?,?,o.actor_id
        FROM operation_requests o JOIN json_each(?) e
        WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`).bind(id, reason, day.day, stocksJson, tenantId, voidOperation, clientRef),
      ...(invoice.customerId !== null && invoice.due > 0
        ? [db.prepare("UPDATE parties SET due=due-? WHERE tenant_id=? AND id=? AND type='customer'")
            .bind(invoice.due, tenantId, invoice.customerId)]
        : []),
      db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
        VALUES(?,?,'sale.void','invoice',?,json_object('reason',?))`).bind(tenantId, user!.id, id, reason),
    ])
    const updated = await findSale(c, id)
    return updated ? c.json(updated) : c.notFound()
  } catch (error) {
    const committed = await findReplay(c, voidOperation, clientRef)
    if (committed) return replayResponse(c, committed, id, hash)
    const closed = await operationCancellation(c, voidOperation, clientRef)
    if (closed) return c.json(closed.targetId === id ? cancelled : conflict, 409)
    throw error
  }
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
      db.prepare(`INSERT INTO sale_receipts(
          invoice_id,tenant_id,shop_name,logo,address,mobile,receipt_size,invoice_template,invoice_prefix,invoice_footer,
          customer_name,customer_mobile,customer_address,previous_due,current_due)
        SELECT o.result_id,t.id,t.shop_name,t.logo,t.address,t.mobile,t.receipt_size,t.invoice_template,t.invoice_prefix,t.invoice_footer,
          p.name,p.mobile,p.address,p.due,CASE WHEN p.id IS NOT NULL THEN p.due+? ELSE NULL END
        FROM operation_requests o
        JOIN tenants t ON t.id=o.tenant_id
        LEFT JOIN parties p ON p.tenant_id=o.tenant_id AND p.id=? AND p.type='customer'
        WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`)
        .bind(computedDue, customerId, tenantId, createOperation, clientRef),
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
