import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as v from 'valibot'
import { paymentInput, reversalInput, type DueKind, type DueTransaction, type StatementEntry } from '../../shared/dues'
import { maxPartyDue, partyReference, type Party, type PartyType } from '../../shared/parties'
import { hasPermission } from '../../shared/roles'
import type { App } from '../env'
import { bizDate, businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'

type PartyRow = Omit<Party, 'isActive'> & { isActive: number }
type Helpers = {
  findParty: (c: Context<App>, id: number) => Promise<PartyRow | null>
  accessGuard: (c: Context<App>, type: PartyType, day: ReturnType<typeof businessDay>, manage?: boolean) => D1PreparedStatement
  allowed: (c: Context<App>, type: PartyType) => boolean
  dto: (row: PartyRow) => Party
  idOf: (text: string) => number
}
type Command =
  | { kind: 'payment'; data: v.InferOutput<typeof paymentInput> }
  | { kind: 'reversal'; data: v.InferOutput<typeof reversalInput>; original: number }

const invalid = { error: 'INVALID_INPUT', message: 'Invalid payment details' }
const conflict = { error: 'PAYMENT_CONFLICT', message: 'This reference belongs to another payment action' }
const cancelled = { error: 'PAYMENT_CANCELLED', message: 'This payment action was cancelled' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const limit = bodyLimit({ maxSize: 4096, onError: c => c.json(invalid, 413) })
const operation = (kind: DueKind) => kind === 'payment' ? 'party.payment' : 'party.reversal'
const cancelInput = v.strictObject({ kind: v.picklist(['payment', 'reversal']), clientRef: partyReference })
const transactionColumns = (prefix = '') => [
  'id', 'kind', 'amount', 'payment_method AS method', 'note', 'reverses_id AS reversesId', 'biz_date AS date',
].map(column => prefix + column).join(', ')

function canWrite(c: Context<App>, type: PartyType, kind: DueKind) {
  return hasPermission(c.var.user!.role, type === 'supplier' ? 'supplier.pay' : kind === 'payment' ? 'due.collect' : 'customer.manage')
}

function replay(c: Context<App>, partyId: number, kind: DueKind, ref: string) {
  return c.env.DB.prepare(`SELECT ${transactionColumns('d.')}, o.actor_id AS actorId, o.request_hash AS hash,
    d.party_id AS partyId FROM operation_requests o
    JOIN due_transactions d ON d.tenant_id=o.tenant_id AND d.id=o.result_id AND d.kind=?
    WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?
      AND (?=0 OR d.party_id=?)`)
    .bind(kind, c.var.tenantId, operation(kind), ref, partyId, partyId)
    .first<DueTransaction & { actorId: number; hash: string; partyId: number }>()
}

function replayResult(c: Context<App>, row: NonNullable<Awaited<ReturnType<typeof replay>>>, partyId: number, expectedHash?: string) {
  const { actorId, hash, partyId: recordedParty, ...transaction } = row
  if (actorId !== c.var.user!.id || recordedParty !== partyId || (expectedHash !== undefined && hash !== expectedHash)) {
    return c.json(conflict, 409)
  }
  return c.json({ transaction })
}

async function cancellation(c: Context<App>, id: number, kind: DueKind, ref: string) {
  const closed = await operationCancellation(c, operation(kind), ref)
  if (!closed) return null
  return closed.actorId === c.var.user!.id && closed.targetId === id ? 'cancelled' : 'conflict'
}

const paymentAllocationSql = `
  WITH targets AS (
    SELECT 0 AS source, id, amount, biz_date AS day FROM due_transactions
      WHERE tenant_id=?1 AND party_id=?2 AND kind='opening'
    UNION ALL
    SELECT 1, id, due, biz_date FROM invoices
      WHERE tenant_id=?1 AND party_id=?2 AND status='done' AND due>0
  ), allocated AS (
    SELECT CASE WHEN a.opening_id IS NULL THEN 1 ELSE 0 END AS source,
      coalesce(a.opening_id, a.invoice_id) AS id, sum(a.amount) AS amount
    FROM due_allocations a
    WHERE a.tenant_id=?1 AND a.party_id=?2
      AND NOT EXISTS (
        SELECT 1 FROM due_transactions d WHERE d.tenant_id=a.tenant_id AND d.party_id=a.party_id AND d.reverses_id=a.payment_id
      )
    GROUP BY 1, 2
  ), remaining AS (
    SELECT t.source, t.id, t.day, t.amount-coalesce(a.amount,0) AS amount
    FROM targets t LEFT JOIN allocated a ON a.source=t.source AND a.id=t.id
  ), ordered AS (
    SELECT *, coalesce(sum(amount) OVER (
      ORDER BY day,source,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ),0) AS preceding FROM remaining WHERE amount>0
  )
  INSERT INTO due_allocations(tenant_id,party_id,payment_id,amount,opening_id,invoice_id)
  SELECT ?1, ?2, o.result_id, min(t.amount,?4-t.preceding),
    CASE WHEN t.source=0 THEN t.id END, CASE WHEN t.source=1 THEN t.id END
  FROM ordered t JOIN operation_requests o ON o.tenant_id=?1 AND o.operation='party.payment' AND o.client_ref=?3
  WHERE t.preceding<?4 ORDER BY t.day,t.source,t.id`

const statementSql = `
  WITH events AS (
    SELECT CASE WHEN kind='opening' THEN 0 ELSE 3 END AS source, id, kind,
      CASE WHEN kind='payment' THEN -amount ELSE amount END AS change,
      created_at AS stamp, biz_date AS date, payment_method AS method, note, reverses_id AS reversesId,
      NULL AS invoiceNo, EXISTS(SELECT 1 FROM due_transactions r WHERE r.tenant_id=?1 AND r.party_id=?2 AND r.reverses_id=d.id) AS reversed
      FROM due_transactions d WHERE tenant_id=?1 AND party_id=?2
    UNION ALL
    SELECT 1, id, 'invoice', due, created_at, biz_date, payment_method, NULL, NULL, invoice_no, 0
      FROM invoices WHERE tenant_id=?1 AND party_id=?2
    UNION ALL
    SELECT 2, id, 'invoiceVoid', -due, voided_at, NULL, NULL, void_reason, NULL, invoice_no, 0
      FROM invoices WHERE tenant_id=?1 AND party_id=?2 AND status='void'
  ), balances AS (
    SELECT *, sum(change) OVER (ORDER BY stamp,source,id ROWS UNBOUNDED PRECEDING) AS balance,
      sum(change) OVER () AS closing, count(*) OVER () AS eventCount FROM events
  )
  SELECT * FROM balances WHERE (?3 IS NULL OR (stamp,source,id)<(?3,?4,?5))
  ORDER BY stamp DESC,source DESC,id DESC LIMIT 51`

export function registerDues(routes: Hono<App>, { findParty, accessGuard, allowed, dto, idOf }: Helpers) {
  async function record(c: Context<App>, id: number, command: Command) {
    const party = await findParty(c, id)
    if (!party || !allowed(c, party.type)) return c.notFound()
    const { kind, data: { clientRef } } = command
    if (!canWrite(c, party.type, kind)) return c.json(denied, 403)
    const request = command.kind === 'payment'
      ? [id, command.data.amount, command.data.method, command.data.note || null]
      : [id, command.original, command.data.reason]
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(request)))
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const closed = await cancellation(c, id, kind, clientRef)
    if (closed) return c.json(closed === 'cancelled' ? cancelled : conflict, 409)
    const existing = await replay(c, 0, kind, clientRef)
    if (existing) return replayResult(c, existing, id, hash)

    const db = c.env.DB
    const { tenantId, tenant, user } = c.var
    const day = businessDay(tenant!)
    const direction = party.type === 'customer' ? 'in' : 'out'
    const start = [
      accessGuard(c, party.type, day, kind === 'reversal'),
      db.prepare(`INSERT INTO rejected_business_actions(reason)
        SELECT 'party balance diverged' WHERE NOT EXISTS (
          SELECT 1 FROM parties p WHERE p.tenant_id=?1 AND p.id=?2 AND p.type=?3
          AND p.due=coalesce((SELECT sum(i.due) FROM invoices i WHERE i.tenant_id=?1 AND i.party_id=?2 AND i.status='done'),0)
            +coalesce((SELECT sum(CASE d.kind WHEN 'payment' THEN -d.amount ELSE d.amount END)
              FROM due_transactions d WHERE d.tenant_id=?1 AND d.party_id=?2),0)
        )`).bind(tenantId, id, party.type),
    ]
    const storeReplay = db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
      VALUES (?, ?, ?, ?, ?, last_insert_rowid(), ?)`).bind(tenantId, operation(kind), clientRef, user!.id, hash, id)
    let insert: D1PreparedStatement
    let follow: D1PreparedStatement[]
    if (command.kind === 'payment') {
      const { amount, method, note } = command.data
      start.push(db.prepare(`INSERT INTO rejected_business_actions(reason)
        SELECT 'payment exceeds party due' WHERE NOT EXISTS (
          SELECT 1 FROM parties WHERE tenant_id=? AND id=? AND type=? AND due>=?
        )`).bind(tenantId, id, party.type, amount))
      insert = db.prepare(`INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,payment_method,note,biz_date,created_by)
        VALUES (?,?,?,'payment',?,?,?,?,?) RETURNING ${transactionColumns()}`)
        .bind(tenantId, id, direction, amount, method, note || null, day.day, user!.id)
      follow = [
        db.prepare(paymentAllocationSql).bind(tenantId, id, clientRef, amount),
        db.prepare(`INSERT INTO rejected_business_actions(reason)
          SELECT 'payment allocations do not equal amount' WHERE ?<>coalesce((
            SELECT sum(a.amount) FROM due_allocations a JOIN operation_requests o
              ON o.tenant_id=a.tenant_id AND o.result_id=a.payment_id
            WHERE a.tenant_id=? AND a.party_id=? AND o.operation='party.payment' AND o.client_ref=?
          ),0)`).bind(amount, tenantId, id, clientRef),
        db.prepare('UPDATE parties SET due=due-? WHERE tenant_id=? AND id=? AND type=?').bind(amount, tenantId, id, party.type),
      ]
    } else {
      const { original, data: { reason } } = command
      const originalPayment = await db.prepare(`SELECT id FROM due_transactions
        WHERE tenant_id=? AND party_id=? AND id=? AND kind='payment'`).bind(tenantId, id, original).first()
      if (!originalPayment) return c.notFound()
      start.push(db.prepare(`INSERT INTO rejected_business_actions(reason)
        SELECT 'payment already reversed or balance limit exceeded' WHERE NOT EXISTS (
          SELECT 1 FROM due_transactions d JOIN parties p ON p.tenant_id=d.tenant_id AND p.id=d.party_id
          WHERE d.tenant_id=?1 AND d.party_id=?2 AND d.id=?3 AND d.kind='payment' AND p.type=?4
            AND d.amount<=?5-p.due
            AND NOT EXISTS(SELECT 1 FROM due_transactions r WHERE r.tenant_id=?1 AND r.party_id=?2 AND r.reverses_id=?3)
        )`).bind(tenantId, id, original, party.type, maxPartyDue))
      insert = db.prepare(`INSERT INTO due_transactions(tenant_id,party_id,direction,kind,amount,payment_method,reverses_id,note,biz_date,created_by)
        SELECT tenant_id,party_id,direction,'reversal',amount,payment_method,id,?,?,?
        FROM due_transactions WHERE tenant_id=? AND party_id=? AND id=? AND kind='payment'
        RETURNING ${transactionColumns()}`).bind(reason, day.day, user!.id, tenantId, id, original)
      follow = [
        db.prepare(`UPDATE parties SET due=due+(
          SELECT amount FROM due_transactions WHERE tenant_id=?1 AND party_id=?2 AND id=?3 AND kind='payment'
        ) WHERE tenant_id=?1 AND id=?2 AND type=?4`).bind(tenantId, id, original, party.type),
        db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
          VALUES (?,?,'party.payment.reverse','party',?,json_object('paymentId',?))`).bind(tenantId, user!.id, id, original),
      ]
    }
    try {
      const batch = await db.batch<DueTransaction>([...start, insert, storeReplay, ...follow])
      return c.json({ transaction: batch[start.length].results[0] }, 201)
    } catch (error) {
      // A competing retry can change the balance before its replay record becomes visible here.
      const closed = await cancellation(c, id, kind, clientRef)
      if (closed) return c.json(closed === 'cancelled' ? cancelled : conflict, 409)
      const committed = await replay(c, 0, kind, clientRef)
      if (committed) return replayResult(c, committed, id, hash)
      throw error
    }
  }

  routes.post('/:id/payments', limit, async c => {
    const id = idOf(c.req.param('id'))
    const parsed = v.safeParse(paymentInput, await c.req.json().catch(() => null))
    return id && parsed.success ? record(c, id, { kind: 'payment', data: parsed.output }) : c.json(invalid, 400)
  })
  routes.post('/:id/payments/:paymentId/reverse', limit, async c => {
    const id = idOf(c.req.param('id'))
    const original = idOf(c.req.param('paymentId'))
    const parsed = v.safeParse(reversalInput, await c.req.json().catch(() => null))
    return id && original && parsed.success
      ? record(c, id, { kind: 'reversal', original, data: parsed.output }) : c.json(invalid, 400)
  })
  routes.get('/:id/payment-operation', async c => {
    const id = idOf(c.req.param('id'))
    const kind = c.req.query('kind')
    const ref = v.safeParse(partyReference, c.req.query('clientRef'))
    if (!id || !ref.success || (kind !== 'payment' && kind !== 'reversal')) return c.json(invalid, 400)
    const party = await findParty(c, id)
    if (!party || !allowed(c, party.type)) return c.notFound()
    const closed = await cancellation(c, id, kind, ref.output)
    if (closed === 'conflict') return c.json(conflict, 409)
    if (closed) return c.json({ transaction: null, cancelled: true })
    const existing = await replay(c, id, kind, ref.output)
    return existing ? replayResult(c, existing, id) : c.json({ transaction: null })
  })
  routes.post('/:id/payment-operation/cancel', limit, async c => {
    const id = idOf(c.req.param('id'))
    const data = v.safeParse(cancelInput, await c.req.json().catch(() => null))
    if (!id || !data.success) return c.json(invalid, 400)
    const { kind, clientRef } = data.output
    const party = await findParty(c, id)
    if (!party || !allowed(c, party.type)) return c.notFound()
    if (!canWrite(c, party.type, kind)) return c.json(denied, 403)
    const closed = await cancellation(c, id, kind, clientRef)
    if (closed) return closed === 'cancelled' ? c.json({ transaction: null, cancelled: true }) : c.json(conflict, 409)
    const guard = accessGuard(c, party.type, businessDay(c.var.tenant!), kind === 'reversal')
    const result = await closeOperation(c, operation(kind), clientRef, id, guard)
    if (result.state === 'closed') return c.json({ transaction: null, cancelled: true })
    if (result.state === 'committed') {
      const existing = await replay(c, id, kind, clientRef)
      if (existing && existing.id === result.id) return replayResult(c, existing, id)
    }
    return c.json(conflict, 409)
  })
  routes.get('/:id/statement', async c => {
    const id = idOf(c.req.param('id'))
    const cursor = c.req.query('before')
    const values = cursor === undefined ? [null, null, null] : cursor.split('.').map(idOf)
    if (!id || values.length !== 3 || (cursor !== undefined && (
      !/^\d+\.[0-3]\.\d+$/.test(cursor) || !values[0] || !values[2]
    ))) return c.json(invalid, 400)
    const party = await findParty(c, id)
    if (!party || !allowed(c, party.type)) return c.notFound()
    type LedgerRow = Omit<StatementEntry,'date'|'reversed'> & {
      stamp: number; source: number; date: string | null; reversed: number; closing: number; eventCount: number
    }
    const [confirmed, ledger] = await c.env.DB.batch<PartyRow | LedgerRow>([
      c.env.DB.prepare(`SELECT id,type,customer_category AS customerCategory,name,mobile,address,due,is_active AS isActive
        FROM parties WHERE tenant_id=? AND id=? AND type=?`).bind(c.var.tenantId, id, party.type),
      c.env.DB.prepare(statementSql).bind(c.var.tenantId, id, ...values),
    ])
    const rows = ledger.results as LedgerRow[]
    const currentParty = dto(confirmed.results[0] as PartyRow)
    const last = rows[49]
    return c.json({
      party: currentParty,
      entries: rows.slice(0, 50).map(({ stamp, source: _source, closing: _closing, eventCount: _eventCount, date, reversed, ...entry }) => ({
        ...entry, date: date ?? bizDate(c.var.tenant!, new Date(stamp * 1000)), reversed: Boolean(reversed),
      })),
      closingBalance: rows[0]?.closing ?? (cursor ? currentParty.due : 0),
      eventCount: rows[0]?.eventCount ?? 0,
      next: rows.length > 50 ? `${last.stamp}.${last.source}.${last.id}` : null,
    })
  })
}
