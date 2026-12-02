import { ApiError } from '../../lib/api'
import { language } from '../../lib/i18n'
import { bn } from './bn'
import { en } from './en'

export const roles = ['manager', 'salesman', 'shop_admin'] as const
export type Staff = { id: number; name: string; login: string; role: typeof roles[number]; isActive: boolean }
export const labels = () => language.value === 'bn' ? bn : en

export function errorLabel(error: unknown) {
  if (error instanceof ApiError) {
    if (error.error === 'LOGIN_TAKEN') return 'loginTaken'
    if (error.error === 'LAST_ADMIN') return 'lastAdmin'
    if (error.error === 'INVALID_PASSWORD') return 'wrongPassword'
    if (error.status === 429) return 'rateLimited'
    if (error.status === 404) return 'missing'
    if (error.status === 400) return 'invalid'
  }
  return 'saveError'
}
