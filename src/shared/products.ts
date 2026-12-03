import * as v from 'valibot'
import { catalogId, catalogName, catalogReference } from './catalog'

const integer = (min: number, max: number) => v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max))
const price = integer(1, 1_000_000_000)
const quote = integer(0, 1_000_000_000)
const q3 = integer(0, 1_000_000_000)
const total = integer(0, 1_000_000_000_000)
const barcode = v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80),
  v.check(value => !/[\u0000-\u001f\u007f]/.test(value))))
const nullableId = v.nullable(catalogId)
const values = v.pipe(v.array(v.strictObject({ attributeId: catalogId, valueId: catalogId })), v.maxLength(12),
  v.check(rows => new Set(rows.map(row => row.attributeId)).size === rows.length))
const productFields = {
  name: catalogName, categoryId: nullableId, brandId: nullableId, saleUnitId: catalogId,
  purchaseUnitId: nullableId, unitRate: integer(1, 1_000_000_000), purchasePrice: v.nullable(quote),
}
const variantFields = { name: catalogName, barcode, salePrice: price, lowStock: q3, values }
const opening = { openingStock: v.optional(q3), openingValue: v.optional(v.nullable(total)) }
const newVariant = v.pipe(v.strictObject({ ...v.partial(v.strictObject(variantFields)).entries, salePrice: price, ...opening }),
  v.check(row => (row.openingStock ?? 0) > 0 || (row.openingValue ?? 0) === 0))
const changeVariant = v.union([
  v.strictObject({ ...v.partial(v.strictObject(variantFields)).entries, id: catalogId, isActive: v.optional(v.boolean()) }),
  newVariant,
])

export const newProduct = v.strictObject({
  ...v.partial(v.strictObject(productFields)).entries,
  name: catalogName, saleUnitId: catalogId, unitRate: productFields.unitRate, clientRef: catalogReference,
  variants: v.pipe(v.array(newVariant), v.minLength(1), v.maxLength(24)),
})
export const productChanges = v.pipe(v.strictObject({
  ...v.partial(v.strictObject(productFields)).entries,
  revision: integer(0, Number.MAX_SAFE_INTEGER), clientRef: catalogReference, isActive: v.optional(v.boolean()),
  variants: v.optional(v.pipe(v.array(changeVariant), v.minLength(1), v.maxLength(24),
    v.check(rows => {
      const ids = rows.flatMap(row => 'id' in row ? [row.id] : [])
      return new Set(ids).size === ids.length
    }))),
}), v.check(input => Object.keys(input).length > 2))

export type ProductSummary = { id: number; name: string; isActive: boolean }
export type ProductVariant = ProductSummary & {
  barcode: string | null; salePrice: number; lowStock: number; stock: number
  values: { attributeId: number; valueId: number }[]
}
export type ProductListItem = ProductSummary & {
  categoryId: number | null
  categoryName: string | null
  revision: number
  variants: Omit<ProductVariant, 'values'>[]
}
export type ProductList = { products: ProductListItem[]; next: number | null }
export type Product = ProductSummary & {
  categoryId: number | null; brandId: number | null; saleUnitId: number | null
  purchaseUnitId: number | null; unitRate: number; purchasePrice?: number | null
  revision: number; variants: ProductVariant[]
}

export function productPurchaseUnitCost(purchasePrice: number, unitRate: number) {
  const rate = BigInt(unitRate)
  return Number((BigInt(purchasePrice) * 1000n + rate / 2n) / rate)
}
