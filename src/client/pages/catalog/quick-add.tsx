import { useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { Button, Field } from '../../components/ui'
import { catalogName, type CatalogItem, type CatalogType } from '../../../shared/catalog'
import { api, ApiError } from '../../lib/api'
import { subscription, user } from '../../lib/store'
import { hasPermission } from '../../../shared/roles'
import { catalogError, labels } from './copy'
import './catalog.css'

type Placement = { type: Exclude<CatalogType, 'attribute_value'>; parentId?: never }
  | { type: 'attribute_value'; parentId: number }

export function CatalogQuickAdd({ type, parentId, onAdd }: Placement & { onAdd: (item: CatalogItem) => void }) {
  const text = labels()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const inMemory = useRef<{ key: string; clientRef: string } | undefined>(undefined)
  const actor = user.value
  const value = type === 'attribute_value'

  if (!actor || !hasPermission(actor.role, 'catalog.manage') || subscription.value === 'read-only') return null
  const { tenantId, id: actorId } = actor
  const sameActor = () => user.value?.tenantId === tenantId && user.value?.id === actorId

  async function add() {
    const parsed = safeParse(catalogName, name)
    if (!parsed.success) { setError(text.INVALID_INPUT); return }
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    let key = ''
    try {
      const bytes = await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(JSON.stringify([type, parentId ?? null, parsed.output])))
      const fingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
      if (!sameActor()) return
      key = `sellora:catalog:${tenantId}:${actorId}:${fingerprint}`
      let clientRef = inMemory.current?.key === key ? inMemory.current?.clientRef : undefined
      try { clientRef ??= sessionStorage.getItem(key) ?? undefined } catch { /* storage can be disabled */ }
      clientRef ??= crypto.randomUUID()
      inMemory.current = { key, clientRef }
      try { sessionStorage.setItem(key, clientRef) } catch { /* retain the key in this input */ }

      const { item } = await api<{ item: CatalogItem }>('/catalog', {
        method: 'POST', body: { type, parentId, name: parsed.output, clientRef },
      })
      clearReference(key)
      if (sameActor()) {
        setName('')
        onAdd(item)
      }
    } catch (cause) {
      // Access and subscription can change after a prior request committed.
      if (cause instanceof ApiError && ['DUPLICATE_NAME', 'INVALID_INPUT', 'CATALOG_REMOVED', 'CATALOG_CONFLICT']
        .includes(cause.error)) clearReference(key)
      setError(catalogError(cause))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function clearReference(key: string) {
    if (inMemory.current?.key === key) inMemory.current = undefined
    try { sessionStorage.removeItem(key) } catch { /* storage can be disabled */ }
  }

  return <div class="catalog-quick-add">
    <div class="catalog-inline">
      <Field label={value ? text.valueName : text.name} maxLength={120} value={name} disabled={busy}
        onInput={event => { setName(event.currentTarget.value); setError('') }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void add() }
        }} />
      <Button class="primary" onClick={add} disabled={busy || !name.trim()}>{value ? text.addValue : text.add}</Button>
    </div>
    {error && <p class="catalog-error" role="alert">{error}</p>}
  </div>
}
