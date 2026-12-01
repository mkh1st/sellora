import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as v from 'valibot'
import type { App } from '../../env'
import { bizDate } from '../../lib/dates'
import { can } from '../../middleware/guard'
import { commitGuard, integer, readBody, tenantColumns } from './platform'

const operation = 'subscription.renew'
const reference = v.pipe(v.string(), v.uuid(), v.toLowerCase())
const renewal = v.strictObject({
  planType: v.picklist(['monthly', 'yearly']),
  amount: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1_000_000_000_000)),
  note: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  clientRef: reference,
})
const invalid = { error: 'INVALID_INPUT', message: 'Invalid subscription details' }
const conflict = { error: 'RENEWAL_CONFLICT', message: 'This renewal reference belongs to another request' }
const paymentColumns = 'id, plan_type AS planType, amount, period_start AS periodStart, period_end AS periodEnd, note, created_at AS createdAt'

type Payment = {
  id: number; planType: 'monthly' | 'yearly'; amount: number; periodStart: string; periodEnd: string;
  note: string | null; createdAt: number
}

async function findReplay(db: D1Database, tenantId: number, clientRef: string) {
  return db.prepare(`
    SELECT o.actor_id AS actorId, o.request_hash AS hash, p.id, p.plan_type AS planType, p.amount,
           p.period_start AS periodStart, p.period_end AS periodEnd, p.note, p.created_at AS createdAt
    FROM operation_requests o JOIN subscription_payments p ON p.tenant_id = o.tenant_id AND p.id = o.result_id
    WHERE o.tenant_id = ? AND o.operation = ? AND o.client_ref = ?
  `).bind(tenantId, operation, clientRef).first<Payment & { actorId: number; hash: string }>()
}

function replayResponse(c: Context<App>, result: NonNullable<Awaited<ReturnType<typeof findReplay>>>, expectedHash?: string) {
  const { actorId, hash, ...payment } = result
  return actorId !== c.var.user!.id || (expectedHash !== undefined && hash !== expectedHash)
    ? c.json(conflict, 409) : c.json({ payment })
}

export const subscriptions = new Hono<App>()
const permission = can('subscription.manage')
const limitBody = bodyLimit({ maxSize: 4096, onError: c => c.json(invalid, 413) })

subscriptions.get('/dashboard', permission, async c => {
  const db = c.env.DB
  const { results: zones } = await db.prepare('SELECT DISTINCT timezone FROM tenants').all<{ timezone: string }>()
  const now = new Date()
  const days = JSON.stringify(Object.fromEntries(zones.map(zone => [zone.timezone, bizDate(zone, now)])))
  const classified = `WITH local_days AS (SELECT key AS zone, value AS today FROM json_each(?)),
    classified AS (
      SELECT ${tenantColumns}, julianday(subscription_end) - julianday(coalesce(today, ?)) AS daysLeft
      FROM tenants LEFT JOIN local_days ON zone = timezone
    )`
  const platformToday = bizDate({ timezone: 'Asia/Dhaka' }, now)
  const [counts, expiring] = await db.batch([
    db.prepare(`${classified}
      SELECT count(*) FILTER (WHERE status = 'active' AND daysLeft >= 0) AS active,
        count(*) FILTER (WHERE status = 'active' AND daysLeft BETWEEN -7 AND -1) AS grace,
        count(*) FILTER (WHERE status = 'active' AND daysLeft < -7) AS expired,
        count(*) FILTER (WHERE status = 'suspended') AS suspended FROM classified`).bind(days, platformToday),
    db.prepare(`${classified}
      SELECT id, shopName, subdomain, planType, subscriptionEnd, status FROM classified
      WHERE status = 'active' AND daysLeft BETWEEN 0 AND 7 ORDER BY daysLeft, id LIMIT 25`).bind(days, platformToday),
  ])
  return c.json({ counts: counts.results[0], expiring: expiring.results })
})

