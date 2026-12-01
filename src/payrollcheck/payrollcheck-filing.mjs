// Slice 6 — TaxBandits sandbox filing (docs/payrollcheck-360-integration-plan.md).
//
// The 360 app files Form 941/940/W-2 through the TaxBandits SANDBOX API only.
// Production filing is a separate, explicitly approved step and is NOT enabled
// by this slice: every request this module builds goes to the test system
// (testapi.taxbandits.com) and the client refuses any other host.
// Credentials stay server-side only (client id, secret, user token). This module
// never reads them: the server composition injects a getAccessToken function and
// this module never logs a token, a credential or a signing PIN. The 10-digit
// PIN is sent in the sandbox request and is never stored in the filing queue; the 8879-EMP stays the taxpayer's internal authorization record and is not sent to the API.
// Filing is included in the $299/year plan (docs/payrollcheck-360-integration-plan.md
// Slice 6): there is no per-form fee, so no fee is charged or sent to the provider.
// The Nov 25 standalone-app test filing was accepted by the sandbox but returned
// validation errors for the business fields the app did not collect (email, phone,
// address line 1, city, zip, business type, signing authority). validateFilingCompany
// below requires every one of those fields before a filing can be submitted.
// The Nov 29 smoke test then got HTTP 400 F00-100029 "Invalid JSON": the 941
// payload was an invented shape. Slice 6 (Nov 30) sends the real TaxBandits
// v1.7.3 shape instead: Business/Create first (the returned BusinessId is
// stored on the company row), then Form941/Create with { Form941Records: [...] }.
// The business fields travel in the Business/Create request, not in the 941.
import { BUSINESS_TYPES, loadCompanyByTenant, normalizeEin } from './payrollcheck-company.mjs';
import { createTaxCenterLoader } from './payrollcheck-tax-center.mjs';

export const TAX_BANDITS_SANDBOX_BASE_URL = 'https://testapi.taxbandits.com';
export const TAX_BANDITS_SANDBOX_API_BASE_URL = `${TAX_BANDITS_SANDBOX_BASE_URL}/v1.7.3`;
export const TAX_BANDITS_SANDBOX_HOST = 'testapi.taxbandits.com';
export const FILING_ENVIRONMENT = 'sandbox';
export const FILING_SANDBOX_NOTICE = 'TEST system only, nothing reaches the IRS.';
export const FILING_FEE_NOTE = 'Filing is included in the $299/year plan. There is no per-form fee.';
export const FILING_FORMS = ['941', '940', 'W-2'];
export const FILING_STATUSES = ['queued', 'submitted', 'accepted', 'rejected', 'failed'];
export const FILING_ACTIONS = ['queue', 'submit-filing', 'refresh-status'];

// TaxBandits rejects this test EIN (it is on the provider's blocked fake-EIN list).
export const TAX_BANDITS_BLOCKED_EINS = ['123456789'];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_PATTERN = /^\d{10}$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function roundCents(value) {
  return Math.round(Number(value) * 100) / 100;
}

// Parse a filing request the way parseTaxCenterRequest parses a tax-center request.
// submit-filing needs the form, tax year, quarter (941 only) and the 10-digit IRS online signature PIN;
// refresh-status needs the filing id; queue needs nothing else.
export function parseFilingRequest(input = {}) {
  const errors = [];
  const tenantId = typeof input.tenantId === 'string' ? input.tenantId.trim() : '';
  if (!tenantId) errors.push('tenantId');
  const action = typeof input.action === 'string' ? input.action.trim() : '';
  if (!FILING_ACTIONS.includes(action)) errors.push('action');
  const form = typeof input.form === 'string' ? input.form.trim() : '';
  const taxYear = Number(input.taxYear);
  const quarter = input.quarter === undefined || input.quarter === null ? null : Number(input.quarter);
  let pin = null;
  let filingId = null;
  if (action === 'submit-filing') {
    if (!FILING_FORMS.includes(form)) errors.push('form');
    if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) errors.push('taxYear');
    if (form === '941') {
      if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) errors.push('quarter');
    } else if (quarter !== null) {
      errors.push('quarter');
    }
    pin = typeof input.pin === 'string' ? input.pin.trim() : '';
    if (!PIN_PATTERN.test(pin)) errors.push('pin');
  }
  if (action === 'refresh-status') {
    filingId = typeof input.filingId === 'string' ? input.filingId.trim() : '';
    if (!filingId) errors.push('filingId');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    tenantId,
    action,
    form: form || null,
    taxYear: Number.isInteger(taxYear) ? taxYear : null,
    quarter,
    pin,
    filingId,
  };
}

