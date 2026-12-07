# Legal, tax and commercial release checklist — 2026-12-07

**Status: NOT PRODUCTION READY.** This is an engineering/compliance checklist, not legal or tax advice.

## Tax and payroll controls implemented

- The 1404 and 1405 statutory presets are marked provisional until an authorized accountant confirms the values for the company's jurisdiction and period.
- 1404 daily minimum wage basis: 3,463,656 IRR; daily insurance ceiling basis: 7× daily minimum wage; 30-day ceiling: 727,367,760 IRR.
- 1405 daily minimum wage basis: 5,541,850 IRR; daily insurance ceiling basis: 7× daily minimum wage (38,792,950 IRR); 30-day ceiling: 1,163,788,500 IRR.
- 1405 child allowance preset is 16,625,550 IRR (3× the daily minimum wage basis), but employee entitlement is not inferred from child count. The accountant must confirm eligibility under the currently effective rules and each employee's evidence. Article 86 has subsequent legislative history; do not apply its historic eligibility wording without checking current amendments and implementing circulars.
- DSK and TTMS exports use the actual period-day input and the capped insurable base. Company national ID/economic code must be present; fabricated identifiers are prohibited.
- Payroll voucher posting and official payroll exports are blocked until the fiscal-year statutory profile is explicitly reviewed and approved in Settings.
- Moadian JSON is marked `BILLION-MOADIAN-DRAFT-NOT-VALIDATED` with `submissionReady: false`. It has not been validated against the current official schema or a certified sandbox and must not be submitted.

## Required legal and commercial documents

| Document / approval | Repository finding | Release requirement |
|---|---|---|
| Privacy notice | Not found | Publish after controller identity, data map, purposes/legal bases, recipients, retention, rights and transfers are confirmed. |
| Terms of service / EULA | Not found | Define parties, service scope, customer obligations, liability, termination and governing law. |
| Data processing agreement | Not found | Required where the product acts as processor; identify subprocessors and security commitments. |
| Subprocessor register | Not found | Verify Cloudflare, Supabase and any other operational providers, regions and contract terms. |
| Retention and deletion policy | Not found | Define accounting-record retention, backup rotation, account deletion, support-ticket retention and legal holds. |
| Security/breach response notice | Not found | Provide customer contact, escalation and applicable notification timelines. |
| Support policy / SLA | Not found | Publish contact, hours, severity definitions and response targets. |
| Customer commercial terms | Not found | Review payment, refunds, delivery, cancellation, warranty, support and electronic record terms. |
| E-invoice/Moadian schema certification | Not evidenced | Obtain current official schema, certified sandbox validation and required signing/credential flow. |
| Payroll/insurance/tax sign-off | Not evidenced | Have an Iranian payroll/tax professional verify annual rates, allowances, eligibility, month-day rules and exact government file formats. |

## Release decision

Do not issue Production approval until:
1. Legal controller/jurisdiction and public legal documents are finalized.
2. Privacy, retention, deletion and subprocessor terms are approved.
3. A qualified accountant signs off on the statutory profile and payroll eligibility process.
4. Moadian schema and official tax submission are validated by an authorized test route.
5. Support and security incident ownership are staffed and published.
6. Physical three-device acceptance and final browser/device QA are complete.
