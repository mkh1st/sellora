import { useEffect, useState } from 'preact/hooks'
import { hasPermission } from '../../../shared/roles'
import type { ProductSummary } from '../../../shared/products'
import { Button, Empty } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { productLabels } from './labels'
import ProductForm from './form'
import './products.css'

type ProductList = { products: ProductSummary[]; next: number | null }

export default function Products({ id, path: _path }: { id?: string; path?: string }) {
  const text = productLabels()
  const [page, setPage] = useState<ProductList>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const editable = hasPermission(user.value?.role ?? '', 'catalog.manage') && subscription.value !== 'read-only'

  async function load(after?: number, signal?: AbortSignal) {
    setError(false)
    setBusy(true)
    try {
      const result = await api<ProductList>('/products' + (after ? '?after=' + after : ''), { signal })
      if (!signal?.aborted) setPage(previous => after && previous
        ? { ...result, products: [...previous.products, ...result.products] } : result)
    } catch {
      if (!signal?.aborted) setError(true)
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }

  useEffect(() => {
    if (id) return
    const controller = new AbortController()
    void load(undefined, controller.signal)
    return () => controller.abort()
  }, [id])

  if (id) return <ProductForm key={id} id={id} />
  return <section class="route-panel product-layout">
    <div class="product-toolbar"><h2>{text.title}</h2>
      {editable && <a class="button primary" href="/products/new">{text.add}</a>}
    </div>
    {error && <div><p role="alert">{text.loadError}</p><Button onClick={() => void load()}>{copy.value.retry}</Button></div>}
    {!page && !error && <p role="status">{copy.value.loading}</p>}
    {page && (page.products.length ? <ul class="product-items">
      {page.products.map(product => <li key={product.id} class="list-row">
        <a href={'/products/' + product.id}>{product.name}</a>
        {!product.isActive && <small>{text.archived}</small>}
      </li>)}
    </ul> : <Empty>{text.empty}</Empty>)}
    {page?.next && <Button disabled={busy} onClick={() => void load(page.next!)}>{text.more}</Button>}
  </section>
}
