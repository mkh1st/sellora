import { useEffect, useState } from 'preact/hooks'
import { hasPermission } from '../../../shared/roles'
import type { Party, PartyResult, PartyType } from '../../../shared/parties'
import { Button, Empty, Field, Money } from '../../components/ui'
import { api } from '../../lib/api'
import { copy } from '../../lib/i18n'
import { subscription, user } from '../../lib/store'
import { partyLabels } from './labels'
import { PartyPanel, PartyQuickAdd } from './party-panel'
import { StatementPanel } from './statement'

type Page = { parties: Party[]; next: number | null }

export default function Parties({ path: _path }: { path?: string }) {
  const text = partyLabels()
  const canSeeSuppliers = hasPermission(user.value?.role ?? '', 'supplier.manage')
  const [selectedType, setType] = useState<PartyType>('customer')
  const type = canSeeSuppliers ? selectedType : 'customer'
  const [search, setSearch] = useState('')
  const [hasDue, setHasDue] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [data, setData] = useState<Page>()
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [panel, setPanel] = useState<Party | 'create' | null>(null)
  const [statement, setStatement] = useState<Party>()
  const [feedback, setFeedback] = useState<'saved' | 'duplicate' | 'archiveDone'>()
  const endpoint = '/parties?' + new URLSearchParams({
    type, q: search, hasDue: String(hasDue), status: showArchived ? 'archived' : 'active',
  })
  const [loadedFrom, setLoadedFrom] = useState('')
  const displayed = loadedFrom === endpoint ? data : undefined

  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    const timer = window.setTimeout(() => {
      void api<Page>(endpoint, { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted) {
          setData(result)
          setLoadedFrom(endpoint)
        }
      }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    }, search ? 150 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [endpoint, refresh])

  async function loadMore() {
    if (!displayed?.next || loadingMore) return
    const originalPage = displayed
    setLoadingMore(true)
    setFailed(false)
    try {
      const next = await api<Page>(`${endpoint}&after=${displayed.next}`)
      setData(previous => previous === originalPage ? { parties: [...previous.parties, ...next.parties], next: next.next } : previous)
    } catch {
      setFailed(true)
    } finally {
      setLoadingMore(false)
    }
  }

  function complete(message: 'saved' | 'duplicate' | 'archiveDone') {
    setPanel(null)
    setFeedback(message)
    setRefresh(value => value + 1)
  }

  function saved(result: PartyResult) {
    setData(previous => previous && {
      ...previous, parties: previous.parties.map(row => row.id === result.party.id ? result.party : row),
    })
    complete(result.duplicateMobile ? 'duplicate' : 'saved')
  }

  return <section class="route-panel">
    <div class="party-heading">
      <h2>{text.heading}</h2>
      <Button class="primary" disabled={subscription.value === 'read-only'}
        onClick={() => { setFeedback(undefined); setPanel('create') }}>
        {type === 'customer' ? text.addCustomer : text.addSupplier}
      </Button>
    </div>
    {canSeeSuppliers && <div class="party-types" aria-label={text.heading}>
      {(['customer', 'supplier'] as const).map(item => <Button key={item} aria-pressed={type === item}
        class={type === item ? 'primary' : undefined} onClick={() => { setType(item); setFeedback(undefined) }}>{text[item]}</Button>)}
    </div>}
    <div class="party-filters">
      <Field label={text.search} type="search" maxLength={120} value={search} onInput={event => setSearch(event.currentTarget.value)} />
      <div class="party-checks">
        <label><input type="checkbox" checked={hasDue} onChange={event => setHasDue(event.currentTarget.checked)} /> {text.hasDue}</label>
        <label><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.currentTarget.checked)} /> {text.archived}</label>
      </div>
    </div>
    {feedback && <p class="party-notice" role="status">{text[feedback]}</p>}
    {failed && <div class="party-notice"><p role="alert">{text.load}</p>
      <Button onClick={() => setRefresh(value => value + 1)}>{copy.value.retry}</Button>
    </div>}
    {!displayed && !failed && <p role="status">{copy.value.loading}</p>}
    {displayed && (displayed.parties.length ? <ul class="party-list">
      {displayed.parties.map(party => <li key={party.id}>
        <button class="list-row party-row" type="button" onClick={() => { setFeedback(undefined); setPanel(party) }}>
          <span><strong>{party.name}</strong>
            {party.mobile && <small>{party.mobile}</small>}
          </span>
          <span class="party-summary">
            {party.customerCategory && <small>{text[party.customerCategory]}</small>}
            <span class={`party-due ${party.due ? 'outstanding' : ''}`}>
              <span class="sr-only">{text.due} </span><Money due paisa={party.due} />
            </span>
          </span>
        </button>
      </li>)}
    </ul> : <Empty>{text.empty}</Empty>)}
    {displayed?.next && <Button disabled={loadingMore} onClick={() => void loadMore()}>{text.more}</Button>}
    {panel === 'create' ? <PartyQuickAdd type={type} onClose={() => setPanel(null)} onCreated={saved} />
      : panel && <PartyPanel key={panel.id} type={panel.type} party={panel}
        close={() => setPanel(null)} saved={saved} archived={() => complete('archiveDone')}
        statement={() => { setStatement(panel); setPanel(null) }} />}
    {statement && <StatementPanel key={statement.id} initial={statement} close={() => {
      setStatement(undefined)
      setRefresh(value => value + 1)
    }} />}
  </section>
}
