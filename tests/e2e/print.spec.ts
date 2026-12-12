import { expect, test } from '@playwright/test'

test('renders 80mm classic, 58mm compact, A4 detailed receipts and handles missing invoices', async ({ page }, testInfo) => {
  const slug = `print-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`
  const owner = `owner-${slug}@example.test`
  const password = 'local-ui-fixture-only'

  // Create an isolated shop tenant so mobile & desktop projects never race on settings
  await page.goto('http://admin.localhost:5174/')
  await page.getByLabel('Email or phone').fill('admin@example.test')
  await page.getByLabel('Password', { exact: true }).fill('inventory-local-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Subscription overview' })).toBeVisible()

  const tenantStatus = await page.evaluate(async fixture => (await fetch('/api/admin/tenants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fixture),
  })).status, {
    shopName: 'Crescent Traders',
    subdomain: slug,
    planType: 'monthly',
    subscriptionEnd: '2099-12-01',
    adminName: 'Print Tester',
    adminLogin: owner,
    adminPassword: password,
  })
  expect(tenantStatus).toBe(201)

  // Sign in to the new shop
  await page.goto(`http://${slug}.localhost:5174/`)
  await page.getByLabel('Email or phone').fill(owner)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()

  // Seed shop logo/address/mobile/footer, customer with opening due, product, and a discounted sale with due
  const seeded = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 32
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#176745'
    ctx.fillRect(0, 0, 64, 32)
    const logo = canvas.toDataURL('image/webp')

    const settingsRes = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: '42 Station Road, Dhaka',
        mobile: '+8801711223344',
        invoiceFooter: 'Thank you for shopping with us',
        logo,
        locale: 'en',
      }),
    })
    if (!settingsRes.ok) throw new Error(await settingsRes.text())

    const unitsRes = await fetch('/api/catalog?type=unit')
    if (!unitsRes.ok) throw new Error(await unitsRes.text())
    const { items: units } = await unitsRes.json() as { items: { id: number; name: string }[] }
    const pcs = units.find(u => u.name === 'pcs') ?? units[0]

    const partyRes = await fetch('/api/parties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'customer',
        customerCategory: 'b2c',
        name: 'Rahim Uddin',
        mobile: '+8801812345678',
        address: '15 Lake View, Mirpur',
        openingDue: 5000, // ৳50.00 previous due
        clientRef: crypto.randomUUID(),
      }),
    })
    if (!partyRes.ok) throw new Error(await partyRes.text())
    const { party } = await partyRes.json() as { party: { id: number } }

    const productRes = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Basmati Rice Premium',
        clientRef: crypto.randomUUID(),
        saleUnitId: pcs.id,
        unitRate: 1000,
        variants: [{ salePrice: 12000, openingStock: 20000, openingValue: 180000 }],
      }),
    })
    if (!productRes.ok) throw new Error(await productRes.text())
    const { product } = await productRes.json() as { product: { variants: { id: number }[] } }

    // 2 pcs * 120.00 = 240.00 subtotal, 20.00 discount = 220.00 total, 150.00 paid, 70.00 due
    // Previous due = 50.00 -> Current due = 120.00
    const saleRes = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRef: crypto.randomUUID(),
        customerId: party.id,
        lines: [{ variantId: product.variants[0].id, quantity: 2000, unitPrice: 12000 }],
        discount: 2000,
        subtotal: 24000,
        total: 22000,
        paid: 15000,
        due: 7000,
        paymentMethod: 'cash',
        note: 'Deliver by evening',
      }),
    })
    if (!saleRes.ok) throw new Error(await saleRes.text())
    const { sale } = await saleRes.json() as { sale: { id: number; invoiceNo: number } }
    return { saleId: sale.id, invoiceNo: sale.invoiceNo }
  })

  // 1. Default 80mm + classic template
  await page.goto(`http://${slug}.localhost:5174/print/${seeded.saleId}`)
  const paper = page.locator('.print-receipt')
  await expect(paper).toBeVisible()
  await expect(paper).toHaveAttribute('data-size', '80mm')
  await expect(paper).toHaveAttribute('data-template', 'classic')

  await expect(paper.getByRole('img', { name: 'Shop logo' })).toBeVisible()
  await expect(paper).toContainText('Crescent Traders')
  await expect(paper).toContainText('42 Station Road, Dhaka')
  await expect(paper).toContainText('+8801711223344')
  await expect(paper).toContainText(`INV-${String(seeded.invoiceNo).padStart(6, '0')}`)
  await expect(paper).toContainText('Basmati Rice Premium')
  await expect(paper).toContainText('2 pcs')
  await expect(paper).toContainText('৳240.00')
  await expect(paper).toContainText('৳20.00')
  await expect(paper).toContainText('৳220.00')
  await expect(paper).toContainText('৳150.00')
  await expect(paper).toContainText('Cash')
  await expect(paper).toContainText('৳70.00')
  await expect(paper).toContainText('৳50.00')
  await expect(paper).toContainText('৳120.00')
  await expect(paper).toContainText('Thank you for shopping with us')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Verify Print button invokes window.print() and Back link exists
  await page.evaluate(() => {
    window.print = () => { document.documentElement.dataset.printed = 'true' }
  })
  await page.getByRole('button', { name: 'Print', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-printed', 'true')
  await expect(page.getByRole('link', { name: 'Back to POS', exact: true })).toHaveAttribute('href', '/pos')

  // Verify @media print hides app chrome, keeps receipt visible, and exposes valid CSS @page dimensions
  const pageRuleSizes = await page.evaluate(() => {
    const out: Record<string, string> = {}
    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList
      try { rules = sheet.cssRules } catch { continue }
      for (const rule of rules) {
        if (rule instanceof CSSPageRule) {
          out[rule.selectorText] = rule.style.getPropertyValue('size')
        }
      }
    }
    return out
  })
  expect(pageRuleSizes['receipt-58mm']).toBe('58mm 297mm')
  expect(pageRuleSizes['receipt-80mm']).toBe('80mm 297mm')
  expect(pageRuleSizes['receipt-a4']).toBe('a4')

  function pdfPageSizePt(buf: Buffer) {
    const matches = [...buf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)]
    if (!matches.length) throw new Error('Missing PDF MediaBox')
    const sizes = matches.map(m => ({ widthPt: Number(m[3]) - Number(m[1]), heightPt: Number(m[4]) - Number(m[2]) }))
    if (sizes.some(s => Math.abs(s.widthPt - sizes[0].widthPt) > 1)) {
      throw new Error('Inconsistent PDF MediaBox widths: ' + JSON.stringify(sizes))
    }
    return sizes[0]
  }

  const mmToPt = (mm: number) => mm * 72 / 25.4
  const pdf80 = pdfPageSizePt(await page.pdf({ preferCSSPageSize: true }))
  expect(pdf80.widthPt).toBeGreaterThan(mmToPt(78))
  expect(pdf80.widthPt).toBeLessThan(mmToPt(82))

  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.top-bar')).toBeHidden()
  await expect(page.locator('.sidebar')).toBeHidden()
  await expect(page.locator('.account-action')).toBeHidden()
  await expect(page.locator('.print-controls')).toBeHidden()
  await expect(paper).toBeVisible()
  await page.emulateMedia({ media: 'screen' })

  // 2. Edit shop settings, customer info, and post due payment AFTER sale; reprint MUST stay immutable
  const mutateShopStatus = await page.evaluate(async () => (await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: 'Changed Name Later',
      invoicePrefix: 'CHG',
      receiptSize: '58mm',
      invoiceTemplate: 'compact',
      invoiceFooter: 'Different footer',
    }),
  })).status)
  expect(mutateShopStatus).toBe(200)

  await page.reload()
  await expect(paper).toHaveAttribute('data-size', '80mm')
  await expect(paper).toHaveAttribute('data-template', 'classic')
  await expect(paper).toContainText('Crescent Traders')
  await expect(paper).toContainText(`INV-${String(seeded.invoiceNo).padStart(6, '0')}`)
  await expect(paper).not.toContainText('Changed Name Later')
  await expect(paper).toContainText('৳50.00')
  await expect(paper).toContainText('৳120.00')

  // 3. Switch size & template interactively to 58mm + compact and verify layout + PDF page size
  await page.getByLabel('Paper size').selectOption('58mm')
  await page.getByLabel('Template').selectOption('compact')
  await expect(paper).toHaveAttribute('data-size', '58mm')
  await expect(paper).toHaveAttribute('data-template', 'compact')
  await expect(paper.getByRole('img', { name: 'Shop logo' })).toBeVisible()
  await expect(paper).toContainText('2 × Basmati Rice Premium')
  await expect(paper).toContainText('৳220.00')
  const pdf58 = pdfPageSizePt(await page.pdf({ preferCSSPageSize: true }))
  expect(pdf58.widthPt).toBeGreaterThan(mmToPt(56))
  expect(pdf58.widthPt).toBeLessThan(mmToPt(60))
  const compactMetrics = await paper.evaluate(el => {
    const style = getComputedStyle(el)
    return {
      width: el.getBoundingClientRect().width,
      overflow: el.scrollWidth > el.clientWidth,
      fontSize: parseFloat(style.fontSize),
    }
  })
  expect(compactMetrics.width).toBeLessThanOrEqual(225)
  expect(compactMetrics.overflow).toBe(false)
  expect(compactMetrics.fontSize).toBeGreaterThanOrEqual(11)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // 4. Switch size & template interactively to A4 + detailed and verify layout + PDF page size
  await page.getByLabel('Paper size').selectOption('A4')
  await page.getByLabel('Template').selectOption('detailed')
  await expect(paper).toHaveAttribute('data-size', 'A4')
  await expect(paper).toHaveAttribute('data-template', 'detailed')
  await expect(paper.getByRole('img', { name: 'Shop logo' })).toBeVisible()
  await expect(paper).toContainText('Rahim Uddin')
  await expect(paper).toContainText('+8801812345678')
  await expect(paper).toContainText('15 Lake View, Mirpur')
  await expect(paper).toContainText('Previous due')
  await expect(paper).toContainText('৳50.00')
  await expect(paper).toContainText('Current due')
  await expect(paper).toContainText('৳120.00')
  await expect(paper).toContainText('Deliver by evening')
  const pdfA4 = pdfPageSizePt(await page.pdf({ preferCSSPageSize: true }))
  expect(pdfA4.widthPt).toBeGreaterThan(mmToPt(208))
  expect(pdfA4.widthPt).toBeLessThan(mmToPt(212))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // Restore shop settings to 80mm + classic
  const restorePatch = await page.evaluate(async () => (await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ receiptSize: '80mm', invoiceTemplate: 'classic' }),
  })).status)
  expect(restorePatch).toBe(200)

  // 4. Non-existent and invalid invoice IDs render friendly not-found without crashing
  await page.goto(`http://${slug}.localhost:5174/print/999999`)
  await expect(page.getByRole('alert')).toContainText('Invoice not found.')
  await expect(page.getByRole('link', { name: 'Back to POS', exact: true })).toBeVisible()

  await page.goto(`http://${slug}.localhost:5174/print/not-an-id`)
  await expect(page.getByRole('alert')).toContainText('Invoice not found.')

  // 5. Void status display check via intercepted response
  const voidPayload = await page.evaluate(async id => {
    const res = await fetch(`/api/sales/${id}`)
    const payload = await res.json() as { sale: Record<string, unknown>; receipt: Record<string, unknown> }
    payload.sale.status = 'void'
    payload.sale.voidReason = 'Customer cancelled'
    return payload
  }, seeded.saleId)
  await page.route(`**/api/sales/${seeded.saleId}`, route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(voidPayload),
  }), { times: 1 })
  await page.goto(`http://${slug}.localhost:5174/print/${seeded.saleId}`)
  await expect(paper.locator('.print-void')).toContainText('VOID')
  await expect(paper.locator('.print-void')).toContainText('Customer cancelled')
})
