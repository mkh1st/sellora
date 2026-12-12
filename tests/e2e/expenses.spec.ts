import { expect, test, type Page } from '@playwright/test'

async function openExpenses(page: Page, account = 'owner') {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill(account + '@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (await page.getByRole('button', { name: 'More', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'More', exact: true }).click()
  }
  await page.getByRole('link', { name: 'Expenses', exact: true }).click()
}

test('record, correct and void an expense with its original history visible', async ({ page }) => {
  await openExpenses(page)
  const title = 'Delivery ' + crypto.randomUUID().slice(0, 8)
  const form = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Add expense', exact: true }).click()
  await form.getByLabel('Title', { exact: true }).fill(title)
  await form.getByLabel('Category', { exact: true }).fill('Transport')
  await form.getByLabel('Amount (৳)').fill('25.05')
  await form.getByRole('button', { name: 'Save expense' }).click()
  const original = page.getByRole('listitem').filter({ hasText: title }).filter({ hasText: '৳25.05' })
  await expect(original).toBeVisible()
  await original.getByRole('button', { name: 'Correct' }).click()
  await form.getByLabel('Amount (৳)').fill('20.01')
  await form.getByLabel('Reason').fill('Receipt amount')
  await form.getByRole('button', { name: 'Save correction' }).click()
  await expect(original.getByText('Voided')).toBeVisible()
  const replacement = page.getByRole('listitem').filter({ hasText: title }).filter({ hasText: '৳20.01' })
  await replacement.getByRole('button', { name: 'Void expense' }).click()
  await form.getByLabel('Reason').fill('Duplicate charge')
  await form.getByRole('button', { name: 'Confirm void' }).click()
  await expect(replacement.getByText('Voided')).toBeVisible()
  await page.getByRole('button', { name: 'Month', exact: true }).click()
  await expect(replacement).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('salesman recovers their own saved expense after reload without access to history', async ({ page }) => {
  await openExpenses(page, 'sales')
  await expect(page.getByText('Period total')).toHaveCount(0)
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      const response = await fetch(input, options)
      if (input === '/api/expenses' && options?.method === 'POST' && response.ok) {
        window.fetch = fetch
        throw new TypeError('Expense response lost')
      }
      return response
    }
  })
  await page.getByRole('button', { name: 'Add expense', exact: true }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Title', { exact: true }).fill('Counter supplies')
  await form.getByLabel('Category', { exact: true }).fill('Supplies')
  await form.getByLabel('Amount (৳)').fill('15.03')
  await form.getByRole('button', { name: 'Save expense' }).click()
  await expect(form.getByText('Check whether this expense was saved.')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Check pending expense' }).click()
  await expect(page.getByText('Expense saved.')).toBeVisible()
  await expect(page.getByText('Counter supplies')).toHaveCount(0)
})

test('discarding an uncertain expense prevents the same request from saving later', async ({ page }) => {
  await openExpenses(page)
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      if (input === '/api/expenses' && options?.method === 'POST') {
        window.fetch = fetch
        throw new TypeError('Expense request delayed')
      }
      return fetch(input, options)
    }
  })
  await page.getByRole('button', { name: 'Add expense', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Delayed purchase')
  await dialog.getByLabel('Category', { exact: true }).fill('Supplies')
  await dialog.getByLabel('Amount (৳)').fill('10.25')
  await dialog.getByRole('button', { name: 'Save expense' }).click()
  await dialog.getByRole('button', { name: 'Check pending expense' }).click()
  const ref = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.startsWith('sellora:expense:'))!
    return JSON.parse(localStorage.getItem(key)!).ref as string
  })
  await dialog.getByRole('button', { name: 'Discard pending expense' }).click()
  await expect(page.getByText('Pending expense discarded.')).toBeVisible()
  expect(await page.evaluate(async clientRef => (await fetch('/api/expenses', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientRef, title: 'Delayed purchase', category: 'Supplies', amount: 1025, paymentMethod: 'cash' }),
  })).status, ref)).toBe(409)
  await expect(page.getByRole('button', { name: 'Add expense', exact: true })).toBeEnabled()
})
