import { expect, test, type Page } from '@playwright/test'

async function openProducts(page: Page) {
  await page.goto('http://demo.localhost:5174')
  await page.getByLabel('Email or phone').fill('owner@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('link', { name: 'Products', exact: true }).click()
}

test('creates, edits and archives a product with a default variant and opening stock', async ({ page }) => {
  await openProducts(page)
  const name = 'Round pipe ' + crypto.randomUUID().slice(0, 8)
  const category = 'Pipe fittings ' + crypto.randomUUID().slice(0, 8)
  await page.getByRole('link', { name: 'Add product' }).click()
  await page.getByLabel('Product name').fill(name)
  await page.getByRole('button', { name: 'Quick add Category', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill(category)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Category', exact: true }).locator('option:checked')).toHaveText(category)
  await expect(page.getByRole('combobox', { name: 'Sale unit', exact: true }).locator('option:checked')).toHaveText('Piece')
  await page.getByRole('combobox', { name: 'Purchase unit', exact: true }).selectOption({ label: 'Box' })
  await page.getByLabel('Sale units per purchase unit').fill('3')
  await page.getByLabel('Purchase price per purchase unit (৳)').fill('1')
  await expect(page.getByText('Purchase cost per sale unit').locator('..')).toContainText('৳0.33')
  await page.getByLabel('Sale price (৳)').fill('2.50')
  await page.getByLabel('Low-stock quantity').fill('1.25')
  await page.getByLabel('Opening quantity').fill('3')
  await page.getByRole('button', { name: 'Fill opening value from purchase price' }).click()
  await expect(page.getByLabel('Total opening value (৳)')).toHaveValue('1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Save product' }).click()
  const row = page.getByRole('link', { name, exact: true })
  await row.click()
  await expect(page.getByText('Current stock 3')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Default' })).toHaveCount(1)
  await page.getByLabel('Sale price (৳)').fill('2.75')
  await page.getByRole('button', { name: 'Save product' }).click()
  await row.click()
  await expect(page.getByLabel('Sale price (৳)')).toHaveValue('2.75')
  await expect(page.getByText('Current stock 3')).toBeVisible()
  await page.getByRole('button', { name: 'Archive product' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive product' }).click()
  await expect(row.locator('..')).toContainText('Archived')
})

test('finds a low-stock product, accepts a keyboard barcode and saves a price inline', async ({ page }, testInfo) => {
  await openProducts(page)
  const code = 'SCAN-' + crypto.randomUUID().slice(0, 8)
  const name = 'Search fitting ' + code.slice(-8)
  await page.getByRole('link', { name: 'Add product' }).click()
  await page.getByLabel('Product name').fill(name)
  await page.getByLabel('Barcode', { exact: true }).fill(code)
  await page.getByLabel('Sale price (৳)').fill('2.50')
  await page.getByRole('button', { name: 'Save product' }).click()
  const search = page.getByRole('searchbox', { name: 'Search by name or barcode' })
  await search.fill(name)
  await page.getByLabel('Low stock only').check()
  const product = page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) })
  await expect(product).toContainText('In stock')
  await search.fill('missing-' + code)
  await expect(product).toHaveCount(0)
  await page.getByRole('button', { name: 'Scan barcode' }).click()
  await page.getByRole('dialog').getByLabel('Barcode', { exact: true }).fill(code)
  await page.getByRole('dialog').getByLabel('Barcode', { exact: true }).press('Enter')
  await expect(search).toHaveValue(code)
  await product.getByRole('button', { name: /Edit price/ }).click()
  await product.getByLabel('Sale price (৳)').fill('3.75')
  await product.getByRole('button', { name: 'Save price' }).click()
  await expect(product).toContainText('3.75')
  await page.reload()
  await search.fill(code)
  await expect(product).toContainText('3.75')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('product-list.png'), fullPage: true })
})

test('uses a detected barcode and releases the camera stream', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'BarcodeDetector', {
      value: class {
        static async getSupportedFormats() { return ['code_128'] }
        async detect() { return [{ rawValue: 'CAMERA-123' }] }
      },
      configurable: true,
    })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const canvas = document.createElement('canvas')
      const stream = canvas.captureStream()
      canvas.getContext('2d')!.fillRect(0, 0, 10, 10)
      const track = stream.getVideoTracks()[0]
      const stop = track.stop.bind(track)
      track.stop = () => {
        stop()
        document.documentElement.dataset.cameraReleased = track.readyState
      }
      return stream
    } })
  })
  await openProducts(page)
  await page.getByRole('button', { name: 'Scan barcode' }).click()
  await page.getByRole('button', { name: 'Start camera' }).click()
  await expect(page.getByRole('searchbox')).toHaveValue('CAMERA-123')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-camera-released', 'ended')
})

