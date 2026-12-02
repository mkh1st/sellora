const platform = ['tenant.manage', 'subscription.manage'] as const
const administration = ['shop.manage', 'user.manage'] as const
const sales = ['catalog.view', 'pos.sell', 'pos.changePrice', 'customer.add', 'due.collect', 'expense.add', 'reports.ownToday'] as const
const operations = ['catalog.manage', 'purchase.manage', 'customer.manage', 'supplier.manage', 'supplier.pay', 'stock.adjust', 'pos.void', 'expense.view', 'reports.view', 'cost.view'] as const

export type Permission = typeof platform[number] | typeof administration[number] | typeof sales[number] | typeof operations[number]

const permissions = {
  super_admin: new Set<Permission>(platform),
  shop_admin: new Set<Permission>([...administration, ...sales, ...operations]),
  manager: new Set<Permission>([...sales, ...operations]),
  salesman: new Set<Permission>(sales),
}

export function hasPermission(role: string, permission: Permission) {
  return Object.hasOwn(permissions, role) && permissions[role as keyof typeof permissions].has(permission)
}
