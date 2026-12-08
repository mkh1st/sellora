import type { en } from './en'

export const bn: typeof en = {
  signIn: 'সাইন ইন', signOut: 'সাইন আউট', login: 'ইমেইল অথবা ফোন', password: 'পাসওয়ার্ড', shopCode: 'দোকানের কোড',
  tenantAccount: 'দোকানের কর্মক্ষেত্র', appAccount: 'আপনার দোকান খুঁজুন', adminAccount: 'প্ল্যাটফর্ম প্রশাসন',
  home: 'হোম', sell: 'বিক্রি', khata: 'খাতা', products: 'পণ্য', reports: 'প্রতিবেদন', more: 'আরও', shops: 'দোকান',
  catalog: 'ক্যাটালগ',
  parties: 'গ্রাহক ও সরবরাহকারী',
  expenses: 'খরচ',
  purchases: 'ক্রয়',
  sales: 'বিক্রি তালিকা',
  lowStock: 'কম মজুত',
  lowStockCount: (count) => `${count}টি পণ্যের মজুত কম`,
  shopSettings: 'দোকানের সেটিংস', staff: 'কর্মী', changePassword: 'পাসওয়ার্ড পরিবর্তন করুন', account: 'অ্যাকাউন্ট', workspace: 'কর্মক্ষেত্র', navigation: 'প্রধান নেভিগেশন',
  dark: 'ডার্ক মোড', light: 'লাইট মোড', language: 'English', loading: 'সেলোরা লোড হচ্ছে',
  invalid: 'ইমেইল অথবা ফোন, দোকানের কোড এবং পাসওয়ার্ড পরীক্ষা করুন।', rateLimit: 'অনেকবার চেষ্টা করা হয়েছে। পরে আবার চেষ্টা করুন।',
  unavailable: 'সেলোরা চালু নেই। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।', retry: 'আবার চেষ্টা করুন',
  missing: 'এই কর্মক্ষেত্রটি খুঁজে পাওয়া যায়নি।', pending: 'এই পৃষ্ঠাটি এখনো চালু হয়নি।',
  ready: 'এগিয়ে যেতে একটি বিভাগ বেছে নিন।', online: 'অনলাইন', offline: 'অফলাইন',
  suspended: 'এই দোকানটি স্থগিত। আপনার প্রশাসকের সাথে যোগাযোগ করুন।',
  readOnly: 'সাবস্ক্রিপশনের মেয়াদ শেষ। এই দোকানটি শুধু দেখা যাবে।',
  updateAvailable: 'সেলোরার নতুন সংস্করণ প্রস্তুত।', reloadApp: 'সেলোরা পুনরায় লোড করুন',
  grace: (days) => `সাবস্ক্রিপশনের অতিরিক্ত সময় · ${days} দিন বাকি`,
}
