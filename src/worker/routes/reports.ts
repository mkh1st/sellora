import { Hono, type Context } from 'hono'
import { safeParse } from 'valibot'
import {
  csvCell, csvKinds, dueQuerySchema, formatDecimalPaisa, formatDecimalQ3, stockValueQuerySchema,
  summaryQuerySchema, topProductsQuerySchema,
  type CsvKind, type DashboardData, type DashboardRecentSale, type DueReportItem, type DueReportResponse,
  type OwnDashboardData, type ReportMetrics, type ReportSummaryResponse, type ReportSummaryRow,
  type ShopDashboardData, type StockValueItem, type StockValueResponse, type TopProductItem,
  type TopProductsResponse,
} from '../../shared/reports'
import { hasPermission } from '../../shared/roles'
import type { App } from '../env'
import { bizDate } from '../lib/dates'
import { can, unauthorized } from '../middleware/guard'

const invalid = { error: 'INVALID_INPUT', message: 'Invalid report parameters' }
const denied = { error: 'FORBIDDEN', message: 'Permission denied' }
const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER)
const idOf = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0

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
  if (error instanceof AggregateOverflowError || error.message.includes('integer overflow')) {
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

type BigBucket = {
  salesCount: number
  salesSubtotal: bigint
  salesDiscount: bigint
  salesTotal: bigint
  salesPaid: bigint
  salesDue: bigint
  salesCash: bigint
  salesDigital: bigint
  purchasesCount: number
  purchasesTotal: bigint
  purchasesPaid: bigint
  purchasesDue: bigint
  purchasesCash: bigint
  purchasesDigital: bigint
  expensesCount: number
  expensesTotal: bigint
  expensesCash: bigint
  expensesDigital: bigint
  knownCogs: bigint
  unknownCostLineCount: number
  unknownCostSalesTotal: bigint
  lossCount: number
  lossTotal: bigint
  unknownLossCount: number
  dueCollectedCash: bigint
  dueCollectedDigital: bigint
  supplierPaidCash: bigint
  supplierPaidDigital: bigint
}

function emptyBucket(): BigBucket {
  return {
    salesCount: 0,
    salesSubtotal: 0n,
    salesDiscount: 0n,
    salesTotal: 0n,
    salesPaid: 0n,
    salesDue: 0n,
    salesCash: 0n,
    salesDigital: 0n,
    purchasesCount: 0,
    purchasesTotal: 0n,
    purchasesPaid: 0n,
    purchasesDue: 0n,
    purchasesCash: 0n,
    purchasesDigital: 0n,
    expensesCount: 0,
    expensesTotal: 0n,
    expensesCash: 0n,
    expensesDigital: 0n,
    knownCogs: 0n,
    unknownCostLineCount: 0,
    unknownCostSalesTotal: 0n,
    lossCount: 0,
    lossTotal: 0n,
    unknownLossCount: 0,
    dueCollectedCash: 0n,
    dueCollectedDigital: 0n,
    supplierPaidCash: 0n,
    supplierPaidDigital: 0n,
  }
}

function materializeMetrics(b: BigBucket, canCost: boolean): ReportMetrics {
  const dueCollectedBig = b.dueCollectedCash + b.dueCollectedDigital
  const supplierPaidBig = b.supplierPaidCash + b.supplierPaidDigital
  const cashInBig = b.salesCash + b.dueCollectedCash
  const digitalInBig = b.salesDigital + b.dueCollectedDigital
  const cashOutBig = b.purchasesCash + b.supplierPaidCash + b.expensesCash
  const digitalOutBig = b.purchasesDigital + b.supplierPaidDigital + b.expensesDigital
  const grossProfitBig = b.salesTotal - b.knownCogs
  const netProfitBig = grossProfitBig - b.expensesTotal - b.lossTotal
  const costIncomplete = b.unknownCostLineCount > 0
  const lossIncomplete = b.unknownLossCount > 0

  return {
    salesCount: b.salesCount,
    salesSubtotal: toSafeInt(b.salesSubtotal),
    salesDiscount: toSafeInt(b.salesDiscount),
    salesTotal: toSafeInt(b.salesTotal),
    salesPaid: toSafeInt(b.salesPaid),
    salesDue: toSafeInt(b.salesDue),
    salesCash: toSafeInt(b.salesCash),
    salesDigital: toSafeInt(b.salesDigital),
    purchasesCount: b.purchasesCount,
    purchasesTotal: toSafeInt(b.purchasesTotal),
    purchasesPaid: toSafeInt(b.purchasesPaid),
    purchasesDue: toSafeInt(b.purchasesDue),
    purchasesCash: toSafeInt(b.purchasesCash),
    purchasesDigital: toSafeInt(b.purchasesDigital),
    expensesCount: b.expensesCount,
    expensesTotal: toSafeInt(b.expensesTotal),
    expensesCash: toSafeInt(b.expensesCash),
    expensesDigital: toSafeInt(b.expensesDigital),
    ...(canCost ? {
      knownCogs: toSafeInt(b.knownCogs),
      unknownCostLineCount: b.unknownCostLineCount,
      unknownCostSalesTotal: toSafeInt(b.unknownCostSalesTotal),
      costIncomplete,
      lossTotal: toSafeInt(b.lossTotal),
      unknownLossCount: b.unknownLossCount,
      lossIncomplete,
      grossProfit: toSafeInt(grossProfitBig),
      netProfit: toSafeInt(netProfitBig),
      profitIncomplete: costIncomplete || lossIncomplete,
    } : {}),
    lossCount: b.lossCount,
    dueCollected: toSafeInt(dueCollectedBig),
    dueCollectedCash: toSafeInt(b.dueCollectedCash),
    dueCollectedDigital: toSafeInt(b.dueCollectedDigital),
    supplierPaid: toSafeInt(supplierPaidBig),
    supplierPaidCash: toSafeInt(b.supplierPaidCash),
    supplierPaidDigital: toSafeInt(b.supplierPaidDigital),
    cashIn: toSafeInt(cashInBig),
    digitalIn: toSafeInt(digitalInBig),
    cashOut: toSafeInt(cashOutBig),
    digitalOut: toSafeInt(digitalOutBig),
    netCash: toSafeInt(cashInBig - cashOutBig),
    netDigital: toSafeInt(digitalInBig - digitalOutBig),
  }
}

async function computeSummary(c: Context<App>, from: string, to: string, group: 'day' | 'month' | 'year'): Promise<ReportSummaryResponse> {
  const tenantId = c.var.tenantId!
  const today = bizDate(c.var.tenant!)
  const canCost = hasPermission(c.var.user!.role, 'cost.view')
  const len = group === 'day' ? 10 : group === 'month' ? 7 : 4
  const db = c.env.DB

  type SaleBucketRow = {
    bucket: string; cnt: number; subtotal: string; discount: string; total: string; paid: string; due: string; cash: string; digital: string
  }
  type PurchaseBucketRow = {
    bucket: string; cnt: number; total: string; paid: string; due: string; cash: string; digital: string
  }
  type CogsBucketRow = {
    bucket: string; knownCogs: string; unknownCostLineCount: number; unknownCostSalesTotal: string
  }
  type ExpenseBucketRow = {
    bucket: string; cnt: number; total: string; cash: string; digital: string
  }
  type LossBucketRow = {
    bucket: string; cnt: number; lossTotal: string; unknownLossCount: number
  }
  type DueBucketRow = {
    bucket: string; direction: 'in' | 'out'; cash: string; digital: string
  }

  const [salesRes, purchasesRes, cogsRes, expensesRes, lossRes, dueRes] = await db.batch<
    SaleBucketRow | PurchaseBucketRow | CogsBucketRow | ExpenseBucketRow | LossBucketRow | DueBucketRow
  >([
    db.prepare(`SELECT substr(biz_date, 1, ?) AS bucket,
      count(*) AS cnt,
      cast(coalesce(sum(subtotal), 0) AS TEXT) AS subtotal,
      cast(coalesce(sum(discount), 0) AS TEXT) AS discount,
      cast(coalesce(sum(total), 0) AS TEXT) AS total,
      cast(coalesce(sum(paid), 0) AS TEXT) AS paid,
      cast(coalesce(sum(due), 0) AS TEXT) AS due,
      cast(coalesce(sum(CASE WHEN payment_method='cash' THEN paid ELSE 0 END), 0) AS TEXT) AS cash,
      cast(coalesce(sum(CASE WHEN payment_method='digital' THEN paid ELSE 0 END), 0) AS TEXT) AS digital
      FROM invoices WHERE tenant_id=? AND type='sale' AND status='done' AND biz_date BETWEEN ? AND ?
      GROUP BY bucket`).bind(len, tenantId, from, to),
    db.prepare(`SELECT substr(biz_date, 1, ?) AS bucket,
      count(*) AS cnt,
      cast(coalesce(sum(total), 0) AS TEXT) AS total,
      cast(coalesce(sum(paid), 0) AS TEXT) AS paid,
      cast(coalesce(sum(due), 0) AS TEXT) AS due,
      cast(coalesce(sum(CASE WHEN payment_method='cash' THEN paid ELSE 0 END), 0) AS TEXT) AS cash,
      cast(coalesce(sum(CASE WHEN payment_method='digital' THEN paid ELSE 0 END), 0) AS TEXT) AS digital
      FROM invoices WHERE tenant_id=? AND type='purchase' AND status='done' AND biz_date BETWEEN ? AND ?
      GROUP BY bucket`).bind(len, tenantId, from, to),
    db.prepare(`SELECT substr(i.biz_date, 1, ?) AS bucket,
      cast(coalesce(sum(CASE WHEN ii.cost_amount IS NOT NULL THEN ii.cost_amount ELSE 0 END), 0) AS TEXT) AS knownCogs,
      coalesce(sum(CASE WHEN ii.cost_amount IS NULL THEN 1 ELSE 0 END), 0) AS unknownCostLineCount,
      cast(coalesce(sum(CASE WHEN ii.cost_amount IS NULL THEN (ii.total - ii.discount) ELSE 0 END), 0) AS TEXT) AS unknownCostSalesTotal
      FROM invoices i
      JOIN invoice_items ii ON ii.tenant_id=i.tenant_id AND ii.invoice_id=i.id AND ii.type='sale'
      WHERE i.tenant_id=? AND i.type='sale' AND i.status='done' AND i.biz_date BETWEEN ? AND ?
      GROUP BY bucket`).bind(len, tenantId, from, to),
    db.prepare(`SELECT substr(biz_date, 1, ?) AS bucket,
      count(*) AS cnt,
      cast(coalesce(sum(amount), 0) AS TEXT) AS total,
      cast(coalesce(sum(CASE WHEN payment_method='cash' THEN amount ELSE 0 END), 0) AS TEXT) AS cash,
      cast(coalesce(sum(CASE WHEN payment_method='digital' THEN amount ELSE 0 END), 0) AS TEXT) AS digital
      FROM expenses WHERE tenant_id=? AND status='done' AND biz_date BETWEEN ? AND ?
      GROUP BY bucket`).bind(len, tenantId, from, to),
    db.prepare(`SELECT substr(biz_date, 1, ?) AS bucket,
      count(*) AS cnt,
      cast(coalesce(sum(CASE WHEN value_delta IS NOT NULL THEN -value_delta ELSE 0 END), 0) AS TEXT) AS lossTotal,
      coalesce(sum(CASE WHEN value_delta IS NULL THEN 1 ELSE 0 END), 0) AS unknownLossCount
      FROM stock_movements WHERE tenant_id=? AND type IN ('damage','loss') AND biz_date BETWEEN ? AND ?
      GROUP BY bucket`).bind(len, tenantId, from, to),
    db.prepare(`SELECT substr(biz_date, 1, ?) AS bucket, direction,
      cast(coalesce(sum(CASE WHEN payment_method='cash' THEN (CASE kind WHEN 'payment' THEN amount ELSE -amount END) ELSE 0 END), 0) AS TEXT) AS cash,
      cast(coalesce(sum(CASE WHEN payment_method='digital' THEN (CASE kind WHEN 'payment' THEN amount ELSE -amount END) ELSE 0 END), 0) AS TEXT) AS digital
      FROM due_transactions WHERE tenant_id=? AND kind IN ('payment','reversal') AND biz_date BETWEEN ? AND ?
      GROUP BY bucket, direction`).bind(len, tenantId, from, to),
  ])

  const map = new Map<string, BigBucket>()
  const get = (bucket: string) => {
    let entry = map.get(bucket)
    if (!entry) {
      entry = emptyBucket()
      map.set(bucket, entry)
    }
    return entry
  }

  for (const r of salesRes.results as SaleBucketRow[]) {
    const b = get(r.bucket)
    b.salesCount += r.cnt
    b.salesSubtotal += toBig(r.subtotal)
    b.salesDiscount += toBig(r.discount)
    b.salesTotal += toBig(r.total)
    b.salesPaid += toBig(r.paid)
    b.salesDue += toBig(r.due)
    b.salesCash += toBig(r.cash)
    b.salesDigital += toBig(r.digital)
  }
  for (const r of purchasesRes.results as PurchaseBucketRow[]) {
    const b = get(r.bucket)
    b.purchasesCount += r.cnt
    b.purchasesTotal += toBig(r.total)
    b.purchasesPaid += toBig(r.paid)
    b.purchasesDue += toBig(r.due)
    b.purchasesCash += toBig(r.cash)
    b.purchasesDigital += toBig(r.digital)
  }
  for (const r of cogsRes.results as CogsBucketRow[]) {
    const b = get(r.bucket)
    b.knownCogs += toBig(r.knownCogs)
    b.unknownCostLineCount += r.unknownCostLineCount
    b.unknownCostSalesTotal += toBig(r.unknownCostSalesTotal)
  }
  for (const r of expensesRes.results as ExpenseBucketRow[]) {
    const b = get(r.bucket)
    b.expensesCount += r.cnt
    b.expensesTotal += toBig(r.total)
    b.expensesCash += toBig(r.cash)
    b.expensesDigital += toBig(r.digital)
  }
  for (const r of lossRes.results as LossBucketRow[]) {
    const b = get(r.bucket)
    b.lossCount += r.cnt
    b.lossTotal += toBig(r.lossTotal)
    b.unknownLossCount += r.unknownLossCount
  }
  for (const r of dueRes.results as DueBucketRow[]) {
    const b = get(r.bucket)
    if (r.direction === 'in') {
      b.dueCollectedCash += toBig(r.cash)
      b.dueCollectedDigital += toBig(r.digital)
    } else {
      b.supplierPaidCash += toBig(r.cash)
      b.supplierPaidDigital += toBig(r.digital)
    }
  }

  const grand = emptyBucket()
  const keys = Array.from(map.keys()).sort((a, b) => a.localeCompare(b))
  const rows: ReportSummaryRow[] = keys.map(bucket => {
    const b = map.get(bucket)!
    grand.salesCount += b.salesCount
    grand.salesSubtotal += b.salesSubtotal
    grand.salesDiscount += b.salesDiscount
    grand.salesTotal += b.salesTotal
    grand.salesPaid += b.salesPaid
    grand.salesDue += b.salesDue
    grand.salesCash += b.salesCash
    grand.salesDigital += b.salesDigital
    grand.purchasesCount += b.purchasesCount
    grand.purchasesTotal += b.purchasesTotal
    grand.purchasesPaid += b.purchasesPaid
    grand.purchasesDue += b.purchasesDue
    grand.purchasesCash += b.purchasesCash
    grand.purchasesDigital += b.purchasesDigital
    grand.expensesCount += b.expensesCount
    grand.expensesTotal += b.expensesTotal
    grand.expensesCash += b.expensesCash
    grand.expensesDigital += b.expensesDigital
    grand.knownCogs += b.knownCogs
    grand.unknownCostLineCount += b.unknownCostLineCount
    grand.unknownCostSalesTotal += b.unknownCostSalesTotal
    grand.lossCount += b.lossCount
    grand.lossTotal += b.lossTotal
    grand.unknownLossCount += b.unknownLossCount
    grand.dueCollectedCash += b.dueCollectedCash
    grand.dueCollectedDigital += b.dueCollectedDigital
    grand.supplierPaidCash += b.supplierPaidCash
    grand.supplierPaidDigital += b.supplierPaidDigital
    return { bucket, ...materializeMetrics(b, canCost) }
  })

  return {
    from,
    to,
    group,
    bizDate: today,
    rows,
    totals: materializeMetrics(grand, canCost),
  }
}

async function computeDue(c: Context<App>, type: 'all' | 'customer' | 'supplier', page: number, limit: number): Promise<DueReportResponse> {
  const tenantId = c.var.tenantId!
  type TotalsRow = { type: 'customer' | 'supplier'; cnt: number; total: string }
  type RawParty = Omit<DueReportItem, 'isActive'> & { isActive: number }

  const [totalsRes, listRes] = await c.env.DB.batch<TotalsRow | RawParty>([
    c.env.DB.prepare(`SELECT type, count(*) AS cnt, cast(coalesce(sum(due), 0) AS TEXT) AS total
      FROM parties WHERE tenant_id=? AND due>0 GROUP BY type`).bind(tenantId),
    c.env.DB.prepare(`SELECT id, type, customer_category AS customerCategory, name, mobile, due, is_active AS isActive
      FROM parties
      WHERE tenant_id=? AND due>0 AND (?='all' OR type=?)
      ORDER BY due DESC, id ASC LIMIT ? OFFSET ?`).bind(tenantId, type, type, limit + 1, (page - 1) * limit),
  ])

  let receivableBig = 0n
  let receivableCount = 0
  let payableBig = 0n
  let payableCount = 0
  for (const row of totalsRes.results as TotalsRow[]) {
    if (row.type === 'customer') {
      receivableBig += toBig(row.total)
      receivableCount = row.cnt
    } else if (row.type === 'supplier') {
      payableBig += toBig(row.total)
      payableCount = row.cnt
    }
  }

  const rows = listRes.results as RawParty[]
  const items: DueReportItem[] = rows.slice(0, limit).map(row => ({
    ...row,
    isActive: row.isActive === 1,
  }))
  return {
    type,
    totals: {
      receivable: toSafeInt(receivableBig),
      receivableCount,
      payable: toSafeInt(payableBig),
      payableCount,
    },
    items,
    nextPage: rows.length > limit ? page + 1 : null,
  }
}

async function computeStockValue(c: Context<App>, categoryId: number | null, page: number, limit: number): Promise<StockValueResponse> {
  const tenantId = c.var.tenantId!
  type TotalsRow = {
    variantCount: number
    knownStockValue: string
    unknownValueCount: number
    negativeStockCount: number
    zeroStockCount: number
    lowStockCount: number
  }
  type RawItem = Omit<StockValueItem, 'avgUnitCost' | 'retailValue'>

  const [totalsRes, listRes] = await c.env.DB.batch<TotalsRow | RawItem>([
    c.env.DB.prepare(`SELECT count(*) AS variantCount,
      cast(coalesce(sum(CASE WHEN v.stock > 0 AND v.stock_value IS NOT NULL THEN v.stock_value ELSE 0 END), 0) AS TEXT) AS knownStockValue,
      coalesce(sum(CASE WHEN v.stock <> 0 AND v.stock_value IS NULL THEN 1 ELSE 0 END), 0) AS unknownValueCount,
      coalesce(sum(CASE WHEN v.stock < 0 THEN 1 ELSE 0 END), 0) AS negativeStockCount,
      coalesce(sum(CASE WHEN v.stock = 0 THEN 1 ELSE 0 END), 0) AS zeroStockCount,
      coalesce(sum(CASE WHEN v.stock <= v.low_stock THEN 1 ELSE 0 END), 0) AS lowStockCount
      FROM product_variants v
      JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
      WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND (? IS NULL OR p.category_id=?)`)
      .bind(tenantId, categoryId, categoryId),
    c.env.DB.prepare(`SELECT v.id AS variantId, v.product_id AS productId, p.name AS productName,
      v.name AS variantName, p.category_id AS categoryId, cat.name AS categoryName,
      coalesce(su.name, '') AS unitName, v.stock, v.low_stock AS lowStock, v.stock_value AS stockValue,
      v.sale_price AS salePrice
      FROM product_variants v
      JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
      LEFT JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
      LEFT JOIN catalog_items cat ON cat.tenant_id=p.tenant_id AND cat.id=p.category_id AND cat.type='category'
      WHERE v.tenant_id=? AND v.is_active=1 AND p.is_active=1 AND (? IS NULL OR p.category_id=?)
      ORDER BY coalesce(v.stock_value, -1) DESC, v.stock DESC, v.id ASC LIMIT ? OFFSET ?`)
      .bind(tenantId, categoryId, categoryId, limit + 1, (page - 1) * limit),
  ])

  const t = totalsRes.results[0] as TotalsRow
  const rows = listRes.results as RawItem[]
  const items: StockValueItem[] = rows.slice(0, limit).map(row => {
    const avgUnitCost = row.stock > 0 && row.stockValue !== null
      ? toSafeInt((BigInt(row.stockValue) * 1000n + BigInt(row.stock) / 2n) / BigInt(row.stock))
      : null
    const retailValue = row.stock > 0
      ? toSafeInt((BigInt(row.stock) * BigInt(row.salePrice) + 500n) / 1000n)
      : 0
    return { ...row, avgUnitCost, retailValue }
  })

  return {
    categoryId,
    totals: {
      variantCount: t.variantCount,
      knownStockValue: toSafeInt(toBig(t.knownStockValue)),
      unknownValueCount: t.unknownValueCount,
      negativeStockCount: t.negativeStockCount,
      zeroStockCount: t.zeroStockCount,
      lowStockCount: t.lowStockCount,
      valuationIncomplete: t.unknownValueCount > 0,
    },
    items,
    nextPage: rows.length > limit ? page + 1 : null,
  }
}

async function computeTopProducts(
  c: Context<App>, from: string, to: string, sort: 'revenue' | 'qty', limit: number,
): Promise<TopProductsResponse> {
  const tenantId = c.var.tenantId!
  const canCost = hasPermission(c.var.user!.role, 'cost.view')

  type RawTop = {
    variantId: number | null
    productId: number | null
    name: string
    unitName: string
    qty: string
    grossSales: string
    discount: string
    netSales: string
    knownCogs: string
    unknownCostLineCount: number
    invoiceCount: number
  }

  const result = await c.env.DB.prepare(`SELECT ii.variant_id AS variantId,
    v.product_id AS productId,
    CASE WHEN ii.variant_id IS NOT NULL THEN p.name || CASE WHEN v.name='Default' THEN '' ELSE ' — ' || v.name END ELSE ii.name END AS name,
    CASE WHEN ii.variant_id IS NOT NULL THEN coalesce(su.name, ii.base_unit_name) ELSE ii.base_unit_name END AS unitName,
    cast(coalesce(sum(ii.qty), 0) AS TEXT) AS qty,
    cast(coalesce(sum(ii.total), 0) AS TEXT) AS grossSales,
    cast(coalesce(sum(ii.discount), 0) AS TEXT) AS discount,
    cast(coalesce(sum(ii.total - ii.discount), 0) AS TEXT) AS netSales,
    cast(coalesce(sum(CASE WHEN ii.cost_amount IS NOT NULL THEN ii.cost_amount ELSE 0 END), 0) AS TEXT) AS knownCogs,
    coalesce(sum(CASE WHEN ii.cost_amount IS NULL THEN 1 ELSE 0 END), 0) AS unknownCostLineCount,
    count(DISTINCT i.id) AS invoiceCount
    FROM invoices i
    JOIN invoice_items ii ON ii.tenant_id=i.tenant_id AND ii.invoice_id=i.id AND ii.type='sale'
    LEFT JOIN product_variants v ON v.tenant_id=ii.tenant_id AND v.id=ii.variant_id
    LEFT JOIN products p ON p.tenant_id=v.tenant_id AND p.id=v.product_id
    LEFT JOIN catalog_items su ON su.tenant_id=p.tenant_id AND su.id=p.sale_unit_id AND su.type='unit'
    WHERE i.tenant_id=? AND i.type='sale' AND i.status='done' AND i.biz_date BETWEEN ? AND ?
    GROUP BY coalesce(ii.variant_id, -1),
      CASE WHEN ii.variant_id IS NULL THEN ii.name ELSE '' END,
      CASE WHEN ii.variant_id IS NULL THEN ii.base_unit_name ELSE '' END
    ORDER BY CASE WHEN ?='qty' THEN sum(ii.qty) ELSE sum(ii.total - ii.discount) END DESC,
      sum(ii.qty) DESC, name ASC
    LIMIT ?`)
    .bind(tenantId, from, to, sort, limit)
    .all<RawTop>()

  const items: TopProductItem[] = result.results.map(row => {
    const netSalesBig = toBig(row.netSales)
    const knownCogsBig = toBig(row.knownCogs)
    return {
      variantId: row.variantId,
      productId: row.productId,
      name: row.name,
      unitName: row.unitName,
      qty: toSafeInt(toBig(row.qty)),
      grossSales: toSafeInt(toBig(row.grossSales)),
      discount: toSafeInt(toBig(row.discount)),
      netSales: toSafeInt(netSalesBig),
      ...(canCost ? {
        knownCogs: toSafeInt(knownCogsBig),
        grossProfit: toSafeInt(netSalesBig - knownCogsBig),
        costIncomplete: row.unknownCostLineCount > 0,
      } : {}),
      invoiceCount: row.invoiceCount,
    }
  })

  return { from, to, sort, items }
}

export const reports = new Hono<App>()

reports.use('*', can('reports.view'), async (c, next) => {
  if (c.var.tenantId === null || !c.var.tenant) return c.json(denied, 403)
  await next()
})

reports.onError((error, c) => {
  if (error instanceof AggregateOverflowError || error.message.includes('integer overflow')) {
    return c.json({ error: 'AGGREGATE_OVERFLOW', message: 'Report aggregate exceeds safe bounds' }, 422)
  }
  return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500)
})

