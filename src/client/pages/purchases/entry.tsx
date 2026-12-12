import { useEffect, useRef, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import type { CatalogItem } from '../../../shared/catalog'
import type { Party } from '../../../shared/parties'
import type { Product, ProductList, ProductVariant } from '../../../shared/products'
import { grossPurchaseLine } from '../../../shared/purchases'
import type { LowStockItem } from '../../../shared/stock'
import { Button, Field, Money } from '../../components/ui'
import { Scanner } from '../../components/Scanner'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { PartyQuickAdd } from '../parties/party-panel'
import { purchaseCopy } from './copy'

type LineDraft = {
  variantId: number; productRevision: number; name: string; unitName: string; baseUnitName: string
  unitRate: number; quote: number | null; quantity: string; price: string
}
export type PurchaseDraft = {
  supplierId: number | null; lines: { variantId: number; quantity: number; unitPrice: number; productRevision: number }[]
  discount: number; paid: number; paymentMethod: 'cash' | 'digital' | null; note: string | null
}

const queryText = (value: string) => encodeURIComponent(value.trim())
const lineLimit = 30
const amountLimit = 1_000_000_000_000
const inputLimit = 1_000_000_000

function parseDecimal(input: string, precision: number) {
  const value = input.trim().replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)))
  if (!new RegExp('^\\d{1,13}(?:\\.\\d{1,' + precision + '})?$').test(value)) return NaN
  const [whole, fraction = ''] = value.split('.')
  const result = Number(whole) * 10 ** precision + Number(fraction.padEnd(precision, '0'))
  return Number.isSafeInteger(result) ? result : NaN
}

function validAmount(value: number, min = 0, max = amountLimit) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function useLookup<T>(path: string, enabled: boolean) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: boolean }>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void api<T>(path, { signal: controller.signal }).then(data => {
        if (!controller.signal.aborted) setResult({ path, data })
      }, () => {
        if (!controller.signal.aborted) setResult({ path, error: true })
      })
    }, 120)
    return () => { clearTimeout(timer); controller.abort() }
  }, [path, enabled, refresh])
  const shown = enabled && result?.path === path ? result : undefined
  return { ...shown, loading: enabled && !shown, retry: () => {
    setResult(undefined)
    setRefresh(count => count + 1)
  } }
}

function findName(product: Pick<Product, 'name'>, variant: Pick<ProductVariant, 'name'>) {
  return variant.name === 'Default' ? product.name : product.name + ' · ' + variant.name
}

export function PurchaseTotals({ subtotal, discount, total, paid, due }: {
  subtotal: number; discount: number; total: number; paid: number; due: number
}) {
  const text = purchaseCopy()
  return <dl class="purchase-balance">
    <div><dt>{text.subtotal}</dt><dd><Money paisa={subtotal} /></dd></div>
    <div><dt>{text.discount}</dt><dd><Money paisa={discount} /></dd></div>
    <div><dt><strong>{text.total}</strong></dt><dd><strong><Money paisa={total} /></strong></dd></div>
    <div><dt>{text.paid}</dt><dd><Money paisa={paid} /></dd></div>
    <div><dt>{text.due}</dt><dd data-testid="purchase-due"><Money due paisa={due} /></dd></div>
  </dl>
}