// The company fields a filing needs. The company profile keeps these optional
// (a profile can be saved before filing), but a filing cannot be submitted
// without all of them — that is the Nov 25 sandbox validation failure.
export function validateFilingCompany(company = {}) {
  const errors = [];
  if (!isNonEmptyString(company.legalName)) errors.push('legalName');
  let ein = null;
  try {
    ein = normalizeEin(company.ein);
  } catch {
    ein = null;
  }
  if (!ein) {
    errors.push('ein');
  } else if (TAX_BANDITS_BLOCKED_EINS.includes(ein.replace(/\D/g, ''))) {
    errors.push('ein');
  }
  if (!isNonEmptyString(company.addressLine1)) errors.push('addressLine1');
  if (!isNonEmptyString(company.city)) errors.push('city');
  if (!isNonEmptyString(company.state)) errors.push('state');
  if (!isNonEmptyString(company.postalCode)) errors.push('postalCode');
  if (!isNonEmptyString(company.contactEmail) || !EMAIL_PATTERN.test(company.contactEmail.trim())) {
    errors.push('contactEmail');
  }
  const phoneDigits = typeof company.contactPhone === 'string' ? company.contactPhone.replace(/\D/g, '') : '';
  if (phoneDigits.length < 7 || phoneDigits.length > 15) errors.push('contactPhone');
  if (!isNonEmptyString(company.businessType) || !BUSINESS_TYPES.includes(company.businessType)) {
    errors.push('businessType');
  }
  if (!isNonEmptyString(company.signingAuthority) || company.signingAuthority.trim().length > 120) {
    errors.push('signingAuthority');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    company: {
      legalName: company.legalName.trim(),
      ein: ein.slice(0, 2) + '-' + ein.slice(2),
      addressLine1: company.addressLine1.trim(),
      addressLine2: isNonEmptyString(company.addressLine2) ? company.addressLine2.trim() : null,
      city: company.city.trim(),
      state: company.state.trim().toUpperCase(),
      postalCode: company.postalCode.trim(),
      contactEmail: company.contactEmail.trim(),
      contactPhone: phoneDigits,
      businessType: company.businessType,
      signingAuthority: company.signingAuthority.trim(),
    },
  };
}

// The tax-center summary totals are the employee side only (see
// src/payrollcheck/payrollcheck-tax-center.mjs: a pay-run line carries the
// employee's Social Security and Medicare). A 941 total also carries the
// employer's matching FICA, so the sandbox 941 total doubles the employee FICA:
// federalWithholding + 2 x (socialSecurity + medicare + additionalMedicare).
// Known-good run ($2,000 biweekly): gross 2000, federal 156.15, SS 124,
// Medicare 29, so the tax-center totalTax is 309.15 and the sandbox 941 total
// is 462.15.
export function computeSandbox941Totals(totals = {}) {
  const errors = [];
  const fields = ['wages', 'federalWithholding', 'socialSecurity', 'medicare', 'additionalMedicare'];
  for (const field of fields) {
    if (!isFiniteNumber(totals[field])) errors.push(field);
  }
  if (errors.length > 0) return { ok: false, errors };
  const federalWithholding = roundCents(totals.federalWithholding);
  const socialSecurity = roundCents(totals.socialSecurity);
  const medicare = roundCents(totals.medicare);
  const additionalMedicare = roundCents(totals.additionalMedicare);
  const employeeFica = roundCents(socialSecurity + medicare + additionalMedicare);
  return {
    ok: true,
    wages: roundCents(totals.wages),
    federalWithholding,
    employeeSocialSecurity: socialSecurity,
    employerSocialSecurity: socialSecurity,
    employeeMedicare: medicare,
    employerMedicare: medicare,
    employeeAdditionalMedicare: additionalMedicare,
    employerAdditionalMedicare: additionalMedicare,
    employeeFica,
    employerFica: employeeFica,
    taxCenterTotalTax: roundCents(federalWithholding + employeeFica),
    totalTax: roundCents(federalWithholding + 2 * employeeFica),
  };
}

// Deposit schedule for Form 941 line 16 (TaxBandits ReturnData.DepositScheduleType).
// The Nov 30 smoke test got F14-100079 because the schedule was omitted. The 360 stores
// no deposit schedule: it is derived here from data the app already has — the tax-center
// period's deposits, one per finalized pay run, each with its pay date and its tax liability
// (federal withholding plus employee FICA). IRS line-16 rule: a quarter total of $1,000 or
// less is paid with the return, so no schedule is sent (MINTAXLIABILITY and nothing else
// under DepositScheduleType). Above $1,000 a new employer with no lookback history is a
// monthly depositor: the quarter's liability is grouped by pay-date month. Semiweekly is
// not derived here: a business whose lookback liability exceeds $50,000 needs an explicit
// deposit-schedule field on the company profile (follow-up).
export function buildDepositScheduleType({ totals, quarter} = {}) {
      const computed = computeSandbox941Totals(totals);
  if (!computed.ok) return { ok: false, errors: computed.errors};
  if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) return { ok: false, errors: ['quarter']};
    const totalTax = computed.taxCenterTotalTax;
  if (totalTax <= 1000) return { ok: true, depositSchedule: { DepositorType: 'MINTAXLIABILITY'}};
  const monthly = [0, 0, 0];
  const firstMonth = (quarter - 1) * 3 + 1;
  const deposits = Array.isArray(totals?.deposits)? totals.deposits: [];
  for (const deposit of deposits) {
    const payDate = typeof deposit?.payDate === 'string'? deposit.payDate: '';
    const month = Number(payDate.slice(5, 7));
    const index = month - firstMonth;
    if (index >= 0 && index < 3 && isFiniteNumber(deposit?.totalTax)) {
      monthly[index] = roundCents(monthly[index] + deposit.totalTax);
    }
  }
  return {
    ok: true,
    depositSchedule: {
      DepositorType: 'MONTHLY',
      MonthlyDepositor: {
        TaxLiabilityMonth1: monthly[0],
        TaxLiabilityMonth2: monthly[1],
        TaxLiabilityMonth3: monthly[2],
      },
      TotalQuarterTaxLiabilityAmt: totalTax,
    },
  };
}

  // TaxBandits BusinessType codes (developer.taxbandits.com/docs/Enum —
