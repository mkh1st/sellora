import { useEffect, useState } from 'preact/hooks'
import { Button, Empty } from '../../components/ui'
import { api } from '../../lib/api'
import { copy, language } from '../../lib/i18n'
import { bn } from './bn'
import { en } from './en'
import type { Shop } from './shops'
import './shops.css'

const statuses = ['active', 'grace', 'expired', 'suspended'] as const
type Dashboard = { counts: Record<typeof statuses[number], number>; expiring: Shop[] }

export default function AdminDashboard({ path: _path }: { path?: string }) {
  const text = language.value === 'bn' ? bn : en
  const [dashboard, setDashboard] = useState<Dashboard>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    void api<Dashboard>('/admin/tenants/dashboard', { signal: controller.signal })
      .then(setDashboard)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [attempt])

  return <section class="route-panel">
    <h2>{text.overview}</h2>
    {dashboard ? <>
      <dl class="subscription-counts">
        {statuses.map(status => <div key={status}><dt>{text[status]}</dt><dd>{dashboard.counts[status]}</dd></div>)}
      </dl>
      <h3 class="subscription-heading">{text.expiringWeek}</h3>
      {dashboard.expiring.length ? <ul class="shop-list">
        {dashboard.expiring.map(shop => <li key={shop.id}>
          <a class="list-row shop-row" href={`/shops?q=${encodeURIComponent(shop.subdomain)}`}>
            <span class="shop-row-name"><strong>{shop.shopName}</strong><small>{shop.subdomain}</small></span>
            <time dateTime={shop.subscriptionEnd}>{shop.subscriptionEnd}</time>
          </a>
        </li>)}
      </ul> : <Empty>{text.noExpiring}</Empty>}
    </> : failed ? <div class="shop-list-error" role="alert">
      <p>{text.requestFailed}</p><Button onClick={() => setAttempt(value => value + 1)}>{copy.value.retry}</Button>
    </div> : <p class="empty" role="status">{text.loading}</p>}
  </section>
}
