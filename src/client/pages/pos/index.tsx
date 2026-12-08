import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { catalogReference } from '../../../shared/catalog'
import type { CatalogItem } from '../../../shared/catalog'
import type { Party } from '../../../shared/parties'
import { newProduct, type Product } from '../../../shared/products'
import { hasPermission } from '../../../shared/roles'
import { grossSaleLine, recoverSale, type PaymentMethod, type PosCatalogItem, type PosCatalogResponse, type Sale, type SaleReceiptShop } from '../../../shared/sales'
import { Scanner } from '../../components/Scanner'
import { SalePhotoStrip } from '../../components/sale-photos'
import { Button, Empty, Field, Money, Sheet, Toast } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { addToCart, cart, cartTotals, clearCart, loadCart, removeCartLine, restoreCartLine, setCartDiscount, setCartNote, updateCartLine, type CartLine } from '../../lib/cart'
import { copy } from '../../lib/i18n'
import { posCatalog, subscription, user, type PosCatalogCache, type SessionUser } from '../../lib/store'
import { posCopy } from './copy'
import './pos.css'

type CatalogCache = PosCatalogCache
type SaleIntent = { clientRef: string; hash: string }
type QuickIntent = { clientRef: string; hash: string }
type SaleOutcome = { sale: Sale | null; receipt?: SaleReceiptShop; cancelled?: boolean }
type QuickOutcome = { product: Product | null; cancelled?: boolean }

function parseScaled(raw: string, decimals: number): number | null {
  const trimmed = raw.trim().replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
  if (!trimmed) return null
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match || (match[2] && match[2].length > decimals)) return null
  const whole = Number(match[1])
  const frac = Number((match[2] ?? '').padEnd(decimals, '0'))
  const total = whole * 10 ** decimals + frac
  return Number.isSafeInteger(total) ? total : null
}

function readIntent(key: string): SaleIntent | null {
  const stored = localStorage.getItem(key)
  if (!stored) return null
  const { hash, ...record } = JSON.parse(stored)
  const parsed = safeParse(recoverSale, record)
  if (!parsed.success || parsed.output.action !== 'create' || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error('Invalid pending sale record')
  }
  return { clientRef: parsed.output.clientRef, hash }
}

function readQuickIntent(key: string): QuickIntent | null {
  const stored = localStorage.getItem(key)
  if (!stored) return null
  const parsedValue: unknown = JSON.parse(stored)
  if (!parsedValue || typeof parsedValue !== 'object') throw new Error('Invalid pending product record')
  const { clientRef, hash } = parsedValue as { clientRef?: unknown; hash?: unknown }
  const ref = safeParse(catalogReference, clientRef)
  if (!ref.success || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error('Invalid pending product record')
  }
  return { clientRef: ref.output, hash }
}

async function hashSale(key: string, payload: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([key, payload])))
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
}

function formatInvoiceNo(prefix: string, no: number) {
  return `${prefix}-${String(no).padStart(6, '0')}`
}

export default function Pos({ path: _path }: { path?: string }) {
  const actor = user.value
  return actor ? <PosWorkspace key={`${actor.tenantId}:${actor.id}:${actor.role}`} actor={actor} /> : null
}

