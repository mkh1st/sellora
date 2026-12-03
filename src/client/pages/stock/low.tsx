import { useEffect, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { hasPermission } from '../../../shared/roles'
import type { LowStockItem } from '../../../shared/stock'
import { Button, Empty } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { pendingReorder, subscription, user } from '../../lib/store'
import { stockCopy } from './copy'
import './stock.css'

type LowStockResponse = { items: LowStockItem[]; count: number }

export default function LowStock({ path: _path }: { path?: string }) {
  const text = stockCopy()
  const { route } = useLocation()
  const canPurchase = hasPermission(user.value?.role ?? '', 'purchase.manage') &&
    subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const [data, setData] = useState<LowStockResponse>()
  const [selected, setSelected] = useState<number[]>([])
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    void api<LowStockResponse>('/stock/low', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        setData(result)
        setSelected(prev => prev.filter(id => result.items.some(item => item.variantId === id)))
      })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [attempt])

  function toggle(variantId: number) {
    setSelected(prev => prev.includes(variantId) ? prev.filter(id => id !== variantId) : [...prev, variantId])
  }

  function startPurchase() {
    if (!data || !selected.length) return
    const items = data.items.filter(item => selected.includes(item.variantId))
    if (!items.length) return
    pendingReorder.value = items
    route('/purchases')
  }

  return <section class="route-panel product-layout">
    <div class="product-toolbar">
      <div>
        <h2>{text.lowTitle}</h2>
        <p>{text.lowSubtitle}</p>
      </div>
      <a class="button" href="/products">{copy.value.products}</a>
    </div>
    {error && <div>
      <p role="alert">{text.lowLoadError}</p>
      <Button onClick={() => setAttempt(v => v + 1)}>{copy.value.retry}</Button>
    </div>}
    {!data && !error && <p role="status">{copy.value.loading}</p>}
    {data && (data.items.length ? <>
      {canPurchase && <div class="product-toolbar">
        <div class="product-actions">
          <Button onClick={() => setSelected(data.items.map(item => item.variantId))}>{text.selectAll}</Button>
          {selected.length > 0 && <Button onClick={() => setSelected([])}>{text.clearSelection}</Button>}
        </div>
        <Button class="primary" disabled={!selected.length} onClick={startPurchase}>
          {text.createPurchase}{selected.length > 0 ? ` (${selected.length})` : ''}
        </Button>
      </div>}
      <ul class="stock-low-list">
        {data.items.map(item => {
          const label = item.variantName === 'Default' ? item.productName : `${item.productName} / ${item.variantName}`
          const checked = selected.includes(item.variantId)
          return <li key={item.variantId} class="stock-low-row">
            {canPurchase ? <input type="checkbox" aria-label={label} checked={checked}
              onChange={() => toggle(item.variantId)} /> : <span />}
            <div class="stock-low-info">
              <a href={`/products/${item.productId}`}><strong>{label}</strong></a>
              {item.barcode && <small>{item.barcode}</small>}
            </div>
            <div class="stock-low-metrics">
              <span>{text.currentStock}: <strong>{item.stock / 1000} {item.unitName}</strong></span>
              <small>{text.alertLevel}: {item.lowStock / 1000} {item.unitName}</small>
            </div>
          </li>
        })}
      </ul>
    </> : <Empty>{text.lowEmpty}</Empty>)}
  </section>
}