// BusinessType is required only for the 94x series): ESTE Estates, PART
// Partnership, CORP Corporation, EORG Exempt Organization, SPRO Sole
// Proprietor, SLGOV State and Local Government. TaxBandits has no LLC code:
// an LLC is carried under PART (the enum lists LLCMEMBER and MANAGINGMEMBER
// only under PART). The 360 records no LLC tax election, so an LLC that
// elected corporate treatment must be corrected with Business/Update.
export const TAX_BANDITS_BUSINESS_TYPES = Object.freeze({
  sole_proprietor: 'SPRO',
  partnership: 'PART',
  llc: 'PART',
  corporation: 'CORP',
  s_corporation: 'CORP',
  nonprofit: 'EORG',
});

// SigningAuthority.BusinessMemberType, from the same enum page: the IRS allows
// only specific titles per BusinessType. The 360 stores the signer's name only,
// so the builder uses the generic title allowed for the business type.
const TAX_BANDITS_BUSINESS_MEMBER_TYPES = Object.freeze({
  sole_proprietor: 'OWNER',
  partnership: 'PARTNER',
  llc: 'MANAGINGMEMBER',
  corporation: 'PRESIDENT',
  s_corporation: 'PRESIDENT',
  nonprofit: 'PRESIDENT',
});

// The 941 caps taxable Social Security wages at the wage base and taxes wages
// over $200,000 at the additional-Medicare rate. Both caps are per employee
// per year; the 360 tracks quarter totals, not per-employee year-to-date
// wages, so the builder caps the quarter's wages at the base and treats the
// wages over $200,000 as additional-Medicare wages. Per-employee
// year-to-date tracking is a follow-up, not a value to fabricate here.
export const SOCIAL_SECURITY_WAGE_BASE = 184500;
export const ADDITIONAL_MEDICARE_THRESHOLD = 200000;

// Build the Business/Create request body from a validated company
// (validateFilingCompany) and the tenant id. Field names are the
// Business/Create v1.7.3 reference (developer.taxbandits.com/docs/Business/
// Create): BusinessNm is required, PayerRef is our identifier for the client
// (the tenant id, echoed back in responses and webhooks), EINorSSN is the
// 9-digit EIN — the reference sample sends it hyphenated ("23-3456789"),
// which is the shape validateFilingCompany returns — BusinessType and
// SigningAuthority are mandatory for the 94x series, KindOfPayer is
// REGULAR941 ("Choose this option if you file Form 941 ... and no other
// category applies", docs/Enum), and KindOfEmployer is W-2 only so it is
// omitted. IsBusinessTerminated and IsForeign are false: the 360 tracks
// neither terminations nor foreign addresses.
export function buildTaxBanditsBusinessCreatePayload(company, tenantId) {
  const validatedCompany = validateFilingCompany(company);
  if (!validatedCompany.ok) return { ok: false, errors: validatedCompany.errors };
  if (!isNonEmptyString(tenantId)) return { ok: false, errors: ['tenantId'] };
  const business = validatedCompany.company;
  const businessType = TAX_BANDITS_BUSINESS_TYPES[business.businessType];
  if (!businessType) return { ok: false, errors: ['businessType'] };
  return {
    ok: true,
    payload: {
      BusinessNm: business.legalName,
      PayerRef: tenantId.trim(),
      IsEIN: true,
      EINorSSN: business.ein,
      Email: business.contactEmail,
      ContactNm: business.signingAuthority,
      Phone: business.contactPhone,
      BusinessType: businessType,
      SigningAuthority: {
        Name: business.signingAuthority,
        Phone: business.contactPhone,
        BusinessMemberType: TAX_BANDITS_BUSINESS_MEMBER_TYPES[business.businessType],
      },
      KindOfPayer: 'REGULAR941',
      IsBusinessTerminated: false,
      IsForeign: false,
      USAddress: {
        Address1: business.addressLine1,
        ...(business.addressLine2 ? { Address2: business.addressLine2 } : {}),
        City: business.city,
        State: business.state,
        ZipCd: business.postalCode,
      },
    },
  };
}

