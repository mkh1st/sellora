import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import * as v from 'valibot'
import { newParty, partyChanges, partyReference, partyType, type Party, type PartyType } from '../../shared/parties'
import { hasPermission } from '../../shared/roles'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { unauthorized } from '../middleware/guard'
import { registerDues } from './dues'

const operation = 'party.create'
const invalid = { error: 'INVALID_INPUT', message: 'Invalid party details' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const conflict = { error: 'PARTY_CREATE_CONFLICT', message: 'This reference belongs to another creation request' }
const limit = bodyLimit({ maxSize: 4096, onError: c => c.json(invalid, 413) })
const columns = ['id', 'type', 'customer_category AS customerCategory', 'name', 'mobile', 'address', 'due', 'is_active AS isActive']
type PartyRow = Omit<Party, 'isActive'> & { isActive: number }
const dto = (row: PartyRow): Party => ({ ...row, isActive: row.isActive === 1 })
const idOf = (text: string) => /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : 0

const permission = (type: PartyType, manage = false) => type === 'supplier'
  ? 'supplier.manage' : manage ? 'customer.manage' : 'customer.add'
const allowed = (c: Context<App>, type: PartyType, manage = false) =>
  hasPermission(c.var.user!.role, permission(type, manage))

function accessGuard(c: Context<App>, type: PartyType, { day, endsAt }: ReturnType<typeof businessDay>, manage = false) {
  const { tenant, tenantId, sessionId, user } = c.var
  const salesAllowed = type === 'customer' && !manage
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'shop access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t
      JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=?
        AND t.subscription_end >= date(?, '-7 days')
        AND unixepoch() < ?
        AND s.id=? AND s.expires_at > unixepoch() AND u.id=? AND u.is_active=1
        AND (u.role IN ('shop_admin','manager') OR (?=1 AND u.role='salesman'))
    )`).bind(tenantId, tenant!.timezone, day, endsAt, sessionId, user!.id, Number(salesAllowed))
}

function findParty(c: Context<App>, id: number) {
  return c.env.DB.prepare(`SELECT ${columns.join(', ')} FROM parties WHERE tenant_id=? AND id=?`)
    .bind(c.var.tenantId, id).first<PartyRow>()
}

async function result(c: Context<App>, row: PartyRow) {
  const duplicate = row.mobile && await c.env.DB.prepare(
    'SELECT id FROM parties WHERE tenant_id=? AND id<>? AND is_active=1 AND mobile=? AND type=? LIMIT 1',
  ).bind(c.var.tenantId, row.id, row.mobile, row.type).first()
  return { party: dto(row), duplicateMobile: Boolean(duplicate) }
}

async function findReplay(c: Context<App>, clientRef: string, type: PartyType) {
  return c.env.DB.prepare(`SELECT ${columns.map(column => `p.${column}`).join(', ')},
    o.actor_id AS actorId, o.request_hash AS hash FROM operation_requests o
    JOIN parties p ON p.tenant_id=o.tenant_id AND p.id=o.result_id
    WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=? AND p.type=?`)
    .bind(c.var.tenantId, operation, clientRef, type).first<PartyRow & { actorId: number; hash: string }>()
}

async function replay(c: Context<App>, row: NonNullable<Awaited<ReturnType<typeof findReplay>>>, expectedHash?: string) {
  const { actorId, hash, ...party } = row
  if (actorId !== c.var.user!.id || (expectedHash !== undefined && hash !== expectedHash)) return c.json(conflict, 409)
  return c.json(await result(c, party))
}

export const parties = new Hono<App>()
parties.onError((error, c) => {
  if (error.message.includes('CHECK constraint failed: business_precondition')) {
    return c.json({ error: 'PARTIES_CHANGED', message: 'Shop access or party changed. Reload and try again.' }, 409)
  }
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})
parties.use('*', async (c, next) => {
  if (!c.var.user) return c.json(unauthorized, 401)
  if (!c.var.tenant) return c.notFound()
  if (['POST', 'PATCH', 'DELETE'].includes(c.req.method)) {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) return c.json(denied, 403)
    if (c.req.method !== 'DELETE' && c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json(invalid, 400)
    }
  }
  await next()
})

parties.get('/', async c => {
  const parsed = v.safeParse(partyType, c.req.query('type') ?? 'customer')
  const query = (c.req.query('q') ?? '').trim()
  const due = c.req.query('hasDue') ?? 'false'
  const status = c.req.query('status') ?? 'active'
  const after = c.req.query('after')
  const cursor = after === undefined ? 0 : idOf(after)
  if (!parsed.success || query.length > 120 || !['true', 'false'].includes(due) ||
    !['active', 'archived'].includes(status) || (after !== undefined && !cursor)) return c.json(invalid, 400)
  if (!allowed(c, parsed.output)) return c.json(denied, 403)
  const { results } = await c.env.DB.prepare(`SELECT ${columns.join(', ')} FROM parties
    WHERE tenant_id=? AND type=? AND is_active=? AND (?=0 OR due>0)
      AND (instr(lower(name), lower(?))>0 OR instr(mobile, ?)>0) AND id>?
    ORDER BY id LIMIT 51`).bind(c.var.tenantId, parsed.output, Number(status === 'active'),
    Number(due === 'true'), query, query, cursor).all<PartyRow>()
  const page = results.slice(0, 50).map(dto)
  return c.json({ parties: page, next: results.length > 50 ? page[49].id : null })
})

parties.get('/creation', async c => {
  const type = v.safeParse(partyType, c.req.query('type'))
  const ref = v.safeParse(partyReference, c.req.query('clientRef'))
  if (!type.success || !ref.success) return c.json(invalid, 400)
  if (!allowed(c, type.output)) return c.json(denied, 403)
  const row = await findReplay(c, ref.output, type.output)
  return row ? replay(c, row) : c.json({ party: null })
})

parties.get('/:id', async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const row = await findParty(c, id)
  if (!row || !allowed(c, row.type)) return c.notFound()
  return c.json({ party: dto(row) })
})

parties.post('/', limit, async c => {
  const parsed = v.safeParse(newParty, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { name, type, mobile, address, customerCategory, openingDue, clientRef } = parsed.output
  if (!allowed(c, type, openingDue > 0)) return c.json(denied, 403)
  const normalizedAddress = address || null
  const digest = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify([type, name, mobile, normalizedAddress, customerCategory, openingDue])))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const recorded = await findReplay(c, clientRef, type)
  if (recorded) return replay(c, recorded, hash)

  const db = c.env.DB
  const { tenantId, tenant, user } = c.var
  const localDay = businessDay(tenant!)
  try {
    const [, inserted] = await db.batch<PartyRow>([
      accessGuard(c, type, localDay, openingDue > 0),
      db.prepare(`INSERT INTO parties (tenant_id, type, customer_category, name, mobile, address, due)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${columns.join(', ')}`)
        .bind(tenantId, type, customerCategory, name, mobile, normalizedAddress, openingDue),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
        VALUES (?, ?, ?, ?, ?, last_insert_rowid())`).bind(tenantId, operation, clientRef, user!.id, hash),
      db.prepare(`INSERT INTO due_transactions (tenant_id,party_id,direction,kind,amount,biz_date,created_by)
        SELECT tenant_id,result_id,?,'opening',?,?,? FROM operation_requests
        WHERE tenant_id=? AND operation=? AND client_ref=? AND ?>0`)
        .bind(type === 'customer' ? 'in' : 'out', openingDue, localDay.day, user!.id, tenantId, operation, clientRef, openingDue),
    ])
    return c.json(await result(c, inserted.results[0]), 201)
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: operation_requests.')) {
      const committed = await findReplay(c, clientRef, type)
      return committed ? replay(c, committed, hash) : c.json(conflict, 409)
    }
    throw error
  }
})

