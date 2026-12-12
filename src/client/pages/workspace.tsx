import { lazy, Router, useLocation } from 'preact-iso'
import { BookOpen, ChartNoAxesColumn, House, Menu, Package, ShoppingCart, Store, ChevronRight } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { hasPermission } from '../../shared/roles'
import { Button, Empty, Sheet } from '../components/ui'
import { copy } from '../lib/i18n'
import { subscription } from '../lib/store'
import type { SessionUser } from '../lib/store'

const Shops = lazy(() => import('./admin/shops'))
const AdminDashboard = lazy(() => import('./admin/dashboard'))
const Dashboard = lazy(() => import('./dashboard'))
const Settings = lazy(() => import('./settings'))
const Users = lazy(() => import('./users'))
const Password = lazy(() => import('./users/password'))
const Catalog = lazy(() => import('./catalog'))
const Parties = lazy(() => import('./parties'))
const Products = lazy(() => import('./products'))
const Expenses = lazy(() => import('./expenses'))
const Purchases = lazy(() => import('./purchases'))
const LowStock = lazy(() => import('./stock/low'))
const Pos = lazy(() => import('./pos'))
const Print = lazy(() => import('./print'))
const Sales = lazy(() => import('./sales'))
const Khata = lazy(() => import('./khata'))
const Reports = lazy(() => import('./reports'))

