import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { optional, safeParse, strictObject, type InferOutput } from 'valibot'
import { catalogId, catalogNameKey, catalogReference } from '../../shared/catalog'
import { newProduct, productChanges, type Product, type ProductList, type ProductListItem, type ProductVariant } from '../../shared/products'
import { hasPermission } from '../../shared/roles'
import type { App } from '../env'
import { businessDay } from '../lib/dates'
import { closeOperation, operationCancellation } from '../lib/operation-cancellations'
import { can } from '../middleware/guard'

const createOperation = 'product.create'
const editOperation = 'product.edit'
const invalid = { error: 'INVALID_INPUT', message: 'Invalid product details' }
const conflict = { error: 'PRODUCT_CONFLICT', message: 'This reference belongs to another product request' }
const changed = { error: 'PRODUCT_CHANGED', message: 'Product or shop access changed. Reload and try again.' }
const cancelled = { error: 'OPERATION_CANCELLED', message: 'This save was cancelled' }
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
const view = can('catalog.view')
const manage = can('catalog.manage')
const limit = bodyLimit({ maxSize: 48 * 1024, onError: c => c.json(invalid, 413) })
const fields = {
  name: 'name', categoryId: 'category_id', brandId: 'brand_id', saleUnitId: 'sale_unit_id',
  purchaseUnitId: 'purchase_unit_id', unitRate: 'unit_rate', purchasePrice: 'purchase_price',
}
const columnList = Object.entries(fields).map(([key, column]) => `${column} AS ${key}`).join(', ')
type ProductRow = Omit<Product, 'isActive' | 'variants'> & { isActive: number }
type VariantRow = Omit<ProductVariant, 'isActive' | 'values'> & { isActive: number; valuesJson: string }
type VariantInput = InferOutput<typeof newProduct>['variants'][number]
type VariantWrite = Omit<ProductVariant, 'id'> & {
  id: number | null; stockValue: number | null; combinationKey: string | null; nameKey: string
}

export const products = new Hono<App>()

products.onError((error, c) => {
  const message = error.message
  if (message.includes('operation reference closed')) return c.json(cancelled, 409)
  if (message.includes('FOREIGN KEY constraint failed')) return c.notFound()
  if (message.includes('Cannot change a product base unit with history')) {
    return c.json({ error: 'BASE_UNIT_IN_USE', message: 'The sale unit is locked once stock or sales history exists' }, 409)
  }
  if (message.includes('UNIQUE constraint failed: product_variants.tenant_id, product_variants.barcode')) {
    return c.json({ error: 'BARCODE_TAKEN', message: 'This barcode is already assigned' }, 409)
  }
  if (message.includes("index 'variant_attribute_combination'") || message.includes('product_variants.combination_key')) {
    return c.json({ error: 'DUPLICATE_COMBINATION', message: 'Each attribute combination can be used once' }, 409)
  }
  if (message.includes("index 'variant_normalized_name'") || message.includes('product_variants.name')) {
    return c.json({ error: 'DUPLICATE_VARIANT', message: 'Each variant needs a distinct name' }, 409)
  }
  if (message.includes('CHECK constraint failed: business_precondition')) return c.json(changed, 409)
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

products.use('*', async (c, next) => {
  const method = c.req.method
  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) {
      return c.json({ error: 'FORBIDDEN', message: 'Permission denied' }, 403)
    }
    if (method !== 'DELETE' && c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json(invalid, 400)
    }
  }
  await next()
})

function accessGuard(c: Context<App>, localDay: ReturnType<typeof businessDay>) {
  const { tenant, tenantId, sessionId, user } = c.var
  return c.env.DB.prepare(`INSERT INTO rejected_business_actions(reason)
    SELECT 'product access changed' WHERE NOT EXISTS (
      SELECT 1 FROM tenants t JOIN sessions s ON s.tenant_id=t.id
      JOIN users u ON u.tenant_id=t.id AND u.id=s.user_id
      WHERE t.id=? AND t.status='active' AND t.timezone=? AND t.subscription_end>=date(?,'-7 days')
        AND unixepoch()<? AND s.id=? AND s.expires_at>unixepoch() AND u.id=? AND u.is_active=1
        AND u.role IN ('shop_admin','manager')
    )`).bind(tenantId, tenant!.timezone, localDay.day, localDay.endsAt, sessionId, user!.id)
}

