import assert from 'node:assert/strict';
import {
  buildMoadianInvoiceJson,
  buildTaminDskFiles,
  buildTtmsSalaryCsv,
  getIranPayrollTaxBenefitExemptionProration,
} from '../src/lib/enterpriseAccounting';
import { calculateEmployeePayroll } from '../src/lib/accountingEngine';
import { assertStatutoryParamsVerified, getStatutoryParamsForYear, IRAN_STATUTORY_PRESETS } from '../src/lib/iranStatutoryParams';
import type { CompanyProfile, Employee, Invoice } from '../src/types/accounting';

const verifiedParams = {
  ...IRAN_STATUTORY_PRESETS['1405'],
  verifiedByUser: true,
  verifiedAt: '2026-12-07T00:00:00.000Z',
  verificationStatus: 'verified' as const,
  requiresUserVerification: false,
};

const profile = {
  uid: 'synthetic-user',
  displayName: 'Synthetic Accountant',
  role: 'accountant',
  companyName: 'Synthetic Company',
  nationalId: '12345678901',
  economicCode: '123456789012',
  fiscalYear: '1405',
  currencyUnit: 'IRR',
  statutoryParamsByYear: { '1405': verifiedParams },
} as CompanyProfile;

const unverifiedProfile = {
  ...profile,
  statutoryParamsByYear: undefined,
} as CompanyProfile;

const legacyVerifiedParams = Object.fromEntries(
  Object.entries(verifiedParams).filter(([key]) => ![
    'monthlyHousingAllowanceTaxExemptionIrr',
    'monthlyFoodAllowanceTaxExemptionIrr',
    'childAllowanceTaxExemptionPerChildIrr',
    'maritalAllowancePerMonthIrr',
    'maritalAllowanceTaxExemptionIrr',
  ].includes(key))
) as typeof verifiedParams;
const upgradedLegacyParams = getStatutoryParamsForYear('1405', {
  '1405': legacyVerifiedParams,
});
assert.equal(upgradedLegacyParams.monthlyHousingAllowanceTaxExemptionIrr, 9_000_000);
assert.equal(upgradedLegacyParams.monthlyFoodAllowanceTaxExemptionIrr, 22_000_000);
assert.equal(upgradedLegacyParams.childAllowanceTaxExemptionPerChildIrr, 16_625_550);
assert.equal(upgradedLegacyParams.maritalAllowancePerMonthIrr, 5_000_000);
assert.equal(upgradedLegacyParams.maritalAllowanceTaxExemptionIrr, 0);
assert.equal(upgradedLegacyParams.verifiedByUser, false, 'Legacy verified payroll settings must be re-approved after statutory tax-base changes.');
assert.throws(
  () => assertStatutoryParamsVerified(upgradedLegacyParams),
  /هنوز توسط حسابدار شرکت تأیید نشده‌اند/,
);

const employee: Employee = {
  id: 'synthetic-employee',
  ownerId: 'synthetic-user',
  personnelCode: 'EMP-001',
  fullName: 'Synthetic Employee',
  department: 'Finance',
  baseSalary: 2_000_000_000,
  housingAllowance: 0,
  foodAllowance: 0,
  childrenCount: 1,
  childAllowanceEligible: true,
  overtimeHours: 0,
  active: true,
};

const invoice = {
  id: 'synthetic-invoice',
  ownerId: 'synthetic-user',
  invoiceNumber: 'INV-001',
  invoiceType: 'sale',
  date: '1405/01/01',
  status: 'issued',
  partyId: 'synthetic-party',
  partyName: 'Synthetic Buyer',
  warehouse: 'Synthetic Warehouse',
  currencyCode: 'IRR',
  exchangeRate: 1,
  subtotal: 100_000,
  discount: 0,
  vatAmount: 10_000,
  grandTotal: 110_000,
  creditAmount: 0,
  paidCash: 110_000,
  paidBank: 0,
  paidCheque: 0,
  taxSerial: 'ABCDEF1234567890123456',
  items: [{
    sku: 'SKU-001',
    productName: 'Synthetic Item',
    unit: 'عدد',
    quantity: 1,
    unitPrice: 100_000,
    discount: 0,
    vatAmount: 10_000,
  }],
} as Invoice;

