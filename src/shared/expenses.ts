import * as v from 'valibot'
import type { SaleRange } from './sales'

export const expenseDate = v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/),
  v.check(day => {
    const date = new Date(day)
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day
  }))
export const expenseReference = v.pipe(v.string(), v.uuid(), v.toLowerCase())
export const paymentMethod = v.picklist(['cash', 'digital'])
export const expenseAction = v.picklist(['create', 'correct', 'void'])
export type ExpenseAction = v.InferOutput<typeof expenseAction>
export const expenseClose = v.pipe(v.strictObject({
  action: expenseAction,
  clientRef: expenseReference,
  targetId: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
}), v.check(input => (input.action === 'create') === (input.targetId === undefined)))

const shortText = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))
const reason = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240))
const fields = {
  category: shortText,
  title: shortText,
  amount: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1_000_000_000_000)),
  paymentMethod,
  note: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  clientRef: expenseReference,
}
export const newExpense = v.strictObject({ ...fields, bizDate: v.optional(expenseDate) })
export const correctExpense = v.strictObject({ ...fields, reason })
export const voidExpense = v.strictObject({ reason, clientRef: expenseReference })

export type Expense = {
  id: number
  category: string
  title: string
  amount: number
  paymentMethod: v.InferOutput<typeof paymentMethod>
  bizDate: string
  note: string | null
  status: 'done' | 'void'
  replacesId: number | null
  voidReason: string | null
  hasPhoto?: boolean
}

export type ExpensesPage = {
  expenses: Expense[]
  total: number | string
  cash: number | string
  range?: SaleRange
  through?: string
  today: string
  period: string
  categories: string[]
  next: number | null
}