test('generates priced variants from catalog values', async ({ page }) => {
  await openProducts(page)
  const name = 'Adapter ' + crypto.randomUUID().slice(0, 8)
  const labels = await page.evaluate(async (suffix) => {
    async function add(type: string, name: string, parentId?: number) {
      const response = await fetch('/api/catalog', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, name, parentId, clientRef: crypto.randomUUID() }),
      })
      if (!response.ok) throw new Error('Catalog setup failed')
      return (await response.json() as { item: { id: number; name: string } }).item
    }
    const finish = await add('attribute', 'Finish ' + suffix)
    const values = await Promise.all([add('attribute_value', 'Matte ' + suffix, finish.id),
      add('attribute_value', 'Gloss ' + suffix, finish.id)])
    return values.map(value => value.name)
  }, name.slice(-8))
  await page.getByRole('link', { name: 'Add product' }).click()
  await page.getByLabel('Product name').fill(name)
  await page.getByLabel('Sale price (৳)').fill('4')
  await page.getByText('Choose attribute values', { exact: true }).click()
  for (const label of labels) await page.getByRole('checkbox', { name: label }).check()
  await page.getByRole('button', { name: 'Generate variants' }).click()
  await expect(page.getByLabel('Sale price (৳)')).toHaveCount(2)
  const renamed = 'Gloss finish ' + name.slice(-8)
  await page.getByLabel('Variant name').last().fill(renamed)
  await page.getByLabel('Sale price (৳)').last().fill('4.25')
  await page.getByRole('button', { name: 'Save product' }).click()
  await page.getByRole('link', { name, exact: true }).click()
  await expect(page.getByRole('heading', { name: labels[1], exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible()
  await expect(page.getByLabel('Sale price (৳)').last()).toHaveValue('4.25')
})

test('recovers a committed opening stock save after the response is lost', async ({ page }) => {
  await openProducts(page)
  const name = 'Recovered stock ' + crypto.randomUUID().slice(0, 8)
  await page.getByRole('link', { name: 'Add product' }).click()
  await page.evaluate(() => {
    const realFetch = window.fetch
    window.fetch = async (input, init) => {
      const response = await realFetch(input, init)
      if (input === '/api/products' && init?.method === 'POST' && response.ok) {
        await response.clone().arrayBuffer()
        throw new TypeError('Simulated lost response')
      }
      return response
    }
  })
  await page.getByLabel('Product name').fill(name)
  await page.getByLabel('Sale price (৳)').fill('5')
  await page.getByLabel('Opening quantity').fill('2.5')
  await page.getByRole('button', { name: 'Save product' }).click()
  await expect(page.getByRole('button', { name: 'Check pending save' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Save product' })).toBeDisabled()
  await page.getByRole('button', { name: 'Check pending save' }).click()
  const row = page.getByRole('link', { name, exact: true })
  await expect(row).toHaveCount(1)
  await row.click()
  await expect(page.getByText('Current stock 2.5')).toBeVisible()
})

test('can safely cancel a missing attempt and create the revised product', async ({ page }) => {
  await openProducts(page)
  await page.getByRole('link', { name: 'Add product' }).click()
  await page.evaluate(() => {
    const realFetch = window.fetch
    window.fetch = (input, init) => {
      if (input === '/api/products' && init?.method === 'POST') {
        window.fetch = realFetch
        return Promise.reject(new TypeError('Simulated disconnected request'))
      }
      return realFetch(input, init)
    }
  })
  await page.getByLabel('Product name').fill('Aborted opening')
  await page.getByLabel('Sale price (৳)').fill('3')
  await page.getByRole('button', { name: 'Save product' }).click()
  await page.getByRole('button', { name: 'Check pending save' }).click()
  await page.getByRole('button', { name: 'Cancel pending save' }).click()
  await expect(page.getByText('Pending save cancelled.')).toBeVisible()
  const revised = 'Revised product ' + crypto.randomUUID().slice(0, 8)
  await page.getByLabel('Product name').fill(revised)
  await page.getByRole('button', { name: 'Save product' }).click()
  await expect(page.getByRole('link', { name: revised, exact: true })).toBeVisible()
})
