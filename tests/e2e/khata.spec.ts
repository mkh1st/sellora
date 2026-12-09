import { expect, test } from '@playwright/test'

test('records an instant sale, calculates cash change, and opens the saved invoice', async ({ page }, info) => {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
  const name = 'Repair ' + crypto.randomUUID().slice(0, 8)
  await page.getByLabel('Name or note').fill(name)
  await page.getByLabel('Amount', { exact: true }).fill('12.50')
  await page.getByLabel('Received', { exact: true }).fill('20')
  await expect(page.getByText('৳7.50')).toBeVisible()
  await page.getByRole('button', { name: 'Save sale' }).click()
  const row = page.getByRole('link', { name: new RegExp(name) })
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'This month' }).click()
  await expect(row).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('khata.png'), fullPage: true })
  await row.click()
  await expect(page).toHaveURL(/\/sales\/\d+$/)
  await expect(page.locator('.sales-page')).toContainText(name)
})

for (const recovery of ['reload', 'reopening the tab']) {
  test('recovers a committed sale after a lost response and ' + recovery, async ({ page, context }) => {
    await page.goto('http://demo.localhost:5174')
    await page.getByLabel('Email or phone').fill('owner@example.test')
    await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('link', { name: 'Khata', exact: true }).click()
    const name = 'Recovered ' + crypto.randomUUID().slice(0, 8)
    await page.evaluate(() => {
      const original = window.fetch.bind(window)
      window.fetch = async (input, options) => {
        const result = await original(input, options)
        if (input === '/api/sales' && options?.method === 'POST' && result.status === 201) {
          throw new TypeError('Connection dropped after checkout')
        }
        return result
      }
    })
    await page.getByLabel('Name or note').fill(name)
    await page.getByLabel('Amount', { exact: true }).fill('17')
    await page.getByRole('button', { name: 'Save sale' }).click()
    await expect(page.getByRole('button', { name: 'Check sale' })).toBeVisible()
    if (recovery === 'reload') await page.reload()
    else {
      await page.close()
      page = await context.newPage()
      await page.goto('http://demo.localhost:5174/khata')
    }
    await expect(page.getByText('Sale saved.', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(1)
  })
}

test('compresses a receipt photo and retries it independently of the saved sale', async ({ page }, info) => {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
  const photo = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 1600 })
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f2e9d8'
    context.fillRect(0, 0, 1200, 1600)
    context.font = '60px cursive'
    context.fillStyle = '#192939'
    for (const [index, line] of ['Sellora receipt', 'Repair   125.00', 'Parts      50.00', 'Cash received   200.00'].entries()) {
      context.fillText(line, 85, 450 + index * 145)
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const route = '**/api/sales/*/attachments'
  await page.route(route, request => request.abort(), { times: 1 })
  await page.getByLabel('Choose from gallery').setInputFiles({
    name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64'),
  })
  await expect(page.getByAltText('Sale photos')).toBeVisible()
  const name = 'Photo repair ' + crypto.randomUUID().slice(0, 8)
  await page.getByLabel('Name or note').fill(name)
  await page.getByLabel('Amount', { exact: true }).fill('175')
  await page.getByRole('button', { name: 'Save sale' }).click()
  await expect(page.getByText('Sale saved.', { exact: true })).toBeVisible()
  const posted = page.waitForResponse(result => result.url().endsWith('/attachments'))
  await page.getByRole('button', { name: 'Retry photos' }).click()
  const response = await posted
  expect(response.status(), await response.text()).toBe(201)
  const { attachment } = await response.json()
  expect(attachment.bytes).toBeLessThanOrEqual(50 * 1024)
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await expect(page.getByAltText('Sale photos')).toBeVisible()
  await expect.poll(() => page.getByAltText('Sale photos').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await page.screenshot({ path: info.outputPath('sale-photo.png'), fullPage: true })
  await page.getByRole('button', { name: 'Remove photo' }).click()
  await page.getByLabel('Reason for removal').fill('Test remove')
  await page.getByRole('button', { name: 'Remove photo' }).click()
  await expect(page.getByAltText('Sale photos')).toHaveCount(0)
})

test('records the cash balance as customer due, including when received is zero', async ({ page }) => {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
  const customer = 'Khata due ' + crypto.randomUUID().slice(0, 8)
  await page.evaluate(async name => {
    const result = await fetch('/api/parties', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientRef: crypto.randomUUID(), type: 'customer', customerCategory: 'b2c',
        name, mobile: null, address: null, openingDue: 0 }),
    })
    if (result.status !== 201) throw new Error(await result.text())
  }, customer)
  for (const [received, paid, due] of [['100', 10000, 2000], ['0', 0, 12000]] as const) {
    await page.getByLabel('Amount', { exact: true }).fill('120')
    await page.getByLabel('Received', { exact: true }).fill(received)
    await expect(page.getByRole('button', { name: 'Save sale' })).toBeDisabled()
    await page.getByLabel('Search customers').fill(customer)
    await page.getByRole('combobox', { name: 'Customer', exact: true }).selectOption({ label: customer })
    const saved = page.waitForResponse(response =>
      response.url().endsWith('/api/sales') && response.request().method() === 'POST')
    await page.getByLabel('Received', { exact: true }).press('Enter')
    const response = await saved
    expect(response.status()).toBe(201)
    expect(await response.json()).toMatchObject({ sale: { paid, due, customerName: customer } })
  }
})