reports.get('/summary', async c => {
  const today = bizDate(c.var.tenant!)
  const parsed = safeParse(summaryQuerySchema, {
    from: c.req.query('from') ?? today,
    to: c.req.query('to') ?? today,
    group: c.req.query('group') ?? 'day',
  })
  if (!parsed.success) return c.json(invalid, 400)
  return c.json(await computeSummary(c, parsed.output.from, parsed.output.to, parsed.output.group))
})

reports.get('/due', async c => {
  const pageParam = c.req.query('page')
  const parsed = safeParse(dueQuerySchema, {
    type: c.req.query('type') ?? 'all',
    page: pageParam === undefined ? 1 : idOf(pageParam),
  })
  if (!parsed.success) return c.json(invalid, 400)
  return c.json(await computeDue(c, parsed.output.type, parsed.output.page, 50))
})

reports.get('/stock-value', async c => {
  if (!hasPermission(c.var.user!.role, 'cost.view')) return c.json(denied, 403)
  const categoryParam = c.req.query('category')
  const pageParam = c.req.query('page')
  const parsed = safeParse(stockValueQuerySchema, {
    categoryId: categoryParam === undefined || categoryParam === '' ? null : idOf(categoryParam),
    page: pageParam === undefined ? 1 : idOf(pageParam),
  })
  if (!parsed.success) return c.json(invalid, 400)
  return c.json(await computeStockValue(c, parsed.output.categoryId, parsed.output.page, 50))
})

