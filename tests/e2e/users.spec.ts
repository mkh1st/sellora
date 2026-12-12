import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function signIn(page: Page, login: string, password: string) {
  await page.getByLabel('Email or phone').fill(login)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation')).toBeVisible()
}

test('staff creation, password reset revocation and self-service password change', async ({ page, browser }, testInfo) => {
  const origin = 'http://demo.localhost:5174'
  const login = `staff-${crypto.randomUUID().slice(0, 8)}@example.test`
  const initial = 'first-staff-fixture-only'
  const reset = 'reset-staff-fixture-only'
  const changed = 'changed-staff-fixture-only'
  await page.goto(origin)
  await signIn(page, 'owner@example.test', 'inventory-local-only')
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Staff' }).click()
  await page.getByRole('button', { name: 'Add staff' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Name').fill('Harbor Cashier')
  await sheet.getByLabel('Email or phone').fill(login)
  await sheet.getByLabel('Role').selectOption('salesman')
  await sheet.getByLabel('New password').fill(initial)
  await sheet.getByRole('button', { name: 'Add staff' }).click()
  const row = page.getByRole('button', { name: new RegExp(login.replaceAll('.', '\\.')) })
  await expect(row).toBeVisible()

  const staffContext = await browser.newContext({ viewport: testInfo.project.use.viewport })
  try {
    const staff = await staffContext.newPage()
    await staff.goto(origin)
    await signIn(staff, login, initial)
    if (await staff.getByRole('button', { name: 'More', exact: true }).isVisible()) {
      await staff.getByRole('button', { name: 'More', exact: true }).click()
    }
    await expect(staff.getByRole('link', { name: 'Staff' })).toHaveCount(0)
    await expect(staff.getByRole('link', { name: 'Change password' })).toBeVisible()

    await row.click()
    await sheet.getByRole('button', { name: 'Reset password' }).click()
    await sheet.getByLabel('New password').fill(reset)
    await sheet.getByRole('button', { name: 'Reset password' }).click()
    await expect(page.getByText('Password reset. Existing sessions ended.')).toBeVisible()
    await staff.reload()
    await expect(staff.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await signIn(staff, login, reset)

    if (await staff.getByRole('button', { name: 'More', exact: true }).isVisible()) {
      await staff.getByRole('button', { name: 'More', exact: true }).click()
    }
    await staff.getByRole('link', { name: 'Change password' }).click()
    await staff.getByLabel('Current password').fill('incorrect-fixture-password')
    await staff.getByLabel('New password').fill(changed)
    await staff.getByRole('button', { name: 'Change password' }).click()
    await expect(staff.getByRole('alert')).toHaveText('The current password is incorrect.')
    await expect(staff.getByRole('navigation')).toBeVisible()
    await staff.getByLabel('Current password').fill(reset)
    await staff.getByRole('button', { name: 'Change password' }).click()
    await expect(staff.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await signIn(staff, login, changed)

    await row.click()
    await sheet.getByLabel('Name').fill('Harbor Senior Cashier')
    await sheet.getByLabel('Role').selectOption('manager')
    await sheet.getByLabel('Active account').uncheck()
    const saved = page.waitForRequest(request => request.method() === 'PATCH' && request.url().includes('/api/users/'))
    await sheet.getByRole('button', { name: 'Save changes' }).click()
    expect((await saved).postDataJSON()).toEqual({ name: 'Harbor Senior Cashier', role: 'manager', isActive: false })
    await expect(row).toContainText('Harbor Senior Cashier')
    await expect(row).toContainText('Inactive')
    await staff.reload()
    await expect(staff.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  } finally {
    await staffContext.close()
  }
})
