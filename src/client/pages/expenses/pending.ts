import { safeParse } from 'valibot'
import { expenseAction, expenseReference, type ExpenseAction } from '../../../shared/expenses'

export type ExpenseTarget = { action: ExpenseAction; target?: number }
export type ExpenseIntent = ExpenseTarget & { ref: string; hash: string }

export function readIntent(key: string): ExpenseIntent | null {
  const value = localStorage.getItem(key)
  if (!value) return null
  const parsed = JSON.parse(value)
  if (!safeParse(expenseAction, parsed?.action).success || !safeParse(expenseReference, parsed?.ref).success ||
    !/^[a-f0-9]{64}$/.test(parsed.hash) || (parsed.action === 'create' ? parsed.target !== undefined :
      !Number.isSafeInteger(parsed.target) || parsed.target < 1)) throw new Error('Invalid expense retry record')
  return parsed
}

export async function hashExpense(key: string, target: ExpenseTarget, details: object) {
  const hash = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify([key, target.action, target.target ?? null, details])))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
