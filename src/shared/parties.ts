import * as v from 'valibot'

export const partyType = v.picklist(['customer', 'supplier'])
export const customerCategory = v.picklist(['b2c', 'b2b'])
export const partyReference = v.pipe(v.string(), v.uuid(), v.toLowerCase())
export const maxPartyDue = 1_000_000_000_000

const fields = {
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  mobile: v.nullable(v.pipe(v.string(), v.trim(), v.regex(/^\+?\d{7,15}$/))),
  address: v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  customerCategory: v.nullable(customerCategory),
}

export const newParty = v.pipe(v.strictObject({
  ...fields,
  type: partyType,
  openingDue: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(maxPartyDue)),
  clientRef: partyReference,
}), v.check(value => (value.type === 'customer') === (value.customerCategory !== null)))

export const partyChanges = v.pipe(v.partial(v.strictObject(fields)), v.check(value => Object.keys(value).length > 0))

export type PartyType = v.InferOutput<typeof partyType>
export type Party = {
  id: number
  type: PartyType
  customerCategory: v.InferOutput<typeof customerCategory> | null
  name: string
  mobile: string | null
  address: string | null
  due: number
  isActive: boolean
}

export type PartyResult = { party: Party; duplicateMobile: boolean }
