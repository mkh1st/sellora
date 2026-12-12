import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse, type InferOutput } from 'valibot'
import {
  correctExpense, expenseAction, expenseClose, expenseDate, expenseReference, newExpense, voidExpense,
  type Expense, type ExpenseAction, type ExpensesPage,
} from '../../shared/expenses'
import { imageInfo } from '../../shared/logo'
import { salePhotoBytes, salePhotoSide } from '../../shared/sale-photos'
import { hasPermission } from '../../shared/roles'
import { saleRanges } from '../../shared/sales'
import type { App } from '../env'
import { bizDate, businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { periodStart } from '../lib/period'
import { can, unauthorized } from '../middleware/guard'

const invalid = { error: 'INVALID_INPUT', message: 'Invalid expense details' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const changed = { error: 'EXPENSE_CHANGED', message: 'Expense or shop access changed' }
const closed = { error: 'EXPENSE_CLOSED', message: 'This expense reference was closed' }
const conflict = { error: 'EXPENSE_CONFLICT', message: 'This reference belongs to another expense request' }
const limit = bodyLimit({ maxSize: 8192, onError: c => c.json(invalid, 413) })
const columns = `id, category, title, amount, payment_method AS paymentMethod, biz_date AS bizDate,
  note, status, replaces_id AS replacesId, void_reason AS voidReason`
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
const operation = (action: ExpenseAction) => 'expense.' + action
const permission = (action: ExpenseAction) => action === 'create' ? 'expense.add' : 'expense.view'
const guardError = (error: unknown) => error instanceof Error && error.message.includes('CHECK constraint failed: business_precondition')

export const expenses = new Hono<App>()

expenses.use('*', async (c, next) => {
  if (c.req.method === 'POST' || c.req.method === 'PATCH') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json(denied, 403)
    if (!(c.req.method === 'POST' && /\/\d+\/photo$/.test(c.req.path)) &&
      c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return c.json(invalid, 400)
  }
  await next()
})

expenses.get('/', can('expense.add'), async c => {
  const { tenantId, tenant, user } = c.var
  const viewAll = hasPermission(user!.role, 'expense.view')
  // Without expense.view only the khata ranges are readable, and only as "my entries of today".
  const asked = c.req.query('range')
  const range = saleRanges.find(item => item === asked)
  if (asked === undefined && !viewAll) return c.json(denied, 403)
  if (asked !== undefined && (!range || c.req.query('date') !== undefined)) return c.json(invalid, 400)
  const effective = range && (viewAll ? range : 'today')
  const owner = viewAll ? null : user!.id
  const today = bizDate(tenant!)
  const period = c.req.query('date') ?? today
  const month = /^\d{4}-\d{2}$/.test(period)
  const from = effective ? periodStart(effective, today) : month ? period + '-01' : period
  const to = effective ? today : month ? period + '-31' : period
  const after = c.req.query('after')
  const cursor = after === undefined ? null : idOf(after)
  if (!safeParse(expenseDate, from).success || cursor === 0) return c.json(invalid, 400)

  const { DB: db } = c.env
  const [rows, totals, recent] = await db.batch([
    db.prepare(`SELECT ${columns}, EXISTS(SELECT 1 FROM expense_photos p
      WHERE p.tenant_id=expenses.tenant_id AND p.expense_id=expenses.id) AS hasPhoto
      FROM expenses WHERE tenant_id=? AND biz_date BETWEEN ? AND ?
      AND (? IS NULL OR created_by=?) AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT 51`)
      .bind(tenantId, from, to, owner, owner, cursor, cursor),
    db.prepare(`SELECT cast(coalesce(sum(amount),0) AS TEXT) AS total,
      cast(coalesce(sum(amount) FILTER (WHERE payment_method='cash'),0) AS TEXT) AS cash FROM expenses
      WHERE tenant_id=? AND biz_date BETWEEN ? AND ? AND status='done' AND (? IS NULL OR created_by=?)`)
      .bind(tenantId, from, to, owner, owner),
    db.prepare(`SELECT category FROM expenses WHERE tenant_id=? AND status='done' AND (? IS NULL OR created_by=?)
      GROUP BY category ORDER BY max(id) DESC LIMIT 8`).bind(tenantId, owner, owner),
  ])
  const rowsPage = (rows.results as (Omit<Expense, 'hasPhoto'> & { hasPhoto: number })[]).slice(0, 50)
    .map(row => ({ ...row, hasPhoto: Boolean(row.hasPhoto) }))
  const sums = totals.results[0] as { total: string; cash: string }
  const exact = (value: string) => Number.isSafeInteger(Number(value)) ? Number(value) : value
  return c.json<ExpensesPage>({
    expenses: rowsPage, total: exact(sums.total), cash: exact(sums.cash), today, period,
    ...(effective && { range: effective, through: today }),
    categories: (recent.results as { category: string }[]).map(item => item.category),
    next: rows.results.length > 50 ? rowsPage[49].id : null,
  })
})

function replayOf(c: Context<App>, action: ExpenseAction, ref: string) {
  return c.env.DB.prepare(`SELECT actor_id AS actorId, request_hash AS hash, result_id AS id
    FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?`)
    .bind(c.var.tenantId, operation(action), ref).first<{ actorId: number; hash: string; id: number }>()
}

expenses.get('/pending', async c => {
  const action = safeParse(expenseAction, c.req.query('action'))
  const ref = safeParse(expenseReference, c.req.query('clientRef'))
  if (!action.success || !ref.success) return c.json(invalid, 400)
  if (!c.var.user) return c.json(unauthorized, 401)
  if (!hasPermission(c.var.user.role, permission(action.output))) return c.json(denied, 403)
  const [prior, cancellation] = await Promise.all([
    replayOf(c, action.output, ref.output),
    operationCancellation(c, operation(action.output), ref.output),
  ])
  if (prior?.actorId === c.var.user.id) return c.json({ id: prior.id })
  if (cancellation) return c.json({ id: null, closed: true })
  return prior ? c.notFound() : c.json({ id: null })
})

function accessGuard(c: Context<App>, action: ExpenseAction, window = businessDay(c.var.tenant!)) {
  const { tenantId, sessionId, user, tenant } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'expense access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end >= date(?, '-7 days')
        AND unixepoch() < ? AND s.id=? AND s.expires_at > unixepoch() AND u.id=? AND u.is_active=1
        AND (u.role IN ('shop_admin','manager') OR (?=1 AND u.role='salesman'))
    )`).bind(tenantId, tenant!.timezone, window.day, window.endsAt, sessionId, user!.id, Number(action === 'create'))
}

expenses.post('/close', limit, async c => {
  if (!c.var.user) return c.json(unauthorized, 401)
  const parsed = safeParse(expenseClose, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { action, clientRef, targetId } = parsed.output
  if (!hasPermission(c.var.user.role, permission(action))) return c.json(denied, 403)
  try {
    const outcome = await closeOperation(c, operation(action), clientRef, targetId ?? null, accessGuard(c, action))
    return outcome.state === 'conflict' ? c.json(conflict, 409) : c.json(outcome)
  } catch (error) {
    if (guardError(error)) return c.json(changed, 409)
    throw error
  }
})

type Mutation =
  | { action: 'create'; data: InferOutput<typeof newExpense> }
  | { action: 'correct'; target: number; data: InferOutput<typeof correctExpense> }
  | { action: 'void'; target: number; data: InferOutput<typeof voidExpense> }

async function write(c: Context<App>, mutation: Mutation) {
  const { action, data: { clientRef } } = mutation
  const { DB: db } = c.env
  const { tenantId, user, tenant } = c.var
  const target = action === 'create' ? null : mutation.target
  // Keep server defaults implicit in the hash so a retry still matches after midnight.
  const { clientRef: _, ...details } = mutation.data
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([target, details])))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const replay = async () => {
    const prior = await replayOf(c, action, clientRef)
    if (prior?.actorId === user!.id) return prior.hash === hash ? c.json({ id: prior.id }) : c.json(conflict, 409)
    const cancellation = await operationCancellation(c, operation(action), clientRef)
    if (cancellation) return c.json(cancellation.targetId === target ? closed : conflict, 409)
    if (prior) return c.json(conflict, 409)
  }

  const prior = await replay()
  if (prior) return prior
  if (target !== null && !(await db.prepare('SELECT id FROM expenses WHERE tenant_id=? AND id=?').bind(tenantId, target).first())) {
    return c.notFound()
  }
  const period = businessDay(tenant!)
  const { day } = period
  const statements = [accessGuard(c, action, period)]

  if (action !== 'create') {
    statements.push(db.prepare(`INSERT INTO rejected_business_actions(reason)
      SELECT 'expense changed' WHERE NOT EXISTS (SELECT 1 FROM expenses
        WHERE tenant_id=? AND id=? AND status='done' AND (?=0 OR biz_date=?))`)
      .bind(tenantId, target, Number(action === 'correct'), day))
    statements.push(db.prepare(`UPDATE expenses SET status='void', voided_by=?, voided_at=unixepoch(), void_reason=?
      WHERE tenant_id=? AND id=?`).bind(user!.id, mutation.data.reason, tenantId, target))
  }
  if (action !== 'void') {
    const { category, title, amount, paymentMethod, note } = mutation.data
    const date = action === 'create' ? mutation.data.bizDate ?? day : day
    statements.push(db.prepare(`INSERT INTO expenses(tenant_id,category,title,amount,payment_method,biz_date,note,created_by,replaces_id)
      VALUES(?,?,?,?,?,?,?,?,?)`).bind(tenantId, category, title, amount, paymentMethod, date, note || null, user!.id, target))
  }
  const replayIndex = statements.length
  statements.push(db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
    VALUES(?,?,?,?,?,coalesce(?,last_insert_rowid()),?) RETURNING result_id AS id`)
    .bind(tenantId, operation(action), clientRef, user!.id, hash, action === 'void' ? target : null, target))
  if (action !== 'create') {
    statements.push(db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
      SELECT tenant_id,actor_id,operation,'expense',target_id,json_object('bizDate',?,'replacementId',
        CASE WHEN operation='expense.correct' THEN result_id END)
      FROM operation_requests WHERE tenant_id=? AND operation=? AND client_ref=?`)
      .bind(day, tenantId, operation(action), clientRef))
  }
  try {
    const result = await db.batch<{ id: number }>(statements)
    return c.json(result[replayIndex].results[0], action === 'void' ? 200 : 201)
  } catch (error) {
    const committed = await replay()
    if (committed) return committed
    if (guardError(error)) return c.json(changed, 409)
    throw error
  }
}

expenses.post('/', can('expense.add'), limit, async c => {
  const input = safeParse(newExpense, await c.req.json().catch(() => null))
  return input.success ? write(c, { action: 'create', data: input.output }) : c.json(invalid, 400)
})

expenses.patch('/:id', can('expense.view'), limit, async c => {
  const target = idOf(c.req.param('id'))
  const input = safeParse(correctExpense, await c.req.json().catch(() => null))
  return target && input.success ? write(c, { action: 'correct', target, data: input.output }) : c.json(invalid, 400)
})

expenses.post('/:id/void', can('expense.view'), limit, async c => {
  const target = idOf(c.req.param('id'))
  const input = safeParse(voidExpense, await c.req.json().catch(() => null))
  return target && input.success ? write(c, { action: 'void', target, data: input.output }) : c.json(invalid, 400)
})


function expensePhoto(c: Context<App>, id: number) {
  return c.env.DB.prepare(`SELECT r2_key AS key, content_type AS type, request_hash AS hash FROM expense_photos
    WHERE tenant_id=? AND expense_id=?`).bind(c.var.tenantId, id).first<{ key: string; type: string; hash: string }>()
}

expenses.get('/:id/photo', can('expense.add'), async c => {
  const id = idOf(c.req.param('id'))
  const { tenantId, tenant, user } = c.var
  if (!id || !await c.env.DB.prepare(`SELECT 1 FROM expenses WHERE tenant_id=? AND id=?
    AND (?=1 OR (created_by=? AND biz_date=?))`).bind(tenantId, id,
    Number(hasPermission(user!.role, 'expense.view')), user!.id, bizDate(tenant!)).first()) return c.notFound()
  const photo = await expensePhoto(c, id)
  const object = photo && await c.env.BUCKET.get(photo.key)
  if (!object) return c.notFound()
  return c.body(object.body, 200, {
    'Content-Type': photo.type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
  })
})

expenses.post('/:id/photo', can('expense.add'), bodyLimit({
  maxSize: salePhotoBytes, onError: c => c.json(invalid, 413),
}), async c => {
  const id = idOf(c.req.param('id'))
  const { DB: db, BUCKET: bucket } = c.env
  const { tenantId, tenant, user } = c.var
  const day = businessDay(tenant!)
  if (!id || !await db.prepare(`SELECT 1 FROM expenses WHERE tenant_id=? AND id=?
    AND created_by=? AND biz_date=? AND status='done'`).bind(tenantId, id, user!.id, day.day).first()) return c.notFound()
  const body = await c.req.arrayBuffer().catch(() => null)
  if (!body) return c.json(invalid, 400)
  if (body.byteLength > salePhotoBytes) return c.json(invalid, 413)
  const info = imageInfo(new Uint8Array(body))
  if (!info || info.type !== c.req.header('Content-Type') || !info.width || !info.height ||
    info.width > salePhotoSide || info.height > salePhotoSide) return c.json(invalid, 400)
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const existing = await expensePhoto(c, id)
  if (existing) return existing.hash === hash ? c.json({ saved: true }) : c.json(conflict, 409)
  const allowance = await db.prepare(`INSERT INTO sale_photo_upload_windows(tenant_id,user_id,minute,attempts)
    VALUES(?,?,unixepoch()/60,1) ON CONFLICT(tenant_id,user_id) DO UPDATE SET minute=excluded.minute,
    attempts=CASE WHEN minute=excluded.minute THEN attempts+1 ELSE 1 END
    WHERE minute<>excluded.minute OR attempts<20 RETURNING attempts`).bind(tenantId, user!.id).first()
  if (!allowance) return c.json({ error: 'RATE_LIMITED' }, 429)

  const key = `tenants/${tenantId}/expenses/${id}/${crypto.randomUUID()}`
  await bucket.put(key, body, { httpMetadata: { contentType: info.type } })
  try {
    await db.batch([
      accessGuard(c, 'create', day),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'expense changed' WHERE NOT EXISTS (
        SELECT 1 FROM expenses WHERE tenant_id=? AND id=? AND created_by=? AND biz_date=? AND status='done'
      )`).bind(tenantId, id, user!.id, day.day),
      db.prepare(`INSERT INTO expense_photos(tenant_id,expense_id,r2_key,content_type,request_hash)
        VALUES(?,?,?,?,?)`).bind(tenantId, id, key, info.type, hash),
      db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id)
        VALUES(?,?,'expense.photo.add','expense',?)`).bind(tenantId, user!.id, id),
    ])
    return c.json({ saved: true }, 201)
  } catch (error) {
    const saved = await expensePhoto(c, id)
    if (saved?.key !== key) await bucket.delete(key).catch(() => undefined)
    if (saved) return saved.hash === hash ? c.json({ saved: true }) : c.json(conflict, 409)
    if (guardError(error)) return c.json(changed, 409)
    throw error
  }
})
