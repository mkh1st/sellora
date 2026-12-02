import * as v from 'valibot'

export const catalogTypes = ['category', 'brand', 'unit', 'attribute', 'attribute_value'] as const
export type CatalogType = typeof catalogTypes[number]
export type CatalogItem = { id: number; type: CatalogType; name: string; parentId: number | null }

export const catalogName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120),
  v.check(name => !/[\u0000-\u001f\u007f]/.test(name)))
export const catalogId = v.pipe(v.number(), v.safeInteger(), v.minValue(1))
export const catalogType = v.picklist(catalogTypes)
export const catalogReference = v.pipe(v.string(), v.uuid(), v.toLowerCase())
export const catalogCreate = v.pipe(v.strictObject({
  type: catalogType,
  name: catalogName,
  parentId: v.optional(catalogId),
  clientRef: catalogReference,
}), v.check(input => (input.type === 'attribute_value') === (input.parentId !== undefined)))
export const catalogRename = v.strictObject({ name: catalogName })

export const catalogNameKey = (name: string) => name.normalize('NFC').toLowerCase().replaceAll('ς', 'σ').normalize('NFC')