async function findProduct(c: Context<App>, id: number): Promise<Product | null> {
  const db = c.env.DB
  const tenant = c.var.tenantId
  const [result, rows] = await db.batch<ProductRow | VariantRow>([
    db.prepare(`SELECT id,${columnList},is_active AS isActive,revision FROM products WHERE tenant_id=? AND id=?`).bind(tenant, id),
    db.prepare(`SELECT v.id,v.name,v.barcode,v.sale_price AS salePrice,v.low_stock AS lowStock,v.stock,v.is_active AS isActive,
      (SELECT json_group_array(json_object('attributeId',a.attribute_id,'valueId',a.value_id))
       FROM variant_attribute_values a WHERE a.tenant_id=v.tenant_id AND a.variant_id=v.id) AS valuesJson
      FROM product_variants v WHERE v.tenant_id=? AND v.product_id=? ORDER BY v.id`).bind(tenant, id),
  ])
  const row = result.results[0] as ProductRow | undefined
  if (!row) return null
  const { purchasePrice, ...visible } = row
  return {
    ...visible, isActive: row.isActive === 1,
    ...(hasPermission(c.var.user!.role, 'cost.view') && { purchasePrice }),
    variants: (rows.results as VariantRow[]).map(({ valuesJson, ...variant }) => ({
      ...variant, isActive: variant.isActive === 1, values: JSON.parse(valuesJson),
    })),
  }
}

