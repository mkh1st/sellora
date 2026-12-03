import { useEffect, useRef, useState } from 'preact/hooks'
import type { CatalogItem } from '../../../shared/catalog'
import type { ProductList as Results } from '../../../shared/products'
import { hasPermission } from '../../../shared/roles'
import { Scanner } from '../../components/Scanner'
import { Button, Empty, Money } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { productLabels } from './labels'
import { QuickPrice } from './quick-price'
import { StockAdjustSheet, StockHistorySheet, type StockTarget } from '../stock/adjust-sheet'
import { stockCopy } from '../stock/copy'

export default function ProductList() {
  const text = productLabels()
  const stockText = stockCopy()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [low, setLow] = useState(false)
  const [categories, setCategories] = useState<CatalogItem[]>()
  const [categoryError, setCategoryError] = useState(false)
  const [snapshot, setSnapshot] = useState<{ path: string; data: Results }>()
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const [reload, setReload] = useState(0)
  const [scan, setScan] = useState(false)
  const [target, setTarget] = useState<number>()
  const [adjustTarget, setAdjustTarget] = useState<StockTarget>()
  const [historyTarget, setHistoryTarget] = useState<StockTarget>()
  const searchInput = useRef<HTMLInputElement>(null)
  const loadMore = useRef<AbortController>(undefined)
  const editable = hasPermission(user.value?.role ?? '', 'catalog.manage') && subscription.value !== 'read-only'
  const canAdjust = hasPermission(user.value?.role ?? '', 'stock.adjust') && subscription.value !== 'read-only'
  const params = new URLSearchParams()
  if (search.trim()) params.set('q', search.trim())
  if (category) params.set('category', category)
  if (low) params.set('low', '1')
  const path = '/products' + (params.size ? '?' + params : '')
  const current = snapshot?.path === path ? snapshot.data : undefined

  useEffect(() => {
    const controller = new AbortController()
    setCategoryError(false)
    void api<{ items: CatalogItem[] }>('/catalog?type=category', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setCategories(result.items) })
      .catch(() => { if (!controller.signal.aborted) setCategoryError(true) })
    return () => controller.abort()
  }, [reload])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    const timer = setTimeout(() => {
      void api<Results>(path, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setSnapshot({ path, data }) })
        .catch(() => { if (!controller.signal.aborted) setError(path) })
    }, search.trim() ? 120 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
      loadMore.current?.abort()
      loadMore.current = undefined
      setMore(false)
    }
  }, [path, reload])

  async function nextPage() {
    if (!current?.next || loadMore.current) return
    const controller = new AbortController()
    loadMore.current = controller
    setMore(true)
    setError('')
    try {
      const data = await api<Results>(path + (path.includes('?') ? '&' : '?') + 'after=' + current.next,
        { signal: controller.signal })
      if (!controller.signal.aborted) setSnapshot(previous => previous?.path === path
        ? { path, data: { ...data, products: [...previous.data.products, ...data.products] } } : previous)
    } catch {
      if (!controller.signal.aborted) setError(path)
    } finally {
      if (!controller.signal.aborted) { loadMore.current = undefined; setMore(false) }
    }
  }

  return <section class="route-panel product-layout">
    <div class="product-toolbar"><h2>{text.title}</h2>
      {editable && <a class="button primary" href="/products/new">{text.add}</a>}
    </div>
    <div class="product-filters">
      <div class="product-search">
        <label class="field"><span>{text.search}</span><input ref={searchInput} type="search" value={search}
          maxLength={120} autoComplete="off" onInput={event => setSearch(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} /></label>
        <Button onClick={() => setScan(true)}>{text.scan}</Button>
      </div>
      <div class="product-filter-row">
        <label class="field"><span>{text.category}</span><select value={category} disabled={!categories}
          onChange={event => setCategory(event.currentTarget.value)}>
          <option value="">{text.allCategories}</option>
          {categories?.map(item => <option key={item.id} value={String(item.id)}>{item.name}</option>)}
        </select></label>
        <label class="product-check"><input type="checkbox" checked={low}
          onChange={event => setLow(event.currentTarget.checked)} />{text.lowOnly}</label>
      </div>
    </div>
    {(error === path || categoryError) && <div class="product-actions">
      <p role="alert">{text.loadError}</p><Button onClick={() => setReload(value => value + 1)}>{copy.value.retry}</Button>
    </div>}
    {!current && error !== path && <div role="status"><span class="sr-only">{copy.value.loading}</span>
      <div class="product-skeleton" aria-hidden="true"><span /><span /><span /></div>
    </div>}
    {current && (current.products.length ? <ul class="product-items">
      {current.products.map(product => <li key={product.id} class="product-result">
        <div class="product-toolbar">
          <a href={'/products/' + product.id}>{product.name}</a>
          {product.categoryName && <small>{product.categoryName}</small>}
          {!product.isActive && <small>{text.archived}</small>}
        </div>
        {product.variants.map(variant => <div key={variant.id} class="product-result-variant">
          <div class="product-variant-identity">
            {variant.name !== 'Default' && <strong>{variant.name}</strong>}
            {variant.barcode && <span>{variant.barcode}</span>}
            {!variant.isActive && product.isActive && <small>{text.archived}</small>}
          </div>
          <div class="product-metrics">
            <span class="product-stock" data-low={product.isActive && variant.isActive && variant.stock <= variant.lowStock}>
              <span>{text.onHand}</span> <strong>{variant.stock / 1000}</strong>
            </span>
            <Money paisa={variant.salePrice} />
            {editable && product.isActive && variant.isActive && target !== variant.id &&
              <Button aria-label={text.editPrice + ' ' + product.name + ' ' + variant.name}
                onClick={() => setTarget(variant.id)}>{text.editPrice}</Button>}
            {canAdjust && product.isActive && variant.isActive &&
              <Button aria-label={stockText.adjustButton + ' ' + product.name + ' ' + variant.name}
                onClick={() => setAdjustTarget({
                  variantId: variant.id,
                  label: variant.name === 'Default' ? product.name : product.name + ' / ' + variant.name,
                  stock: variant.stock,
                })}>{stockText.adjustButton}</Button>}
            <Button aria-label={stockText.historyButton + ' ' + product.name + ' ' + variant.name}
              onClick={() => setHistoryTarget({
                variantId: variant.id,
                label: variant.name === 'Default' ? product.name : product.name + ' / ' + variant.name,
                stock: variant.stock,
              })}>{stockText.historyButton}</Button>
          </div>
          {target === variant.id && <QuickPrice product={product} variant={variant}
            editable={editable && product.isActive && variant.isActive}
            close={() => setTarget(undefined)} refresh={() => setReload(value => value + 1)} />}
        </div>)}
      </li>)}
    </ul> : <Empty>{search || category || low ? text.noMatches : text.empty}</Empty>)}
    {current?.next != null && <Button disabled={more} onClick={() => void nextPage()}>{text.more}</Button>}
    {scan && <Scanner onScan={code => { setCategory(''); setLow(false); setSearch(code) }} onClose={() => {
      setScan(false)
      requestAnimationFrame(() => searchInput.current?.focus())
    }} />}
    {adjustTarget && <StockAdjustSheet target={adjustTarget} onClose={() => setAdjustTarget(undefined)}
      onSaved={() => setReload(value => value + 1)} />}
    {historyTarget && <StockHistorySheet target={historyTarget} onClose={() => setHistoryTarget(undefined)} />}
  </section>
}
