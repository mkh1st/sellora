import { language } from '../../lib/i18n'
import { ApiError } from '../../lib/api'

const en = {
  title: 'Catalog', category: 'Categories', brand: 'Brands', unit: 'Units', attribute: 'Attributes',
  name: 'Name', valueName: 'Value name', add: 'Add', addValue: 'Add value', values: 'Values',
  rename: 'Rename', delete: 'Delete', confirmDelete: 'Delete catalog item?', save: 'Save', cancel: 'Cancel',
  empty: 'No items yet.', noValues: 'No values yet.', loadError: 'Could not load catalog items.',
  DUPLICATE_NAME: 'This name already exists.', IN_USE: 'This item is in use and cannot be deleted.',
  INVALID_INPUT: 'Enter a name between 1 and 120 characters.', CATALOG_REMOVED: 'This item has been deleted.',
  saveError: 'Could not save the change. Try again.',
}

const bn: typeof en = {
  title: 'ক্যাটালগ', category: 'বিভাগ', brand: 'ব্র্যান্ড', unit: 'একক', attribute: 'বৈশিষ্ট্য',
  name: 'নাম', valueName: 'মানের নাম', add: 'যোগ করুন', addValue: 'মান যোগ করুন', values: 'মান',
  rename: 'নাম বদলান', delete: 'মুছুন', confirmDelete: 'ক্যাটালগের আইটেম মুছবেন?', save: 'সংরক্ষণ', cancel: 'বাতিল',
  empty: 'এখনও কোনো আইটেম নেই।', noValues: 'এখনও কোনো মান নেই।', loadError: 'ক্যাটালগের আইটেম লোড হয়নি।',
  DUPLICATE_NAME: 'এই নামটি ইতিমধ্যে আছে।', IN_USE: 'আইটেমটি ব্যবহৃত হচ্ছে, তাই মোছা যাবে না।',
  INVALID_INPUT: '১ থেকে ১২০ অক্ষরের একটি নাম লিখুন।', CATALOG_REMOVED: 'আইটেমটি মুছে ফেলা হয়েছে।',
  saveError: 'পরিবর্তনটি সংরক্ষণ হয়নি। আবার চেষ্টা করুন।',
}

export const labels = () => language.value === 'bn' ? bn : en

export function catalogError(error: unknown) {
  const text = labels()
  if (error instanceof ApiError) {
    const code = error.error
    if (code === 'DUPLICATE_NAME' || code === 'IN_USE' || code === 'INVALID_INPUT' || code === 'CATALOG_REMOVED') {
      return text[code]
    }
  }
  return text.saveError
}
