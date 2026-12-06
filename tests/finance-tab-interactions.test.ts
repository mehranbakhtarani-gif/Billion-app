import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBankLoanSchedule } from '../src/lib/apexExtensions';
import { isValidJalaliDate } from '../src/lib/jalaliCalendar';
import { normalizeDigitsToAscii } from '../src/lib/format';

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const finance = read('src/components/FinanceOpsView.tsx');
const treasury = read('src/components/TreasuryView.tsx');
const batchCheques = read('src/components/BatchChequeWizardModal.tsx');
const accounts = read('src/components/AccountsView.tsx');
const parties = read('src/components/PartiesView.tsx');
const currencies = read('src/components/CurrenciesView.tsx');
const invoices = read('src/components/InvoicesView.tsx');
const vouchers = read('src/components/VouchersView.tsx');
const menu = read('src/lib/holooMenuTree.ts');
const localSlm = read('src/lib/localSmallLlm.ts');

function buttonsWithoutExplicitTypeInsideForms(source: string): number[] {
  const lines: number[] = [];
  const buttonPattern = /<button\b(?![^>]*\btype\s*=)[^>]*>/g;
  let match: RegExpExecArray | null;
  while ((match = buttonPattern.exec(source)) !== null) {
    const before = source.slice(0, match.index);
    if (before.lastIndexOf('<form') > before.lastIndexOf('</form')) lines.push(before.split('\n').length);
  }
  return lines;
}
const accountingContext = read('src/context/AccountingContext.tsx');
const accountingEngine = read('src/lib/accountingEngine.ts');

// Finance navigation must route the operational financial group to real modules.
for (const key of ['inv-sale', 'inv-purchase', 'inv-list', 'inv-reserved', 'inv-proforma', 'inv-sale-ret', 'voucher-new', 'voucher-cartable', 'voucher-list', 'voucher-drafts', 'tr-cheques', 'tr-quick', 'tr-transfer', 'tr-reconciliation', 'fin-petty', 'tr-fx-reval', 'accounts-all', 'parties']) {
  assert.ok(menu.includes(`key: '${key}'`), `Missing financial navigation item: ${key}`);
}

// Remove controls that claimed to perform image OCR but only parsed the filename.
assert.ok(!finance.includes('localScanDocument') && !finance.includes('AI Receipt OCR') && !finance.includes('ocrFileRef'));
assert.ok(!finance.includes('با اسکن قبض') && !finance.includes('همگام‌سازی زنده بین ۳ دستگاه'));
assert.ok(finance.includes('Number.isSafeInteger(nextIrr)') && finance.includes('enteredCeiling < 0'));
assert.ok(!treasury.includes('localScanDocument') && !treasury.includes('اسکن چک صیادی با دوربین (AI OCR)') && !treasury.includes('اسکن فیش بانکی (AI OCR)'));
assert.ok(!localSlm.includes('localScanDocument') && !localSlm.includes('LocalScannedDocumentResult'));

// Prevent duplicate monthly recurring postings and invalid/fallback account selections.
assert.ok(finance.includes('tpl.lastIssuedPeriod === currentPeriod'));
assert.ok(finance.includes('issuedThisMonth || !tpl.active'));
assert.ok(finance.includes('day < 1 || day > 30'));
assert.ok(finance.includes('bankCashAccounts.find((a) => a.code === recCreditCode)'));
assert.ok(!finance.includes('accountCode: bankAcc?.code ||'));

// Loan disbursement and repayment must both have explicit ledger accounts and journal entries.
assert.ok(finance.includes('liabilityAccountCode: liabilityAcc.code'));
assert.ok(finance.includes('openingVoucherId: openingVoucher.id'));
assert.ok(finance.includes('دریافت اصل تسهیلات'));
assert.ok(finance.includes('loan.liabilityAccountCode'));
assert.ok(finance.includes('loanLiabilityAccounts'));
assert.ok(!finance.includes('accounts[0]'));
assert.ok(accountingContext.indexOf('await createVoucher({\n          date: payload.issueDate') < accountingContext.indexOf('setCheques((prev) => [full, ...prev])'), 'Cheque state must only be committed after the accounting voucher succeeds');
assert.ok(accountingContext.includes('شناسه صیادی باید دقیقاً ۱۶ رقم باشد'));
assert.ok(accountingContext.includes('حساب خزانه انتخاب‌شده در کدینگ وجود ندارد'));
assert.ok(accountingContext.includes('حساب مبدأ و مقصد باید حساب نقد یا بانک معتبر در کدینگ باشند'));
assert.ok(accountingContext.includes("isReceipt ? '10301' : '30201'"), 'Cheque settlements must post to cheque receivable/payable accounts, not the customer receivable account');
assert.ok(accountingContext.includes("payload.method === 'cash' ? '101' : payload.method === 'bank' ? '102' : null"));
assert.ok(accountingContext.includes('مبلغ تسویه نمی‌تواند از مانده نسیه فاکتور بیشتر باشد'));
assert.ok(accountingContext.includes("referenceId: `settle_${inv.id}_${generateSafeId('payment')}`"));
assert.ok(accountingContext.includes('allowDuplicate: true'));
assert.ok(accountingEngine.includes("!v.referenceId?.startsWith('settle_') && v.voucherType"));
assert.ok(invoices.includes('if (!isValidJalaliDate(date))'));
assert.ok(vouchers.includes('if (!isValidJalaliDate(date))'));
assert.ok(!invoices.includes('parties.find((p) => p.id === partyId) ?? parties[0]'));
assert.ok(accountingContext.includes('const hasChildren = accounts.some((child) => child.parentCode === acc.code)'));
assert.ok(accountingContext.includes('سطح حساب والد با سطح حساب موجود سازگار نیست.'));
assert.ok(accountingContext.includes('حساب معین طرف‌حساب در کدینگ وجود ندارد'));
assert.ok(parties.includes('usedPartyCodes') && parties.includes('nextPartyNumber'));
assert.ok(vouchers.includes('تمام ${toPersianDigits(draftCount)} سند موقت دائم و قطعی شوند؟'));
assert.ok(vouchers.includes('برای سند دائم شماره'));
assert.ok(invoices.includes('فاکتور رزروشده حذف شود؟'));
assert.ok(currencies.includes('نرخ ثبت‌شده ${row.currencyCode} در تاریخ ${row.date} حذف شود؟'));

