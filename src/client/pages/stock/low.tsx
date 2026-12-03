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

type LowStockResponse = { items: LowStockItem[]; count: number; nextPage: number | null }
const maxReorderLines = 30

export default function LowStock({ path: _path }: { path?: string }) {
  const text = stockCopy()
  const { route } = useLocation()
  const canPurchase = hasPermission(user.value?.role ?? '', 'purchase.manage') &&
    subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const [data, setData] = useState<LowStockResponse>()
  const [selected, setSelected] = useState<number[]>([])
  const [error, setError] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    void api<LowStockResponse>('/stock/low', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        setData(result)
        setSelected(prev => prev.filter(id => result.items.some(item => item.variantId === id)).slice(0, maxReorderLines))
      })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [attempt])

  async function loadMore() {
    if (!data?.nextPage || moreBusy) return
    setMoreBusy(true)
    setError(false)
    try {
      const next = await api<LowStockResponse>(`/stock/low?page=${data.nextPage}`)
      setData(prev => {
        if (!prev) return next
        const seen = new Set(prev.items.map(item => item.variantId))
        return {
          items: [...prev.items, ...next.items.filter(item => !seen.has(item.variantId))],
          count: next.count,
          nextPage: next.nextPage,
        }
      })
    } catch {
      setError(true)
    } finally {
      setMoreBusy(false)
    }
  }

  function toggle(variantId: number) {
    setSelected(prev => {
      if (prev.includes(variantId)) return prev.filter(id => id !== variantId)
      if (prev.length >= maxReorderLines) return prev
      return [...prev, variantId]
    })
  }

  function startPurchase() {
    if (!data || !selected.length || selected.length > maxReorderLines) return
    const items = data.items.filter(item => selected.includes(item.variantId))
    if (!items.length || items.length > maxReorderLines) return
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
          <Button onClick={() => setSelected(data.items.slice(0, maxReorderLines).map(item => item.variantId))}>{text.selectAll}</Button>
          {selected.length > 0 && <Button onClick={() => setSelected([])}>{text.clearSelection}</Button>}
        </div>
        <Button class="primary" disabled={!selected.length || selected.length > maxReorderLines} onClick={startPurchase}>
          {text.createPurchase}{selected.length > 0 ? ` (${selected.length})` : ''}
        </Button>
      </div>}
      {canPurchase && selected.length >= maxReorderLines && <p role="status">{text.reorderLimit}</p>}
      <ul class="stock-low-list">
        {data.items.map(item => {
          const label = item.variantName === 'Default' ? item.productName : `${item.productName} / ${item.variantName}`
          const checked = selected.includes(item.variantId)
          return <li key={item.variantId} class="stock-low-row">
            {canPurchase ? <input type="checkbox" aria-label={label} checked={checked}
              disabled={!checked && selected.length >= maxReorderLines}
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
      {data.nextPage !== null && <Button disabled={moreBusy} onClick={() => void loadMore()}>{text.loadMore}</Button>}
    </> : <Empty>{text.lowEmpty}</Empty>)}
  </section>
}