async function fingerprint(body: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

const findReplay = (c: Context<App>, operation: string, clientRef: string) =>
  c.env.DB.prepare(`SELECT actor_id AS actorId,request_hash AS hash,result_id AS resultId FROM operation_requests
    WHERE tenant_id=? AND operation=? AND client_ref=?`)
    .bind(c.var.tenantId, operation, clientRef).first<{ actorId: number; hash: string; resultId: number }>()

async function replayResponse(c: Context<App>, row: NonNullable<Awaited<ReturnType<typeof findReplay>>>, hash?: string, id?: number) {
  if (row.actorId !== c.var.user!.id || (hash !== undefined && row.hash !== hash) || (id !== undefined && row.resultId !== id)) {
    return c.json(conflict, 409)
  }
  return c.json({ product: await findProduct(c, row.resultId) })
}

function variantWrite(input: VariantInput, existing?: ProductVariant, isActive = existing?.isActive ?? true): VariantWrite {
  const name = input.name ?? existing?.name ?? 'Default'
  const values = [...(input.values ?? existing?.values ?? [])].sort((a, b) => a.attributeId - b.attributeId)
  const stock = input.openingStock ?? 0
  return {
    id: existing?.id ?? null, name, nameKey: catalogNameKey(name), values,
    combinationKey: values.length ? values.map(value => `${value.attributeId}:${value.valueId}`).join(',') : null,
    barcode: input.barcode === undefined ? existing?.barcode ?? null : input.barcode,
    salePrice: input.salePrice, lowStock: input.lowStock ?? existing?.lowStock ?? 0,
    stock, stockValue: stock > 0 ? input.openingValue ?? null : 0, isActive,
  }
}

function rowsValid(rows: VariantWrite[]) {
  return rows.every(row => row.nameKey !== 'default' || !row.values.length)
}

const conversionValid = (saleUnitId: number | null, purchaseUnitId: number | null, unitRate: number) =>
  unitRate === 1000 || (purchaseUnitId !== null && purchaseUnitId !== saleUnitId)

const field = (name: string) => `json_extract(j.value,'$.${name}')`

function insertVariants(c: Context<App>, operation: string, ref: string, rows: VariantWrite[], day: string) {
  if (!rows.length) return []
  const db = c.env.DB
  const data = JSON.stringify(rows)
  const from = `FROM operation_requests o JOIN json_each(?) j WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`
  return [
    db.prepare(`INSERT INTO product_variants(tenant_id,product_id,name,name_key,combination_key,barcode,sale_price,low_stock,stock,stock_value)
      SELECT o.tenant_id,o.result_id,${['name','nameKey','combinationKey','barcode','salePrice','lowStock','stock','stockValue'].map(field).join(',')}
      ${from}`).bind(data, c.var.tenantId, operation, ref),
    db.prepare(`INSERT INTO stock_movements(tenant_id,variant_id,type,qty,value_delta,biz_date,created_by)
      SELECT o.tenant_id,v.id,'opening',v.stock,v.stock_value,?,o.actor_id
      FROM operation_requests o JOIN json_each(?) j JOIN product_variants v
        ON v.tenant_id=o.tenant_id AND v.product_id=o.result_id AND v.name=${field('name')} COLLATE BINARY
      WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=? AND v.stock>0`).bind(day, data, c.var.tenantId, operation, ref),
    db.prepare(`INSERT INTO variant_attribute_values(tenant_id,variant_id,attribute_id,value_id)
      SELECT o.tenant_id,v.id,json_extract(a.value,'$.attributeId'),json_extract(a.value,'$.valueId')
      FROM operation_requests o JOIN json_each(?) j JOIN product_variants v
        ON v.tenant_id=o.tenant_id AND v.product_id=o.result_id AND v.name=${field('name')} COLLATE BINARY
      JOIN json_each(j.value,'$.values') a
      WHERE o.tenant_id=? AND o.operation=? AND o.client_ref=?`).bind(data, c.var.tenantId, operation, ref),
  ]
}

function editVariants(c: Context<App>, productId: number, rows: VariantWrite[]) {
  if (!rows.length) return []
  const db = c.env.DB
  const t = c.var.tenantId
  const data = JSON.stringify(rows)
  return [
    db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
      SELECT v.tenant_id,?,'variant.sale_price','product_variant',v.id,
        json_object('from',v.sale_price,'to',${field('salePrice')})
      FROM product_variants v JOIN json_each(?) j ON v.id=${field('id')}
      WHERE v.tenant_id=? AND v.product_id=? AND v.sale_price IS NOT ${field('salePrice')}`)
      .bind(c.var.user!.id, data, t, productId),
    db.prepare(`UPDATE product_variants AS v SET
      name=${field('name')},name_key=${field('nameKey')},combination_key=${field('combinationKey')},
      barcode=${field('barcode')},sale_price=${field('salePrice')},low_stock=${field('lowStock')},
      is_active=${field('isActive')},updated_at=unixepoch()
      FROM json_each(?) j WHERE v.tenant_id=? AND v.product_id=? AND v.id=${field('id')}`).bind(data, t, productId),
    db.prepare(`DELETE FROM variant_attribute_values WHERE tenant_id=? AND variant_id IN (
      SELECT v.id FROM product_variants v JOIN json_each(?) j ON v.id=${field('id')}
      WHERE v.tenant_id=? AND v.product_id=?)`).bind(t, data, t, productId),
    db.prepare(`INSERT INTO variant_attribute_values(tenant_id,variant_id,attribute_id,value_id)
      SELECT v.tenant_id,v.id,json_extract(a.value,'$.attributeId'),json_extract(a.value,'$.valueId')
      FROM product_variants v JOIN json_each(?) j ON v.id=${field('id')} JOIN json_each(j.value,'$.values') a
      WHERE v.tenant_id=? AND v.product_id=?`).bind(data, t, productId),
  ]
}

products.get('/', view, async c => {
  const query = (c.req.query('q') ?? '').trim()
  const after = c.req.query('after')
  const page = c.req.query('page')
  const category = c.req.query('category')
  const low = c.req.query('low')
  const cursor = after === undefined ? null : idOf(after)
  const pageNumber = page === undefined ? 1 : idOf(page)
  const categoryId = category === undefined ? null : idOf(category)
  if (query.length > 120 || cursor === 0 || categoryId === 0 || !pageNumber || pageNumber > 1000
    || (after !== undefined && page !== undefined) || (low !== undefined && low !== '0' && low !== '1')) {
    return c.json(invalid, 400)
  }

  type ListRow = Omit<ProductListItem, 'isActive' | 'variants'> & { isActive: number; variantsJson: string }
  type ListVariant = Omit<ProductListItem['variants'][number], 'isActive'> & { isActive: number }
  const { results } = await c.env.DB.prepare(`
    WITH filtered AS (
      SELECT p.id,p.name,p.is_active,p.category_id,p.revision FROM products p
      WHERE p.tenant_id=?1 AND p.id>coalesce(?2,0) AND (?3 IS NULL OR p.category_id=?3)
        AND (?4='' OR instr(lower(p.name),lower(?4))>0 OR p.id=(
          SELECT b.product_id FROM product_variants b WHERE b.tenant_id=?1 AND b.barcode=?4
        ))
        AND (?5=0 OR (p.is_active=1 AND EXISTS (
          SELECT 1 FROM product_variants l WHERE l.tenant_id=?1 AND l.product_id=p.id
            AND l.is_active=1 AND l.stock<=l.low_stock
        )))
      ORDER BY p.id LIMIT 51 OFFSET ?6
    )
    SELECT p.id,p.name,p.is_active AS isActive,p.category_id AS categoryId,c.name AS categoryName,p.revision,
      (SELECT json_group_array(json_object('id',v.id,'name',v.name,'isActive',v.is_active,'barcode',v.barcode,
        'salePrice',v.sale_price,'stock',v.stock,'lowStock',v.low_stock) ORDER BY v.id)
        FROM product_variants v WHERE v.tenant_id=?1 AND v.product_id=p.id) AS variantsJson
    FROM filtered p LEFT JOIN catalog_items c ON c.tenant_id=?1 AND c.id=p.category_id AND c.type='category'
    ORDER BY p.id
  `).bind(c.var.tenantId, cursor, categoryId, query, Number(low === '1'), (pageNumber - 1) * 50).all<ListRow>()
  const products = results.slice(0, 50).map(({ variantsJson, ...row }) => ({
    ...row, isActive: row.isActive === 1,
    variants: (JSON.parse(variantsJson) as ListVariant[]).map(variant => ({ ...variant, isActive: variant.isActive === 1 })),
  }))
  return c.json<ProductList>({ products, next: results.length > 50 ? products[49].id : null })
})

products.get('/creation', manage, async c => {
  const ref = safeParse(catalogReference, c.req.query('clientRef'))
  const requested = c.req.query('productId')
  const id = requested === undefined ? undefined : idOf(requested)
  if (!ref.success || id === 0) return c.json(invalid, 400)
  const operation = id === undefined ? createOperation : editOperation
  const row = await findReplay(c, operation, ref.output)
  if (row) return replayResponse(c, row, undefined, id)
  const cancellation = await operationCancellation(c, operation, ref.output)
  if (cancellation && (cancellation.actorId !== c.var.user!.id || cancellation.targetId !== (id ?? null))) {
    return c.json(conflict, 409)
  }
  return cancellation ? c.json({ product: null, cancelled: true }) : c.json({ product: null })
})

const cancelProduct = strictObject({ clientRef: catalogReference, productId: optional(catalogId) })

products.post('/creation', manage, limit, async c => {
  const parsed = safeParse(cancelProduct, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { clientRef, productId } = parsed.output
  if (productId !== undefined && !(await findProduct(c, productId))) return c.notFound()
  const operation = productId === undefined ? createOperation : editOperation
  const terminal = await closeOperation(c, operation, clientRef, productId ?? null,
    accessGuard(c, businessDay(c.var.tenant!)))
  if (terminal.state === 'conflict') return c.json(conflict, 409)
  if (terminal.state === 'committed') return c.json({ product: await findProduct(c, terminal.id) })
  return c.json({ product: null, cancelled: true })
})

products.get('/:id', view, async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  const product = await findProduct(c, id)
  return product ? c.json({ product }) : c.notFound()
})

products.post('/', manage, limit, async c => {
  const parsed = safeParse(newProduct, await c.req.json().catch(() => null))
  if (!parsed.success) return c.json(invalid, 400)
  const { clientRef, variants, name, categoryId, brandId, saleUnitId, purchaseUnitId, unitRate, purchasePrice } = parsed.output
  const rows = variants.map(row => variantWrite(row))
  if (!conversionValid(saleUnitId, purchaseUnitId ?? null, unitRate)
    || !rowsValid(rows) || (rows.length > 1 && rows.some(row => row.nameKey === 'default'))) return c.json(invalid, 400)
  const hash = await fingerprint(parsed.output)
  const recorded = await findReplay(c, createOperation, clientRef)
  if (recorded) return replayResponse(c, recorded, hash)

  const { DB: db } = c.env
  const { tenant, tenantId, user } = c.var
  const day = businessDay(tenant!)
  try {
    const [, inserted] = await db.batch<{ id: number }>([
      accessGuard(c, day),
      db.prepare(`INSERT INTO products(tenant_id,name,category_id,brand_id,sale_unit_id,purchase_unit_id,unit_rate,purchase_price)
        VALUES (?,?,?,?,?,?,?,?) RETURNING id`).bind(tenantId, name, categoryId ?? null, brandId ?? null,
        saleUnitId, purchaseUnitId ?? null, unitRate, purchasePrice ?? null),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id)
        VALUES (?,?,?,?,?,last_insert_rowid())`).bind(tenantId, createOperation, clientRef, user!.id, hash),
      ...insertVariants(c, createOperation, clientRef, rows, day.day),
    ])
    return c.json({ product: await findProduct(c, inserted.results[0].id) }, 201)
  } catch (error) {
    const committed = await findReplay(c, createOperation, clientRef)
    if (committed) return replayResponse(c, committed, hash)
    throw error
  }
})

