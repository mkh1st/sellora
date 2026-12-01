import { signal } from '@preact/signals'

export type SessionUser = { id: number; name: string; role: string; tenantId: number | null }
export const user = signal<SessionUser | null>(null)
export const tenant = signal<string | null>(null)
export const subscription = signal<string | null>(null)

export function clearSession() {
  user.value = null
  tenant.value = null
  subscription.value = null
}
