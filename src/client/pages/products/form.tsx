import type { TargetedSubmitEvent } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { safeParse } from 'valibot'
import type { CatalogItem } from '../../../shared/catalog'
import { newProduct, productChanges, productPurchaseUnitCost, type Product } from '../../../shared/products'
import { hasPermission } from '../../../shared/roles'
import { Button, Field, Money, Sheet } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { CatalogQuickAdd } from '../catalog/quick-add'
import { productLabels } from './labels'
import { fingerprint, parseDecimal, storedIntent } from './draft'
import { StockAdjustSheet, StockHistorySheet, type StockTarget } from '../stock/adjust-sheet'
import { stockCopy } from '../stock/copy'

type Picker = 'category' | 'brand' | 'unit'
type Catalog = Record<Picker | 'attribute' | 'attribute_value', CatalogItem[]>
type Value = { attributeId: number; valueId: number }
type VariantDraft = {
  id?: number; draftId?: string; named?: boolean; name: string; barcode: string; salePrice: string; lowStock: string
  openingStock: string; openingValue: string; stock?: number; isActive: boolean; values: Value[]
}
const catalogTypes = ['category', 'brand', 'unit', 'attribute', 'attribute_value'] as const
const blankVariant = (): VariantDraft => ({
  draftId: globalThis.crypto?.randomUUID?.(), name: 'Default', barcode: '', salePrice: '', lowStock: '', openingStock: '', openingValue: '', isActive: true, values: [],
})
const display = (value: number, scale: number) => String(value / scale)