export default function Workspace({ user, signOut, busy, error }: {
  user: SessionUser; signOut: () => void; busy: boolean; error: boolean
}) {
  const text = copy.value
  const { path } = useLocation()
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => { setMoreOpen(false) }, [path])
  useEffect(() => {
    const media = window.matchMedia('(min-width: 800px)')
    const close = () => { if (media.matches) setMoreOpen(false) }
    media.addEventListener('change', close)
    return () => media.removeEventListener('change', close)
  }, [])
  const permits = (permission: Parameters<typeof hasPermission>[1]) => hasPermission(user.role, permission)
  const canManageUsers = permits('user.manage')
  const canViewCatalog = permits('catalog.view')
  const canViewParties = permits('customer.add') || permits('supplier.manage')
  const canUseExpenses = permits('expense.add')
  const canManagePurchases = permits('purchase.manage')
  const canSell = permits('pos.sell')
  const shopUser = user.tenantId !== null
  const status = subscription.value
  const items = [
    { url: '/dashboard', label: text.home, icon: House },
    ...(permits('catalog.view') ? [{ url: '/products', label: text.products, icon: Package }] : []),
    ...(status !== 'read-only' && permits('pos.sell') ? [{ url: '/pos', label: text.sell, icon: ShoppingCart }] : []),
    ...(canSell ? [{ url: '/khata', label: text.khata, icon: BookOpen }] : []),
    ...(permits('reports.view') ? [{ url: '/reports', label: text.reports, icon: ChartNoAxesColumn }] : []),
    ...(permits('tenant.manage') ? [{ url: '/shops', label: text.shops, icon: Store }] : []),
  ]
  const extraLinks = [
    ...(canSell ? [{ href: '/sales', label: text.sales }] : []),
    ...(canManagePurchases ? [{ href: '/purchases', label: text.purchases }] : []),
    ...(canUseExpenses ? [{ href: '/expenses', label: text.expenses }] : []),
    ...(canViewParties ? [{ href: '/parties', label: text.parties }] : []),
    ...(canViewCatalog ? [{ href: '/catalog', label: text.catalog }, { href: '/stock/low', label: text.lowStock }] : []),
    ...(permits('shop.manage') ? [{ href: '/settings', label: text.shopSettings }] : []),
    ...(canManageUsers ? [{ href: '/users', label: text.staff }] : []),
    ...(shopUser ? [{ href: '/password', label: text.changePassword }] : []),
  ]
  const selected = items.findIndex(item => item.url === (path === '/' || path === '/admin' ? '/dashboard' : path))
  const warning = status === 'suspended' ? text.suspended : status === 'read-only' ? text.readOnly :
    status?.startsWith('grace;') ? text.grace(status.slice(6)) : null

  return <div class="workspace">
    {status !== 'suspended' && <aside class="sidebar">
      <nav aria-label={text.navigation} style={{ '--nav-index': selected, '--nav-count': items.length + 1 }}>
        <span class="nav-pill" hidden={selected < 0} aria-hidden="true" />
        {items.map(({ url, label, icon: Icon }, index) =>
          <a key={url} href={url} aria-current={index === selected ? 'page' : undefined} class={url === '/pos' ? 'sell' : undefined}>
            <Icon size={19} class={url === '/pos' ? 'desktop-sell-icon' : undefined} aria-hidden="true" />
            {url === '/pos' && <img class="mobile-sell-icon" src="/favicon.svg" alt="" width="34" height="34" />}
            <span>{label}</span>
          </a>)}
        <button type="button" class="mobile-more" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}>
          <Menu size={19} aria-hidden="true" /><span>{text.more}</span>
        </button>
      </nav>
      <div class="desktop-extra-nav">
        {extraLinks.map(link => <a key={link.href} href={link.href} aria-current={path === link.href ? 'page' : undefined}>{link.label}</a>)}
        <details class="desktop-account">
          <summary>{user.name}</summary>
          <Button class="quiet" onClick={signOut} disabled={busy}>{text.signOut}</Button>
          {error && <p role="alert">{text.unavailable}</p>}
        </details>
      </div>
    </aside>}
    {moreOpen && status !== 'suspended' && <Sheet title={text.more} open onClose={() => setMoreOpen(false)} busy={busy}>
      <MorePanel name={user.name} links={extraLinks} onNavigate={() => setMoreOpen(false)}
        signOut={signOut} busy={busy} error={error} />
      <form method="dialog" class="sheet-actions"><Button type="submit">{text.dismiss}</Button></form>
    </Sheet>}
    <main class="workspace-content">
      {warning && <p class="subscription" role="status">{warning}</p>}
      {status !== 'suspended' && <Router>
        {permits('tenant.manage') ? <AdminDashboard path="/" /> : <Dashboard path="/" />}
        {permits('tenant.manage') ? [<AdminDashboard key="/admin" path="/admin" />] : []}
        {items.map(item => item.url === '/shops' ? <Shops key={item.url} path={item.url} /> :
          item.url === '/products' ? <Products key={item.url} path={item.url} /> :
          item.url === '/pos' ? <Pos key={item.url} path={item.url} /> :
          item.url === '/khata' ? <Khata key={user.tenantId + ':' + user.id + ':' + user.role} path={item.url} actor={user} /> :
          item.url === '/dashboard' && permits('tenant.manage') ? <AdminDashboard key={item.url} path={item.url} /> :
          item.url === '/dashboard' ? <Dashboard key={item.url} path={item.url} /> :
          item.url === '/reports' ? <Reports key={item.url} path={item.url} /> :
          <RoutePanel key={item.url} path={item.url} title={item.label}>
          {text.pending}
        </RoutePanel>)}
        {permits('shop.manage') ? [<Settings key="/settings" path="/settings" />] : []}
        {canManageUsers ? [<Users key="/users" path="/users" />] : []}
        {shopUser ? [<Password key="/password" path="/password" />] : []}
        {canViewCatalog ? [<Catalog key="/catalog" path="/catalog" />, <LowStock key="/stock/low" path="/stock/low" />] : []}
        {canViewParties ? [<Parties key="/parties" path="/parties" />] : []}
        {canViewCatalog ? [<Products key="/products/:id" path="/products/:id" />] : []}
        {canUseExpenses ? [<Expenses key="/expenses" path="/expenses" />] : []}
        {canManagePurchases ? [<Purchases key="/purchases" path="/purchases" />] : []}
        {canSell ? [<Sales key="/sales" path="/sales" />, <Sales key="/sales/:id" path="/sales/:id" />] : []}
        {permits('pos.sell') ? [<Print key="/print/:id" path="/print/:id" />] : []}
        <MorePanel path="/more" name={user.name} links={extraLinks} signOut={signOut} busy={busy} error={error} />
        <RoutePanel default title={text.workspace}>{text.missing}</RoutePanel>
      </Router>}
      {status === 'suspended' && <MorePanel name={user.name} signOut={signOut} busy={busy} error={error} />}
    </main>
  </div>
}

function RoutePanel({ title, children }: {
  title: string; children: ComponentChildren; path?: string; default?: boolean
}) {
  return <section class="route-panel">
    <h2>{title}</h2>
    {typeof children === 'string' ? <Empty>{children}</Empty> : children}
  </section>
}

function MorePanel({ name, links = [], onNavigate, signOut, busy, error }: {
  name: string; links?: { href: string; label: string }[]; onNavigate?: () => void; path?: string
  signOut: () => void; busy: boolean; error: boolean
}) {
  const text = copy.value
  return <section class="route-panel more-panel">
    {!onNavigate && <h2>{text.more}</h2>}
    <div class="more-layout">
      {links.length > 0 && <ul class="more-links">{links.map(link => <li key={link.href}>
        <a href={link.href} onClick={onNavigate}>{link.label}<ChevronRight size={18} aria-hidden="true" /></a>
      </li>)}</ul>}
      <section class="more-account" aria-label={text.account}>
        <small>{text.account}</small>
        <strong>{name}</strong>
        <Button onClick={signOut} disabled={busy}>{text.signOut}</Button>
        {error && <p role="alert">{text.unavailable}</p>}
      </section>
    </div>
  </section>
}
