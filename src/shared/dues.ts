import * as v from 'valibot'
import { maxPartyDue, partyReference, type Party } from './parties'

export const paymentInput = v.strictObject({
  clientRef: partyReference,
  amount: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(maxPartyDue)),
  method: v.picklist(['cash', 'digital']),
  note: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
})
export const reversalInput = v.strictObject({
  clientRef: partyReference,
  reason: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240)),
})

export type DueKind = 'payment' | 'reversal'
export type DueTransaction = {
  id: number
  kind: DueKind
  amount: number
  method: 'cash' | 'digital'
  note: string | null
  reversesId: number | null
  date: string
}
export type DueOperationResult = { transaction: DueTransaction | null; cancelled?: true }
export type StatementEntry = {
  id: number
  kind: DueKind | 'opening' | 'invoice' | 'invoiceVoid'
  change: number
  balance: number
  date: string
  method: DueTransaction['method'] | null
  note: string | null
  reversesId: number | null
  invoiceNo: number | null
  reversed: boolean
}
export type Statement = {
  party: Party
  entries: StatementEntry[]
  closingBalance: number
  eventCount: number
  next: string | null
}