function PosWorkspace({ actor }: { actor: SessionUser }) {
  const text = posCopy()
  const scope = `${actor.tenantId}:${actor.id}:${actor.role}`
  const intentKey = `sellora:sale:${actor.tenantId}:${actor.id}`
  const quickIntentKey = `sellora:quick-product:${actor.tenantId}:${actor.id}`
  const sameActor = () => user.value?.id === actor.id && user.value?.tenantId === actor.tenantId && user.value?.role === actor.role
  const writable = subscription.value !== 'read-only' && subscription.value !== 'suspended'
  const canChangePrice = hasPermission(actor.role, 'pos.changePrice')
  const canManageCatalog = hasPermission(actor.role, 'catalog.manage')
  const showCost = hasPermission(actor.role, 'cost.view')

  const [catalog, setCatalog] = useState<CatalogCache | null>(() => {
    if (posCatalog.value?.scope !== scope) {
      posCatalog.value = null
      return null
    }
    return posCatalog.value
  })
  const [catalogError, setCatalogError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState<number | null>(null)
  const [scanOpen, setScanOpen] = useState(false)
  const [cartOpen, setCartOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [undoItem, setUndoItem] = useState<{ line: CartLine; index: number } | null>(null)

  const [pending, setPending] = useState<SaleIntent | null>(null)
  const [checked, setChecked] = useState(false)
  const [quickPending, setQuickPending] = useState<QuickIntent | null>(null)
  const [quickChecked, setQuickChecked] = useState(false)
  const [quickBusy, setQuickBusy] = useState(false)
  const [quickNotice, setQuickNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [receiptResult, setReceiptResult] = useState<{ sale: Sale; receipt: SaleReceiptShop; change: number } | null>(null)

  const searchRef = useRef<HTMLInputElement>(null)
  const pressTimer = useRef<number | undefined>(undefined)
  const inFlight = useRef(false)
  const quickInFlight = useRef(false)

  useEffect(() => {
    loadCart(actor.tenantId, actor.id)
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [actor.tenantId, actor.id])

  useEffect(() => {
    function sync() {
      try { setPending(readIntent(intentKey)); setChecked(false) }
      catch { setNotice(text.saleError) }
    }
    function syncQuick() {
      try { setQuickPending(readQuickIntent(quickIntentKey)); setQuickChecked(false) }
      catch { setQuickNotice(text.quickAddError) }
    }
    sync()
    syncQuick()
    const onStorage = (e: StorageEvent) => {
      if (e.key === intentKey) sync()
      if (e.key === quickIntentKey) syncQuick()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [intentKey, quickIntentKey])

  useEffect(() => {
    const controller = new AbortController()
    setCatalogError(false)
    const cached = posCatalog.value?.scope === scope ? posCatalog.value : null
    const ver = cached ? cached.version : ''
    const url = '/pos/catalog' + (ver ? '?version=' + encodeURIComponent(ver) : '')
    void api<PosCatalogResponse>(url, { signal: controller.signal }).then(res => {
      if (controller.signal.aborted || !sameActor()) return
      if (res.unchanged && posCatalog.value?.scope === scope) {
        setCatalog(posCatalog.value)
      } else if (res.items) {
        const next: CatalogCache = {
          scope,
          version: res.version,
          allowNegativeStock: Boolean(res.allowNegativeStock),
          items: res.items,
        }
        posCatalog.value = next
        setCatalog(next)
      }
    }).catch(() => {
      if (!controller.signal.aborted && !catalog) setCatalogError(true)
    })
    return () => controller.abort()
  }, [scope, refresh])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRefresh(v => v + 1)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [scope])

  const state = cart.value
  const totals = cartTotals(state)
  const items = catalog?.items ?? []
  const categories = Array.from(
    new Map(items.filter(i => i.categoryId !== null && i.categoryName).map(i => [i.categoryId!, i.categoryName!])),
  )
  const q = search.trim().toLowerCase()
  const filtered = items.filter(item => {
    if (categoryId !== null && item.categoryId !== categoryId) return false
    if (!q) return true
    return item.productName.toLowerCase().includes(q) ||
      item.variantName.toLowerCase().includes(q) ||
      (item.barcode?.toLowerCase() === q)
  })

  function tapProduct(item: PosCatalogItem) {
    const label = item.variantName === 'Default' ? item.productName : `${item.productName} · ${item.variantName}`
    addToCart({
      variantId: item.variantId,
      name: label,
      unitName: item.unitName,
      unitPrice: item.salePrice,
      catalogPrice: item.salePrice,
      priceOverride: false,
    })
  }

  function handleSearchKey(key: string) {
    if (key !== 'Enter') return
    const trimmed = search.trim()
    if (!trimmed) return
    const exact = items.find(i => i.barcode === trimmed) ?? (filtered.length === 1 ? filtered[0] : undefined)
    if (exact) {
      tapProduct(exact)
      setSearch('')
    }
  }

  function handleRemove(index: number) {
    const removed = removeCartLine(index)
    if (removed) setUndoItem({ line: removed, index })
  }

  const lineCounts = new Map<number, number>()
  for (const line of state.lines) {
    if (line.variantId !== null) {
      lineCounts.set(line.variantId, (lineCounts.get(line.variantId) ?? 0) + line.quantity)
    }
  }

  async function clearIntent(intent: SaleIntent) {
    if (!sameActor()) return
    await navigator.locks.request(intentKey, () => {
      if (!sameActor()) return
      if (readIntent(intentKey)?.clientRef === intent.clientRef) localStorage.removeItem(intentKey)
      setPending(readIntent(intentKey))
    })
    setChecked(false)
  }

  async function clearQuickIntent(intent: QuickIntent) {
    if (!sameActor()) return
    await navigator.locks.request(quickIntentKey, () => {
      if (!sameActor()) return
      if (readQuickIntent(quickIntentKey)?.clientRef === intent.clientRef) localStorage.removeItem(quickIntentKey)
      setQuickPending(readQuickIntent(quickIntentKey))
    })
    setQuickChecked(false)
  }

  async function addCreatedProduct(product: Product, unitName?: string) {
    let matchedUnitName = unitName ?? text.defaultUnit
    try {
      const fresh = await api<PosCatalogResponse>('/pos/catalog')
      if (!sameActor()) return
      if (fresh.items) {
        const next: CatalogCache = {
          scope,
          version: fresh.version,
          allowNegativeStock: Boolean(fresh.allowNegativeStock),
          items: fresh.items,
        }
        posCatalog.value = next
        setCatalog(next)
        const createdVariant = product.variants.find(v => v.name === 'Default') ?? product.variants[0]
        matchedUnitName = fresh.items.find(i => i.variantId === createdVariant?.id)?.unitName ?? matchedUnitName
      }
    } catch {
      posCatalog.value = null
      setRefresh(v => v + 1)
    }
    if (!sameActor()) return
    const variant = product.variants.find(v => v.name === 'Default') ?? product.variants[0]
    if (variant) {
      addToCart({
        variantId: variant.id,
        name: product.name,
        unitName: matchedUnitName,
        unitPrice: variant.salePrice,
        catalogPrice: variant.salePrice,
        priceOverride: false,
      })
    }
    setQuickAddOpen(false)
    setQuickNotice('')
  }

  async function recoverQuickAdd(discard: boolean) {
    if (!quickPending || (discard && !quickChecked) || quickInFlight.current) return
    quickInFlight.current = true
    setQuickBusy(true)
    setQuickNotice('')
    try {
      const qStr = new URLSearchParams({ clientRef: quickPending.clientRef })
      const outcome = await api<QuickOutcome>(
        discard ? '/products/creation' : '/products/creation?' + qStr,
        discard ? { method: 'POST', body: { clientRef: quickPending.clientRef } } : undefined,
      )
      if (!sameActor()) return
      if (outcome.product) {
        await clearQuickIntent(quickPending)
        await addCreatedProduct(outcome.product)
      } else if (outcome.cancelled) {
        await clearQuickIntent(quickPending)
        setQuickNotice(text.quickDiscarded)
      } else {
        setQuickChecked(true)
        setQuickNotice(text.quickRetryNotice)
      }
    } catch {
      if (sameActor()) setQuickNotice(text.quickAddError)
    } finally {
      quickInFlight.current = false
      setQuickBusy(false)
    }
  }

  async function submitQuickAdd(args: {
    name: string
    salePrice: number
    saleUnitId: number
    purchasePrice: number | null
    openingStock: number
    unitName: string
  }) {
    if (!writable || !canManageCatalog || quickInFlight.current) return
    const details = {
      name: args.name,
      saleUnitId: args.saleUnitId,
      unitRate: 1000,
      ...(args.purchasePrice !== null ? { purchasePrice: args.purchasePrice } : {}),
      variants: [{
        salePrice: args.salePrice,
        ...(args.openingStock > 0 ? { openingStock: args.openingStock } : {}),
      }],
    }
    const check = safeParse(newProduct, { ...details, clientRef: '00000000-0000-4000-8000-000000000000' })
    if (!check.success) {
      setQuickNotice(text.quickAddInvalid)
      return
    }
    quickInFlight.current = true
    setQuickBusy(true)
    setQuickNotice('')
    let intent: QuickIntent | null = null
    try {
      const hash = await hashSale(quickIntentKey, details)
      intent = await navigator.locks.request(quickIntentKey, () => {
        if (!sameActor()) return null
        const existing = readQuickIntent(quickIntentKey)
        setQuickPending(existing)
        if (existing) return quickChecked && existing.hash === hash ? existing : null
        const next = { clientRef: crypto.randomUUID(), hash }
        localStorage.setItem(quickIntentKey, JSON.stringify(next))
        setQuickPending(next)
        return next
      })
    } catch {
      quickInFlight.current = false
      setQuickBusy(false)
      setQuickNotice(text.quickAddError)
      return
    }
    if (!sameActor()) { quickInFlight.current = false; setQuickBusy(false); return }
    if (!intent) {
      quickInFlight.current = false
      setQuickBusy(false)
      setQuickNotice(quickChecked ? text.quickMismatch : text.quickPendingNotice)
      return
    }
    const parsed = safeParse(newProduct, { ...details, clientRef: intent.clientRef })
    if (!parsed.success) {
      quickInFlight.current = false
      setQuickBusy(false)
      setQuickNotice(text.quickAddInvalid)
      return
    }
    try {
      const res = await api<{ product: Product }>('/products', {
        method: 'POST',
        body: parsed.output,
      })
      if (!sameActor()) return
      await clearQuickIntent(intent)
      await addCreatedProduct(res.product, args.unitName)
    } catch (cause) {
      if (!sameActor()) return
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        const closed = await api<QuickOutcome>('/products/creation', {
          method: 'POST',
          body: { clientRef: intent.clientRef },
        }).catch(() => null)
        if (!sameActor()) return
        if (closed?.product) {
          await clearQuickIntent(intent)
          await addCreatedProduct(closed.product, args.unitName)
          return
        }
        if (closed?.cancelled) {
          await clearQuickIntent(intent)
          setQuickNotice(text.quickAddError)
          return
        }
      }
      setQuickChecked(false)
      setQuickNotice(text.quickPendingNotice)
    } finally {
      quickInFlight.current = false
      setQuickBusy(false)
    }
  }

  async function recoverPending(discard: boolean) {
    if (!pending || (discard && !checked) || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice('')
    try {
      const qStr = new URLSearchParams({ action: 'create', clientRef: pending.clientRef })
      const outcome = await api<SaleOutcome>(
        discard ? '/sales/recovery' : '/sales/recovery?' + qStr,
        discard ? { method: 'POST', body: { action: 'create', clientRef: pending.clientRef } } : undefined,
      )
      if (!sameActor()) return
      if (outcome.sale && outcome.receipt) {
        await clearIntent(pending)
        clearCart()
        setPayOpen(false)
        setCartOpen(false)
        setReceiptResult({ sale: outcome.sale, receipt: outcome.receipt, change: 0 })
        setRefresh(v => v + 1)
      } else if (outcome.cancelled) {
        await clearIntent(pending)
        setNotice(text.discarded)
      } else {
        setChecked(true)
        setNotice(text.retryNotice)
      }
    } catch {
      if (sameActor()) setNotice(text.saleError)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function checkout(args: {
    customerId: number | null
    received: number
    method: PaymentMethod
    discount: number
    note: string
  }) {
    if (!writable || !state.lines.length || inFlight.current) return
    const subtotal = totals.subtotal
    const discount = Math.min(args.discount, subtotal)
    const total = Math.max(0, subtotal - discount)
    const paid = Math.min(args.received, total)
    const due = total - paid
    const change = Math.max(0, args.received - total)
    if (due > 0 && !args.customerId) {
      setNotice(text.customerRequired)
      return
    }
    const details = {
      customerId: args.customerId,
      lines: state.lines.map(l => ({
        variantId: l.variantId,
        ...(l.variantId === null ? { name: l.name, unitName: l.unitName } : {}),
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        ...(l.variantId !== null && l.priceOverride ? { priceOverride: true } : {}),
      })),
      discount,
      paid,
      paymentMethod: paid > 0 ? args.method : null,
      subtotal,
      total,
      due,
      note: args.note.trim() || null,
    }

    inFlight.current = true
    setBusy(true)
    setNotice('')
    let intent: SaleIntent | null = null
    try {
      const hash = await hashSale(intentKey, details)
      intent = await navigator.locks.request(intentKey, () => {
        if (!sameActor()) return null
        const existing = readIntent(intentKey)
        setPending(existing)
        if (existing) return checked && existing.hash === hash ? existing : null
        const next = { action: 'create' as const, clientRef: crypto.randomUUID(), hash }
        localStorage.setItem(intentKey, JSON.stringify(next))
        setPending(next)
        return next
      })
    } catch {
      inFlight.current = false
      setBusy(false)
      setNotice(text.saleError)
      return
    }
    if (!sameActor()) { inFlight.current = false; setBusy(false); return }
    if (!intent) {
      inFlight.current = false
      setBusy(false)
      setNotice(checked ? text.mismatch : text.pendingNotice)
      return
    }

    try {
      const res = await api<{ sale: Sale; receipt: SaleReceiptShop }>('/sales', {
        method: 'POST',
        body: { ...details, clientRef: intent.clientRef },
      })
      if (!sameActor()) return
      await clearIntent(intent)
      clearCart()
      setPayOpen(false)
      setCartOpen(false)
      setReceiptResult({ sale: res.sale, receipt: res.receipt, change })
      setRefresh(v => v + 1)
    } catch (cause) {
      if (!sameActor()) return
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        const closed = await api<SaleOutcome>('/sales/recovery', {
          method: 'POST',
          body: { action: 'create', clientRef: intent.clientRef },
        }).catch(() => null)
        if (!sameActor()) return
        if (closed?.sale && closed.receipt) {
          await clearIntent(intent)
          clearCart()
          setPayOpen(false)
          setCartOpen(false)
          setReceiptResult({ sale: closed.sale, receipt: closed.receipt, change })
          setRefresh(v => v + 1)
          return
        }
        if (closed?.cancelled) {
          await clearIntent(intent)
          if (cause.error === 'INSUFFICIENT_STOCK') setNotice(text.insufficientStock)
          else if (cause.error === 'PRICE_CHANGED') { setNotice(text.priceChanged); setRefresh(v => v + 1) }
          else if (cause.error === 'CUSTOMER_REQUIRED') setNotice(text.customerRequired)
          else setNotice(text.saleError)
          return
        }
      }
      setChecked(false)
      setNotice(text.pendingNotice)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <section class="route-panel pos-layout">
    <div class="pos-stack">
      <div class="pos-search-bar">
        <label class="field">
          <span>{text.search}</span>
          <input ref={searchRef} type="search" value={search} autoComplete="off"
            onInput={e => setSearch(e.currentTarget.value)}
            onKeyDown={e => handleSearchKey(e.key)} />
        </label>
        <Button onClick={() => setScanOpen(true)}>{text.scan}</Button>
      </div>

      <div class="pos-quick-actions">
        <Button onClick={() => setCustomOpen(true)}>{text.customItem}</Button>
        {canManageCatalog && <Button onClick={() => { setQuickNotice(''); setQuickAddOpen(true) }} disabled={!writable}>{text.quickAddProduct}</Button>}
      </div>

      {quickPending && canManageCatalog && <div class="pos-stack">
        <p role="alert">{quickChecked ? text.quickRetryNotice : text.quickPendingNotice}</p>
        <div class="pos-quick-actions">
          <Button disabled={quickBusy} onClick={() => void recoverQuickAdd(false)}>{text.checkQuickPending}</Button>
          {quickChecked && <Button disabled={quickBusy} onClick={() => void recoverQuickAdd(true)}>{text.cancelQuickPending}</Button>}
        </div>
      </div>}

      {categories.length > 0 && <div class="pos-categories" role="tablist">
        <Button class={categoryId === null ? 'primary' : undefined} onClick={() => setCategoryId(null)}>{text.all}</Button>
        {categories.map(([id, name]) =>
          <Button key={id} class={categoryId === id ? 'primary' : undefined} onClick={() => setCategoryId(id)}>{name}</Button>)}
      </div>}

      {undoItem && <Toast>
        <div class="pos-undo">
          <span>{text.removedUndo}</span>
          <Button onClick={() => { restoreCartLine(undoItem.line, undoItem.index); setUndoItem(null) }}>{text.undo}</Button>
        </div>
      </Toast>}

      {catalogError && <div class="pos-stack">
        <p role="alert">{text.loadError}</p>
        <Button onClick={() => setRefresh(v => v + 1)}>{copy.value.retry}</Button>
      </div>}

      {!catalog && !catalogError && <p role="status">{copy.value.loading}</p>}

      {catalog && (filtered.length ? <div class="pos-tiles">
        {filtered.map(item => {
          const count = lineCounts.get(item.variantId) ?? 0
          const title = item.variantName === 'Default' ? item.productName : `${item.productName} · ${item.variantName}`
          return <button key={item.variantId} type="button" class="pos-tile"
            onClick={() => tapProduct(item)}
            onPointerDown={() => {
              pressTimer.current = window.setTimeout(() => {
                const idx = cart.value.lines.findIndex(l => l.variantId === item.variantId)
                if (idx >= 0) setEditIndex(idx)
              }, 500)
            }}
            onPointerUp={() => clearTimeout(pressTimer.current)}
            onPointerCancel={() => clearTimeout(pressTimer.current)}>
            <div class="pos-tile-head">
              <strong>{title}</strong>
              {count > 0 && <span class="pos-tile-badge">{count / 1000}</span>}
            </div>
            <div class="pos-tile-meta">
              <Money paisa={item.salePrice} />
              <span>{item.stock / 1000} {item.unitName}</span>
            </div>
          </button>
        })}
      </div> : <Empty>{items.length ? text.emptyMatches : text.emptyCatalog}</Empty>)}
    </div>

    <aside class="pos-desktop-cart" aria-label={text.cartTitle}>
      <h3>{text.cartTitle}</h3>
      <CartPanel lines={state.lines} subtotal={totals.subtotal} discount={totals.discount} total={totals.total}
        onEdit={setEditIndex} onRemove={handleRemove} onClear={clearCart}
        onPay={() => { setNotice(''); setPayOpen(true) }} writable={writable} />
    </aside>

    {state.lines.length > 0 && <div class="pos-sticky-bar">
      <Button onClick={() => setCartOpen(true)}>{text.itemsCount(state.lines.length)} · <Money paisa={totals.total} /></Button>
      {writable && <Button class="primary" onClick={() => { setNotice(''); setPayOpen(true) }}>{text.pay}</Button>}
    </div>}

    {cartOpen && <Sheet title={text.cartTitle} open onClose={() => setCartOpen(false)}>
      <CartPanel lines={state.lines} subtotal={totals.subtotal} discount={totals.discount} total={totals.total}
        onEdit={i => { setCartOpen(false); setEditIndex(i) }} onRemove={handleRemove} onClear={clearCart}
        onPay={() => { setCartOpen(false); setNotice(''); setPayOpen(true) }} writable={writable} />
      <div class="sheet-actions">
        <Button onClick={() => setCartOpen(false)}>{text.close}</Button>
      </div>
    </Sheet>}

    {editIndex !== null && state.lines[editIndex] && <LineEditorSheet
      line={state.lines[editIndex]}
      catalogItem={state.lines[editIndex].variantId !== null ? items.find(i => i.variantId === state.lines[editIndex].variantId) : undefined}
      canChangePrice={canChangePrice}
      onClose={() => setEditIndex(null)}
      onSave={patch => { updateCartLine(editIndex, patch); setEditIndex(null) }}
      onRemove={() => { handleRemove(editIndex); setEditIndex(null) }} />}

    {customOpen && <CustomItemSheet
      onClose={() => setCustomOpen(false)}
      onAdd={item => {
        addToCart(item)
        setCustomOpen(false)
      }} />}

    {quickAddOpen && canManageCatalog && <QuickAddProductSheet
      showCost={showCost}
      pending={quickPending}
      checked={quickChecked}
      busy={quickBusy}
      notice={quickNotice}
      onCheck={() => void recoverQuickAdd(false)}
      onCancelPending={() => void recoverQuickAdd(true)}
      onClose={() => setQuickAddOpen(false)}
      onSubmit={args => void submitQuickAdd(args)} />}

    {payOpen && <PaySheet
      subtotal={totals.subtotal}
      initialDiscount={state.discount}
      initialNote={state.note}
      pending={pending}
      checked={checked}
      busy={busy}
      notice={notice}
      onCheck={() => void recoverPending(false)}
      onCancelPending={() => void recoverPending(true)}
      onClose={() => setPayOpen(false)}
      onSubmit={args => {
        setCartDiscount(args.discount)
        setCartNote(args.note)
        void checkout(args)
      }} />}

    {receiptResult && <Sheet title={text.saleDone} open onClose={() => setReceiptResult(null)}>
      <div class="pos-stack">
        <p><strong>{text.invoiceNo}: {formatInvoiceNo(receiptResult.receipt.invoicePrefix, receiptResult.sale.invoiceNo)}</strong></p>
        <dl class="pos-summary">
          <div><dt>{text.total}</dt><dd><Money paisa={receiptResult.sale.total} /></dd></div>
          <div><dt>{text.received}</dt><dd><Money paisa={receiptResult.sale.paid + receiptResult.change} /></dd></div>
          {receiptResult.change > 0 && <div><dt>{text.change}</dt><dd><Money paisa={receiptResult.change} /></dd></div>}
          {receiptResult.sale.due > 0 && <div><dt>{text.due}</dt><dd><Money paisa={receiptResult.sale.due} /></dd></div>}
        </dl>
        <SalePhotoStrip key={receiptResult.sale.id} saleId={receiptResult.sale.id}
          editable={writable && receiptResult.sale.status === 'done'} />
        <div class="sheet-actions">
          <a class="button" href={`/print/${receiptResult.sale.id}`}>{text.printReceipt}</a>
          <Button class="primary" onClick={() => setReceiptResult(null)}>{text.newSale}</Button>
        </div>
      </div>
    </Sheet>}

    {scanOpen && <Scanner onScan={code => {
      const match = items.find(i => i.barcode === code)
      if (match) tapProduct(match)
      else setSearch(code)
    }} onClose={() => {
      setScanOpen(false)
      requestAnimationFrame(() => searchRef.current?.focus())
    }} />}
  </section>
}

function CartPanel({ lines, subtotal, discount, total, onEdit, onRemove, onClear, onPay, writable }: {
  lines: CartLine[]; subtotal: number; discount: number; total: number; writable: boolean
  onEdit: (index: number) => void; onRemove: (index: number) => void; onClear: () => void; onPay: () => void
}) {
  const text = posCopy()
  if (!lines.length) return <Empty>{text.emptyCart}</Empty>
  return <div class="pos-stack">
    <ul class="pos-cart-lines">
      {lines.map((line, index) => <li key={`${line.variantId ?? 'custom'}:${index}`} class="pos-cart-line">
        <div class="pos-cart-row">
          <strong>{line.name}</strong>
          <Money paisa={grossSaleLine(line.quantity, line.unitPrice)} />
        </div>
        <div class="pos-cart-row">
          <span>{line.quantity / 1000} {line.unitName} × <Money paisa={line.unitPrice} /></span>
          <div class="pos-cart-actions">
            <Button onClick={() => onEdit(index)}>{text.editLine}</Button>
            <Button onClick={() => onRemove(index)}>{text.removeLine}</Button>
          </div>
        </div>
      </li>)}
    </ul>
    <dl class="pos-summary">
      <div><dt>{text.subtotal}</dt><dd><Money paisa={subtotal} /></dd></div>
      {discount > 0 && <div><dt>{text.discount}</dt><dd><Money paisa={discount} /></dd></div>}
      <div><dt><strong>{text.total}</strong></dt><dd><strong><Money paisa={total} /></strong></dd></div>
    </dl>
    <div class="pos-cart-actions">
      <Button onClick={onClear}>{text.clear}</Button>
      {writable && <Button class="primary" onClick={onPay}>{text.pay}</Button>}
    </div>
  </div>
}

function LineEditorSheet({ line, catalogItem, canChangePrice, onClose, onSave, onRemove }: {
  line: CartLine; catalogItem?: PosCatalogItem; canChangePrice: boolean
  onClose: () => void; onSave: (patch: Partial<CartLine>) => void; onRemove: () => void
}) {
  const text = posCopy()
  const [qtyText, setQtyText] = useState(String(line.quantity / 1000))
  const [priceText, setPriceText] = useState(String(line.unitPrice / 100))
  const editablePrice = canChangePrice || line.variantId === null
  const parsedPrice = parseScaled(priceText, 2)
  const belowCost = catalogItem?.unitCost != null && parsedPrice !== null && parsedPrice < catalogItem.unitCost

  function apply() {
    const qty = parseScaled(qtyText, 3)
    const price = editablePrice ? parseScaled(priceText, 2) : line.unitPrice
    if (!qty || qty <= 0 || !price || price <= 0) return
    onSave({
      quantity: qty,
      unitPrice: price,
      priceOverride: line.variantId !== null && price !== line.catalogPrice,
    })
  }

  return <Sheet title={text.editLine} open onClose={onClose}>
    <div class="pos-stack">
      <strong>{line.name}</strong>
      <Field label={text.quantity} type="text" inputMode="decimal" value={qtyText}
        onInput={e => setQtyText(e.currentTarget.value)} />
      {editablePrice && <Field label={text.unitPrice} type="text" inputMode="decimal" value={priceText}
        onInput={e => setPriceText(e.currentTarget.value)} />}
      {belowCost && <p role="status">{text.belowCostWarn}</p>}
      <div class="sheet-actions">
        <Button onClick={onRemove}>{text.removeLine}</Button>
        <Button onClick={onClose}>{text.close}</Button>
        <Button class="primary" onClick={apply}>{text.save}</Button>
      </div>
    </div>
  </Sheet>
}

function CustomItemSheet({ onClose, onAdd }: {
  onClose: () => void
  onAdd: (item: Omit<CartLine, 'quantity'> & { quantity: number }) => void
}) {
  const text = posCopy()
  const [name, setName] = useState('')
  const [priceText, setPriceText] = useState('')
  const [qtyText, setQtyText] = useState('1')
  const [unitName, setUnitName] = useState(text.defaultUnit)
  const [error, setError] = useState('')

  function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedName = name.trim()
    const trimmedUnit = unitName.trim() || text.defaultUnit
    const unitPrice = parseScaled(priceText, 2)
    const quantity = parseScaled(qtyText.trim() || '1', 3)
    if (!trimmedName || trimmedName.length > 120 || /[\u0000-\u001f\u007f]/.test(trimmedName)
      || trimmedUnit.length > 60 || /[\u0000-\u001f\u007f]/.test(trimmedUnit)
      || !unitPrice || unitPrice <= 0 || unitPrice > 1_000_000_000
      || !quantity || quantity <= 0 || quantity > 1_000_000_000) {
      setError(text.customInvalid)
      return
    }
    onAdd({
      variantId: null,
      name: trimmedName,
      unitName: trimmedUnit,
      quantity,
      unitPrice,
      catalogPrice: unitPrice,
      priceOverride: false,
    })
  }

  return <Sheet title={text.customItemTitle} open onClose={onClose}>
    <form class="pos-stack" onSubmit={submit}>
      <Field label={text.itemName} value={name} maxLength={120} required
        onInput={e => { setName(e.currentTarget.value); setError('') }} />
      <Field label={text.unitPrice} type="text" inputMode="decimal" value={priceText} required
        onInput={e => { setPriceText(e.currentTarget.value); setError('') }} />
      <Field label={text.quantity} type="text" inputMode="decimal" value={qtyText}
        onInput={e => { setQtyText(e.currentTarget.value); setError('') }} />
      <Field label={text.unitName} value={unitName} maxLength={60}
        onInput={e => { setUnitName(e.currentTarget.value); setError('') }} />
      {error && <p role="alert">{error}</p>}
      <div class="sheet-actions">
        <Button onClick={onClose}>{text.close}</Button>
        <Button type="submit" class="primary">{text.addToCart}</Button>
      </div>
    </form>
  </Sheet>
}

function QuickAddProductSheet({ showCost, pending, checked, busy, notice, onCheck, onCancelPending, onClose, onSubmit }: {
  showCost: boolean
  pending: QuickIntent | null
  checked: boolean
  busy: boolean
  notice: string
  onCheck: () => void
  onCancelPending: () => void
  onClose: () => void
  onSubmit: (args: {
    name: string
    salePrice: number
    saleUnitId: number
    purchasePrice: number | null
    openingStock: number
    unitName: string
  }) => void
}) {
  const text = posCopy()
  const [units, setUnits] = useState<CatalogItem[] | null>(null)
  const [name, setName] = useState('')
  const [salePriceText, setSalePriceText] = useState('')
  const [saleUnitId, setSaleUnitId] = useState(0)
  const [purchasePriceText, setPurchasePriceText] = useState('')
  const [openingStockText, setOpeningStockText] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void api<{ items: CatalogItem[] }>('/catalog?type=unit', { signal: controller.signal })
      .then(res => {
        if (controller.signal.aborted) return
        setUnits(res.items)
        const preferred = res.items.find(u => u.name.toLowerCase() === 'pcs')
          ?? res.items.find(u => u.name.toLowerCase() === 'piece')
          ?? res.items[0]
        if (preferred) setSaleUnitId(preferred.id)
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUnits([])
          setError(text.quickAddError)
        }
      })
    return () => controller.abort()
  }, [])

  function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !units) return
    const salePrice = parseScaled(salePriceText, 2)
    const purchasePrice = showCost && purchasePriceText.trim() ? parseScaled(purchasePriceText, 2) : null
    const openingStock = openingStockText.trim() ? parseScaled(openingStockText, 3) : 0
    if (!name.trim() || !saleUnitId || !salePrice || salePrice <= 0
      || (showCost && purchasePriceText.trim() && purchasePrice === null)
      || (openingStockText.trim() && openingStock === null)) {
      setError(text.quickAddInvalid)
      return
    }
    const unitName = units.find(u => u.id === saleUnitId)?.name ?? text.defaultUnit
    setError('')
    onSubmit({
      name: name.trim(),
      salePrice,
      saleUnitId,
      purchasePrice,
      openingStock: openingStock ?? 0,
      unitName,
    })
  }

  const alertMessage = error || notice

  return <Sheet title={text.quickAddTitle} open onClose={onClose} busy={busy}>
    <form class="pos-stack" onSubmit={submit}>
      {pending && <div class="pos-stack">
        <p role="alert">{checked ? text.quickRetryNotice : text.quickPendingNotice}</p>
        <div class="sheet-actions">
          <Button disabled={busy} onClick={onCheck}>{text.checkQuickPending}</Button>
          {checked && <Button disabled={busy} onClick={onCancelPending}>{text.cancelQuickPending}</Button>}
        </div>
      </div>}
      <Field label={text.productName} value={name} maxLength={120} required disabled={busy}
        onInput={e => { setName(e.currentTarget.value); setError('') }} />
      <Field label={text.salePrice} type="text" inputMode="decimal" value={salePriceText} required disabled={busy}
        onInput={e => { setSalePriceText(e.currentTarget.value); setError('') }} />
      <label class="field">
        <span>{text.saleUnit}</span>
        {units === null ? <p role="status">{text.unitsLoading}</p> : <select
          value={String(saleUnitId)}
          disabled={busy || !units.length}
          onChange={e => { setSaleUnitId(Number(e.currentTarget.value)); setError('') }}>
          {units.map(unit => <option key={unit.id} value={String(unit.id)}>{unit.name}</option>)}
        </select>}
      </label>
      {showCost && <Field label={text.purchasePrice} type="text" inputMode="decimal" value={purchasePriceText} disabled={busy}
        onInput={e => { setPurchasePriceText(e.currentTarget.value); setError('') }} />}
      <Field label={text.openingStock} type="text" inputMode="decimal" value={openingStockText} disabled={busy}
        onInput={e => { setOpeningStockText(e.currentTarget.value); setError('') }} />
      {alertMessage && <p role="alert">{alertMessage}</p>}
      <div class="sheet-actions">
        <Button onClick={onClose} disabled={busy}>{text.close}</Button>
        <Button type="submit" class="primary" disabled={busy || !units || !saleUnitId || Boolean(pending && !checked)}>
          {busy ? text.saving : text.saveAndAdd}
        </Button>
      </div>
    </form>
  </Sheet>
}

function PaySheet({ subtotal, initialDiscount, initialNote, pending, checked, busy, notice, onCheck, onCancelPending, onClose, onSubmit }: {
  subtotal: number; initialDiscount: number; initialNote: string
  pending: SaleIntent | null; checked: boolean; busy: boolean; notice: string
  onCheck: () => void; onCancelPending: () => void; onClose: () => void
  onSubmit: (args: { customerId: number | null; received: number; method: PaymentMethod; discount: number; note: string }) => void
}) {
  const text = posCopy()
  const [discountText, setDiscountText] = useState(initialDiscount > 0 ? String(initialDiscount / 100) : '')
  const discount = Math.min(parseScaled(discountText || '0', 2) ?? 0, subtotal)
  const total = Math.max(0, subtotal - discount)

  const [receivedText, setReceivedText] = useState(String(total / 100))
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [note, setNote] = useState(initialNote)
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [customerName, setCustomerName] = useState('')
  const [customerSearch, setCustomerSearch] = useState('')
  const [customers, setCustomers] = useState<Party[]>([])
  const [addingCustomer, setAddingCustomer] = useState(false)
  const [newName, setNewName] = useState('')
  const [newMobile, setNewMobile] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const q = customerSearch.trim() ? '&q=' + encodeURIComponent(customerSearch.trim()) : ''
    void api<{ parties: Party[] }>('/parties?type=customer' + q, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setCustomers(res.parties.filter(p => p.isActive)) })
      .catch(() => {})
    return () => controller.abort()
  }, [customerSearch])

  const received = parseScaled(receivedText || '0', 2) ?? 0
  const change = Math.max(0, received - total)
  const due = Math.max(0, total - received)

  function padPress(key: string) {
    if (key === 'clear') setReceivedText('')
    else if (key === 'back') setReceivedText(v => v.slice(0, -1))
    else setReceivedText(v => (key === '.' && v.includes('.')) ? v : v + key)
  }

  async function createCustomer() {
    if (!newName.trim()) return
    const res = await api<{ party: Party }>('/parties', {
      method: 'POST',
      body: {
        clientRef: crypto.randomUUID(),
        type: 'customer',
        customerCategory: 'b2c',
        name: newName.trim(),
        mobile: newMobile.trim() || null,
        address: null,
        openingDue: 0,
      },
    })
    setCustomers(prev => [res.party, ...prev])
    setCustomerId(res.party.id)
    setCustomerName(res.party.name)
    setAddingCustomer(false)
    setNewName('')
    setNewMobile('')
  }

  return <Sheet title={text.payTitle} open onClose={onClose} busy={busy}>
    <div class="pos-stack">
      {pending && <div class="pos-stack">
        <p role="alert">{checked ? text.retryNotice : text.pendingNotice}</p>
        <div class="sheet-actions">
          <Button disabled={busy} onClick={onCheck}>{text.checkPending}</Button>
          {checked && <Button disabled={busy} onClick={onCancelPending}>{text.cancelPending}</Button>}
        </div>
      </div>}

      <dl class="pos-summary">
        <div><dt>{text.subtotal}</dt><dd><Money paisa={subtotal} /></dd></div>
        <div><dt><strong>{text.total}</strong></dt><dd><strong><Money paisa={total} /></strong></dd></div>
        {change > 0 && <div><dt>{text.change}</dt><dd><Money paisa={change} /></dd></div>}
        {due > 0 && <div><dt>{text.due}</dt><dd><Money paisa={due} /></dd></div>}
      </dl>

      <Field label={text.discount} type="text" inputMode="decimal" disabled={busy}
        value={discountText} onInput={e => {
          const val = e.currentTarget.value
          setDiscountText(val)
          const d = Math.min(parseScaled(val || '0', 2) ?? 0, subtotal)
          setReceivedText(String(Math.max(0, subtotal - d) / 100))
        }} />

      <div class="pos-cart-actions" role="group" aria-label={text.method}>
        <Button class={method === 'cash' ? 'primary' : undefined} disabled={busy} onClick={() => setMethod('cash')}>{text.cash}</Button>
        <Button class={method === 'digital' ? 'primary' : undefined} disabled={busy} onClick={() => setMethod('digital')}>{text.digital}</Button>
      </div>

      <Field label={text.received} type="text" inputMode="decimal" disabled={busy}
        value={receivedText} onInput={e => setReceivedText(e.currentTarget.value)} />

      <div class="pos-quick-notes">
        <Button disabled={busy} onClick={() => setReceivedText(String(total / 100))}>{text.exact}</Button>
        {[100, 500, 1000].map(amt =>
          <Button key={amt} disabled={busy} onClick={() => setReceivedText(String(amt))}>৳{amt}</Button>)}
      </div>

      <div class="pos-numpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'].map(k =>
          <Button key={k} disabled={busy} onClick={() => padPress(k)}>{k === 'back' ? text.backspace : k}</Button>)}
        <Button disabled={busy} onClick={() => padPress('clear')}>{text.clearKey}</Button>
      </div>

      {(due > 0 || customerId !== null || addingCustomer) ? <div class="pos-stack">
        <div class="pos-cart-row">
          <span>{text.customer}: <strong>{customerName || text.walkIn}</strong></span>
          <Button disabled={busy} onClick={() => setAddingCustomer(v => !v)}>{text.addCustomer}</Button>
        </div>
        {addingCustomer ? <div class="pos-stack">
          <Field label={text.customerName} value={newName} onInput={e => setNewName(e.currentTarget.value)} />
          <Field label={text.customerMobile} value={newMobile} onInput={e => setNewMobile(e.currentTarget.value)} />
          <Button class="primary" onClick={() => void createCustomer()}>{text.saveCustomer}</Button>
        </div> : <>
          <Field label={text.chooseCustomer} type="search" value={customerSearch} onInput={e => setCustomerSearch(e.currentTarget.value)} />
          <select value={customerId ? String(customerId) : ''} onChange={e => {
            const id = Number(e.currentTarget.value) || null
            setCustomerId(id)
            setCustomerName(customers.find(c => c.id === id)?.name ?? '')
          }}>
            <option value="">{text.walkIn}</option>
            {customers.map(c => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
          </select>
        </>}
      </div> : <Button disabled={busy} onClick={() => setCustomerId(0)}>{text.chooseCustomer}</Button>}

      <Field label={text.note} value={note} maxLength={500} disabled={busy} onInput={e => setNote(e.currentTarget.value)} />

      {notice && <p role="alert">{notice}</p>}

      <div class="sheet-actions">
        <Button onClick={onClose} disabled={busy}>{text.close}</Button>
        <Button class="primary" disabled={busy || Boolean(pending && !checked)}
          onClick={() => onSubmit({
            customerId: customerId && customerId > 0 ? customerId : null,
            received,
            method,
            discount,
            note,
          })}>
          {busy ? text.completing : text.completeSale}
        </Button>
      </div>
    </div>
  </Sheet>
}