products.patch('/:id', manage, limit, async c => {
  const id = idOf(c.req.param('id'))
  const parsed = safeParse(productChanges, await c.req.json().catch(() => null))
  if (!id || !parsed.success) return c.json(invalid, 400)
  const { clientRef, variants = [], revision, isActive, ...details } = parsed.output
  const hash = await fingerprint([id, parsed.output])
  const recorded = await findReplay(c, editOperation, clientRef)
  if (recorded) return replayResponse(c, recorded, hash, id)
  const current = await findProduct(c, id)
  if (!current) return c.notFound()
  if (current.revision !== revision) {
    const committed = await findReplay(c, editOperation, clientRef)
    return committed ? replayResponse(c, committed, hash, id) : c.json(changed, 409)
  }
  const { saleUnitId, purchaseUnitId, unitRate } = details
  if ((saleUnitId !== undefined || purchaseUnitId !== undefined || unitRate !== undefined)
    && !conversionValid(saleUnitId ?? current.saleUnitId,
      purchaseUnitId === undefined ? current.purchaseUnitId : purchaseUnitId, unitRate ?? current.unitRate)) {
    return c.json(invalid, 400)
  }

  const appended: VariantWrite[] = []
  const edited: VariantWrite[] = []
  for (const row of variants) {
    if ('id' in row) {
      const old = current.variants.find(variant => variant.id === row.id)
      if (!old) return c.notFound()
      edited.push(variantWrite({ ...row, salePrice: row.salePrice ?? old.salePrice }, old, row.isActive))
    } else appended.push(variantWrite(row))
  }
  if (current.variants.length + appended.length > 24 || !rowsValid([...appended, ...edited])) return c.json(invalid, 400)

  const { DB: db } = c.env
  const { tenant, tenantId, user } = c.var
  const day = businessDay(tenant!)
  const assignments: string[] = []
  const args: (string | number | null)[] = []
  for (const [key, column] of Object.entries(fields)) {
    const value = details[key as keyof typeof fields]
    if (value !== undefined) { assignments.push(column + '=?'); args.push(value) }
  }
  if (isActive !== undefined) { assignments.push('is_active=?'); args.push(Number(isActive)) }
  assignments.push('revision=revision+1', 'updated_at=unixepoch()')

  try {
    await db.batch([
      accessGuard(c, day),
      db.prepare(`INSERT INTO rejected_business_actions(reason) SELECT 'product changed' WHERE NOT EXISTS (
        SELECT 1 FROM products WHERE tenant_id=? AND id=? AND revision=?)`).bind(tenantId, id, revision),
      db.prepare(`INSERT INTO operation_requests(tenant_id,operation,client_ref,actor_id,request_hash,result_id,target_id)
        VALUES (?,?,?,?,?,?,?)`).bind(tenantId, editOperation, clientRef, user!.id, hash, id, id),
      ...(details.purchasePrice === undefined ? [] : [db.prepare(`INSERT INTO audit_logs(tenant_id,user_id,action,entity,entity_id,data)
        SELECT tenant_id,?,'product.purchase_price','product',id,json_object('from',purchase_price,'to',?)
        FROM products WHERE tenant_id=? AND id=? AND purchase_price IS NOT ?`)
        .bind(user!.id, details.purchasePrice, tenantId, id, details.purchasePrice)]),
      db.prepare(`UPDATE products SET ${assignments.join(',')} WHERE tenant_id=? AND id=?`).bind(...args, tenantId, id),
      ...editVariants(c, id, edited),
      ...insertVariants(c, editOperation, clientRef, appended, day.day),
    ])
    return c.json({ product: await findProduct(c, id) })
  } catch (error) {
    const committed = await findReplay(c, editOperation, clientRef)
    if (committed) return replayResponse(c, committed, hash, id)
    throw error
  }
})

products.delete('/:id', manage, async c => {
  const id = idOf(c.req.param('id'))
  if (!id) return c.json(invalid, 400)
  if (!(await findProduct(c, id))) return c.notFound()
  const day = businessDay(c.var.tenant!)
  const db = c.env.DB
  await db.batch([
    accessGuard(c, day),
    db.prepare(`UPDATE products SET is_active=0,revision=revision+1,updated_at=unixepoch()
      WHERE tenant_id=? AND id=? AND is_active=1`).bind(c.var.tenantId, id),
  ])
  return c.body(null, 204)
})
