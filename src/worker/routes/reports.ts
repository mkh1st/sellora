import { Hono } from 'hono'
import type { DashboardData, DashboardRecentSale, OwnDashboardData, ShopDashboardData } from '../../shared/reports'
import { hasPermission } from '../../shared/roles'
import type { App } from '../env'
import { bizDate } from '../lib/dates'
import { unauthorized } from '../middleware/guard'

const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER)

class AggregateOverflowError extends Error {
  constructor() {
    super('AGGREGATE_OVERFLOW')
  }
}

function toBig(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n
  return BigInt(value)
}

function toSafeInt(value: bigint): number {
  if (value > maxSafeBigInt || value < -maxSafeBigInt) throw new AggregateOverflowError()
  return Number(value)
}

function formatRecentSales(
  rows: (Omit<DashboardRecentSale, 'displayNo'> & { invoicePrefix: string })[],
): DashboardRecentSale[] {
  return rows.map(({ invoicePrefix, ...sale }) => ({
    ...sale,
    displayNo: `${invoicePrefix}-${String(sale.invoiceNo).padStart(6, '0')}`,
  }))
}

export const dashboard = new Hono<App>()

dashboard.onError((error, c) => {
  if (error instanceof AggregateOverflowError) {
    return c.json({ error: 'AGGREGATE_OVERFLOW', message: 'Report aggregate exceeds safe bounds' }, 422)
  }
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

dashboard.get('/', async c => {
  const user = c.var.user
  if (!user) return c.json(unauthorized, 401)
  const tenantId = c.var.tenantId
  const tenant = c.var.tenant
  if (tenantId === null || !tenant) return c.json(denied, 403)

  const canViewAll = hasPermission(user.role, 'reports.view')
  const canOwn = hasPermission(user.role, 'reports.ownToday')
  if (!canViewAll && !canOwn) return c.json(denied, 403)

  const canCost = hasPermission(user.role, 'cost.view')
  const canCatalog = hasPermission(user.role, 'catalog.view')
  const today = bizDate(tenant)
  const db = c.env.DB

  type SalesAgg = {
    salesCount: number
    salesTotal: string
    salesCash: string
    salesDigital: string
    salesDue: string
  }
  type CogsAgg = { knownCogs: string; unknownCostLineCount: number }
  type ExpenseAgg = { expensesCount: number; expensesTotal: string }
  type DueCollectedAgg = { dueCollected: string; dueCollectedCash: string; dueCollectedDigital: string }
  type PartyTotalsRow = { type: 'customer' | 'supplier'; total: string }
  type CountRow = { count: number }
  type RecentRow = Omit<DashboardRecentSale, 'displayNo'> & { invoicePrefix: string }

  if (canViewAll) {
    const [salesRes, cogsRes, expensesRes, dueRes, partiesRes, lowRes, recentRes] = await db.batch<
      SalesAgg | CogsAgg | ExpenseAgg | DueCollectedAgg | PartyTotalsRow | CountRow | RecentRow
    >([
      db.prepare(`SELECT count(*) AS salesCount,
        cast(coalesce(sum(total), 0) AS TEXT) AS salesTotal,
        cast(coalesce(sum(CASE WHEN payment_method='cash' THEN paid ELSE 0 END), 0) AS TEXT) AS salesCash,
        cast(coalesce(sum(CASE WHEN payment_method='digital' THEN paid ELSE 0 END), 0) AS TEXT) AS salesDigital,
        cast(coalesce(sum(due), 0) AS TEXT) AS salesDue
        FROM invoices WHERE tenant_id=? AND type='sale' AND status='done' AND biz_date=?`).bind(tenantId, today),
      db.prepare(`SELECT cast(coalesce(sum(CASE WHEN ii.cost_amount IS NOT NULL THEN ii.cost_amount ELSE 0 END), 0) AS TEXT) AS knownCogs,
        coalesce(sum(CASE WHEN ii.cost_amount IS NULL THEN 1 ELSE 0 END), 0) AS unknownCostLineCount
        FROM invoices i
        JOIN invoice_items ii ON ii.tenant_id=i.tenant_id AND ii.invoice_id=i.id AND ii.type='sale'
        WHERE i.tenant_id=? AND i.type='sale' AND i.status='done' AND i.biz_date=?`).bind(tenantId, today),
      db.prepare(`SELECT count(*) AS expensesCount,
        cast(coalesce(sum(amount), 0) AS TEXT) AS expensesTotal
        FROM expenses WHERE tenant_id=? AND status='done' AND biz_date=?`).bind(tenantId, today),
      db.prepare(`SELECT cast(coalesce(sum(CASE kind WHEN 'payment' THEN amount ELSE -amount END), 0) AS TEXT) AS dueCollected,
        cast(coalesce(sum(CASE WHEN payment_method='cash' THEN (CASE kind WHEN 'payment' THEN amount ELSE -amount END) ELSE 0 END), 0) AS TEXT) AS dueCollectedCash,
        cast(coalesce(sum(CASE WHEN payment_method='digital' THEN (CASE kind WHEN 'payment' THEN amount ELSE -amount END) ELSE 0 END), 0) AS TEXT) AS dueCollectedDigital
        FROM due_transactions WHERE tenant_id=? AND direction='in' AND kind IN ('payment','reversal') AND biz_date=?`).bind(tenantId, today),
      db.prepare(`SELECT type, cast(coalesce(sum(due), 0) AS TEXT) AS total
        FROM parties WHERE tenant_id=? AND due>0 GROUP BY type`).bind(tenantId),
      canCatalog
        ? db.prepare(`SELECT count(*) AS count
            FROM product_variants v
            JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
            WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND v.stock<=v.low_stock`).bind(tenantId)
        : db.prepare('SELECT 0 AS count'),
      db.prepare(`SELECT i.id, i.invoice_no AS invoiceNo,
        coalesce(sr.invoice_prefix, t.invoice_prefix) AS invoicePrefix,
        CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_name ELSE p.name END AS customerName,
        i.total, i.paid, i.due, i.payment_method AS paymentMethod, i.biz_date AS bizDate, i.created_at AS createdAt
        FROM invoices i
        JOIN tenants t ON t.id=i.tenant_id
        LEFT JOIN sale_receipts sr ON sr.tenant_id=i.tenant_id AND sr.invoice_id=i.id
        LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
        WHERE i.tenant_id=? AND i.type='sale' AND i.status='done'
        ORDER BY i.id DESC LIMIT 5`).bind(tenantId),
    ])

    const s = salesRes.results[0] as SalesAgg
    const cogs = cogsRes.results[0] as CogsAgg
    const exp = expensesRes.results[0] as ExpenseAgg
    const due = dueRes.results[0] as DueCollectedAgg
    const partyRows = partiesRes.results as PartyTotalsRow[]
    const lowStockCount = (lowRes.results[0] as CountRow | undefined)?.count ?? 0
    const recentRows = recentRes.results as RecentRow[]

    const salesTotalBig = toBig(s.salesTotal)
    const salesCashBig = toBig(s.salesCash)
    const salesDigitalBig = toBig(s.salesDigital)
    const salesDueBig = toBig(s.salesDue)
    const knownCogsBig = toBig(cogs.knownCogs)
    const expensesTotalBig = toBig(exp.expensesTotal)
    const dueCollectedBig = toBig(due.dueCollected)
    const dueCollectedCashBig = toBig(due.dueCollectedCash)
    const dueCollectedDigitalBig = toBig(due.dueCollectedDigital)

    let receivableBig = 0n
    let payableBig = 0n
    for (const row of partyRows) {
      if (row.type === 'customer') receivableBig += toBig(row.total)
      else if (row.type === 'supplier') payableBig += toBig(row.total)
    }

    const todayBlock: ShopDashboardData['today'] = {
      salesCount: s.salesCount,
      salesTotal: toSafeInt(salesTotalBig),
      salesCash: toSafeInt(salesCashBig),
      salesDigital: toSafeInt(salesDigitalBig),
      salesDue: toSafeInt(salesDueBig),
      ...(canCost ? {
        grossProfit: toSafeInt(salesTotalBig - knownCogsBig),
        knownCogs: toSafeInt(knownCogsBig),
        costIncomplete: cogs.unknownCostLineCount > 0,
        unknownCostLineCount: cogs.unknownCostLineCount,
      } : {}),
      expensesTotal: toSafeInt(expensesTotalBig),
      expensesCount: exp.expensesCount,
      dueCollected: toSafeInt(dueCollectedBig),
      dueCollectedCash: toSafeInt(dueCollectedCashBig),
      dueCollectedDigital: toSafeInt(dueCollectedDigitalBig),
      cashIn: toSafeInt(salesCashBig + dueCollectedCashBig),
      digitalIn: toSafeInt(salesDigitalBig + dueCollectedDigitalBig),
    }

    const payload: ShopDashboardData = {
      scope: 'shop',
      bizDate: today,
      today: todayBlock,
      totals: {
        receivable: toSafeInt(receivableBig),
        payable: toSafeInt(payableBig),
        lowStockCount,
      },
      recentSales: formatRecentSales(recentRows),
    }
    return c.json<DashboardData>(payload)
  }

  const [salesRes, lowRes, recentRes] = await db.batch<SalesAgg | CountRow | RecentRow>([
    db.prepare(`SELECT count(*) AS salesCount,
      cast(coalesce(sum(total), 0) AS TEXT) AS salesTotal,
      cast(coalesce(sum(CASE WHEN payment_method='cash' THEN paid ELSE 0 END), 0) AS TEXT) AS salesCash,
      cast(coalesce(sum(CASE WHEN payment_method='digital' THEN paid ELSE 0 END), 0) AS TEXT) AS salesDigital,
      cast(coalesce(sum(due), 0) AS TEXT) AS salesDue
      FROM invoices WHERE tenant_id=? AND type='sale' AND status='done' AND biz_date=? AND created_by=?`)
      .bind(tenantId, today, user.id),
    canCatalog
      ? db.prepare(`SELECT count(*) AS count
          FROM product_variants v
          JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
          WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND v.stock<=v.low_stock`).bind(tenantId)
      : db.prepare('SELECT 0 AS count'),
    db.prepare(`SELECT i.id, i.invoice_no AS invoiceNo,
      coalesce(sr.invoice_prefix, t.invoice_prefix) AS invoicePrefix,
      CASE WHEN sr.invoice_id IS NOT NULL THEN sr.customer_name ELSE p.name END AS customerName,
      i.total, i.paid, i.due, i.payment_method AS paymentMethod, i.biz_date AS bizDate, i.created_at AS createdAt
      FROM invoices i
      JOIN tenants t ON t.id=i.tenant_id
      LEFT JOIN sale_receipts sr ON sr.tenant_id=i.tenant_id AND sr.invoice_id=i.id
      LEFT JOIN parties p ON p.tenant_id=i.tenant_id AND p.id=i.party_id AND p.type='customer'
      WHERE i.tenant_id=? AND i.type='sale' AND i.status='done' AND i.biz_date=? AND i.created_by=?
      ORDER BY i.id DESC LIMIT 5`).bind(tenantId, today, user.id),
  ])

  const s = salesRes.results[0] as SalesAgg
  const lowStockCount = (lowRes.results[0] as CountRow | undefined)?.count ?? 0
  const recentRows = recentRes.results as RecentRow[]

  const payload: OwnDashboardData = {
    scope: 'own',
    bizDate: today,
    today: {
      salesCount: s.salesCount,
      salesTotal: toSafeInt(toBig(s.salesTotal)),
      salesCash: toSafeInt(toBig(s.salesCash)),
      salesDigital: toSafeInt(toBig(s.salesDigital)),
      salesDue: toSafeInt(toBig(s.salesDue)),
    },
    totals: {
      lowStockCount,
    },
    recentSales: formatRecentSales(recentRows),
  }
  return c.json<DashboardData>(payload)
})
