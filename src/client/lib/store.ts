import { signal } from '@preact/signals'
import type { LowStockItem } from '../../shared/stock'

export type SessionUser = { id: number; name: string; role: string; tenantId: number | null }
export const user = signal<SessionUser | null>(null)
export const tenant = signal<string | null>(null)
export const subscription = signal<string | null>(null)
export const pendingReorder = signal<LowStockItem[] | null>(null)

export function clearSession() {
  user.value = null
  tenant.value = null
  subscription.value = null
  pendingReorder.value = null
}
