import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { safeParse } from 'valibot'
import { catalogCreate, catalogId, catalogNameKey, catalogRename, catalogType, type CatalogItem } from '../../shared/catalog'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { can } from '../middleware/guard'

const columns = 'id, type, name, parent_id AS parentId'
const operation = 'catalog.create'
const invalid = { error: 'INVALID_INPUT', message: 'Invalid catalog details' }
const duplicate = { error: 'DUPLICATE_NAME', message: 'This name already exists' }
const view = can('catalog.view')
const manage = can('catalog.manage')
const limitBody = bodyLimit({ maxSize: 4096, onError: c => c.json(invalid, 413) })

function parsedId(value: string) {
  const parsed = safeParse(catalogId, Number(value))
  return /^\d+$/.test(value) && parsed.success ? parsed.output : undefined
}

export const catalog = new Hono<App>()

function catalogUnique(error: unknown) {
  return error instanceof Error && /UNIQUE constraint failed: index 'catalog_(unique|name_key)'/.test(error.message)
}

catalog.onError((error, c) => {
  if (catalogUnique(error)) return c.json(duplicate, 409)
  if (error.message.includes('FOREIGN KEY constraint failed') && c.req.method === 'DELETE') {
    return c.json({ error: 'IN_USE', message: 'This item is in use' }, 409)
  }
  if (error.message.includes('CHECK constraint failed: business_precondition')) {
    return c.json({ error: 'CATALOG_CHANGED', message: 'Shop access changed. Reload and try again.' }, 409)
  }
  throw error
})

catalog.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('Origin') !== new URL(c.req.url).origin) {
    return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
  }
  await next()
})

function accessGuard(c: Context<App>) {
  const { tenant, tenantId, sessionId, user } = c.var
  const { day, endsAt } = businessDay(tenant!)
  return c.env.DB.prepare(`
    INSERT INTO rejected_business_actions(reason)
    SELECT 'catalog access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t
      JOIN sessions s ON s.tenant_id = t.id
      JOIN users u ON u.id = s.user_id AND u.tenant_id = t.id
      WHERE t.id = ? AND t.status = 'active' AND t.timezone = ?
        AND t.subscription_end >= date(?, '-7 days') AND unixepoch() < ?
        AND s.id = ? AND s.expires_at > unixepoch() AND u.id = ? AND u.is_active = 1
        AND u.role IN ('shop_admin', 'manager')
    )`).bind(tenantId, tenant!.timezone, day, endsAt, sessionId, user!.id)
}

const contentIsJson = (c: Context<App>) =>
  c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json'

function itemById(c: Context<App>, id: number) {
  return c.env.DB.prepare(`SELECT ${columns} FROM catalog_items WHERE tenant_id = ? AND id = ?`)
    .bind(c.var.tenantId, id).first<CatalogItem>()
}

async function legacyNameConflict(c: Context<App>, input: Pick<CatalogItem, 'type' | 'parentId'>, key: string, ownId = 0) {
  // Bootstrap writes and old data have no JS-generated key. Check their non-ASCII names too.
  const { results } = await c.env.DB.prepare(`SELECT name FROM catalog_items
    WHERE tenant_id = ? AND type = ? AND parent_id IS ? AND id <> ?
      AND name_key IS NULL AND name GLOB '*[^ -~]*'`)
    .bind(c.var.tenantId, input.type, input.parentId, ownId).all<{ name: string }>()
  return results.some(row => catalogNameKey(row.name) === key)
}

catalog.get('/', view, async c => {
  const type = safeParse(catalogType, c.req.query('type'))
  const parent = c.req.query('parentId')
  const parentId = parent === undefined ? null : parsedId(parent)
  if (!type.success || parentId === undefined || (parentId !== null && type.output !== 'attribute_value')) {
    return c.json(invalid, 400)
  }
  if (parentId !== null && (await itemById(c, parentId))?.type !== 'attribute') return c.notFound()

  const { results } = await c.env.DB.prepare(`SELECT ${columns} FROM catalog_items
    WHERE tenant_id = ? AND type = ? AND (? IS NULL OR parent_id = ?) ORDER BY name COLLATE NOCASE, id`)
    .bind(c.var.tenantId, type.output, parentId, parentId).all<CatalogItem>()
  return c.json({ items: results })
})