// A phone camera may append data after the JPEG end marker (motion photo) or exceed 48 MP.
test('accepts phone camera originals and shows no failure while a photo is still uploading', async ({ page }) => {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
  const jpeg = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 8160, height: 6120 })
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f2e9d8'
    context.fillRect(0, 0, 8160, 6120)
    return canvas.toDataURL('image/jpeg', 0.5).split(',')[1]
  })
  await page.getByLabel('Choose from gallery').setInputFiles({
    name: 'camera.jpg', mimeType: 'image/jpeg',
    buffer: Buffer.concat([Buffer.from(jpeg, 'base64'), Buffer.from('motion-photo-trailer')]),
  })
  await expect(page.getByAltText('Sale photos')).toBeVisible()
  const name = 'Camera ' + crypto.randomUUID().slice(0, 8)
  await page.getByLabel('Name or note').fill(name)
  await page.getByLabel('Amount', { exact: true }).fill('10')
  await page.getByRole('button', { name: 'Save sale' }).click()
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await expect(page.getByAltText('Sale photos')).toHaveCount(1)

  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/sales/*/attachments', async route => { await held; await route.continue() })
  await page.getByLabel('Choose from gallery').setInputFiles({
    name: 'second.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg, 'base64'),
  })
  await page.waitForRequest('**/api/sales/*/attachments')
  await expect(page.getByText('Photos could not be saved')).toHaveCount(0)
  release()
  await expect(page.getByAltText('Sale photos')).toHaveCount(2)
})

async function signIn(page: import('@playwright/test').Page, account: string) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill(account + '@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Khata', exact: true }).click()
}

async function addExpense(page: import('@playwright/test').Page, title: string, amount: string) {
  await page.getByRole('button', { name: 'Expenses', exact: true }).click()
  await page.getByLabel('Spent on').fill(title)
  await page.getByLabel('Amount (৳)').fill(amount)
  await page.getByRole('button', { name: 'Save expense' }).click()
}

test('adds an expense in the khata, shows net, and lists it on the expenses page', async ({ page }, info) => {
  await signIn(page, 'owner')
  const title = 'Rickshaw ' + crypto.randomUUID().slice(0, 8)
  await addExpense(page, title, '40.50')
  await expect(page.getByText('Expense saved.', { exact: true })).toBeVisible()
  await expect(page.locator('.khata-list li', { hasText: title })).toContainText('৳40.50')
  const summary = page.getByRole('region', { name: 'Period summary' })
  await expect(summary).toContainText('Net')
  await expect(summary).toContainText('It is not profit')
  await page.getByRole('button', { name: 'This month' }).click()
  await expect(page.locator('.khata-list li', { hasText: title })).toHaveCount(1)
  await expect(summary).toContainText('Cash sales − cash expenses')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('khata-expenses.png'), fullPage: true })
  // A half-typed entry survives a tab switch.
  await page.getByLabel('Spent on').fill('Half typed')
  await page.getByRole('button', { name: 'Sales', exact: true }).click()
  await page.getByRole('button', { name: 'Expenses', exact: true }).click()
  await expect(page.getByLabel('Spent on')).toHaveValue('Half typed')
  await page.getByRole('link', { name: 'Correct or void expenses' }).click()
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
})

test('resolves a lost expense response without saving it twice', async ({ page }) => {
  await signIn(page, 'owner')
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      const result = await original(input, options)
      if (input === '/api/expenses' && options?.method === 'POST' && result.status === 201) {
        throw new TypeError('Connection dropped after saving')
      }
      return result
    }
  })
  const title = 'Lost reply ' + crypto.randomUUID().slice(0, 8)
  await addExpense(page, title, '12')
  await expect(page.getByRole('button', { name: 'Check pending expense' })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Expenses', exact: true }).click()
  await expect(page.locator('.khata-list li', { hasText: title })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Check pending expense' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save expense' })).toBeEnabled()
})

test('a salesman adds expenses and sees only their own, with no net', async ({ page, browser }, info) => {
  const ownerPage = await (await browser.newContext()).newPage()
  await signIn(ownerPage, 'owner')
  const secret = 'Owner rent ' + crypto.randomUUID().slice(0, 8)
  await addExpense(ownerPage, secret, '900')
  await expect(ownerPage.getByText('Expense saved.', { exact: true })).toBeVisible()
  await ownerPage.context().close()

  await signIn(page, 'sales')
  const title = 'Tea ' + crypto.randomUUID().slice(0, 8)
  await addExpense(page, title, '15')
  await expect(page.locator('.khata-list li', { hasText: title })).toHaveCount(1)
  await expect(page.getByText(secret)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'This month' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Period summary' })).not.toContainText('Net')
  await expect(page.getByRole('link', { name: 'Correct or void expenses' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('khata-salesman.png'), fullPage: true })
})