export default function ProductForm({ id }: { id: string }) {
  const text = productLabels()
  const [catalog, setCatalog] = useState<Catalog>()
  const [product, setProduct] = useState<Product>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    setError(false)
    void Promise.all([
      Promise.all(catalogTypes.map(type => api<{ items: CatalogItem[] }>('/catalog?type=' + type, options))),
      id === 'new' ? undefined : api<{ product: Product }>('/products/' + id, options),
    ]).then(([lists, result]) => {
      if (controller.signal.aborted) return
      setProduct(result?.product)
      setCatalog(Object.fromEntries(catalogTypes.map((type, index) => [type, lists[index].items])) as Catalog)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [id, attempt])

  const canEdit = hasPermission(user.value?.role ?? '', 'catalog.manage') && subscription.value !== 'read-only'
  return <section class="route-panel product-layout">
    <div class="product-toolbar"><h2>{id === 'new' ? text.add : canEdit ? text.edit : text.details}</h2>
      <a class="button" href="/products">{text.back}</a>
    </div>
    {error ? <div><p role="alert">{text.loadError}</p><Button onClick={() => setAttempt(value => value + 1)}>{copy.value.retry}</Button></div>
      : catalog ? <Editor key={product ? `${product.id}:${product.variants.map(v => v.stock).join(',')}` : 'new'}
        product={product} catalog={catalog} setCatalog={setCatalog}
        onRefresh={() => setAttempt(value => value + 1)} />
      : <p role="status">{copy.value.loading}</p>}
  </section>
}

function Editor({ product, catalog, setCatalog, onRefresh }: {
  product?: Product; catalog: Catalog; setCatalog: (catalog: Catalog) => void; onRefresh: () => void
}) {
  const text = productLabels()
  const stockText = stockCopy()
  const { route } = useLocation()
  const actor = user.value
  const editable = hasPermission(actor?.role ?? '', 'catalog.manage') && subscription.value !== 'read-only' && product?.isActive !== false
  const canAdjust = hasPermission(actor?.role ?? '', 'stock.adjust') && subscription.value !== 'read-only' && product?.isActive !== false
  const showCost = hasPermission(actor?.role ?? '', 'cost.view')
  const key = 'sellora-product:' + actor?.tenantId + ':' + actor?.id + ':' + (product?.id ?? 'new')
  const [initial] = useState(() => {
    try { return { intent: storedIntent(key), available: Boolean(crypto.subtle) } }
    catch { return { intent: null, available: false } }
  })
  const [intent, setIntent] = useState(initial.intent)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [message, setMessage] = useState('')
  const [adjustTarget, setAdjustTarget] = useState<StockTarget>()
  const [historyTarget, setHistoryTarget] = useState<StockTarget>()
  const [name, setName] = useState(product?.name ?? '')
  const [categoryId, setCategory] = useState(product?.categoryId ?? 0)
  const [brandId, setBrand] = useState(product?.brandId ?? 0)
  const defaultUnit = catalog.unit.find(unit => unit.name.toLowerCase() === 'pcs')
    ?? catalog.unit.find(unit => unit.name.toLowerCase() === 'piece')
  const [saleUnitId, setSaleUnit] = useState(product?.saleUnitId ?? (product ? 0 : defaultUnit?.id ?? 0))
  const [purchaseUnitId, setPurchaseUnit] = useState(product?.purchaseUnitId ?? 0)
  const [rate, setRate] = useState(display(product?.unitRate ?? 1000, 1000))
  const [price, setPrice] = useState(product?.purchasePrice == null ? '' : display(product.purchasePrice, 100))
  const [variants, setVariants] = useState<VariantDraft[]>(product?.variants.map(variant => ({
    ...variant, barcode: variant.barcode ?? '', salePrice: display(variant.salePrice, 100),
    lowStock: display(variant.lowStock, 1000), openingStock: '', openingValue: '',
  })) ?? [blankVariant()])
  const [selected, setSelected] = useState<number[]>([])
  const [quickAdd, setQuickAdd] = useState<string>()
  const disabled = !editable || busy || !initial.available || Boolean(intent && !checked)
  const distinctPurchaseUnit = purchaseUnitId !== 0 && purchaseUnitId !== saleUnitId
  const unitRate = distinctPurchaseUnit ? parseDecimal(rate, 3) : 1000
  const purchasePrice = price.trim() ? parseDecimal(price, 2) : null
  const converted = purchasePrice !== null && Number.isSafeInteger(purchasePrice) && Number.isSafeInteger(unitRate) && unitRate > 0
    ? productPurchaseUnitCost(purchasePrice, unitRate) : null

  function changeVariant(index: number, patch: Partial<VariantDraft>) {
    setVariants(previous => previous.map((variant, i) => i === index ? { ...variant, ...patch } : variant))
  }

  function addVariant() {
    const placeholder = variants.length === 1 && !variants[0].id && !variants[0].values.length && variants[0].name === 'Default'
    const newVariant = {
      ...blankVariant(), named: true, name: '', salePrice: variants[0]?.salePrice ?? '', lowStock: variants[0]?.lowStock ?? '',
    }
    setVariants(placeholder ? [{ ...variants[0], named: true, name: '' }] : [...variants, newVariant])
    setMessage('')
  }

  function fillOpeningValue(index: number) {
    const quantity = parseDecimal(variants[index].openingStock, 3)
    if (purchasePrice === null || converted === null || !Number.isSafeInteger(quantity) || quantity <= 0) return
    const divisor = BigInt(unitRate)
    const total = (BigInt(purchasePrice) * BigInt(quantity) + divisor / 2n) / divisor
    if (total > 1_000_000_000_000n) { setMessage(text.invalid); return }
    changeVariant(index, { openingValue: display(Number(total), 100) })
    setMessage('')
  }

  function generate() {
    const groups = catalog.attribute.map(attribute => catalog.attribute_value.filter(value =>
      value.parentId === attribute.id && selected.includes(value.id))).filter(values => values.length)
    const retained = variants.filter(variant => variant.id || variant.name !== 'Default')
    if (!groups.length) return
    if (groups.reduce((count, values) => count * values.length, 1) + retained.length > 24) {
      setMessage(text.valueLimit)
      return
    }
    const combinations = groups.reduce<CatalogItem[][]>((rows, group) =>
      rows.flatMap(row => group.map(value => [...row, value])), [[]])
    const existing = new Set(retained.map(variant => variant.values.map(value => value.valueId).sort((a, b) => a - b).join(',')))
    const additions = combinations.filter(row => !existing.has(row.map(value => value.id).sort((a, b) => a - b).join(',')))
      .map(row => ({
        ...blankVariant(), salePrice: variants[0]?.salePrice ?? '', lowStock: variants[0]?.lowStock ?? '',
        name: row.map(value => value.name).join(' / '),
        values: row.map(value => ({ attributeId: value.parentId!, valueId: value.id })),
      }))
    setVariants([...retained, ...additions])
    setMessage('')
  }

  function field(label: string, value: string, update: (value: string) => void, decimal = false, required = false) {
    return <Field label={label} value={value} maxLength={120} inputMode={decimal ? 'decimal' : undefined}
      required={required && !disabled} disabled={disabled} onInput={event => update(event.currentTarget.value)} />
  }

  function picker(code: string, label: string, type: Picker, id: number, change: (id: number) => void, empty: string) {
    return <div class="product-stack">
      <div class="field-title">
        <label for={'product-' + code}>{label}</label>
        {!disabled && <Button class="quick-add-button" aria-expanded={quickAdd === code} aria-label={text.addOption + ' ' + label}
          onClick={() => setQuickAdd(quickAdd === code ? undefined : code)}>+</Button>}
      </div>
      <div class="field"><select id={'product-' + code} value={String(id)} disabled={disabled}
        onChange={event => change(Number(event.currentTarget.value))}>
        <option value="0">{empty}</option>
        {catalog[type].map(item => <option key={item.id} value={String(item.id)}>{item.name}</option>)}
      </select></div>
      {quickAdd === code && !disabled && <CatalogQuickAdd type={type} onAdd={item => {
        setCatalog({ ...catalog, [type]: [...catalog[type].filter(existing => existing.id !== item.id), item] })
        change(item.id)
        setQuickAdd(undefined)
      }} />}
    </div>
  }

  async function recover(cancel = false) {
    if (!intent || busy) return
    setBusy(true)
    setMessage('')
    try {
      const query = new URLSearchParams({ clientRef: intent.ref })
      if (product) query.set('productId', String(product.id))
      const result = await api<{ product: Product | null; cancelled?: boolean }>(
        cancel ? '/products/creation' : '/products/creation?' + query,
        cancel ? { method: 'POST', body: { clientRef: intent.ref, productId: product?.id } } : undefined,
      )
      if (result.product) {
        sessionStorage.removeItem(key)
        route('/products')
      } else if (result.cancelled) {
        sessionStorage.removeItem(key)
        setIntent(null)
        setChecked(false)
        setMessage(text.cancelled)
      } else {
        setChecked(true)
        setMessage(text.retryOriginal)
      }
    } catch { setMessage(text.saveError) }
    finally { setBusy(false) }
  }

  async function save(event?: TargetedSubmitEvent<HTMLFormElement>, archive = false) {
    event?.preventDefault()
    if (disabled) return
    const ref = intent?.ref ?? crypto.randomUUID()
    const items = variants.flatMap<Record<string, unknown>>(variant => {
      const editable = {
        name: variant.name.trim(), barcode: variant.barcode.trim() || null, salePrice: parseDecimal(variant.salePrice, 2),
        lowStock: parseDecimal(variant.lowStock || '0', 3), isActive: variant.isActive,
      }
      const previous = product?.variants.find(row => row.id === variant.id)
      if (previous) {
        const changed = Object.entries(editable).filter(([key, value]) => previous[key as keyof typeof editable] !== value)
        return changed.length ? [{ id: previous.id, ...Object.fromEntries(changed) }] : []
      }
      return [{
        name: editable.name, barcode: editable.barcode, salePrice: editable.salePrice,
        lowStock: editable.lowStock, values: variant.values,
        openingStock: parseDecimal(variant.openingStock || '0', 3),
        openingValue: variant.openingValue.trim() ? parseDecimal(variant.openingValue, 2) : null,
      }]
    })
    const fields = {
      name: name.trim(), categoryId: categoryId || null, brandId: brandId || null,
      saleUnitId: saleUnitId || undefined, purchaseUnitId: purchaseUnitId || null, unitRate, purchasePrice,
    }
    const changes = product ? Object.fromEntries(Object.entries(fields)
      .filter(([key, value]) => value !== undefined && product[key as keyof typeof fields] !== value)) : fields
    if (product && !archive && !Object.keys(changes).length && !items.length) {
      if (intent) setMessage(text.mismatch)
      else route('/products')
      return
    }
    const parsed = product
      ? safeParse(productChanges, { clientRef: ref, revision: product.revision,
        ...(archive ? { isActive: false } : { ...changes, ...(items.length && { variants: items }) }) })
      : safeParse(newProduct, { clientRef: ref, ...fields, variants: items })
    if (!parsed.success) { setMessage(text.invalid); return }
    setBusy(true)
    setConfirm(false)
    setMessage('')
    let sent = false
    try {
      const hash = await fingerprint(ref, parsed.output)
      if (intent && hash !== intent.hash) { setMessage(text.mismatch); return }
      const pending = { ref, hash }
      sessionStorage.setItem(key, JSON.stringify(pending))
      setIntent(pending)
      sent = true
      await api(product ? '/products/' + product.id : '/products', {
        method: product ? 'PATCH' : 'POST', body: parsed.output,
      })
      sessionStorage.removeItem(key)
      route('/products')
    } catch (cause) {
      if (!sent) setMessage(text.storageError)
      else if (!intent && cause instanceof ApiError && [400, 404, 409, 413].includes(cause.status)) {
        sessionStorage.removeItem(key)
        setIntent(null)
        if (cause.error === 'BASE_UNIT_IN_USE') setMessage(text.lockedUnit)
        else if (['BARCODE_TAKEN', 'DUPLICATE_COMBINATION', 'DUPLICATE_VARIANT'].includes(cause.error)) setMessage(text.duplicate)
        else setMessage(cause.status === 400 ? text.invalid : text.changed)
      } else {
        setChecked(false)
        setMessage(text.pending)
      }
    } finally { setBusy(false) }
  }

  return <>
    <form class="product-layout" onSubmit={event => void save(event)}>
    <section class="product-section" aria-label={text.details}>
      {field(text.name, name, setName, false, true)}
      <div class="product-fields">
        {picker('category', text.category, 'category', categoryId, setCategory, text.none)}
        {picker('brand', text.brand, 'brand', brandId, setBrand, text.none)}
        {picker('sale', text.saleUnit, 'unit', saleUnitId, setSaleUnit, text.chooseUnit)}
        {picker('purchase', text.purchaseUnit, 'unit', purchaseUnitId, setPurchaseUnit, text.sameUnit)}
      </div>
      <div class="product-fields">
        {distinctPurchaseUnit && field(text.rate, rate, setRate, true, true)}
        {showCost && field(text.price, price, setPrice, true)}
      </div>
      {distinctPurchaseUnit && <small>{text.rateHelp}</small>}
      {showCost && <small>{text.purchaseHelp}</small>}
      {showCost && converted !== null && <p>{text.converted} <Money paisa={converted} /></p>}
    </section>
    <section class="product-section">
      <div class="product-toolbar">
        <h3>{text.variants}</h3>
        {!disabled && <Button onClick={addVariant} disabled={variants.length >= 24}>{text.addVariant}</Button>}
      </div>
      {!disabled && <details>
        <summary>{text.chooseAttributes}</summary>
        {catalog.attribute.map(attribute => {
          const values = catalog.attribute_value.filter(value => value.parentId === attribute.id)
          return values.length > 0 && <fieldset key={attribute.id}>
            <legend>{attribute.name}</legend>
            <div class="product-options">{values.map(value => <label key={value.id}>
              <input type="checkbox" checked={selected.includes(value.id)} onChange={event => {
                const checked = event.currentTarget.checked
                setSelected(previous => checked ? [...previous, value.id] : previous.filter(id => id !== value.id))
              }} />
              {value.name}
            </label>)}</div>
          </fieldset>
        })}
        {!catalog.attribute_value.length && <p>{text.noValues}</p>}
        <Button onClick={generate} disabled={!selected.length}>{text.generate}</Button>
      </details>}
      <div class="product-variants">
        {variants.map((variant, index) => <div class="product-variant" key={variant.id ?? variant.draftId}>
          <div class="product-toolbar"><h4>{variant.name === 'Default' ? text.defaultVariant : variant.name || text.variantName}</h4>
            {!disabled && (variant.id && (!variant.isActive || variants.some((other, i) => i !== index && other.isActive))
              ? <Button onClick={() => changeVariant(index, { isActive: !variant.isActive })}>
                {variant.isActive ? text.archiveVariant : text.restoreVariant}
              </Button>
              : !variant.id && variant.name !== 'Default' && <Button onClick={() => setVariants(previous =>
                previous.length > 1 ? previous.filter((_, i) => i !== index) : [blankVariant()])}>{text.remove}</Button>)}
            {!variant.isActive && <small>{text.archived}</small>}
          </div>
          <div class="product-fields">
            {(variant.named || variant.values.length > 0 || variant.name !== 'Default') && field(text.variantName, variant.name, value => changeVariant(index, { name: value }), false, true)}
            {field(text.salePrice, variant.salePrice, value => changeVariant(index, { salePrice: value }), true, true)}
            {field(text.barcode, variant.barcode, value => changeVariant(index, { barcode: value }))}
            {field(text.lowStock, variant.lowStock, value => changeVariant(index, { lowStock: value }), true)}
            {variant.id ? <div class="product-toolbar">
              <p>{text.stock} {display(variant.stock ?? 0, 1000)}</p>
              {canAdjust && variant.isActive && <Button onClick={() => setAdjustTarget({
                variantId: variant.id!,
                label: variant.name === 'Default' ? (product?.name ?? '') : `${product?.name ?? ''} / ${variant.name}`,
                stock: variant.stock ?? 0,
              })}>{stockText.adjustButton}</Button>}
              <Button onClick={() => setHistoryTarget({
                variantId: variant.id!,
                label: variant.name === 'Default' ? (product?.name ?? '') : `${product?.name ?? ''} / ${variant.name}`,
                stock: variant.stock ?? 0,
              })}>{stockText.historyButton}</Button>
            </div> : <>
              {field(text.openingStock, variant.openingStock, value => changeVariant(index, { openingStock: value }), true)}
              {showCost && field(text.openingValue, variant.openingValue, value => changeVariant(index, { openingValue: value }), true)}
            </>}
          </div>
          {!variant.id && showCost && <>
            <small>{text.openingHint}</small>
            {converted !== null && !disabled && parseDecimal(variant.openingStock, 3) > 0 &&
              <Button onClick={() => fillOpeningValue(index)}>{text.fillOpeningValue}</Button>}
          </>}
        </div>)}
      </div>
    </section>
    <div class="product-sticky">
      {(message || !initial.available) && <p role="alert">{message || text.storageError}</p>}
      <div class="product-toolbar">
        {editable && <Button class="primary" type="submit" disabled={disabled}>{text.save}</Button>}
        {intent && <Button onClick={() => void recover()} disabled={busy}>{text.checkSave}</Button>}
        {intent && checked && editable && <Button onClick={() => void recover(true)} disabled={busy}>{text.cancelSave}</Button>}
        {editable && product && <Button disabled={disabled} onClick={() => setConfirm(true)}>{text.archive}</Button>}
      </div>
    </div>
    </form>
    {confirm && <Sheet title={text.archivePrompt} open onClose={() => setConfirm(false)}>
      <p>{text.archiveHelp}</p>
      <div class="sheet-actions">
        <Button onClick={() => setConfirm(false)}>{text.cancel}</Button>
        <Button onClick={() => void save(undefined, true)}>{text.archive}</Button>
      </div>
    </Sheet>}
    {adjustTarget && <StockAdjustSheet target={adjustTarget} onClose={() => setAdjustTarget(undefined)}
      onSaved={onRefresh} />}
    {historyTarget && <StockHistorySheet target={historyTarget} onClose={() => setHistoryTarget(undefined)} />}
  </>
}