// Build the Form941/Create request body: { Form941Records: [...] }
// (TaxBandits API v1.7.3, developer.taxbandits.com/docs/Form941/Create).
// The old invented top-level environment / form / business / totals /
// signature shape is gone: it got HTTP 400 F00-100029 "Invalid JSON" from the
// sandbox on Nov 29. TaxYr and Qtr are strings ("2026", "Q3"). The Business
// node carries only the stored BusinessId plus PayerRef (the tenant id); when
// BusinessId is supplied the full business details do not have to be passed
// again. IsSeasonalEmployer sits inside BusinessStatusDetails in the
// reference, not directly under ReturnHeader.
// Signature: SignatureType "ONLINE_SIGN_PIN" with the 10-digit IRS online
// signature PIN in OnlineSignaturePIN (TaxBandits API v1.7.3, ValidateForm).
// Dan picked this path on Dec 1: the sandbox rejects "ERO" (F14-100452), so
// the ERO path — the taxpayer's 5-digit 8879-EMP PIN in taxPayerPIN — is
// not sent. The 8879-EMP stays the taxpayer's internal authorization
// record; the API signature is the IRS online PIN. The PIN is part of the
// request only: it is never copied into the stored filing queue item
// (see buildFilingQueueItem).
// Deposits: the 360 tracks no deposit amounts, so TotTaxDepositAmt is 0,
// BalanceDueAmt is the whole tax and OverpaidAmt is 0. The balance due is
// paid by the customer via EFTPS, so ReturnData.IRSPaymentType is "EFTPS" and no
// IRSPayment object is sent (EFW would need the customer's bank account).
// ReturnData.DepositScheduleType is derived by buildDepositScheduleType (see there):
// $1,000 or less sends MINTAXLIABILITY alone; above that, a monthly
// schedule with the monthly liabilities and TotalQuarterTaxLiabilityAmt. Form8974 is omitted: there is no payroll tax credit.
// Columns: Social Security wages are the quarter's wages capped at the
// $184,500 wage base, Medicare wages are the quarter's wages, and
// additional-Medicare wages are the wages over $200,000; each Col2 amount is
// the rate on its Col1 amount (12.4% / 2.9% / 0.9%). For the known-good
// $2,000 run that is 248 + 58 + 0 = 306, and the total tax is 462.15 — the
// same total computeSandbox941Totals returns.
export function buildTaxBandits941Payload({ businessId, totals, employeeCnt, taxYear, quarter, pin, tenantId } = {}) {
  const computed = computeSandbox941Totals(totals);
  if (!computed.ok) return { ok: false, errors: computed.errors };
  if (!isNonEmptyString(businessId)) return { ok: false, errors: ['businessId'] };
  if (!isNonEmptyString(tenantId)) return { ok: false, errors: ['tenantId'] };
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) return { ok: false, errors: ['taxYear'] };
  if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) return { ok: false, errors: ['quarter'] };
  if (!Number.isInteger(employeeCnt) || employeeCnt < 0) return { ok: false, errors: ['employeeCnt'] };
  if (typeof pin !== 'string' || !PIN_PATTERN.test(pin.trim())) return { ok: false, errors: ['pin'] };
  const depositSchedule = buildDepositScheduleType({ totals, quarter });
  if (!depositSchedule.ok) return { ok: false, errors: depositSchedule.errors };
  const wages = computed.wages;
  const socialSecurityWages = roundCents(Math.min(wages, SOCIAL_SECURITY_WAGE_BASE));
  const medicareWages = wages;
  const additionalMedicareWages = roundCents(Math.max(0, wages - ADDITIONAL_MEDICARE_THRESHOLD));
  const socialSecurityTax = roundCents(socialSecurityWages * 0.124);
  const medicareTax = roundCents(medicareWages * 0.029);
  const additionalMedicareTax = roundCents(additionalMedicareWages * 0.009);
  const totalSocialSecurityMedicareTax = roundCents(socialSecurityTax + medicareTax + additionalMedicareTax);
  const totalTaxBeforeAdjustment = roundCents(computed.federalWithholding + totalSocialSecurityMedicareTax);
  return {
    ok: true,
    payload: {
      Form941Records: [
        {
          SequenceId: '001',
          ReturnHeader: {
            ReturnType: 'FORM941',
            TaxYr: String(taxYear),
            Qtr: `Q${quarter}`,
            Business: {
              BusinessId: businessId.trim(),
              PayerRef: tenantId.trim(),
            },
            SignatureDetails: {
              SignatureType: 'ONLINE_SIGN_PIN',
              OnlineSignaturePIN: { PIN: pin.trim() },
            },
            IsThirdPartyDesignee: false,
            BusinessStatusDetails: {
              IsBusinessClosed: false,
              IsBusinessTransferred: false,
              IsSeasonalEmployer: false,
            },
          },
          ReturnData: {
            Form941: {
              EmployeeCnt: employeeCnt,
              WagesAmt: wages,
              FedIncomeTaxWHAmt: computed.federalWithholding,
              WagesNotSubjToSSMedcrTaxInd: false,
              SocialSecurityTaxCashWagesAmt_Col1: socialSecurityWages,
              TaxableSocSecTipsAmt_Col1: 0,
              TaxableMedicareWagesTipsAmt_Col1: medicareWages,
              TxblWageTipsSubjAddnlMedcrAmt_Col1: additionalMedicareWages,
              SocialSecurityTaxAmt_Col2: socialSecurityTax,
              TaxOnSocialSecurityTipsAmt_Col2: 0,
              TaxOnMedicareWagesTipsAmt_Col2: medicareTax,
              TaxOnWageTipsSubjAddnlMedcrAmt_Col2: additionalMedicareTax,
              TotSSMdcrTaxAmt: totalSocialSecurityMedicareTax,
              TaxOnUnreportedTips3121qAmt: 0,
              TotalTaxBeforeAdjustmentAmt: totalTaxBeforeAdjustment,
              CurrentQtrFractionsCentsAmt: 0,
              CurrentQuarterSickPaymentAmt: 0,
              CurrQtrTipGrpTermLifeInsAdjAmt: 0,
              TotalTaxAfterAdjustmentAmt: totalTaxBeforeAdjustment,
              PayrollTaxCreditAmt: 0,
              IsPayrollTaxCredit: false,
              TotTaxAfterAdjustmentAndNonRfdCr: totalTaxBeforeAdjustment,
              TotTaxDepositAmt: 0,
              BalanceDueAmt: totalTaxBeforeAdjustment,
              OverpaidAmt: 0,
            },
            IRSPaymentType: 'EFTPS',
            DepositScheduleType: depositSchedule.depositSchedule,
          },
        },
      ],
    },
  };
}

