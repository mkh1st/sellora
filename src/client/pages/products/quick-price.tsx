import { useState } from 'preact/hooks'
import { safeParse } from 'valibot'
import { productChanges, type Product, type ProductListItem } from '../../../shared/products'
import { Button, Field } from '../../components/ui'
import { api, ApiError } from '../../lib/api'
import { user } from '../../lib/store'
import { fingerprint, parseDecimal, storedIntent } from './draft'
import { productLabels } from './labels'

export function QuickPrice({ product, variant, editable, close, refresh }: {
  product: ProductListItem
  variant: ProductListItem['variants'][number]
  editable: boolean
  close: () => void
  refresh: () => void
}) {
  const text = productLabels()
  const actor = user.value
  const key = 'sellora-product:' + actor?.tenantId + ':' + actor?.id + ':' + product.id
  const [available, setAvailable] = useState(true)
  const [intent, setIntent] = useState(() => {
    try { return storedIntent(key) }
    catch { setAvailable(false); return null }
  })
  const [price, setPrice] = useState(String(variant.salePrice / 100))
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState(false)
  const [message, setMessage] = useState('')

  function complete() {
    sessionStorage.removeItem(key)
    refresh()
    close()
  }

  async function recover(cancel = false) {
    if (!intent || busy) return
    setBusy(true)
    setMessage('')
    try {
      const params = { clientRef: intent.ref, productId: product.id }
      const response = await api<{ product: Product | null; cancelled?: boolean }>(
        cancel ? '/products/creation' : '/products/creation?' + new URLSearchParams({
          clientRef: params.clientRef, productId: String(params.productId),
        }),
        cancel ? { method: 'POST', body: params } : undefined,
      )
      if (response.product || response.cancelled) complete()
      else { setChecked(true); setMessage(text.retryOriginal) }
    } catch { setMessage(text.saveError) }
    finally { setBusy(false) }
  }

  async function save() {
    if (busy || !available || !editable || (intent && !checked)) return
    const salePrice = parseDecimal(price, 2)
    if (!intent && salePrice === variant.salePrice) return close()
    const ref = intent?.ref ?? crypto.randomUUID()
    const parsed = safeParse(productChanges, { clientRef: ref, revision: product.revision, variants: [{ id: variant.id, salePrice }] })
    if (!parsed.success) return setMessage(text.invalidPrice)
    setBusy(true)
    setMessage('')
    let sent = false
    try {
      const hash = await fingerprint(ref, parsed.output)
      const prior = storedIntent(key)
      if (prior && prior.ref !== intent?.ref) {
        setIntent(prior)
        setChecked(false)
        return setMessage(text.pending)
      }
      if (intent && intent.hash !== hash) return setMessage(text.mismatch)
      const pending = { ref, hash }
      sessionStorage.setItem(key, JSON.stringify(pending))
      setIntent(pending)
      sent = true
      await api('/products/' + product.id, { method: 'PATCH', body: parsed.output })
      complete()
    } catch (error) {
      if (!sent) setMessage(text.storageError)
      else if (!intent && error instanceof ApiError && error.status === 409) {
        sessionStorage.removeItem(key)
        setIntent(null)
        setMessage(text.changed)
        refresh()
      } else {
        setChecked(false)
        setMessage(text.pending)
      }
    } finally { setBusy(false) }
  }

  return <form class="price-editor" onSubmit={event => { event.preventDefault(); void save() }}>
    <Field label={text.salePrice} value={price} inputMode="decimal" maxLength={14}
      disabled={!editable || busy || !available || Boolean(intent && !checked)}
      onInput={event => setPrice(event.currentTarget.value)} />
    {(message || !available) && <p role="alert">{message || text.storageError}</p>}
    <div class="product-actions">
      <Button onClick={close} disabled={busy}>{text.cancel}</Button>
      {intent && <Button onClick={() => void recover()} disabled={busy}>{text.checkSave}</Button>}
      {intent && checked && editable && <Button onClick={() => void recover(true)} disabled={busy}>{text.cancelSave}</Button>}
      {editable && <Button type="submit" class="primary" disabled={busy || !available || Boolean(intent && !checked)}>{text.savePrice}</Button>}
    </div>
  </form>
}