reports.get('/top-products', async c => {
  const today = bizDate(c.var.tenant!)
  const limitParam = c.req.query('limit')
  const parsed = safeParse(topProductsQuerySchema, {
    from: c.req.query('from') ?? today,
    to: c.req.query('to') ?? today,
    sort: c.req.query('sort') ?? 'revenue',
    limit: limitParam === undefined ? 20 : idOf(limitParam),
  })
  if (!parsed.success) return c.json(invalid, 400)
  return c.json(await computeTopProducts(c, parsed.output.from, parsed.output.to, parsed.output.sort, parsed.output.limit))
})

reports.get('/csv', async c => {
  if (!hasPermission(c.var.user!.role, 'cost.view')) return c.json(denied, 403)
  const kind = c.req.query('kind') as CsvKind | undefined
  if (!kind || !csvKinds.includes(kind)) return c.json(invalid, 400)

  const today = bizDate(c.var.tenant!)
  const lines: string[] = []
  let truncated = false
  let rowLimit: number | null = null

  if (kind === 'summary') {
    const parsed = safeParse(summaryQuerySchema, {
      from: c.req.query('from') ?? today,
      to: c.req.query('to') ?? today,
      group: c.req.query('group') ?? 'day',
    })
    if (!parsed.success) return c.json(invalid, 400)
    const data = await computeSummary(c, parsed.output.from, parsed.output.to, parsed.output.group)
    lines.push([
      'Period', 'Sales Count', 'Sales Subtotal', 'Sales Discount', 'Sales Total',
      'Purchases Total', 'Expenses Total', 'Known COGS', 'Cost Incomplete',
      'Loss Total', 'Loss Incomplete', 'Gross Profit', 'Net Profit',
      'Due Collected', 'Supplier Paid', 'Cash In', 'Digital In',
      'Cash Out', 'Digital Out', 'Net Cash', 'Net Digital',
    ].map(h => csvCell(h)).join(','))
    for (const row of data.rows) {
      lines.push([
        csvCell(row.bucket),
        csvCell(row.salesCount, true),
        csvCell(formatDecimalPaisa(row.salesSubtotal), true),
        csvCell(formatDecimalPaisa(row.salesDiscount), true),
        csvCell(formatDecimalPaisa(row.salesTotal), true),
        csvCell(formatDecimalPaisa(row.purchasesTotal), true),
        csvCell(formatDecimalPaisa(row.expensesTotal), true),
        csvCell(formatDecimalPaisa(row.knownCogs ?? 0), true),
        csvCell(row.costIncomplete ? 'yes' : 'no'),
        csvCell(formatDecimalPaisa(row.lossTotal ?? 0), true),
        csvCell(row.lossIncomplete ? 'yes' : 'no'),
        csvCell(formatDecimalPaisa(row.grossProfit ?? 0), true),
        csvCell(formatDecimalPaisa(row.netProfit ?? 0), true),
        csvCell(formatDecimalPaisa(row.dueCollected), true),
        csvCell(formatDecimalPaisa(row.supplierPaid), true),
        csvCell(formatDecimalPaisa(row.cashIn), true),
        csvCell(formatDecimalPaisa(row.digitalIn), true),
        csvCell(formatDecimalPaisa(row.cashOut), true),
        csvCell(formatDecimalPaisa(row.digitalOut), true),
        csvCell(formatDecimalPaisa(row.netCash), true),
        csvCell(formatDecimalPaisa(row.netDigital), true),
      ].join(','))
    }
  } else if (kind === 'due') {
    const parsed = safeParse(dueQuerySchema, {
      type: c.req.query('type') ?? 'all',
      page: 1,
    })
    if (!parsed.success) return c.json(invalid, 400)
    const data = await computeDue(c, parsed.output.type, 1, 500)
    rowLimit = 500
    truncated = data.nextPage !== null
    lines.push(['Type', 'Customer Category', 'Name', 'Mobile', 'Due', 'Status'].map(h => csvCell(h)).join(','))
    for (const item of data.items) {
      lines.push([
        csvCell(item.type),
        csvCell(item.customerCategory ?? ''),
        csvCell(item.name),
        csvCell(item.mobile ?? ''),
        csvCell(formatDecimalPaisa(item.due), true),
        csvCell(item.isActive ? 'active' : 'archived'),
      ].join(','))
    }
  } else if (kind === 'stock-value') {
    const categoryParam = c.req.query('category')
    const parsed = safeParse(stockValueQuerySchema, {
      categoryId: categoryParam === undefined || categoryParam === '' ? null : idOf(categoryParam),
      page: 1,
    })
    if (!parsed.success) return c.json(invalid, 400)
    const data = await computeStockValue(c, parsed.output.categoryId, 1, 500)
    rowLimit = 500
    truncated = data.nextPage !== null
    lines.push([
      'Product', 'Variant', 'Category', 'Unit', 'Stock', 'Low Stock',
      'Avg Unit Cost', 'Stock Value', 'Sale Price', 'Retail Value',
    ].map(h => csvCell(h)).join(','))
    for (const item of data.items) {
      lines.push([
        csvCell(item.productName),
        csvCell(item.variantName),
        csvCell(item.categoryName ?? ''),
        csvCell(item.unitName),
        csvCell(formatDecimalQ3(item.stock), true),
        csvCell(formatDecimalQ3(item.lowStock), true),
        csvCell(item.avgUnitCost === null ? '' : formatDecimalPaisa(item.avgUnitCost), item.avgUnitCost !== null),
        csvCell(item.stockValue === null ? '' : formatDecimalPaisa(item.stockValue), item.stockValue !== null),
        csvCell(formatDecimalPaisa(item.salePrice), true),
        csvCell(formatDecimalPaisa(item.retailValue), true),
      ].join(','))
    }
  } else {
    const limitParam = c.req.query('limit')
    const parsed = safeParse(topProductsQuerySchema, {
      from: c.req.query('from') ?? today,
      to: c.req.query('to') ?? today,
      sort: c.req.query('sort') ?? 'revenue',
      limit: limitParam === undefined ? 50 : idOf(limitParam),
    })
    if (!parsed.success) return c.json(invalid, 400)
    const data = await computeTopProducts(c, parsed.output.from, parsed.output.to, parsed.output.sort, parsed.output.limit)
    lines.push([
      'Product', 'Unit', 'Quantity', 'Gross Sales', 'Discount',
      'Net Sales', 'Known COGS', 'Gross Profit', 'Cost Incomplete', 'Invoices',
    ].map(h => csvCell(h)).join(','))
    for (const item of data.items) {
      lines.push([
        csvCell(item.name),
        csvCell(item.unitName),
        csvCell(formatDecimalQ3(item.qty), true),
        csvCell(formatDecimalPaisa(item.grossSales), true),
        csvCell(formatDecimalPaisa(item.discount), true),
        csvCell(formatDecimalPaisa(item.netSales), true),
        csvCell(formatDecimalPaisa(item.knownCogs ?? 0), true),
        csvCell(formatDecimalPaisa(item.grossProfit ?? 0), true),
        csvCell(item.costIncomplete ? 'yes' : 'no'),
        csvCell(item.invoiceCount, true),
      ].join(','))
    }
  }

  c.header('Content-Type', 'text/csv; charset=utf-8')
  c.header('Content-Disposition', `attachment; filename="sellora-${kind}-${today}.csv"`)
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (truncated && rowLimit !== null) {
    c.header('X-CSV-Truncated', 'true')
    c.header('X-CSV-Row-Limit', String(rowLimit))
  }
  return c.body(lines.join('\r\n') + '\r\n', 200)
})
