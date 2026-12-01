import { computed } from '@preact/signals'
import { useEffect, useState } from 'preact/hooks'
import type { TargetedSubmitEvent } from 'preact'
import { Button, Empty } from '../../components/ui'
import { api } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { bn } from './bn'
import { en } from './en'
import { ShopPanel } from './shop-panel'
import './shops.css'

const words = computed(() => language.value === 'bn' ? bn : en)

export type Shop = {
  id: number
  shopName: string
  subdomain: string
  planType: 'monthly' | 'yearly'
  subscriptionEnd: string
  status: 'active' | 'suspended'
}

type ShopList = { tenants: Shop[]; next: number | null }
const endpoint = '/admin/tenants'

export default function Shops({ path: _path }: { path?: string }) {
  const text = words.value
  const initialSearch = new URLSearchParams(location.search).get('q') ?? ''
  const [filters, setFilters] = useState(() => initialSearch ? new URLSearchParams({ q: initialSearch }).toString() : '')
  const [after, setAfter] = useState<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [results, setResults] = useState<ShopList>({ tenants: [], next: null })
  const [busy, setBusy] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [panel, setPanel] = useState<Shop | 'create' | null>(null)

  useEffect(() => {
    let current = true
    const params = new URLSearchParams(filters)
    if (after !== null) params.set('after', String(after))
    setBusy(true)
    setLoadError(false)
    void api<ShopList>(`${endpoint}?${params}`).then(list => {
      if (!current) return
      setResults(previous => ({
        tenants: after === null ? list.tenants : [...previous.tenants, ...list.tenants],
        next: list.next,
      }))
    }).catch(() => {
      if (current) setLoadError(true)
    }).finally(() => {
      if (current) setBusy(false)
    })
    return () => { current = false }
  }, [filters, after, refresh])

  function reload() {
    setAfter(null)
    setBusy(true)
    setRefresh(value => value + 1)
  }

  function apply(event: TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const params = new URLSearchParams()
    for (const [key, value] of new FormData(event.currentTarget)) {
      const normalized = String(value).trim()
      if (normalized) params.set(key, normalized)
    }
    setFilters(params.toString())
    reload()
  }

  return <section class="route-panel">
    <div class="shop-heading">
      <h2>{copy.value.shops}</h2>
      <Button class="primary" onClick={() => setPanel('create')}>{text.create}</Button>
    </div>
    <form class="shop-filters" onSubmit={apply}>
      <label class="field shop-search">
        <span>{text.search}</span>
        <input name="q" type="search" maxLength={120} defaultValue={initialSearch} />
      </label>
      <label class="field">
        <span>{text.status}</span>
        <select name="status">
          <option value="">{text.any}</option>
          <option value="active">{text.active}</option>
          <option value="suspended">{text.suspended}</option>
        </select>
      </label>
      <label class="shop-checkbox"><input type="checkbox" name="expiring" value="30" />{text.expiring}</label>
      <Button type="submit">{text.apply}</Button>
    </form>
    <div aria-busy={busy}>
      {results.tenants.length > 0 && <ul class="shop-list">
        {results.tenants.map(shop => <li key={shop.id}>
          <button class="list-row shop-row" type="button" onClick={() => setPanel(shop)}>
            <span class="shop-row-name"><strong>{shop.shopName}</strong><small>{shop.subdomain}</small></span>
            <span class="shop-row-plan"><span>{text[shop.planType]}</span><time dateTime={shop.subscriptionEnd}>{shop.subscriptionEnd}</time></span>
            <span class={`shop-status ${shop.status}`}>{text[shop.status]}</span>
          </button>
        </li>)}
      </ul>}
      {busy && <p class="empty" role="status">{text.loading}</p>}
      {!busy && !loadError && results.tenants.length === 0 && <Empty>{text.empty}</Empty>}
      {loadError && <div class="shop-list-error">
        <p role="alert">{text.requestFailed}</p>
        <Button onClick={reload}>{copy.value.retry}</Button>
      </div>}
      {results.next !== null && !loadError && <Button class="shop-page-next" disabled={busy} onClick={() => {
        setBusy(true)
        setAfter(results.next)
      }}>{text.loadMore}</Button>}
    </div>
    {panel !== null && <ShopPanel
      key={panel === 'create' ? panel : panel.id}
      initial={panel}
      text={text}
      close={() => setPanel(null)}
      onChange={reload}
    />}
  </section>
}
