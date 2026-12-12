import { language } from '../../lib/i18n'

const en = {
  title: 'Khata/Ledger', expensePhoto: 'Receipt photo',
  instant: 'Instant sale', name: 'Name or note (optional)', amount: 'Amount', received: 'Received',
  payment: 'Payment method', cash: 'Cash', digital: 'Digital', change: 'Change',
  customerSearch: 'Search customers', customer: 'Customer', chooseCustomer: 'Choose a customer for this due',
  customerError: 'Customers could not be loaded.',
  save: 'Save sale', saved: 'Sale saved.', invalid: 'Enter a valid name and a positive amount with up to two decimal places.',
  storage: 'Sale recovery storage is unavailable. Reload this page before saving.',
  pending: 'The sale result is unknown. Check it before entering another sale.',
  check: 'Check sale', discard: 'Cancel if unsaved', sales: 'All sales', period: 'Sales period',
  today: 'Today', week: 'This week', month: 'This month', total: 'Total', paid: 'Paid', due: 'Due',
  empty: 'No sales in this period.', more: 'Load more', voided: 'Voided',
  moreLines: (count: number) => '+' + count + ' more',
  section: 'Khata section', salesTab: 'Sales', expensesTab: 'Expenses', expenseTitle: 'Spent on', manage: 'Correct or void expenses',
  allExpenses: 'All expenses', summary: 'Period summary', spent: 'Expenses', soldTotal: 'Sales', net: 'Net',
  cashNet: 'Cash sales − cash expenses', notProfit: 'Net is sales minus expenses. It is not profit.',
}

const bn: typeof en = {
  title: 'খাতা/লেজার', expensePhoto: 'রসিদের ছবি',
  instant: 'তাৎক্ষণিক বিক্রি', name: 'নাম বা বিবরণ (ঐচ্ছিক)', amount: 'টাকার পরিমাণ', received: 'পেয়েছি',
  payment: 'পরিশোধের মাধ্যম', cash: 'নগদ', digital: 'ডিজিটাল', change: 'ফেরত',
  customerSearch: 'গ্রাহক খুঁজুন', customer: 'গ্রাহক', chooseCustomer: 'এই বাকির জন্য গ্রাহক বেছে নিন',
  customerError: 'গ্রাহকের তালিকা লোড করা যায়নি।',
  save: 'বিক্রি সংরক্ষণ করুন', saved: 'বিক্রি সংরক্ষিত হয়েছে।', invalid: 'সঠিক নাম এবং সর্বোচ্চ দুই দশমিক ঘরসহ ধনাত্মক পরিমাণ দিন।',
  storage: 'বিক্রি উদ্ধারের জন্য তথ্য রাখা যাচ্ছে না। সংরক্ষণের আগে পেজটি রিলোড করুন।',
  pending: 'বিক্রিটি সংরক্ষিত হয়েছে কি না জানা যায়নি। নতুন বিক্রির আগে দেখে নিন।',
  check: 'বিক্রি দেখুন', discard: 'সংরক্ষিত না হলে বাতিল করুন', sales: 'সব বিক্রি', period: 'বিক্রির সময়কাল',
  today: 'আজ', week: 'এই সপ্তাহ', month: 'এই মাস', total: 'মোট', paid: 'পরিশোধিত', due: 'বাকি',
  empty: 'এই সময়ে কোনো বিক্রি নেই।', more: 'আরও দেখুন', voided: 'বাতিল',
  moreLines: count => '+ আরও ' + count.toLocaleString('bn-BD') + 'টি',
  section: 'খাতার অংশ', salesTab: 'বিক্রি', expensesTab: 'খরচ', expenseTitle: 'কিসের খরচ', manage: 'খরচ সংশোধন বা বাতিল',
  allExpenses: 'সব খরচ', summary: 'সময়ের হিসাব', spent: 'মোট খরচ', soldTotal: 'মোট বিক্রি', net: 'নিট',
  cashNet: 'নগদ বিক্রি − নগদ খরচ', notProfit: 'নিট হলো বিক্রি থেকে খরচ বাদ। এটি লাভ নয়।',
}

export const khataCopy = () => language.value === 'bn' ? bn : en
