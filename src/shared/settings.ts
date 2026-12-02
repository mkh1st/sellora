import * as v from 'valibot'
import { validLogo } from './logo'

const text = (limit: number) => v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(limit))
const locale = v.picklist(['bn', 'en'])
export const receiptSizes = ['58mm', '80mm', 'A4'] as const
export const invoiceTemplates = ['classic', 'compact', 'detailed'] as const

const fields = {
  shopName: text(120),
  logo: v.nullable(v.pipe(v.string(), v.check(validLogo))),
  address: v.nullable(text(300)),
  mobile: v.nullable(v.pipe(text(30), v.regex(/^\+?[0-9][0-9 ()-]*[0-9]$/))),
  receiptSize: v.picklist(receiptSizes),
  invoiceTemplate: v.picklist(invoiceTemplates),
  invoicePrefix: v.pipe(text(16), v.regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/)),
  invoiceFooter: v.nullable(text(300)),
  timezone: v.pipe(text(80), v.regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/), v.check(value => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value })
      return true
    } catch {
      return false
    }
  })),
  locale,
  allowNegativeStock: v.boolean(),
}

export const settingsSchema = v.strictObject(fields)
export const settingsPatchSchema = v.pipe(v.partial(settingsSchema), v.check(value => Object.keys(value).length > 0))
export type ShopSettings = v.InferOutput<typeof settingsSchema>