// Fiscal rollover must be sequential, guarded against duplicate archives, and confirmed.
assert.ok(finance.includes('Number(cleanNext) !== currentYear + 1'));
assert.ok(finance.includes('fiscalArchives.some((archive) => archive.fiscalYear === profile.fiscalYear)'));
assert.ok(finance.includes('window.confirm'));
assert.ok(finance.includes('هزینه‌های معوق تنخواه') && finance.includes('ثبت وام و صدور سند دریافت اصل تسهیلات') && finance.includes('پرداخت قسط '));

// Treasury must reject invalid Sayad IDs, duplicates, bad dates, and unresolved accounts.
assert.ok(treasury.includes('/^\\d{16}$/.test(cleanSayadiId)'));
assert.ok(treasury.includes('cheques.some((item) => normalizeDigitsToAscii(item.sayadiId'));
assert.ok(treasury.includes('isValidJalaliDate(issueDate)'));
assert.ok(treasury.includes('treasuryAccounts.some((a) => a.code === fromAccountCode)'));
assert.ok(treasury.includes('bankAccounts.some((account) => account.code === transitionBankCode)'));
assert.ok(treasury.includes('ثبت انتقال وجه ناموفق بود'));
assert.ok(treasury.includes('row.isDuplicateInStatement') && treasury.includes("row.reviewStatus === 'pending_review'"));
assert.ok(treasury.includes('disabled={postingReconRowId === row.statementLine.id}'));
assert.ok(treasury.includes("وضعیت چک تغییر نکرد؛ ممکن است رکورد حذف شده یا وضعیت آن قبلاً تغییر کرده باشد."));
assert.ok(batchCheques.includes('if (!updated) throw new Error'));
assert.ok(batchCheques.includes('disabled={submitting || eligibleCheques.length === 0 || !bankAccounts.some'));
assert.ok(!batchCheques.includes("bankAccounts[0]?.code || '10201'"));
assert.ok(treasury.includes('حساب هزینه کارمزد بانکی 80901'));
assert.ok(treasury.includes('حساب درآمد متفرقه بانکی 60301'));
assert.ok(treasury.includes('referenceId: `bank-recon-${reconBankCode}-${row.statementLine.id}`'));
assert.ok(treasury.includes('سند دائمی مغایرت بانکی برای ردیف'));
assert.ok(treasury.includes('disabled={savingCheque}') && treasury.includes('disabled={savingQuickTx}') && treasury.includes('disabled={savingTransfer}') && treasury.includes('disabled={savingTransition}'));
assert.ok(accounts.includes('requiredParentLevel') && accounts.includes('parentOptions.map'));
assert.ok(currencies.includes('if (!isValidJalaliDate(convDate)) return null;'));
assert.ok(currencies.includes('Number.isSafeInteger(rateValueIrr)'));
assert.ok(invoices.includes('فاکتور ${inv.invoiceNumber} ابطال شود؟'));
assert.ok(vouchers.includes('سند موقت شماره ${toPersianDigits(v.voucherNumber)} حذف شود؟'));

// Buttons nested in forms must declare their type so helper controls cannot submit forms accidentally.
for (const [name, source] of [
  ['accounts', accounts], ['parties', parties], ['currencies', currencies],
  ['invoices', invoices], ['vouchers', vouchers], ['treasury', treasury], ['finance operations', finance],
] as const) {
  assert.deepEqual(buttonsWithoutExplicitTypeInsideForms(source), [], `${name} contains a button that may submit its form accidentally`);
}

// Financial surfaces retain horizontal/vertical overflow containers for narrow screens and long tables.
for (const [name, source] of [
  ['accounts', accounts],
  ['parties', parties],
  ['currencies', currencies],
  ['invoices', invoices],
  ['vouchers', vouchers],
  ['treasury', treasury],
] as const) {
  assert.ok(source.includes('overflow-x-auto') || source.includes('overflow-auto'), `${name} must provide a scrollable table/container`);
}

// Calendar and amount handling regression cases.
assert.equal(normalizeDigitsToAscii('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
assert.equal(isValidJalaliDate('۱۴۰۳/۱۲/۳۰'), true);
assert.equal(isValidJalaliDate('۱۴۰۴/۱۲/۳۰'), false);
assert.equal(isValidJalaliDate('۱۴۰۵/۱۳/۰۱'), false);

const schedule = buildBankLoanSchedule({
  principalIrr: 120_000_000,
  annualInterestPct: 18,
  installmentCount: 12,
  startDate: '1405/01/31',
});
assert.equal(schedule.length, 12);
assert.equal(schedule.reduce((sum, row) => sum + row.principalIrr, 0), 120_000_000);
assert.ok(schedule.every((row) => row.totalIrr === row.principalIrr + row.interestIrr));
assert.ok(schedule.every((row) => row.dueDate.length === 10));
assert.ok(schedule.every((row) => row.paid === false));

console.log('✓ Financial navigation, misleading controls, duplicate postings, ledger guards, treasury validation, scrolling, Jalali dates and loan schedules passed');