assert.throws(
  () => buildTaminDskFiles([employee], unverifiedProfile, 'فروردین ۱۴۰۵'),
  /هنوز توسط حسابدار شرکت تأیید نشده‌اند/,
);
assert.throws(
  () => buildTtmsSalaryCsv([employee], unverifiedProfile, 'فروردین ۱۴۰۵'),
  /هنوز توسط حسابدار شرکت تأیید نشده‌اند/,
);
assert.throws(
  () => buildMoadianInvoiceJson(invoice, unverifiedProfile),
  /هنوز توسط حسابدار شرکت تأیید نشده‌اند/,
);

const notEligible = calculateEmployeePayroll(
  { ...employee, childAllowanceEligible: false },
  '1405',
  undefined,
  31,
);
assert.equal(notEligible.childAllowance, 0, 'Child count alone must not trigger family allowance.');

const eligible = calculateEmployeePayroll(employee, '1405', undefined, 31);
assert.equal(eligible.childAllowance, 16_625_550);
assert.equal(eligible.insurableBase, 1_202_581_450, '31-day cap must use seven times the 1405 daily minimum wage.');

const allowancePayroll = calculateEmployeePayroll({
  ...employee,
  baseSalary: 400_000_000,
  housingAllowance: 9_000_000,
  foodAllowance: 22_000_000,
}, '1405', undefined, 30, 1);
assert.equal(allowancePayroll.insurableBase, 431_000_000, 'Child allowance must be excluded from insured wages while housing and food remain insurable.');
assert.equal(allowancePayroll.employeeInsurance, 30_170_000);
assert.equal(allowancePayroll.taxableIncome, 369_830_000, 'Approved housing, food and child allowances must be excluded from taxable income within 1405 limits.');
assert.equal(allowancePayroll.incomeTax, 0, 'Taxable base after statutory exclusions remains below the 1405 monthly exemption.');
const allowanceEmployee = {
  ...employee,
  baseSalary: 400_000_000,
  housingAllowance: 9_000_000,
  foodAllowance: 22_000_000,
};
const allowanceTtms = buildTtmsSalaryCsv([allowanceEmployee], profile, 'آبان ۱۴۰۵', 30);
const allowanceTtmsRow = allowanceTtms.replace(/^\uFEFF/, '').split('\n')[1].split(',');
assert.equal(allowanceTtmsRow[7], '369830000', 'TTMS export must use the same statutory taxable base as payroll calculation.');

const childAllowanceOnly = calculateEmployeePayroll({
  ...employee,
  baseSalary: 0,
  housingAllowance: 0,
  foodAllowance: 0,
  overtimeHours: 0,
}, '1405', undefined, 30, 1);
assert.equal(childAllowanceOnly.insurableBase, 0, 'Eligible child allowance is not subject to social insurance.');
assert.equal(childAllowanceOnly.taxableIncome, 0, 'Eligible child allowance is not subject to payroll income tax.');
assert.equal(childAllowanceOnly.employeeInsurance, 0);
assert.equal(childAllowanceOnly.incomeTax, 0);

const maritalAllowancePayroll = calculateEmployeePayroll({
  ...employee,
  baseSalary: 450_000_000,
  housingAllowance: 9_000_000,
  foodAllowance: 22_000_000,
  childrenCount: 0,
  childAllowanceEligible: false,
  maritalAllowanceEligible: true,
}, '1405', undefined, 30, 1);
assert.equal(maritalAllowancePayroll.maritalAllowance, 5_000_000);
assert.equal(maritalAllowancePayroll.grossPay, 486_000_000, 'Eligible 1405 marriage allowance must be included in gross pay.');
assert.equal(maritalAllowancePayroll.insurableBase, 486_000_000, 'Marriage allowance is part of the 1405 insured wage base.');
assert.equal(maritalAllowancePayroll.employeeInsurance, 34_020_000);
assert.equal(maritalAllowancePayroll.taxableIncome, 420_980_000, 'Marriage allowance remains taxable until an accountant confirms and configures a valid exemption.');
assert.equal(maritalAllowancePayroll.incomeTax, 2_098_000);

