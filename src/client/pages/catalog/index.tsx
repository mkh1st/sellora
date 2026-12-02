import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { Button, Empty, Field, Sheet } from '../../components/ui'
import { hasPermission } from '../../../shared/roles'
import type { CatalogItem, CatalogType } from '../../../shared/catalog'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { catalogError, labels } from './copy'
import { CatalogQuickAdd } from './quick-add'
import './catalog.css'

const sections = ['category', 'brand', 'unit', 'attribute'] as const
type Section = typeof sections[number]

export default function Catalog({ path: _path }: { path?: string }) {
  const text = labels()
  const [section, setSection] = useState<Section>('category')
  return <section class="route-panel">
    <h2>{text.title}</h2>
    <div role="group" aria-label={text.title} class="catalog-sections">
      {sections.map(type => <Button key={type} class={type === section ? 'primary' : undefined}
        aria-pressed={type === section} onClick={() => setSection(type)}>{text[type]}</Button>)}
    </div>
    <CatalogGroup key={section} type={section} />
  </section>
}

function CatalogGroup({ type, parentId }: { type: CatalogType; parentId?: number }) {
  const text = labels()
  const [items, setItems] = useState<CatalogItem[]>()
  const [loadError, setLoadError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [expanded, setExpanded] = useState<number>()
  const [editing, setEditing] = useState<number>()
  const [deleting, setDeleting] = useState<CatalogItem>()
  const manage = hasPermission(user.value?.role ?? '', 'catalog.manage') && subscription.value !== 'read-only'
  const canExpand = type === 'attribute'

  useEffect(() => {
    const controller = new AbortController()
    setLoadError(false)
    const params = new URLSearchParams({ type })
    if (parentId !== undefined) params.set('parentId', String(parentId))
    void api<{ items: CatalogItem[] }>('/catalog?' + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setItems(data.items) })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true) })
    return () => controller.abort()
  }, [type, parentId, attempt])

  function update(item: CatalogItem) {
    setItems(previous => [...(previous ?? []).filter(row => row.id !== item.id), item]
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id))
    setEditing(undefined)
  }

  return <div class={parentId === undefined ? 'catalog-group' : 'catalog-values'}>
    {loadError && <div class="catalog-load-error"><p class="catalog-error" role="alert">{text.loadError}</p>
      <Button onClick={() => setAttempt(count => count + 1)}>{copy.value.retry}</Button>
    </div>}
    {!items && !loadError && <p class="empty" role="status">{copy.value.loading}</p>}
    {items && <>
      {type === 'attribute_value'
        ? <CatalogQuickAdd type={type} parentId={parentId!} onAdd={update} />
        : <CatalogQuickAdd type={type} onAdd={update} />}
      {items.length ? <ul class="catalog-list">
        {items.map(item =>
          <li class="catalog-item" key={item.id}>
            {manage && editing === item.id
              ? <RenameItem item={item} saved={update} close={() => setEditing(undefined)} />
              : <div class="catalog-item-main">
                <strong class="catalog-item-name">{item.name}</strong>
                {(canExpand || manage) && <div class="catalog-item-actions">
                  {canExpand && <Button aria-expanded={expanded === item.id}
                    onClick={() => setExpanded(expanded === item.id ? undefined : item.id)}>{text.values}</Button>}
                  {manage && <>
                    <Button class="quiet" onClick={() => setEditing(item.id)}>{text.rename}</Button>
                    <Button class="quiet" onClick={() => setDeleting(item)}>{text.delete}</Button>
                  </>}
                </div>}
              </div>}
            {expanded === item.id && <CatalogGroup type="attribute_value" parentId={item.id} />}
          </li>)}
      </ul> : <Empty>{type === 'attribute_value' ? text.noValues : text.empty}</Empty>}
    </>}
    {deleting && <DeleteItem item={deleting} close={() => setDeleting(undefined)} deleted={() => {
      setItems(previous => previous?.filter(row => row.id !== deleting.id))
      setDeleting(undefined)
    }} />}
  </div>
}

function RenameItem({ item, saved, close }: { item: CatalogItem; saved: (item: CatalogItem) => void; close: () => void }) {
  const text = labels()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function rename(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (!name) { setError(text.INVALID_INPUT); return }
    setBusy(true)
    setError('')
    try {
      const result = await api<{ item: CatalogItem }>('/catalog/' + item.id, { method: 'PATCH', body: { name } })
      saved(result.item)
    } catch (cause) {
      setError(catalogError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <form aria-label={text.rename} onSubmit={rename}>
    <div class="catalog-inline">
      <Field label={text.name} name="name" defaultValue={item.name} maxLength={120} required autofocus disabled={busy} />
      <div class="catalog-item-actions">
        <Button type="submit" class="primary" disabled={busy}>{text.save}</Button>
        <Button onClick={close} disabled={busy}>{text.cancel}</Button>
      </div>
    </div>
    {error && <p class="catalog-error" role="alert">{error}</p>}
  </form>
}

function DeleteItem({ item, close, deleted }: { item: CatalogItem; close: () => void; deleted: () => void }) {
  const text = labels()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const readOnly = subscription.value === 'read-only'

  async function remove() {
    if (busy || readOnly) return
    setBusy(true)
    setError('')
    try {
      await api('/catalog/' + item.id, { method: 'DELETE' })
      deleted()
    } catch (cause) {
      setError(catalogError(cause))
    } finally {
      setBusy(false)
    }
  }

  return <Sheet title={text.confirmDelete} open onClose={close} busy={busy}>
    <p class="catalog-item-name">{item.name}</p>
    {error && <p class="catalog-error" role="alert">{error}</p>}
    <div class="sheet-actions">
      <Button onClick={close} disabled={busy}>{text.cancel}</Button>
      <Button class="catalog-delete" onClick={remove} disabled={busy || readOnly}>{text.delete}</Button>
    </div>
  </Sheet>
}
