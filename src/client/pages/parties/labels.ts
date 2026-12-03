import { language } from '../../lib/i18n'

const en = {
  heading: 'Customers & suppliers', customer: 'Customers', supplier: 'Suppliers',
  addCustomer: 'Add customer', addSupplier: 'Add supplier', edit: 'Party details',
  name: 'Name', mobile: 'Mobile', address: 'Address', category: 'Customer category',
  b2c: 'Retail (B2C)', b2b: 'Business (B2B)', opening: 'Opening due (৳)', due: 'Due',
  search: 'Search by name or mobile', hasDue: 'Has due', archived: 'Archived', archive: 'Archive',
  archiveQuestion: 'Archive this contact?', archiveHint: 'Their balance and transaction history stay available.',
  empty: 'No contacts found.', duplicate: 'Another active contact shares this mobile number.',
  load: 'Contacts could not be loaded.', saveError: 'The contact could not be saved.',
  invalid: 'Check the contact details and enter an opening due with up to two decimal places.',
  save: 'Save changes', close: 'Close', cancel: 'Cancel', more: 'Load more',
  pending: 'A save is pending. Check its result before starting another contact.',
  retryDetails: 'No contact was found for this attempt. Enter the same details to retry it.',
  mismatch: 'These details differ from the pending save. Enter the original details or check its result.',
  recoveryUnavailable: 'Save recovery is unavailable. Enable browser storage and use a browser that supports Web Locks.',
  check: 'Check pending save', saved: 'Contact saved.', archiveDone: 'Contact archived.', statement: 'Statement',
}

const bn: typeof en = {
  heading: 'গ্রাহক ও সরবরাহকারী', customer: 'গ্রাহক', supplier: 'সরবরাহকারী',
  addCustomer: 'গ্রাহক যোগ করুন', addSupplier: 'সরবরাহকারী যোগ করুন', edit: 'যোগাযোগের বিবরণ',
  name: 'নাম', mobile: 'মোবাইল', address: 'ঠিকানা', category: 'গ্রাহকের ধরন',
  b2c: 'খুচরা (B2C)', b2b: 'ব্যবসায়িক (B2B)', opening: 'প্রারম্ভিক বাকি (৳)', due: 'বাকি',
  search: 'নাম বা মোবাইল দিয়ে খুঁজুন', hasDue: 'বাকি আছে', archived: 'আর্কাইভ করা', archive: 'আর্কাইভ করুন',
  archiveQuestion: 'এই যোগাযোগ আর্কাইভ করবেন?', archiveHint: 'তাঁর বাকি ও লেনদেনের ইতিহাস দেখা যাবে।',
  empty: 'কোনো যোগাযোগ পাওয়া যায়নি।', duplicate: 'অন্য একটি সক্রিয় যোগাযোগেও এই মোবাইল নম্বর আছে।',
  load: 'যোগাযোগের তালিকা লোড করা যায়নি।', saveError: 'যোগাযোগ সংরক্ষণ করা যায়নি।',
  invalid: 'বিবরণ যাচাই করুন এবং প্রারম্ভিক বাকিতে সর্বোচ্চ দুই দশমিক ঘর দিন।',
  save: 'পরিবর্তন সংরক্ষণ করুন', close: 'বন্ধ করুন', cancel: 'বাতিল', more: 'আরও দেখুন',
  pending: 'একটি সংরক্ষণ বাকি আছে। নতুন যোগাযোগ যোগ করার আগে ফলাফল দেখুন।',
  retryDetails: 'এই চেষ্টায় কোনো যোগাযোগ পাওয়া যায়নি। আবার চেষ্টা করতে একই বিবরণ দিন।',
  mismatch: 'এই বিবরণ আগের চেষ্টার সঙ্গে মেলে না। আগের বিবরণ দিন বা ফলাফল দেখুন।',
  recoveryUnavailable: 'সংরক্ষণ পুনরুদ্ধার করা যাচ্ছে না। ব্রাউজার স্টোরেজ চালু করুন এবং Web Locks সমর্থন করে এমন ব্রাউজার ব্যবহার করুন।',
  check: 'ফলাফল দেখুন', saved: 'যোগাযোগ সংরক্ষণ হয়েছে।', archiveDone: 'যোগাযোগ আর্কাইভ হয়েছে।', statement: 'হিসাব বিবরণী',
}

export const partyLabels = () => language.value === 'bn' ? bn : en