assert.throws(
  () => getIranPayrollTaxBenefitExemptionProration('فروردین ۱۴۰۵', '1405'),
  /قاعده تجمیعی «حد متعارف» بخشنامه ۲۰۰\/۱۴۰۳\/۳۹/,
);
assert.throws(
  () => buildTtmsSalaryCsv([employee], profile, 'فروردین ۱۴۰۵', 30),
  /قاعده تجمیعی «حد متعارف» بخشنامه ۲۰۰\/۱۴۰۳\/۳۹/,
);
assert.throws(
  () => getIranPayrollTaxBenefitExemptionProration('مهر ۱۴۰۵', '1405'),
  /نحوه اعمال آن بر کل ماه مهر یا فقط روزهای پس از صدور نیازمند تأیید حسابدار/,
);
assert.equal(getIranPayrollTaxBenefitExemptionProration('آبان ۱۴۰۵', '1405'), 1);
assert.equal(getIranPayrollTaxBenefitExemptionProration('08/1405', '1405'), 1);

const maritalDsk = buildTaminDskFiles([{
  ...employee,
  baseSalary: 450_000_000,
  housingAllowance: 9_000_000,
  foodAllowance: 22_000_000,
  childrenCount: 0,
  childAllowanceEligible: false,
  maritalAllowanceEligible: true,
}], profile, 'فروردین ۱۴۰۵', 30);
const maritalWorRow = maritalDsk.worFile.replace(/^\uFEFF/, '').split('\n')[1].split(',');
assert.equal(maritalWorRow[5], '486000000', 'Tamin DSK must include eligible marriage allowance in insured wage.');
assert.equal(maritalWorRow[6], '34020000');
assert.equal(maritalWorRow[7], '111780000');
const maritalTtmsRow = buildTtmsSalaryCsv([{
  ...employee,
  baseSalary: 450_000_000,
  housingAllowance: 9_000_000,
  foodAllowance: 22_000_000,
  childrenCount: 0,
  childAllowanceEligible: false,
  maritalAllowanceEligible: true,
}], profile, 'آبان ۱۴۰۵', 30).replace(/^\uFEFF/, '').split('\n')[1].split(',');
assert.equal(maritalTtmsRow[5], '486000000', 'TTMS gross salary must include eligible marriage allowance.');
assert.equal(maritalTtmsRow[6], '34020000');
assert.equal(maritalTtmsRow[7], '420980000');
assert.equal(maritalTtmsRow[8], '2098000');
assert.equal(maritalTtmsRow[9], '449882000');

const dsk = buildTaminDskFiles([employee], profile, 'فروردین ۱۴۰۵', 31);
const worRow = dsk.worFile.replace(/^\uFEFF/, '').split('\n')[1].split(',');
assert.equal(worRow[4], '31');
assert.equal(worRow[5], '1202581450', 'DSK must export the capped insurable base, not gross pay.');
assert.ok(dsk.karFile.includes('12345678901'));

const ttms = buildTtmsSalaryCsv([employee], profile, 'آبان ۱۴۰۵', 31);
assert.ok(ttms.includes('123456789012'));
assert.throws(
  () => buildTtmsSalaryCsv([employee], { ...profile, economicCode: '' }, 'آبان ۱۴۰۵', 31),
  /کد اقتصادی ۱۲ رقمی/,
);
assert.throws(
  () => buildTaminDskFiles([employee], { ...profile, nationalId: '' }, 'فروردین ۱۴۰۵', 31),
  /شناسه ملی ۱۱ رقمی/,
);

const moadianDraft = JSON.parse(buildMoadianInvoiceJson(invoice, profile));
assert.equal(moadianDraft.schema, 'BILLION-MOADIAN-DRAFT-NOT-VALIDATED');
assert.equal(moadianDraft.submissionReady, false);
assert.equal(moadianDraft.header.tins, '123456789012');
assert.equal(moadianDraft.body[0].vra, 10);
assert.throws(
  () => buildMoadianInvoiceJson({ ...invoice, taxSerial: '' } as Invoice, profile),
  /شناسه یکتای مالیاتی ۲۲ کاراکتری/,
);

console.log('Statutory export gates, daily insurance caps, child eligibility, and Moadian draft safety tests passed.');
