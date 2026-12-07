import { signal } from '@preact/signals'
import type { PosCatalogItem } from '../../shared/sales'
import type { LowStockItem } from '../../shared/stock'

export type SessionUser = { id: number; name: string; role: string; tenantId: number | null }
export type PosCatalogCache = {
  scope: string
  version: string
  allowNegativeStock: boolean
  items: PosCatalogItem[]
}
export const user = signal<SessionUser | null>(null)
export const tenant = signal<string | null>(null)
export const subscription = signal<string | null>(null)
export const pendingReorder = signal<LowStockItem[] | null>(null)
export const posCatalog = signal<PosCatalogCache | null>(null)

user.subscribe(next => {
  const scope = next ? `${next.tenantId}:${next.id}:${next.role}` : null
  if (posCatalog.value && posCatalog.value.scope !== scope) posCatalog.value = null
})

export function clearSession() {
  user.value = null
  tenant.value = null
  subscription.value = null
  pendingReorder.value = null
  posCatalog.value = null
}
