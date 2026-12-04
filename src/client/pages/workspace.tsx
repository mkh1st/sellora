import { lazy, Router, useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'
import { ChartNoAxesColumn, House, Menu, Package, ShoppingCart, Store } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { hasPermission } from '../../shared/roles'
import { Button, Empty, ListRow } from '../components/ui'
import { api } from '../lib/api'
import { copy } from '../lib/i18n'
import { subscription } from '../lib/store'
import type { SessionUser } from '../lib/store'

const Shops = lazy(() => import('./admin/shops'))
const AdminDashboard = lazy(() => import('./admin/dashboard'))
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

export default function Workspace({ user, signOut, busy, error }: {
  user: SessionUser; signOut: () => void; busy: boolean; error: boolean
}) {
  const text = copy.value
  const { path } = useLocation()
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
    ...(permits('reports.view') ? [{ url: '/reports', label: text.reports, icon: ChartNoAxesColumn }] : []),
    ...(permits('tenant.manage') ? [{ url: '/shops', label: text.shops, icon: Store }] : []),
    { url: '/more', label: text.more, icon: Menu },
  ]
  const selected = items.findIndex(item => item.url === (path === '/' ? '/dashboard' : path))
  const warning = status === 'suspended' ? text.suspended : status === 'read-only' ? text.readOnly :
    status?.startsWith('grace;') ? text.grace(status.slice(6)) : null

  return <div class="workspace">
    {status !== 'suspended' && <aside class="sidebar">
      <nav aria-label={text.navigation} style={{ '--nav-index': selected, '--nav-count': items.length }}>
        <span class="nav-pill" hidden={selected < 0} aria-hidden="true" />
        {items.map(({ url, label, icon: Icon }, index) =>
          <a key={url} href={url} aria-current={index === selected ? 'page' : undefined} class={url === '/pos' ? 'sell' : undefined}>
            <Icon size={19} aria-hidden="true" /><span>{label}</span>
          </a>)}
      </nav>
    </aside>}
    <main class="workspace-content">
      {warning && <p class="subscription" role="status">{warning}</p>}
      {status !== 'suspended' && <Router>
        {permits('tenant.manage') ? <AdminDashboard path="/" /> : <ShopDashboard path="/" showLowStock={canViewCatalog} />}
        {items.map(item => item.url === '/shops' ? <Shops key={item.url} path={item.url} /> :
          item.url === '/products' ? <Products key={item.url} path={item.url} /> :
          item.url === '/pos' ? <Pos key={item.url} path={item.url} /> :
          item.url === '/dashboard' && permits('tenant.manage') ? <AdminDashboard key={item.url} path={item.url} /> :
          item.url === '/dashboard' ? <ShopDashboard key={item.url} path={item.url} showLowStock={canViewCatalog} /> :
          item.url === '/more' ? <MorePanel key={item.url} path={item.url} name={user.name} showSettings={permits('shop.manage')}
            showStaff={canManageUsers} showPassword={shopUser} showCatalog={canViewCatalog} showParties={canViewParties}
            showExpenses={canUseExpenses} showPurchases={canManagePurchases} showSales={canSell} /> :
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
        {canSell ? [<Sales key="/sales" path="/sales" />] : []}
        {permits('pos.sell') ? [<Print key="/print/:id" path="/print/:id" />] : []}
        <RoutePanel default title={text.workspace}>{text.missing}</RoutePanel>
      </Router>}
      <div class="account-action">
        <Button onClick={signOut} disabled={busy}>{text.signOut}</Button>
        {error && <p role="alert">{text.unavailable}</p>}
      </div>
    </main>
  </div>
}

function ShopDashboard({ showLowStock }: { showLowStock: boolean; path?: string }) {
  const text = copy.value
  const [lowCount, setLowCount] = useState<number>()

  useEffect(() => {
    if (!showLowStock) return
    const controller = new AbortController()
    void api<{ count: number }>('/stock/low', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setLowCount(result.count) })
      .catch(() => {})
    return () => controller.abort()
  }, [showLowStock])

  return <section class="route-panel">
    <h2>{text.home}</h2>
    {showLowStock && lowCount !== undefined && <ul class="account-list">
      <li><a class="button" href="/stock/low" data-testid="low-stock-badge">{text.lowStockCount(lowCount)}</a></li>
    </ul>}
    <Empty>{text.ready}</Empty>
  </section>
}

function RoutePanel({ title, children }: {
  title: string; children: ComponentChildren; path?: string; default?: boolean
}) {
  return <section class="route-panel">
    <h2>{title}</h2>
    {typeof children === 'string' ? <Empty>{children}</Empty> : children}
  </section>
}

function MorePanel({ name, showSettings, showStaff, showPassword, showCatalog, showParties, showExpenses, showPurchases, showSales }: {
  name: string; showSettings: boolean; showStaff: boolean; showPassword: boolean; showCatalog: boolean
  showParties: boolean; showExpenses: boolean; showPurchases: boolean; showSales: boolean; path?: string
}) {
  const text = copy.value
  return <section class="route-panel">
    <h2>{text.more}</h2>
    <ul class="account-list">
      <ListRow>{text.account}<strong>{name}</strong></ListRow>
      {showSales && <li><a class="button" href="/sales">{text.sales}</a></li>}
      {showSettings && <li><a class="button" href="/settings">{text.shopSettings}</a></li>}
      {showStaff && <li><a class="button" href="/users">{text.staff}</a></li>}
      {showCatalog && <li><a class="button" href="/catalog">{text.catalog}</a></li>}
      {showCatalog && <li><a class="button" href="/stock/low">{text.lowStock}</a></li>}
      {showParties && <li><a class="button" href="/parties">{text.parties}</a></li>}
      {showExpenses && <li><a class="button" href="/expenses">{text.expenses}</a></li>}
      {showPurchases && <li><a class="button" href="/purchases">{text.purchases}</a></li>}
      {showPassword && <li><a class="button" href="/password">{text.changePassword}</a></li>}
    </ul>
  </section>
}
