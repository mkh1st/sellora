import * as v from 'valibot'
import { catalogId, catalogReference } from './catalog'

export const maxPurchaseTotal = 1_000_000_000_000
const integer = (min: number, max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max))
const money = integer(0, maxPurchaseTotal)
const method = v.picklist(['cash', 'digital'])
export const purchaseAction = v.picklist(['create', 'void'])

const line = v.strictObject({
  variantId: catalogId,
  productRevision: v.optional(integer(0, Number.MAX_SAFE_INTEGER)),
  quantity: integer(1, 1_000_000_000),
  unitPrice: integer(1, 1_000_000_000),
})

export const newPurchase = v.pipe(v.strictObject({
  clientRef: catalogReference,
  supplierId: v.optional(v.nullable(catalogId)),
  lines: v.pipe(v.array(line), v.minLength(1), v.maxLength(40)),
  discount: money,
  paid: money,
  paymentMethod: v.optional(v.nullable(method)),
  note: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(500)))),
}), v.check(input => Boolean(input.paymentMethod) === (input.paid > 0)))

export const voidPurchase = v.strictObject({
  clientRef: catalogReference,
  reason: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
})

export const recoverPurchase = v.pipe(v.strictObject({
  action: purchaseAction, clientRef: catalogReference, purchaseId: v.optional(catalogId),
}), v.check(input => (input.action === 'void') === (input.purchaseId !== undefined)))

export type PurchaseInput = v.InferOutput<typeof newPurchase>
export type PurchaseSummary = {
  id: number; invoiceNo: number; supplierId: number | null; supplierName: string | null
  subtotal: number; discount: number; total: number; paid: number; due: number
  paymentMethod: v.InferOutput<typeof method> | null; status: 'done' | 'void'; bizDate: string
  note: string | null; voidReason: string | null
}
export type PurchaseLine = {
  variantId: number; name: string; quantity: number; baseQuantity: number
  unitName: string; baseUnitName: string; unitRate: number; unitPrice: number
  total: number; discount: number; costAmount: number
}
export type Purchase = PurchaseSummary & { lines: PurchaseLine[] }

export function grossPurchaseLine(quantity: number, unitPrice: number) {
  return Number((BigInt(quantity) * BigInt(unitPrice) + 500n) / 1000n)
}
