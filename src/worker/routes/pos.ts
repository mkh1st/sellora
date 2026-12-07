import { Hono } from 'hono'
import { hasPermission } from '../../shared/roles'
import type { PosCatalogItem, PosCatalogResponse } from '../../shared/sales'
import type { App } from '../env'
import { roundedShare } from '../lib/stock'
import { can } from '../middleware/guard'

type MetaRow = { allowNegativeStock: number; version: string }
type CatalogRow = PosCatalogItem & { stockValue: number | null }

export const pos = new Hono<App>()

pos.get('/catalog', can('pos.sell'), async c => {
  const tenantId = c.var.tenantId
  const canCost = hasPermission(c.var.user!.role, 'cost.view')
  const meta = await c.env.DB.prepare(`
    SELECT t.allow_negative_stock AS allowNegativeStock,
      cast(coalesce(r.revision, 1) AS TEXT) || '|' || t.allow_negative_stock || '|' || ?2 AS version
    FROM tenants t
    LEFT JOIN catalog_revisions r ON r.tenant_id=t.id
    WHERE t.id=?1
  `).bind(tenantId, Number(canCost)).first<MetaRow>()
  if (!meta) return c.notFound()

  const clientVersion = c.req.query('version')
  if (clientVersion && clientVersion === meta.version) {
    return c.json<PosCatalogResponse>({ version: meta.version, unchanged: true })
  }
  const { results } = await c.env.DB.prepare(`
    SELECT v.id AS variantId, v.product_id AS productId, p.name AS productName, v.name AS variantName,
      p.category_id AS categoryId, cat.name AS categoryName, v.barcode, su.name AS unitName,
      v.sale_price AS salePrice, v.stock, v.low_stock AS lowStock, p.revision, v.stock_value AS stockValue
    FROM product_variants v
    JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id AND p.is_active=1
    JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
    LEFT JOIN catalog_items cat ON cat.tenant_id=p.tenant_id AND cat.id=p.category_id AND cat.type='category'
    WHERE v.tenant_id=?1 AND v.is_active=1
    ORDER BY p.name ASC, v.id ASC
  `).bind(tenantId).all<CatalogRow>()

  const items: PosCatalogItem[] = results.map(({ stockValue, ...row }) => {
    if (!canCost) return row
    const unitCost = row.stock > 0 && stockValue !== null ? roundedShare(stockValue, 1000, row.stock) : null
    return { ...row, unitCost }
  })

  return c.json<PosCatalogResponse>({
    version: meta.version,
    allowNegativeStock: meta.allowNegativeStock === 1,
    items,
  })
})
