import type { ShopSettings } from '../../../shared/settings'
import { Money } from '../../components/ui'
import { en } from './en'
import { bn } from './bn'

export function ReceiptPreview({ settings, labels }: { settings: ShopSettings; labels: typeof en }) {
  const text = settings.locale === 'bn' ? bn : en
  const sampleAmount = 12500
  const detailed = settings.invoiceTemplate === 'detailed'
  return <section class="receipt-preview" aria-labelledby="receipt-preview-title">
    <h3 id="receipt-preview-title">{labels.preview}</h3>
    <article class="receipt-paper" data-size={settings.receiptSize} data-template={settings.invoiceTemplate} lang={settings.locale}>
      <header class="receipt-header">
        {settings.invoiceTemplate !== 'compact' && settings.logo && <img src={settings.logo} alt={labels.logo} />}
        <strong>{settings.shopName || text.blankShop}</strong>
        {settings.address && <span>{settings.address}</span>}
        {settings.mobile && <span>{detailed && `${text.mobileReceipt} `}{settings.mobile}</span>}
      </header>
      <div class="receipt-document">
        <span>{text.sample}</span>
        <span><strong>{settings.invoicePrefix || 'INV'}-000123</strong></span>
      </div>
      {detailed && <div class="receipt-line receipt-column-head"><span>{text.item}</span><span>{text.qty}</span><span>{text.total}</span></div>}
      <div class={`receipt-line ${detailed ? '' : 'concise'}`}>
        <span>{detailed ? text.item : `1 × ${text.item}`}</span>
        {detailed && <span>1</span>}
        <Money paisa={sampleAmount} />
      </div>
      <div class="receipt-total"><strong>{text.total}</strong><Money paisa={sampleAmount} /></div>
      {settings.invoiceTemplate !== 'compact' && <div class="receipt-total receipt-paid">
        <span>{text.paid} · {text.paymentMethod}</span><Money paisa={sampleAmount} />
      </div>}
      {settings.invoiceFooter && <footer>{settings.invoiceFooter}</footer>}
    </article>
  </section>
}
