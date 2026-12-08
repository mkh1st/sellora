import { clearSession, subscription } from './store'

export class ApiError extends Error {
  constructor(public status: number, public error: string, message: string) {
    super(message)
  }
}

export async function api<T>(path: string, { method = 'GET', body, signal, headers }: {
  method?: string; body?: object; signal?: AbortSignal; headers?: Record<string, string>
} = {}): Promise<T> {
  const blob = body instanceof Blob ? body : null
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    cache: 'no-store',
    headers: { ...(body && { 'Content-Type': blob?.type || 'application/json' }), ...headers },
    ...(body && { body: blob ?? JSON.stringify(body) }),
  })
  const status = response.headers.get('X-Subscription')
  if (status || (response.ok && path === '/auth/me')) subscription.value = status

  if (!response.ok) {
    const result = await response.json<{ error?: string; message?: string }>().catch(() => null)
    if (response.status === 401 && path !== '/auth/login' && result?.error !== 'INVALID_PASSWORD') clearSession()
    if (response.status === 402) subscription.value = 'read-only'
    if (result?.error === 'TENANT_SUSPENDED') subscription.value = 'suspended'
    throw new ApiError(response.status, result?.error ?? '', result?.message ?? '')
  }
  return response.status === 204 ? undefined as T : response.json()
}
