const en = {
  heading: 'Expenses', day: 'Day', month: 'Month', date: 'Expense date', period: 'Period total',
  add: 'Add expense', correct: 'Correct', void: 'Void expense', voided: 'Voided', more: 'More expenses',
  empty: 'No expenses for this period.', title: 'Title', category: 'Category', amount: 'Amount (৳)',
  method: 'Payment method', cash: 'Cash', digital: 'Digital', note: 'Note', reason: 'Reason',
  save: 'Save expense', saveCorrection: 'Save correction', confirmVoid: 'Confirm void', cancel: 'Cancel',
  dateDefault: 'Leave the date blank to use today in the shop’s timezone.',
  saved: 'Expense saved.', corrected: 'Expense corrected.', removed: 'Expense voided.',
  error: 'Could not save this expense.', invalid: 'Check the expense details.',
  load: 'Could not load expenses.', locked: 'The expense or shop access changed. Reload and try again.',
  check: 'Check pending expense', pending: 'Check whether this expense was saved.',
  recover: 'Re-enter the original expense details to retry.', mismatch: 'Use the same details as the pending expense.',
  resume: 'Retry pending expense', discard: 'Discard pending expense', discarded: 'Pending expense discarded.',
  unavailable: 'This browser could not keep a retry reference. Allow site storage to save an expense.',
  voidHelp: 'Voiding preserves the original entry and removes its amount from the total.',
  suggestions: ['General', 'Transport', 'Supplies', 'Utilities'],
}

const bn: typeof en = {
  heading: 'খরচ', day: 'দিন', month: 'মাস', date: 'খরচের তারিখ', period: 'সময়ের মোট খরচ',
  add: 'খরচ যোগ করুন', correct: 'সংশোধন', void: 'খরচ বাতিল করুন', voided: 'বাতিল', more: 'আরও খরচ',
  empty: 'এই সময়ের কোনো খরচ নেই।', title: 'বিবরণ', category: 'বিভাগ', amount: 'টাকার পরিমাণ (৳)',
  method: 'পেমেন্ট পদ্ধতি', cash: 'নগদ', digital: 'ডিজিটাল', note: 'নোট', reason: 'কারণ',
  save: 'খরচ সংরক্ষণ করুন', saveCorrection: 'সংশোধন সংরক্ষণ করুন', confirmVoid: 'বাতিল নিশ্চিত করুন', cancel: 'ফিরে যান',
  dateDefault: 'দোকানের সময় অনুযায়ী আজকের তারিখ ব্যবহার করতে তারিখ খালি রাখুন।',
  saved: 'খরচ সংরক্ষিত হয়েছে।', corrected: 'খরচ সংশোধন করা হয়েছে।', removed: 'খরচ বাতিল করা হয়েছে।',
  error: 'খরচ সংরক্ষণ করা যায়নি।', invalid: 'খরচের তথ্য যাচাই করুন।',
  load: 'খরচের তালিকা লোড করা যায়নি।', locked: 'খরচ বা দোকানের অনুমতি বদলেছে। রিলোড করে আবার চেষ্টা করুন।',
  check: 'অপেক্ষমাণ খরচ যাচাই করুন', pending: 'খরচটি সংরক্ষণ হয়েছে কি না যাচাই করুন।',
  recover: 'আবার চেষ্টা করতে আগের তথ্য লিখুন।', mismatch: 'অপেক্ষমাণ খরচের আগের তথ্যই ব্যবহার করুন।',
  resume: 'অপেক্ষমাণ খরচ আবার পাঠান', discard: 'অপেক্ষমাণ খরচ বাদ দিন', discarded: 'অপেক্ষমাণ খরচ বাদ দেওয়া হয়েছে।',
  unavailable: 'ব্রাউজার পুনরায় পাঠানোর তথ্য রাখতে পারেনি। সাইটের স্টোরেজ চালু করুন।',
  voidHelp: 'বাতিল করলে আগের রেকর্ড থেকে যাবে এবং মোট খরচ থেকে টাকার পরিমাণ বাদ যাবে।',
  suggestions: ['সাধারণ', 'পরিবহন', 'সরঞ্জাম', 'বিদ্যুৎ ও পানি'],
}

export const expenseCopy = (language: string) => language === 'bn' ? bn : en