async function findReplay(c: Context<App>, clientRef: string) {
  return c.env.DB.prepare(`
    SELECT actor_id AS actorId, request_hash AS hash, result_id AS resultId
    FROM operation_requests WHERE tenant_id = ? AND operation = ? AND client_ref = ?
  `).bind(c.var.tenantId, operation, clientRef).first<{ actorId: number; hash: string; resultId: number }>()
}

async function replayResponse(c: Context<App>, replay: NonNullable<Awaited<ReturnType<typeof findReplay>>>, hash: string) {
  if (replay.actorId !== c.var.user!.id || replay.hash !== hash) {
    return c.json({ error: 'CATALOG_CONFLICT', message: 'This reference belongs to another request' }, 409)
  }
  const item = await itemById(c, replay.resultId)
  return item ? c.json({ item }) : c.json({ error: 'CATALOG_REMOVED', message: 'The item was deleted' }, 410)
}

catalog.post('/', manage, limitBody, async c => {
  if (!contentIsJson(c)) return c.json(invalid, 400)
  const parsed = safeParse(catalogCreate, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)

  const { type, name, parentId = null, clientRef } = parsed.output
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([type, name, parentId])))
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  const prior = await findReplay(c, clientRef)
  if (prior) return replayResponse(c, prior, hash)
  if (parentId !== null && (await itemById(c, parentId))?.type !== 'attribute') return c.notFound()

  const key = catalogNameKey(name)
  if (await legacyNameConflict(c, { type, parentId }, key)) return c.json(duplicate, 409)
  const { DB: db } = c.env
  try {
    const [, result] = await db.batch<CatalogItem>([
      accessGuard(c),
      db.prepare(`INSERT INTO catalog_items (id, tenant_id, type, name, name_key, parent_id)
        SELECT last_id + 1, ?, ?, ?, ?, ? FROM catalog_item_sequence WHERE singleton = 1
        RETURNING ${columns}`).bind(c.var.tenantId, type, name, key, parentId),
      db.prepare(`INSERT INTO operation_requests (tenant_id, operation, client_ref, actor_id, request_hash, result_id)
        VALUES (?, ?, ?, ?, ?, last_insert_rowid())`).bind(c.var.tenantId, operation, clientRef, c.var.user!.id, hash),
    ])
    return c.json({ item: result.results[0] }, 201)
  } catch (error) {
    // Identical concurrent creates can collide on either unique constraint.
    if (catalogUnique(error) || (error instanceof Error && error.message.includes('UNIQUE constraint failed: operation_requests.'))) {
      const committed = await findReplay(c, clientRef)
      if (committed) return replayResponse(c, committed, hash)
    }
    if (parentId !== null && error instanceof Error && error.message.includes('FOREIGN KEY constraint failed')
      && !(await itemById(c, parentId))) return c.notFound()
    throw error
  }
})

catalog.patch('/:id', manage, limitBody, async c => {
  const id = parsedId(c.req.param('id'))
  if (!id || !contentIsJson(c)) return c.json(invalid, 400)
  const parsed = safeParse(catalogRename, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)

  const current = await itemById(c, id)
  if (!current) return c.notFound()
  const { name } = parsed.output
  const key = catalogNameKey(name)
  if (await legacyNameConflict(c, current, key, id)) return c.json(duplicate, 409)
  const [, result] = await c.env.DB.batch<CatalogItem>([
    accessGuard(c),
    c.env.DB.prepare(`UPDATE catalog_items SET name = ?, name_key = ? WHERE tenant_id = ? AND id = ?
      RETURNING ${columns}`).bind(name, key, c.var.tenantId, id),
  ])
  const item = result.results[0]
  return item ? c.json({ item }) : c.notFound()
})

catalog.delete('/:id', manage, async c => {
  const id = parsedId(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const [, result] = await c.env.DB.batch([
    accessGuard(c),
    c.env.DB.prepare('DELETE FROM catalog_items WHERE tenant_id = ? AND id = ? RETURNING id').bind(c.var.tenantId, id),
  ])
  return result.results.length ? c.body(null, 204) : c.notFound()
})