// The stored queue record. It carries the totals and the sandbox submission id,
// never the PIN and never a credential.
export function buildFilingQueueItem({ tenantId, form, taxYear, quarter, totalTax, filingId, now } = {}) {
  const errors = [];
  if (!isNonEmptyString(tenantId)) errors.push('tenantId');
  if (!FILING_FORMS.includes(form)) errors.push('form');
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) errors.push('taxYear');
  if (form === '941' && (!Number.isInteger(quarter) || quarter < 1 || quarter > 4)) errors.push('quarter');
  if (!isFiniteNumber(totalTax)) errors.push('totalTax');
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    filing: {
      filingId: isNonEmptyString(filingId) ? filingId : null,
      tenantId: tenantId.trim(),
      form,
      taxYear,
      quarter: form === '941' ? quarter : null,
      status: 'queued',
      sandboxSubmissionId: null,
      totalTax: roundCents(totalTax),
      environment: FILING_ENVIRONMENT,
      feeNote: FILING_FEE_NOTE,
      createdAt: now ?? new Date().toISOString(),
    },
  };
}

// Sandbox endpoint paths, one per form. The client only ever calls these
// against TAX_BANDITS_SANDBOX_BASE_URL.
export function filingCreatePath(form) {
  if (!FILING_FORMS.includes(form)) throw new TypeError(`unsupported filing form: ${form}`);
  const resource = form === 'W-2' ? 'FormW2' : `Form${form}`;
  return `/v1.7.3/${resource}/Create`;
}

export function businessCreatePath() {
  return '/v1.7.3/Business/Create';
}

// The Business/Create reference publishes no distinct duplicate-EIN error
// code: a duplicate comes back in the same generic Errors[] shape as any
// other 400. Detect it from the provider's own message so the loader can
// surface it and stop instead of retrying the create.
export function isTaxBanditsDuplicateBusiness(detail) {
  if (typeof detail !== 'string') return false;
  return /duplicate|already exists|already registered|already associated/i.test(detail);
}

export function filingStatusPath(form, submissionId) {
  if (!FILING_FORMS.includes(form)) throw new TypeError(`unsupported filing form: ${form}`);
  if (!isNonEmptyString(submissionId)) throw new TypeError('submissionId is required');
  const resource = form === 'W-2' ? 'FormW2' : `Form${form}`;
  return `/v1.7.3/${resource}/Status?SubmissionId=${encodeURIComponent(submissionId)}`;
}

// Map a provider status string onto a filing status. Unknown provider statuses
// return ok: false so the queue keeps its current status instead of guessing.
export function parseTaxBanditsStatus(body = {}) {
  const raw = typeof body?.Status === 'string' ? body.Status.trim().toLowerCase() : '';
  if (!raw) return { ok: false, error: 'status' };
  if (raw.includes('accept')) return { ok: true, status: 'accepted' };
  if (raw.includes('reject')) return { ok: true, status: 'rejected' };
  if (raw.includes('transmit') || raw.includes('submit')) return { ok: true, status: 'submitted' };
  return { ok: false, error: 'status' };
}

function assertSandboxUrl(url) {
  const parsed = new URL(url);
  if (parsed.hostname !== TAX_BANDITS_SANDBOX_HOST) {
    throw new Error('TaxBandits filing is sandbox only');
  }
  return parsed;
}

// Sandbox client. fetch and getAccessToken are injected: the server composition
// supplies the global fetch and the server-side access token, and this module
// never sees a client id, secret or user token. The PIN travels in the request
// body only and is never logged or stored by this client.
// First non-empty Message from an Errors value that may be an array or a
// single object. TaxBandits returns Errors in both shapes.
function firstTaxBanditsErrorMessage(errors) {
  if (Array.isArray(errors)) {
    const entry = errors.find((item) => typeof item?.Message === 'string' && item.Message.trim().length > 0);
    return entry ? entry.Message.trim() : null;
  }
  if (errors && typeof errors === 'object' && typeof errors.Message === 'string' && errors.Message.trim().length > 0) {
    return errors.Message.trim();
  }
  return null;
}

// First non-empty Message from a records array (FormRecords.ErrorRecords,
// Form941Records). Each record carries its own Errors value.
function firstTaxBanditsRecordErrorMessage(records) {
  if (!Array.isArray(records)) return null;
  for (const record of records) {
    const message = firstTaxBanditsErrorMessage(record?.Errors);
    if (message) return message;
  }
  return null;
}

// Read the sandbox response as text first so the raw rejection is kept for
// logging; fall back to json() for callers (tests) that only provide it.
async function readTaxBanditsResponseBody(response) {
  if (typeof response?.text === 'function') {
    const rawBody = await response.text().catch(() => '');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }
    return { body, rawBody: typeof rawBody === 'string' ? rawBody : '' };
  }
  if (typeof response?.json === 'function') {
    const body = await response.json().catch(() => ({}));
    return { body: body ?? {}, rawBody: body ? JSON.stringify(body) : '' };
  }
  return { body: {}, rawBody: '' };
}

// Log one JSON line for a sandbox rejection. The request payload is never
// logged (it contains the IRS online signature PIN); keys matching the redaction pattern
// are replaced, and the raw body is parsed first so the replacer can redact
// nested keys inside it too.
function logTaxBanditsRejection({ action, form, statusCode, detail, rawBody }) {
  let rawBodyForLog = rawBody ?? null;
  if (typeof rawBodyForLog === 'string' && rawBodyForLog.length > 0) {
    try {
      rawBodyForLog = JSON.parse(rawBodyForLog);
    } catch {
      rawBodyForLog = rawBody;
    }
  }
  console.log(JSON.stringify({ event: 'taxbandits_rejection', action, form, statusCode, detail, rawBody: rawBodyForLog }, (key, value) => /pin|token|authorization/i.test(key) ? '[REDACTED]' : value));
}