subscriptions.get('/:id/subscription', permission, async c => {
  const id = integer(c.req.param('id'))
  if (!(id > 0)) return c.json(invalid, 400)
  const db = c.env.DB
  if (!(await db.prepare('SELECT id FROM tenants WHERE id = ?').bind(id).first())) return c.notFound()
  const clientRef = c.req.query('clientRef')
  if (clientRef !== undefined) {
    const parsed = v.safeParse(reference, clientRef)
    if (!parsed.success) return c.json(invalid, 400)
    const result = await findReplay(db, id, parsed.output)
    return result ? replayResponse(c, result) : c.json({ payment: null })
  }
  const before = c.req.query('before')
  const cursor = before === undefined ? null : integer(before)
  if (cursor !== null && !(cursor > 0)) return c.json(invalid, 400)
  const { results } = await db.prepare(`SELECT ${paymentColumns} FROM subscription_payments
    WHERE tenant_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT 26`).bind(id, cursor, cursor).all<Payment>()
  const payments = results.slice(0, 25)
  return c.json({ payments, next: results.length > 25 ? payments[24].id : null })
})

subscriptions.post('/:id/subscription', permission, limitBody, async c => {
  const id = integer(c.req.param('id'))
  const parsed = v.safeParse(renewal, await readBody(c))
  if (!(id > 0) || !parsed.success) return c.json(invalid, 400)

  const { planType, amount, clientRef, note: rawNote } = parsed.output
  const note = rawNote || null
  const db = c.env.DB
  const tenant = await db.prepare('SELECT timezone FROM tenants WHERE id = ?').bind(id).first<{ timezone: string }>()
  if (!tenant) return c.notFound()
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([id, planType, amount, note])))
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  const replay = await findReplay(db, id, clientRef)
  if (replay) return replayResponse(c, replay, hash)

  const actorId = c.var.user!.id
  const localToday = bizDate(tenant)
  const interval = planType === 'monthly' ? '+1 month' : '+12 months'
  try {
    const [, , recorded] = await db.batch<Payment>([
      commitGuard(c),
      db.prepare(`INSERT INTO rejected_business_actions (reason)
        SELECT 'tenant timezone changed' WHERE NOT EXISTS (
          SELECT 1 FROM tenants WHERE id = ? AND timezone = ?
        )`).bind(id, tenant.timezone),
      // Compute the period from the row visible inside the batch so distinct renewals stack.
      db.prepare(`WITH base AS (
        SELECT max(subscription_end, ?) AS start FROM tenants WHERE id = ?
      ), target AS (
        SELECT start, date(start, 'start of month', ?) AS first_day,
          date(start, 'start of month', ?, '+1 month', '-1 day') AS last_day FROM base
      )
      INSERT INTO subscription_payments (tenant_id, plan_type, amount, period_start, period_end, note, created_by)
      SELECT ?, ?, ?, start,
        CASE WHEN start = date(start, 'start of month', '+1 month', '-1 day') THEN last_day
          ELSE date(first_day, printf('+%d days',
            min(CAST(strftime('%d', start) AS INTEGER), CAST(strftime('%d', last_day) AS INTEGER)) - 1))
        END, ?, ? FROM target RETURNING ${paymentColumns}`)
        .bind(localToday, id, interval, interval, id, planType, amount, note, actorId),
      db.prepare(`INSERT INTO operation_requests (tenant_id, operation, client_ref, actor_id, request_hash, result_id)
        VALUES (?, ?, ?, ?, ?, last_insert_rowid())`).bind(id, operation, clientRef, actorId, hash),
      db.prepare(`UPDATE tenants SET plan_type = ?, subscription_end = (
        SELECT p.period_end FROM subscription_payments p JOIN operation_requests o
          ON o.tenant_id = p.tenant_id AND o.result_id = p.id
        WHERE o.tenant_id = ? AND o.operation = ? AND o.client_ref = ?
      ) WHERE id = ?`).bind(planType, id, operation, clientRef, id),
      db.prepare(`INSERT INTO audit_logs (user_id, action, entity, entity_id, data)
        SELECT ?, ?, 'tenant', ?, json_object('paymentId', result_id) FROM operation_requests
        WHERE tenant_id = ? AND operation = ? AND client_ref = ?`).bind(actorId, operation, id, id, operation, clientRef),
    ])
    return c.json({ payment: recorded.results[0] }, 201)
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: operation_requests.')) {
      const committed = await findReplay(db, id, clientRef)
      if (committed) return replayResponse(c, committed, hash)
    }
    throw error
  }
})
