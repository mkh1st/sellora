import * as v from 'valibot'
import { catalogId, catalogReference } from './catalog'

export const maxStockTotal = 1_000_000_000_000
const integer = (min: number, max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max))

export const adjustmentTypes = ['damage', 'loss', 'manual_add', 'manual_remove'] as const
export type AdjustmentType = typeof adjustmentTypes[number]
export type MovementType = 'opening' | 'purchase' | 'sale' | AdjustmentType | 'void'

export const adjustStock = v.pipe(
  v.strictObject({
    clientRef: catalogReference,
    variantId: catalogId,
    type: v.picklist(adjustmentTypes),
    quantity: integer(1, 1_000_000_000),
    value: v.optional(v.nullable(integer(0, maxStockTotal))),
    reason: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  }),
  v.check(input => input.type === 'manual_add' || input.value === undefined),
)

export const recoverStockAdjust = v.strictObject({
  clientRef: catalogReference,
  variantId: catalogId,
})

export type AdjustStockInput = v.InferOutput<typeof adjustStock>

export type StockMovement = {
  id: number
  variantId: number
  type: MovementType
  qty: number
  valueDelta?: number | null
  invoiceId: number | null
  invoiceType: string | null
  note: string | null
  bizDate: string
  createdBy: number
  actorName: string
  createdAt: number
}

export type StockHistoryVariant = {
  id: number
  productId: number
  productName: string
  name: string
  unitName: string
  stock: number
  lowStock: number
  stockValue?: number | null
  isActive: boolean
}

export type StockHistoryResponse = {
  variant: StockHistoryVariant
  movements: StockMovement[]
  next: number | null
}

export type LowStockItem = {
  variantId: number
  productId: number
  productName: string
  variantName: string
  barcode: string | null
  unitName: string
  purchaseUnitName: string
  unitRate: number
  stock: number
  lowStock: number
  purchasePrice?: number | null
  productRevision: number
}
