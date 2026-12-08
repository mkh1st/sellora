import * as v from 'valibot'
import { catalogId, catalogReference } from './catalog'

export const maxSaleTotal = 1_000_000_000_000
export const maxSaleUnitPrice = 1_000_000_000
export const instantSaleName = 'Instant sale'
export const saleRanges = ['today', 'week', 'month'] as const
export type SaleRange = typeof saleRanges[number]
const integer = (min: number, max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max))
const money = integer(0, maxSaleTotal)
export const paymentMethods = ['cash', 'digital'] as const
export type PaymentMethod = typeof paymentMethods[number]
export const saleAction = v.picklist(['create', 'void'])

const lineName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120),
  v.check(value => !/[\u0000-\u001f\u007f]/.test(value)))
const lineUnitName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60),
  v.check(value => !/[\u0000-\u001f\u007f]/.test(value)))

const saleLine = v.pipe(
  v.strictObject({
    variantId: v.nullable(catalogId),
    name: v.optional(lineName),
    unitName: v.optional(lineUnitName),
    quantity: integer(1, 1_000_000_000),
    unitPrice: integer(1, maxSaleUnitPrice),
    priceOverride: v.optional(v.boolean()),
  }),
  v.check(line => line.variantId !== null || line.name !== undefined),
)

export const newSale = v.pipe(
  v.strictObject({
    clientRef: catalogReference,
    customerId: v.optional(v.nullable(catalogId)),
    lines: v.pipe(v.array(saleLine), v.minLength(1), v.maxLength(40)),
    discount: money,
    paid: money,
    paymentMethod: v.optional(v.nullable(v.picklist(paymentMethods))),
    subtotal: money,
    total: money,
    due: money,
    note: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(500)))),
  }),
  v.check(input => Boolean(input.paymentMethod) === (input.paid > 0)),
)

export const recoverSale = v.pipe(
  v.strictObject({
    action: saleAction,
    clientRef: catalogReference,
    saleId: v.optional(catalogId),
  }),
  v.check(input => (input.action === 'void') === (input.saleId !== undefined)),
)

export const voidSale = v.strictObject({
  clientRef: catalogReference,
  reason: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
})

export type SaleInput = v.InferOutput<typeof newSale>
export type SaleLineInput = v.InferOutput<typeof saleLine>

export type PosCatalogItem = {
  variantId: number
  productId: number
  productName: string
  variantName: string
  categoryId: number | null
  categoryName: string | null
  barcode: string | null
  unitName: string
  salePrice: number
  stock: number
  lowStock: number
  revision: number
  unitCost?: number | null
}

export type PosCatalogResponse = {
  version: string
  unchanged?: boolean
  allowNegativeStock?: boolean
  items?: PosCatalogItem[]
}

export type SaleSummary = {
  id: number
  invoiceNo: number
  customerId: number | null
  customerName: string | null
  customerMobile?: string | null
  customerAddress?: string | null
  subtotal: number
  discount: number
  total: number
  paid: number
  due: number
  paymentMethod: PaymentMethod | null
  status: 'done' | 'void'
  bizDate: string
  note: string | null
  voidReason: string | null
  createdBy: number
  actorName: string
  createdAt: number
}

export type SaleLine = {
  id?: number
  variantId: number | null
  name: string
  quantity: number
  baseQuantity: number
  unitName: string
  baseUnitName: string
  unitRate: number
  unitPrice: number
  total: number
  discount: number
  costAmount?: number | null
}

export type Sale = SaleSummary & { lines: SaleLine[] }

export type KhataSale = Pick<SaleSummary, 'id' | 'invoiceNo' | 'bizDate' | 'total' | 'status'> & {
  firstLineName: string | null
  lineCount: number
}

export type KhataHistory = {
  sales: KhataSale[]
  next: number | null
  range: SaleRange
  through: string
  totals: Record<'count' | 'total' | 'paid' | 'due' | 'cash' | 'digital', number>
}

export type SaleReceiptShop = {
  shopName: string
  logo: string | null
  address: string | null
  mobile: string | null
  receiptSize: '58mm' | '80mm' | 'A4'
  invoiceTemplate: 'classic' | 'compact' | 'detailed'
  invoicePrefix: string
  invoiceFooter: string | null
  previousDue: number | null
  currentDue: number | null
}

export function grossSaleLine(quantity: number, unitPrice: number) {
  return Number((BigInt(quantity) * BigInt(unitPrice) + 500n) / 1000n)
}