// TaxBandits puts the error in several places (developer.taxbandits.com/blog/
// error-handling-tbs-api/): top-level Errors, a top-level StatusMessage,
// FormRecords.Errors / FormRecords.ErrorRecords, and for 941 creates the
// Form941Records wrapper. Read them in priority order and return the first
// non-empty message; only the server-provided message is ever returned.
function extractTaxBanditsErrorDetail(body) {
  const statusMessage = typeof body?.StatusMessage === 'string' ? body.StatusMessage.trim() : '';
  const candidates = [
    firstTaxBanditsErrorMessage(body?.Errors),
    statusMessage.length > 0 && statusMessage.toLowerCase() !== 'success' ? statusMessage : null,
    firstTaxBanditsErrorMessage(body?.FormRecords?.Errors),
    firstTaxBanditsRecordErrorMessage(body?.FormRecords?.ErrorRecords),
    firstTaxBanditsRecordErrorMessage(body?.Form941Records),
    typeof body?.Message === 'string' && body.Message.trim().length > 0 ? body.Message.trim() : null,
  ];
  const message = candidates.find((candidate) => candidate !== null && candidate.length > 0);
  return (message ?? 'taxbandits_rejected').slice(0, 500);
}

export function createTaxBanditsSandboxClient({ fetch: fetchImpl, getAccessToken, baseUrl = TAX_BANDITS_SANDBOX_BASE_URL } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch is required');
  if (typeof getAccessToken !== 'function') throw new TypeError('getAccessToken is required');
  assertSandboxUrl(baseUrl);
  const base = baseUrl.replace(/\/$/, '');

  async function submitFiling({ form, payload } = {}) {
    const token = await getAccessToken();
    if (!isNonEmptyString(token)) return { ok: false, error: 'taxbandits_not_configured' };
    const response = await fetchImpl(`${base}${filingCreatePath(form)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const { body, rawBody } = await readTaxBanditsResponseBody(response);
    if (!response.ok) return { ok: false, error: 'taxbandits_rejected', statusCode: response.status, detail: extractTaxBanditsErrorDetail(body), rawBody: rawBody.slice(0, 2000) };
    const submissionId = typeof body?.SubmissionId === 'string' ? body.SubmissionId : null;
    return { ok: true, submissionId, status: 'submitted', providerStatus: typeof body?.Status === 'string' ? body.Status : null };
  }

  // Create the TaxBandits business for a 941 filing (POST /v1.7.3/Business/
  // Create) and return its BusinessId. Same token, host lock, error extractor
  // and rejection shape as submitFiling. A 200 without a BusinessId is a
  // failure: the loader cannot file a 941 without one.
  async function createBusiness(payload) {
    const token = await getAccessToken();
    if (!isNonEmptyString(token)) return { ok: false, error: 'taxbandits_not_configured' };
    const response = await fetchImpl(`${base}${businessCreatePath()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const { body, rawBody } = await readTaxBanditsResponseBody(response);
    if (!response.ok) return { ok: false, error: 'taxbandits_rejected', statusCode: response.status, detail: extractTaxBanditsErrorDetail(body), rawBody: rawBody.slice(0, 2000) };
    const businessId = typeof body?.BusinessId === 'string' ? body.BusinessId : null;
    if (!businessId) return { ok: false, error: 'taxbandits_missing_business_id', statusCode: response.status, detail: 'TaxBandits accepted the business but returned no BusinessId', rawBody: rawBody.slice(0, 2000) };
    return { ok: true, businessId };
  }

  async function refreshFilingStatus({ form, submissionId } = {}) {
    const token = await getAccessToken();
    if (!isNonEmptyString(token)) return { ok: false, error: 'taxbandits_not_configured' };
    const response = await fetchImpl(`${base}${filingStatusPath(form, submissionId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    const { body, rawBody } = await readTaxBanditsResponseBody(response);
    if (!response.ok) return { ok: false, error: 'taxbandits_rejected', statusCode: response.status, detail: extractTaxBanditsErrorDetail(body), rawBody: rawBody.slice(0, 2000) };
    const parsed = parseTaxBanditsStatus(body);
    if (!parsed.ok) return { ok: false, error: 'status' };
    return { ok: true, status: parsed.status, providerStatus: typeof body?.Status === 'string' ? body.Status : null };
  }

  return { submitFiling, createBusiness, refreshFilingStatus };
}

// Filing loader (Slice 6). Runs inside the composition's transaction, behind the same tenancy and RLS
// as the tax center. The TaxBandits sandbox client is injected as a factory. Without one, submit-filing only queues the filing.
const FILING_ROW_COLUMNS = [
  'filing_id',
  'tenant_id',
  'form_text',
  'tax_year',
  'quarter',
  'status',
  'sandbox_submission_id',
  'total_tax',
  'submitted_at',
  'created_at',
  'updated_at',
].join(', ');

function toFilingResponse(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    filingId: row.filing_id ?? null,
    tenantId: row.tenant_id ?? null,
    form: row.form_text ?? null,
    taxYear: row.tax_year ?? null,
    quarter: row.quarter ?? null,
    status: row.status ?? null,
    sandboxSubmissionId: row.sandbox_submission_id ?? null,
    totalTax:
      row.total_tax === null || row.total_tax === undefined
        ? null
        : Number(row.total_tax),
    environment: FILING_ENVIRONMENT,
    feeNote: FILING_FEE_NOTE,
    submittedAt: row.submitted_at ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function toFilingCompanyInput(row) {
  return {
    legalName: row.legal_name,
    ein: row.ein,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    paySchedule: row.pay_schedule,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    businessType: row.business_type,
    signingAuthority: row.signing_authority,
  };
}

export function createFilingLoader({ query, createTaxBanditsClient = null, loadTaxCenter = null } = {}) {
  if (typeof query !== 'function') throw new TypeError('query_required');
  if (createTaxBanditsClient !== null && typeof createTaxBanditsClient !== 'function') {
    throw new TypeError('create_tax_bandits_client_required');
  }
  if (loadTaxCenter !== null && typeof loadTaxCenter !== 'function') {
    throw new TypeError('load_tax_center_required');
  }
  const loadTaxCenterForTenant =
    loadTaxCenter ?? createTaxCenterLoader({ query }).loadTaxCenter;

  function taxBanditsClient() {
    if (typeof createTaxBanditsClient !== 'function') return null;
    const client = createTaxBanditsClient();
    if (!client || typeof client !== 'object') return null;
    return client;
  }

  async function loadCompanyForFiling(tenantId) {
    const row = await loadCompanyByTenant(query, tenantId);
    if (!row) return { ok: false, status: 400, error: 'invalid_company' };
    const validated = validateFilingCompany(toFilingCompanyInput(row));
    if (!validated.ok) return { ok: false, status: 400, error: 'invalid_company' };
    const storedBusinessId =
      typeof row.taxbandits_business_id === 'string' && row.taxbandits_business_id.trim().length > 0
        ? row.taxbandits_business_id.trim()
        : null;
    return { ok: true, company: validated.company, taxbanditsBusinessId: storedBusinessId };
  }

  // Employees with wages in the quarter, for Form941 EmployeeCnt. The
  // tax-center period row carries payRunIds (and payRunCount) but no employee
  // count, so count the distinct employees with wages on the quarter's
  // finalized pay-run lines.
  async function loadQuarterEmployeeCount({ tenantId, payRunIds }) {
    if (!Array.isArray(payRunIds) || payRunIds.length === 0) return 0;
    const result = await query(
      `SELECT COUNT(DISTINCT employee_id) AS employee_cnt FROM payrollcheck.payroll_pay_run_lines WHERE tenant_id = $1 AND pay_run_id = ANY($2::uuid[]) AND gross > 0`,
      [tenantId, payRunIds],
    );
    const count = Number(result?.rows?.[0]?.employee_cnt);
    return Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 0;
  }

  async function loadQuarterTotals({ tenantId, taxYear, quarter }) {
    const summary = await loadTaxCenterForTenant(tenantId);
    const period = Array.isArray(summary?.form941)
      ? summary.form941.find((entry) => entry.year === taxYear && entry.quarter === quarter)
      : undefined;
    if (!period) return { ok: false, status: 404, error: 'filing_period_not_found' };
    const computed = computeSandbox941Totals(period);
    if (!computed.ok) return { ok: false, status: 404, error: 'filing_period_not_found' };
    const employeeCnt = await loadQuarterEmployeeCount({ tenantId, payRunIds: period.payRunIds });
    return { ok: true, totals: period, totalTax: computed.totalTax, employeeCnt };
  }

  async function queueFilings(tenantId) {
    const result = await query(
      `SELECT ${FILING_ROW_COLUMNS} FROM payrollcheck.tax_filings WHERE tenant_id = $1 ORDER BY created_at DESC, filing_id DESC`,
      [tenantId],
    );
    return { ok: true, filings: result.rows.map((row) => toFilingResponse(row)) };
  }

  async function submitFiling({ tenantId, form, taxYear, quarter, pin }) {
    if (form !== '941') return { ok: false, status: 400, error: 'unsupported_form' };
    const company = await loadCompanyForFiling(tenantId);
    if (!company.ok) return company;
    const quarterTotals = await loadQuarterTotals({ tenantId, taxYear, quarter });
    if (!quarterTotals.ok) return quarterTotals;
    const inserted = await query(
      `INSERT INTO payrollcheck.tax_filings (tenant_id, form_text, tax_year, quarter, status, sandbox_submission_id, submitted_at, total_tax) VALUES ($1, $2, $3, $4, 'queued', NULL, NULL, $5) RETURNING ${FILING_ROW_COLUMNS}`,
      [tenantId, form, taxYear, quarter, quarterTotals.totalTax],
    );
    const filingRow = inserted.rows[0];
    if (!filingRow) return { ok: false, status: 503, error: 'unavailable' };
    const client = taxBanditsClient();
    if (!client) return { ok: true, filing: toFilingResponse(filingRow) };
    // Resolve the TaxBandits BusinessId before building the 941 payload. A
    // stored id is always reused: Business/Create is never called for a
    // tenant that already has one, so a second filing cannot create a
    // duplicate TaxBandits business. The queued row is already inserted, so
    // a Business/Create failure has a filing to mark failed — the same
    // pattern as a submit failure below.
    let businessId = company.taxbanditsBusinessId;
    if (!businessId) {
      const business = buildTaxBanditsBusinessCreatePayload(company.company, tenantId);
      if (!business.ok) {
        await query(
          `UPDATE payrollcheck.tax_filings SET status = 'failed', updated_at = NOW() WHERE filing_id = $1 AND tenant_id = $2`,
          [filingRow.filing_id, tenantId],
        );
        return { ok: false, status: 400, error: 'invalid_request' };
      }
      let created;
      try {
        created = await client.createBusiness(business.payload);
      } catch {
        created = { ok: false, error: 'taxbandits_rejected' };
      }
      if (!created || created.ok !== true) {
        await query(
          `UPDATE payrollcheck.tax_filings SET status = 'failed', updated_at = NOW() WHERE filing_id = $1 AND tenant_id = $2`,
          [filingRow.filing_id, tenantId],
        );
        logTaxBanditsRejection({ action: 'create-business', form, statusCode: created?.statusCode ?? null, detail: created?.detail ?? created?.error ?? 'taxbandits_rejected', rawBody: created?.rawBody ?? null });
        return { ok: false, status: 503, error: created?.detail ?? created?.error ?? 'taxbandits_rejected' };
      }
      businessId = created.businessId;
      await query(
        `UPDATE payrollcheck.payroll_companies SET taxbandits_business_id = $1, updated_at = NOW() WHERE tenant_id = $2`,
        [businessId, tenantId],
      );
    }
    const built = buildTaxBandits941Payload({
      businessId,
      totals: quarterTotals.totals,
      employeeCnt: quarterTotals.employeeCnt,
      taxYear,
      quarter,
      pin,
      tenantId,
    });
    if (!built.ok) {
      await query(
        `UPDATE payrollcheck.tax_filings SET status = 'failed', updated_at = NOW() WHERE filing_id = $1 AND tenant_id = $2`,
        [filingRow.filing_id, tenantId],
      );
      return { ok: false, status: 400, error: 'invalid_request' };
    }
    let submitted;
    try {
      submitted = await client.submitFiling({ form, payload: built.payload });
    } catch {
      submitted = { ok: false, error: 'taxbandits_rejected' };
    }
    if (!submitted || submitted.ok !== true) {
      await query(
        `UPDATE payrollcheck.tax_filings SET status = 'failed', updated_at = NOW() WHERE filing_id = $1 AND tenant_id = $2`,
        [filingRow.filing_id, tenantId],
      );
      logTaxBanditsRejection({ action: 'submit-filing', form, statusCode: submitted?.statusCode ?? null, detail: submitted?.detail ?? submitted?.error ?? 'taxbandits_rejected', rawBody: submitted?.rawBody ?? null });
      return { ok: false, status: 503, error: submitted?.detail ?? submitted?.error ?? 'taxbandits_rejected' };
    }
    const updated = await query(
      `UPDATE payrollcheck.tax_filings SET status = 'submitted', sandbox_submission_id = $1, submitted_at = NOW(), updated_at = NOW() WHERE filing_id = $2 AND tenant_id = $3 RETURNING ${FILING_ROW_COLUMNS}`,
      [submitted.submissionId, filingRow.filing_id, tenantId],
    );
    return { ok: true, filing: toFilingResponse(updated.rows[0] ?? filingRow) };
  }

  async function refreshFilingStatus({ tenantId, filingId }) {
    const found = await query(
      `SELECT ${FILING_ROW_COLUMNS} FROM payrollcheck.tax_filings WHERE tenant_id = $1 AND filing_id = $2`,
      [tenantId, filingId],
    );
    const row = found.rows[0];
    if (!row) return { ok: false, status: 404, error: 'filing_not_found' };
    if (!row.sandbox_submission_id) return { ok: false, status: 409, error: 'filing_not_submitted' };
    const client = taxBanditsClient();
    if (!client) return { ok: false, status: 503, error: 'unavailable' };
    let refreshed;
    try {
      refreshed = await client.refreshFilingStatus({ form: row.form_text, submissionId: row.sandbox_submission_id });
    } catch {
      refreshed = { ok: false, error: 'taxbandits_rejected' };
    }
    if (!refreshed || refreshed.ok !== true) {
      logTaxBanditsRejection({ action: 'refresh-status', form: row.form_text, statusCode: refreshed?.statusCode ?? null, detail: refreshed?.detail ?? refreshed?.error ?? 'taxbandits_rejected', rawBody: refreshed?.rawBody ?? null });
      return { ok: false, status: 503, error: refreshed?.detail ?? refreshed?.error ?? 'taxbandits_rejected' };
    }
    if (refreshed.status !== 'submitted' && refreshed.status !== 'accepted' && refreshed.status !== 'rejected') {
      return { ok: true, filing: toFilingResponse(row) };
    }
    const updated = await query(
      `UPDATE payrollcheck.tax_filings SET status = $1, updated_at = NOW() WHERE filing_id = $2 AND tenant_id = $3 RETURNING ${FILING_ROW_COLUMNS}`,
      [refreshed.status, filingId, tenantId],
    );
    return { ok: true, filing: toFilingResponse(updated.rows[0] ?? row) };
  }

  async function loadFiling({ tenantId, action, form, taxYear, quarter, pin, filingId }) {
    if (action === 'queue') return queueFilings(tenantId);
    if (action === 'submit-filing') return submitFiling({ tenantId, form, taxYear, quarter, pin });
    if (action === 'refresh-status') return refreshFilingStatus({ tenantId, filingId });
    return { ok: false, status: 400, error: 'invalid_request' };
  }

  return Object.freeze({ loadFiling });
}
