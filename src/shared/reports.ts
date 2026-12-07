import * as v from 'valibot'

export const reportGroups = ['day', 'month', 'year'] as const
export type ReportGroup = typeof reportGroups[number]

export const dueReportTypes = ['all', 'customer', 'supplier'] as const
export type DueReportType = typeof dueReportTypes[number]

export const topProductSorts = ['revenue', 'qty'] as const
export type TopProductSort = typeof topProductSorts[number]

export const csvKinds = ['summary', 'due', 'stock-value', 'top-products'] as const
export type CsvKind = typeof csvKinds[number]

export const reportSpanCaps: Record<ReportGroup, number> = {
  day: 366,
  month: 1827,
  year: 3653,
}

export function isValidIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function daysBetweenIso(from: string, to: string) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000)
}

export const isoDateSchema = v.pipe(v.string(), v.check(isValidIsoDate))

export const summaryQuerySchema = v.pipe(
  v.object({
    from: isoDateSchema,
    to: isoDateSchema,
    group: v.picklist(reportGroups),
  }),
  v.check(q => q.from <= q.to),
  v.check(q => daysBetweenIso(q.from, q.to) <= reportSpanCaps[q.group]),
)

export const dueQuerySchema = v.object({
  type: v.picklist(dueReportTypes),
  page: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(1000)),
})

export const stockValueQuerySchema = v.object({
  categoryId: v.nullable(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  page: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(1000)),
})

export const topProductsQuerySchema = v.pipe(
  v.object({
    from: isoDateSchema,
    to: isoDateSchema,
    sort: v.picklist(topProductSorts),
    limit: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(50)),
  }),
  v.check(q => q.from <= q.to),
  v.check(q => daysBetweenIso(q.from, q.to) <= reportSpanCaps.year),
)

export function formatDecimalPaisa(paisa: number) {
  const negative = paisa < 0
  const abs = Math.abs(paisa)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${negative ? '-' : ''}${whole}.${frac}`
}

export function formatDecimalQ3(q3: number) {
  const negative = q3 < 0
  const abs = Math.abs(q3)
  const whole = Math.floor(abs / 1000)
  const frac = abs % 1000
  if (frac === 0) return `${negative ? '-' : ''}${whole}`
  return `${negative ? '-' : ''}${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`
}

export function csvCell(value: string | number | boolean | null | undefined, isNumeric = false) {
  if (value === null || value === undefined) return '""'
  let text = String(value)
  if (!isNumeric && /^[\s]*[=+\-@\t\r]/.test(text)) {
    text = "'" + text
  }
  return `"${text.replace(/"/g, '""')}"`
}

export type DashboardRecentSale = {
  id: number
  invoiceNo: number
  displayNo: string
  customerName: string | null
  total: number
  paid: number
  due: number
  paymentMethod: 'cash' | 'digital' | null
  bizDate: string
  createdAt: number
}

export type ShopDashboardData = {
  scope: 'shop'
  bizDate: string
  today: {
    salesCount: number
    salesTotal: number
    salesCash: number
    salesDigital: number
    salesDue: number
    grossProfit?: number
    knownCogs?: number
    costIncomplete?: boolean
    unknownCostLineCount?: number
    expensesTotal: number
    expensesCount: number
    dueCollected: number
    dueCollectedCash: number
    dueCollectedDigital: number
    cashIn: number
    digitalIn: number
  }
  totals: {
    receivable: number
    payable: number
    lowStockCount: number
  }
  recentSales: DashboardRecentSale[]
}

export type OwnDashboardData = {
  scope: 'own'
  bizDate: string
  today: {
    salesCount: number
    salesTotal: number
    salesCash: number
    salesDigital: number
    salesDue: number
  }
  totals: {
    lowStockCount: number
  }
  recentSales: DashboardRecentSale[]
}

export type DashboardData = ShopDashboardData | OwnDashboardData

export type ReportMetrics = {
  salesCount: number
  salesSubtotal: number
  salesDiscount: number
  salesTotal: number
  salesPaid: number
  salesDue: number
  salesCash: number
  salesDigital: number
  purchasesCount: number
  purchasesTotal: number
  purchasesPaid: number
  purchasesDue: number
  purchasesCash: number
  purchasesDigital: number
  expensesCount: number
  expensesTotal: number
  expensesCash: number
  expensesDigital: number
  knownCogs?: number
  unknownCostLineCount?: number
  unknownCostSalesTotal?: number
  costIncomplete?: boolean
  lossCount: number
  lossTotal?: number
  unknownLossCount?: number
  lossIncomplete?: boolean
  grossProfit?: number
  netProfit?: number
  profitIncomplete?: boolean
  dueCollected: number
  dueCollectedCash: number
  dueCollectedDigital: number
  supplierPaid: number
  supplierPaidCash: number
  supplierPaidDigital: number
  cashIn: number
  digitalIn: number
  cashOut: number
  digitalOut: number
  netCash: number
  netDigital: number
}

export type ReportSummaryRow = ReportMetrics & {
  bucket: string
}

export type ReportSummaryResponse = {
  from: string
  to: string
  group: ReportGroup
  bizDate: string
  rows: ReportSummaryRow[]
  totals: ReportMetrics
}

export type DueReportItem = {
  id: number
  type: 'customer' | 'supplier'
  customerCategory: 'b2c' | 'b2b' | null
  name: string
  mobile: string | null
  due: number
  isActive: boolean
}

export type DueReportResponse = {
  type: DueReportType
  totals: {
    receivable: number
    receivableCount: number
    payable: number
    payableCount: number
  }
  items: DueReportItem[]
  nextPage: number | null
}

export type StockValueItem = {
  variantId: number
  productId: number
  productName: string
  variantName: string
  categoryId: number | null
  categoryName: string | null
  unitName: string
  stock: number
  lowStock: number
  stockValue: number | null
  avgUnitCost: number | null
  salePrice: number
  retailValue: number
}

export type StockValueResponse = {
  categoryId: number | null
  totals: {
    variantCount: number
    knownStockValue: number
    unknownValueCount: number
    negativeStockCount: number
    zeroStockCount: number
    lowStockCount: number
    valuationIncomplete: boolean
  }
  items: StockValueItem[]
  nextPage: number | null
}

export type TopProductItem = {
  variantId: number | null
  productId: number | null
  name: string
  unitName: string
  qty: number
  grossSales: number
  discount: number
  netSales: number
  knownCogs?: number
  grossProfit?: number
  costIncomplete?: boolean
  invoiceCount: number
}

export type TopProductsResponse = {
  from: string
  to: string
  sort: TopProductSort
  items: TopProductItem[]
}