parties.patch('/:id', limit, async c => {
  const id = idOf(c.req.param('id'))
  const parsed = v.safeParse(partyChanges, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  const row = await findParty(c, id)
  if (!row || !allowed(c, row.type)) return c.notFound()
  if (!allowed(c, row.type, true)) return c.json(denied, 403)
  const { name, mobile, address, customerCategory } = parsed.output
  if (customerCategory !== undefined && (row.type === 'customer') !== (customerCategory !== null)) return c.json(invalid, 400)

  const [, updated] = await c.env.DB.batch<PartyRow>([
    accessGuard(c, row.type, businessDay(c.var.tenant!), true),
    c.env.DB.prepare(`UPDATE parties SET name=coalesce(?,name), customer_category=coalesce(?,customer_category),
      mobile=CASE WHEN ? THEN ? ELSE mobile END,
      address=CASE WHEN ? THEN ? ELSE address END
      WHERE tenant_id=? AND id=? AND type=? AND is_active=1 RETURNING ${columns.join(', ')}`)
      .bind(name ?? null, customerCategory ?? null, Number(mobile !== undefined), mobile ?? null,
        Number(address !== undefined), address || null, c.var.tenantId, id, row.type),
  ])
  return updated.results[0] ? c.json(await result(c, updated.results[0])) : c.notFound()
})

parties.delete('/:id', async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const row = await findParty(c, id)
  if (!row || !allowed(c, row.type)) return c.notFound()
  if (!allowed(c, row.type, true)) return c.json(denied, 403)
  await c.env.DB.batch([
    accessGuard(c, row.type, businessDay(c.var.tenant!), true),
    c.env.DB.prepare('UPDATE parties SET is_active=0 WHERE tenant_id=? AND id=? AND type=?')
      .bind(c.var.tenantId, id, row.type),
  ])
  return c.body(null, 204)
})

registerDues(parties, { findParty, accessGuard, allowed, dto, idOf })