export function Entry({ disabled, save, initialItems }: {
  disabled: boolean; save: (draft: PurchaseDraft) => void; initialItems?: LowStockItem[]
}) {
  const text = purchaseCopy()
  const [lines, setLines] = useState<LineDraft[]>(() => (initialItems ?? []).map(item => ({
    variantId: item.variantId,
    productRevision: item.productRevision,
    name: item.variantName === 'Default' ? item.productName : `${item.productName} · ${item.variantName}`,
    unitName: item.purchaseUnitName,
    baseUnitName: item.unitName,
    unitRate: item.unitRate,
    quote: item.purchasePrice ?? null,
    quantity: '1',
    price: item.purchasePrice && item.purchasePrice > 0 ? String(item.purchasePrice / 100) : '',
  })))
  const [supplier, setSupplier] = useState<Party>()
  const [supplierQuery, setSupplierQuery] = useState('')
  const [supplierOpen, setSupplierOpen] = useState(false)
  const [quickAdd, setQuickAdd] = useState(false)
  const [query, setQuery] = useState('')
  const [scan, setScan] = useState(false)
  const [adding, setAdding] = useState(false)
  const [discountText, setDiscount] = useState('')
  const [paidText, setPaid] = useState('')
  const [method, setMethod] = useState<'cash' | 'digital'>('cash')
  const [note, setNote] = useState('')
  const [notice, setNotice] = useState('')
  const lookupLock = useRef(false)
  const productsPath = '/products?q=' + queryText(query)
  const products = useLookup<ProductList>(productsPath, Boolean(query.trim()) && !disabled)
  const suppliers = useLookup<{ parties: Party[] }>('/parties?type=supplier&q=' + queryText(supplierQuery), supplierOpen && !disabled)
  const units = useLookup<{ items: CatalogItem[] }>('/catalog?type=unit', true)
  const productMatches = products.data?.products.flatMap(product => product.isActive ? product.variants
    .filter(variant => variant.isActive).map(variant => ({ product, variant })) : []) ?? []

  const values = lines.map(line => ({
    variantId: line.variantId, productRevision: line.productRevision,
    quantity: parseDecimal(line.quantity, 3), unitPrice: parseDecimal(line.price, 2),
  }))
  const grossLines = values.map(line => validAmount(line.quantity, 1, inputLimit) && validAmount(line.unitPrice, 1, inputLimit)
    ? grossPurchaseLine(line.quantity, line.unitPrice) : 0)
  const subtotal = grossLines.reduce((sum, value) => sum + value, 0)
  const discount = parseDecimal(discountText || '0', 2)
  const paid = parseDecimal(paidText || '0', 2)
  const total = Math.max(0, subtotal - (validAmount(discount) ? discount : 0))
  const due = Math.max(0, total - (validAmount(paid) ? paid : 0))

  function updateLine(variantId: number, patch: Partial<LineDraft>) {
    setNotice('')
    setLines(current => current.map(line => line.variantId === variantId ? { ...line, ...patch } : line))
  }

  async function add(productId: number, variantId: number) {
    if (lookupLock.current || disabled) return
    if (lines.some(line => line.variantId === variantId)) { setNotice(text.duplicate); return }
    if (lines.length >= lineLimit) { setNotice(text.limit); return }
    lookupLock.current = true
    setAdding(true)
    setNotice('')
    try {
      const { product } = await api<{ product: Product }>('/products/' + productId)
      const variant = product.variants.find(row => row.id === variantId && row.isActive)
      if (!product.isActive || !variant) { setNotice(text.changed); return }
      const availableUnits = units.data ?? await api<{ items: CatalogItem[] }>('/catalog?type=unit')
      const unit = (id: number | null) => availableUnits.items.find(row => row.id === id)?.name ?? text.unit
      const price = await api<{ unitPrice: number | null }>(lastPricePath(variantId, supplier?.id))
        .then(result => result.unitPrice, () => null)
      const initial = price ?? product.purchasePrice
      setLines(current => [...current, {
        variantId, productRevision: product.revision, name: findName(product, variant),
        unitName: unit(product.purchaseUnitId ?? product.saleUnitId), baseUnitName: unit(product.saleUnitId),
        unitRate: product.unitRate, quote: product.purchasePrice ?? null, quantity: '1',
        price: initial == null ? '' : (initial / 100).toFixed(2),
      }])
      setQuery('')
    } catch { setNotice(text.lookupError) }
    finally { setAdding(false); lookupLock.current = false }
  }

  async function scanned(value: string) {
    setScan(false)
    setQuery(value)
    try {
      const { products } = await api<ProductList>('/products?q=' + queryText(value))
      const match = products.flatMap(product => product.isActive
        ? product.variants.filter(variant => variant.isActive && variant.barcode === value)
          .map(variant => ({ productId: product.id, variantId: variant.id })) : [])[0]
      if (match) await add(match.productId, match.variantId)
    } catch { setNotice(text.lookupError) }
  }

  function submit(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || adding) return
    if (!values.length || !values.every(line => validAmount(line.quantity, 1, inputLimit) && validAmount(line.unitPrice, 1, inputLimit)) ||
      !validAmount(subtotal) || !validAmount(discount, 0, subtotal) || !validAmount(paid, 0, total)) {
      setNotice(text.invalid)
      return
    }
    if (values.some((line, index) => (BigInt(line.quantity) * BigInt(lines[index].unitRate)) % 1000n !== 0n)) {
      setNotice(text.precision)
      return
    }
    if (due > 0 && !supplier) { setNotice(text.supplierRequired); return }
    setNotice('')
    save({ supplierId: supplier?.id ?? null, lines: values, discount, paid, paymentMethod: paid > 0 ? method : null, note: note.trim() || null })
  }

  return <>
    <form class="purchase-stack" onSubmit={submit}>
      <section class="purchase-panel">
        <div class="purchase-toolbar"><h3>{text.supplier}</h3>
          <Button class="quick-add-button" aria-label={text.addSupplier} title={text.addSupplier}
            disabled={disabled} onClick={() => setQuickAdd(true)}>+</Button>
        </div>
        {supplier ? <div class="purchase-toolbar"><strong>{supplier.name}</strong>
          <Button disabled={disabled} onClick={() => { setSupplier(undefined); setSupplierOpen(false); setSupplierQuery('') }}>
            {text.noSupplier}
          </Button>
        </div> : <>
          <Field label={text.findSupplier} value={supplierQuery} maxLength={120} disabled={disabled}
            onFocus={() => setSupplierOpen(true)}
            onInput={event => { setSupplierQuery(event.currentTarget.value); setSupplierOpen(true) }}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />
          {suppliers.error && <p class="purchase-error" role="alert">{text.lookupError} <Button onClick={suppliers.retry}>{copy.value.retry}</Button></p>}
          {suppliers.loading && <p role="status">{copy.value.loading}</p>}
          {suppliers.data && <ul class="purchase-results">{suppliers.data.parties.map(party => <li key={party.id}>
            <Button onClick={() => { setSupplier(party); setSupplierOpen(false); setNotice('') }}>{party.name}</Button>
          </li>)}</ul>}
        </>}
      </section>
      <section class="purchase-panel">
        <h3>{text.products}</h3>
        <div class="purchase-field-button">
          <Field label={text.search} value={query} maxLength={120} disabled={disabled || adding}
            onInput={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.isComposing) return
              event.preventDefault()
              const value = event.currentTarget.value.trim()
              if (value) void scanned(value)
            }} />
          <Button onClick={() => setScan(true)} disabled={disabled || adding}>{text.scan}</Button>
        </div>
        {(products.loading || adding) && <p role="status">{copy.value.loading}</p>}
        {products.error && <p class="purchase-error" role="alert">{text.lookupError} <Button onClick={products.retry}>{copy.value.retry}</Button></p>}
        {products.data && !productMatches.length && <p>{text.noneFound}</p>}
        {productMatches.length > 0 && <ul class="purchase-results">{productMatches.map(({ product, variant }) =>
          <li key={variant.id}><Button disabled={adding || lines.some(line => line.variantId === variant.id)}
            onClick={() => void add(product.id, variant.id)}>{findName(product, variant)}</Button></li>,
        )}</ul>}
        {!lines.length && <p class="purchase-subtle">{text.addLine}</p>}
        {lines.map(line => <div class="purchase-line" key={line.variantId}>
          <div class="purchase-toolbar">
            <h4>{line.name}</h4>
            <Button aria-label={text.remove + ' ' + line.name} disabled={disabled}
              onClick={() => setLines(current => current.filter(row => row.variantId !== line.variantId))}>{text.remove}</Button>
          </div>
          <small class="purchase-subtle">1 {line.unitName} = {line.unitRate / 1000} {line.baseUnitName}</small>
          <div class="purchase-fields">
            <Field label={text.quantity(line.unitName)} value={line.quantity} inputMode="decimal" maxLength={16} disabled={disabled}
              onInput={event => updateLine(line.variantId, { quantity: event.currentTarget.value })} />
            <Field label={text.price(line.unitName)} value={line.price} inputMode="decimal" maxLength={16} disabled={disabled}
              onInput={event => updateLine(line.variantId, { price: event.currentTarget.value })} />
          </div>
          <PriceHint line={line} supplierId={supplier?.id} />
        </div>)}
      </section>
      <section class="purchase-panel">
        <div class="purchase-fields">
          <Field label={text.discountField} value={discountText} inputMode="decimal" maxLength={16} disabled={disabled}
            onInput={event => setDiscount(event.currentTarget.value)} />
          <div class="purchase-field-button">
            <Field label={text.paidField} value={paidText} inputMode="decimal" maxLength={16} disabled={disabled}
              onInput={event => setPaid(event.currentTarget.value)} />
            <Button disabled={disabled} onClick={() => setPaid((total / 100).toFixed(2))}>{text.payFull}</Button>
          </div>
          {paid > 0 && <label class="field"><span>{text.method}</span><select value={method} disabled={disabled}
            onChange={event => setMethod(event.currentTarget.value === 'digital' ? 'digital' : 'cash')}>
            <option value="cash">{text.cash}</option><option value="digital">{text.digital}</option>
          </select></label>}
          <Field label={text.note} value={note} maxLength={500} disabled={disabled} onInput={event => setNote(event.currentTarget.value)} />
        </div>
        <PurchaseTotals subtotal={subtotal} discount={validAmount(discount) ? discount : 0}
          total={total} paid={validAmount(paid) ? paid : 0} due={due} />
      </section>
      <div class="purchase-actions">
        {notice && <p class="purchase-error" role="alert">{notice}</p>}
        <Button class="primary" type="submit" disabled={disabled || adding}>{text.save}</Button>
      </div>
    </form>
    {quickAdd && <PartyQuickAdd type="supplier" onClose={() => setQuickAdd(false)}
      onCreated={({ party }) => { setSupplier(party); setQuickAdd(false); setSupplierOpen(false); setNotice('') }} />}
    {scan && <Scanner onScan={value => void scanned(value)} onClose={() => setScan(false)} />}
  </>
}

function lastPricePath(variantId: number, supplierId?: number) {
  return '/purchases/last-price?variantId=' + variantId + (supplierId ? '&supplierId=' + supplierId : '')
}

function PriceHint({ line, supplierId }: { line: LineDraft; supplierId?: number }) {
  const text = purchaseCopy()
  const { data } = useLookup<{ unitPrice: number | null }>(lastPricePath(line.variantId, supplierId), true)
  const last = data?.unitPrice
  const amount = last ?? line.quote
  return amount === null ? null : <p class="purchase-subtle">{last == null ? text.quote : text.lastPrice} <Money paisa={amount} /></p>
}
