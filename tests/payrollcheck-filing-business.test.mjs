// Slice 6 — TaxBandits Business/Create first, then the Form941Records 941 payload
// (docs/payrollcheck-360-integration-plan.md). Companion to
// payrollcheck-filing.test.mjs: the Business/Create builder, the sandbox client's
// createBusiness and the loader's BusinessId resolution live here, so the filing
// test file stays focused on the queue/submit/refresh flow. The known-good numbers
// come from the assignment's Nov 25 sandbox test filing: a $2,000 biweekly run
// (gross 2000, federal 156.15, SS 124/124, Medicare 29/29) gives a sandbox 941
// total of 462.15, which is the tax-center totalTax of 309.15 plus the employer's
// matching FICA (153).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAX_BANDITS_SANDBOX_BASE_URL,
  TAX_BANDITS_BUSINESS_TYPES,
  buildTaxBanditsBusinessCreatePayload,
  buildTaxBandits941Payload,
  businessCreatePath,
  isTaxBanditsDuplicateBusiness,
  createFilingLoader,
  createTaxBanditsSandboxClient,
} from '../src/payrollcheck/payrollcheck-filing.mjs';

const TEST_COMPANY = {
  legalName: 'TEST ONLY - Verification Company',
  ein: '26-4839175',
  addressLine1: '1 Test Way',
  addressLine2: null,
  city: 'Albany',
  state: 'NY',
  postalCode: '12201',
  contactEmail: 'test@example.com',
  contactPhone: '(518) 555-0100',
  businessType: 'llc',
  signingAuthority: 'Test Signer, President',
};

// The known-good $2,000 biweekly run: employee-side totals from the tax center.
const KNOWN_GOOD_TOTALS = {
  wages: 2000,
  federalWithholding: 156.15,
  socialSecurity: 124,
  medicare: 29,
  additionalMedicare: 0,
};

const FILING_TENANT = '33333333-cccc-4333-8333-333333333333';

const COMPANY_ROW = {
  company_id: 'company-1',
  tenant_id: FILING_TENANT,
  legal_name: 'TEST ONLY - Verification Company',
  ein: '26-4839175',
  address_line1: '1 Test Way',
  address_line2: null,
  city: 'Albany',
  state: 'NY',
  postal_code: '12201',
  pay_schedule: 'biweekly',
  contact_email: 'test@example.com',
  contact_phone: '(518) 555-0100',
  business_type: 'llc',
  signing_authority: 'Test Signer, President',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const TAX_CENTER_PERIOD = {
  form: '941',
  year: 2026,
  quarter: 4,
  payRunCount: 1,
  payRunIds: ['pay-run-1'],
  depositDates: [],
  deposits: [],
  ...KNOWN_GOOD_TOTALS,
  fica: 153,
  totalTax: 309.15,
  reconciled: true,
};

const QUEUED_ROW = {
  filing_id: 'filing-1',
  tenant_id: FILING_TENANT,
  form_text: '941',
  tax_year: 2026,
  quarter: 4,
  status: 'queued',
  sandbox_submission_id: null,
  total_tax: '462.15',
  submitted_at: null,
  created_at: '2026-11-27T00:00:00.000Z',
  updated_at: '2026-11-27T00:00:00.000Z',
};

const SUBMITTED_ROW = {
  ...QUEUED_ROW,
  status: 'submitted',
  sandbox_submission_id: 'sub-1',
  submitted_at: '2026-11-27T00:00:00.000Z',
};

const SUBMIT_ARGS = {
  tenantId: FILING_TENANT,
  action: 'submit-filing',
  form: '941',
  taxYear: 2026,
  quarter: 4,
  pin: '1234567890',
};

function assertFilingError(result, status, error) {
  assert.equal(result.ok, false);
  assert.equal(result.status, status);
  assert.equal(result.error, error);
}

function makeFilingQuery({ companyRow = COMPANY_ROW, filings = [SUBMITTED_ROW], employeeCount = 1 } = {}) {
  const calls = [];
  let inserted = null;
  const query = async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('payroll_companies')) {
      return { rows: companyRow ? [companyRow] : [] };
    }
    if (sql.includes('COUNT(DISTINCT employee_id)')) {
      return { rows: [{ employee_cnt: employeeCount }] };
    }
    if (sql.includes('INSERT INTO payrollcheck.tax_filings')) {
      inserted = {
        filing_id: 'filing-1',
        tenant_id: params[0],
        form_text: params[1],
        tax_year: params[2],
        quarter: params[3],
        status: 'queued',
        sandbox_submission_id: null,
        total_tax: params[4],
        submitted_at: null,
        created_at: '2026-11-27T00:00:00.000Z',
        updated_at: '2026-11-27T00:00:00.000Z',
      };
      return { rows: [inserted] };
    }
    if (sql.includes("SET status = 'submitted'")) {
      return {
        rows: [{
          ...(inserted ?? SUBMITTED_ROW),
          status: 'submitted',
          sandbox_submission_id: params[0],
          submitted_at: '2026-11-27T00:00:00.000Z',
        }],
      };
    }
    if (sql.includes("SET status = 'failed'")) return { rows: [] };
    if (sql.includes('SET status = $1')) {
      return { rows: [{ ...SUBMITTED_ROW, status: params[0] }] };
    }
    if (sql.includes('FROM payrollcheck.tax_filings')) {
      if (sql.includes('ORDER BY')) return { rows: filings };
      return { rows: filings.slice(0, 1) };
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  return { query, calls };
}

function makeTaxBanditsClient({ submitResult = null, refreshResult = null, createResult = null } = {}) {
  const calls = { submit: [], refresh: [], create: [] };
  const client = {
    submitFiling: async (args) => {
      calls.submit.push(args);
      return submitResult ?? { ok: true, submissionId: 'sub-1', status: 'submitted', providerStatus: 'Transmitted' };
    },
    createBusiness: async (payload) => {
      calls.create.push(payload);
      return createResult ?? { ok: true, businessId: 'business-1' };
    },
    refreshFilingStatus: async (args) => {
      calls.refresh.push(args);
      return refreshResult ?? { ok: true, status: 'accepted', providerStatus: 'Accepted' };
    },
  };
  return { calls, client };
}

function makeFilingLoader({ query, client }) {
  return createFilingLoader({
    query,
    createTaxBanditsClient: () => client,
    loadTaxCenter: async () => ({ tenantId: FILING_TENANT, form941: [TAX_CENTER_PERIOD], form940: [] }),
  });
}

test('Business/Create payload maps the validated company and the tenant PayerRef', () => {
  const built = buildTaxBanditsBusinessCreatePayload(TEST_COMPANY, FILING_TENANT);
  assert.equal(built.ok, true);
  const payload = built.payload;
  assert.equal(payload.BusinessNm, 'TEST ONLY - Verification Company');
  assert.equal(payload.PayerRef, FILING_TENANT);
  assert.equal(payload.IsEIN, true);
  assert.equal(payload.EINorSSN, '26-4839175');
  assert.equal(payload.Email, 'test@example.com');
  assert.equal(payload.ContactNm, 'Test Signer, President');
  assert.equal(payload.Phone, '5185550100');
  assert.equal(payload.BusinessType, 'PART');
  assert.deepEqual(payload.SigningAuthority, {
    Name: 'Test Signer, President',
    Phone: '5185550100',
    BusinessMemberType: 'MANAGINGMEMBER',
  });
  assert.equal(payload.KindOfPayer, 'REGULAR941');
  assert.equal(payload.IsBusinessTerminated, false);
  assert.equal(payload.IsForeign, false);
  assert.deepEqual(payload.USAddress, {
    Address1: '1 Test Way',
    City: 'Albany',
    State: 'NY',
    ZipCd: '12201',
  });
  assert.ok(!('KindOfEmployer' in payload));
});

test('Business/Create maps every 360 business type to a TaxBandits code', () => {
  const cases = [
    ['sole_proprietor', 'SPRO', 'OWNER'],
    ['partnership', 'PART', 'PARTNER'],
    ['llc', 'PART', 'MANAGINGMEMBER'],
    ['corporation', 'CORP', 'PRESIDENT'],
    ['s_corporation', 'CORP', 'PRESIDENT'],
    ['nonprofit', 'EORG', 'PRESIDENT'],
  ];
  for (const [businessType, code, memberType] of cases) {
    assert.equal(TAX_BANDITS_BUSINESS_TYPES[businessType], code);
    const built = buildTaxBanditsBusinessCreatePayload({ ...TEST_COMPANY, businessType }, FILING_TENANT);
    assert.equal(built.ok, true);
    assert.equal(built.payload.BusinessType, code);
    assert.equal(built.payload.SigningAuthority.BusinessMemberType, memberType);
  }
});

test('Business/Create payload rejects an incomplete company and a missing tenant', () => {
  const incomplete = buildTaxBanditsBusinessCreatePayload({ ...TEST_COMPANY, contactEmail: '' }, FILING_TENANT);
  assert.equal(incomplete.ok, false);
  assert.ok(incomplete.errors.includes('contactEmail'));
  const missingTenant = buildTaxBanditsBusinessCreatePayload(TEST_COMPANY, '');
  assert.equal(missingTenant.ok, false);
  assert.deepEqual(missingTenant.errors, ['tenantId']);
});

test('941 payload is the Form941Records shape with the known-good 462.15 total', () => {
  const built = buildTaxBandits941Payload({
    businessId: 'business-1',
    totals: KNOWN_GOOD_TOTALS,
    employeeCnt: 1,
    taxYear: 2026,
    quarter: 4,
    pin: '1234567890',
    tenantId: FILING_TENANT,
  });
  assert.equal(built.ok, true);
  const payload = built.payload;
  assert.deepEqual(Object.keys(payload), ['Form941Records']);
  assert.equal(payload.Form941Records.length, 1);
  const record = payload.Form941Records[0];
  assert.equal(record.SequenceId, '001');
  assert.equal(record.ReturnHeader.ReturnType, 'FORM941');
  assert.equal(record.ReturnHeader.TaxYr, '2026');
  assert.equal(record.ReturnHeader.Qtr, 'Q4');
  assert.deepEqual(record.ReturnHeader.Business, { BusinessId: 'business-1', PayerRef: FILING_TENANT });
  assert.deepEqual(record.ReturnHeader.SignatureDetails, {
    SignatureType: 'ONLINE_SIGN_PIN',
    OnlineSignaturePIN: { PIN: '1234567890' },
  });
  assert.equal(record.ReturnHeader.IsThirdPartyDesignee, false);
  assert.deepEqual(record.ReturnHeader.BusinessStatusDetails, {
    IsBusinessClosed: false,
    IsBusinessTransferred: false,
    IsSeasonalEmployer: false,
  });
  const form941 = record.ReturnData.Form941;
  assert.equal(form941.EmployeeCnt, 1);
  assert.equal(form941.WagesAmt, 2000);
  assert.equal(form941.FedIncomeTaxWHAmt, 156.15);
  assert.equal(form941.WagesNotSubjToSSMedcrTaxInd, false);
  assert.equal(form941.SocialSecurityTaxCashWagesAmt_Col1, 2000);
  assert.equal(form941.TaxableSocSecTipsAmt_Col1, 0);
  assert.equal(form941.TaxableMedicareWagesTipsAmt_Col1, 2000);
  assert.equal(form941.TxblWageTipsSubjAddnlMedcrAmt_Col1, 0);
  assert.equal(form941.SocialSecurityTaxAmt_Col2, 248);
  assert.equal(form941.TaxOnSocialSecurityTipsAmt_Col2, 0);
  assert.equal(form941.TaxOnMedicareWagesTipsAmt_Col2, 58);
  assert.equal(form941.TaxOnWageTipsSubjAddnlMedcrAmt_Col2, 0);
  assert.equal(form941.TotSSMdcrTaxAmt, 306);
  assert.equal(form941.TaxOnUnreportedTips3121qAmt, 0);
  assert.equal(form941.TotalTaxBeforeAdjustmentAmt, 462.15);
  assert.equal(form941.CurrentQtrFractionsCentsAmt, 0);
  assert.equal(form941.CurrentQuarterSickPaymentAmt, 0);
  assert.equal(form941.CurrQtrTipGrpTermLifeInsAdjAmt, 0);
  assert.equal(form941.TotalTaxAfterAdjustmentAmt, 462.15);
  assert.equal(form941.PayrollTaxCreditAmt, 0);
  assert.equal(form941.IsPayrollTaxCredit, false);
  assert.equal(form941.TotTaxAfterAdjustmentAndNonRfdCr, 462.15);
  assert.equal(form941.TotTaxDepositAmt, 0);
  assert.equal(form941.BalanceDueAmt, 462.15);
  assert.equal(form941.OverpaidAmt, 0);
  assert.equal(record.ReturnData.IRSPaymentType, 'EFTPS');
  assert.ok(!('IRSPayment' in form941));
  assert.deepEqual(record.ReturnData.DepositScheduleType, { DepositorType: 'MINTAXLIABILITY' });
});

test('941 payload caps Social Security wages at the 184,500 wage base', () => {
  const built = buildTaxBandits941Payload({
    businessId: 'business-1',
    totals: {
      wages: 250000,
      federalWithholding: 156.15,
      socialSecurity: 15500,
      medicare: 7250,
      additionalMedicare: 450,
    },
    employeeCnt: 3,
    taxYear: 2026,
    quarter: 4,
    pin: '1234567890',
    tenantId: FILING_TENANT,
  });
  assert.equal(built.ok, true);
  const form941 = built.payload.Form941Records[0].ReturnData.Form941;
  assert.equal(form941.EmployeeCnt, 3);
  assert.equal(form941.WagesAmt, 250000);
  assert.equal(form941.SocialSecurityTaxCashWagesAmt_Col1, 184500);
  assert.equal(form941.SocialSecurityTaxAmt_Col2, 22878);
  assert.equal(form941.TaxableMedicareWagesTipsAmt_Col1, 250000);
  assert.equal(form941.TaxOnMedicareWagesTipsAmt_Col2, 7250);
  assert.equal(form941.TxblWageTipsSubjAddnlMedcrAmt_Col1, 50000);
  assert.equal(form941.TaxOnWageTipsSubjAddnlMedcrAmt_Col2, 450);
  assert.equal(form941.TotSSMdcrTaxAmt, 30578);
  assert.equal(form941.TotalTaxBeforeAdjustmentAmt, 30734.15);
  assert.equal(form941.BalanceDueAmt, 30734.15);
});

test('941 payload rejects a missing BusinessId, a bad PIN and a bad quarter', () => {
  const base = {
    businessId: 'business-1',
    totals: KNOWN_GOOD_TOTALS,
    employeeCnt: 1,
    taxYear: 2026,
    quarter: 4,
    pin: '1234567890',
    tenantId: FILING_TENANT,
  };
  const missingBusiness = buildTaxBandits941Payload({ ...base, businessId: '' });
  assert.equal(missingBusiness.ok, false);
  assert.deepEqual(missingBusiness.errors, ['businessId']);
  const badPin = buildTaxBandits941Payload({ ...base, pin: '1234' });
  assert.equal(badPin.ok, false);
  assert.deepEqual(badPin.errors, ['pin']);
  const badQuarter = buildTaxBandits941Payload({ ...base, quarter: 5 });
  assert.equal(badQuarter.ok, false);
  assert.deepEqual(badQuarter.errors, ['quarter']);
});

test('businessCreatePath is the v1.7.3 Business/Create endpoint', () => {
  assert.equal(businessCreatePath(), '/v1.7.3/Business/Create');
});

test('duplicate business detection reads the provider message', () => {
  assert.equal(isTaxBanditsDuplicateBusiness('A business with this EIN already exists'), true);
  assert.equal(isTaxBanditsDuplicateBusiness('Duplicate business found'), true);
  assert.equal(isTaxBanditsDuplicateBusiness('Business already registered'), true);
  assert.equal(isTaxBanditsDuplicateBusiness('EIN already associated with another business'), true);
  assert.equal(isTaxBanditsDuplicateBusiness('Validation error has occurred'), false);
  assert.equal(isTaxBanditsDuplicateBusiness(''), false);
  assert.equal(isTaxBanditsDuplicateBusiness(null), false);
  assert.equal(isTaxBanditsDuplicateBusiness(undefined), false);
});

test('sandbox client createBusiness posts to Business/Create and returns the BusinessId', async () => {
  const calls = [];
  const body = {
    StatusCode: 200,
    StatusName: 'Ok',
    StatusMessage: 'Successful API call',
    BusinessId: 'business-1',
    PayerRef: FILING_TENANT,
    IsEIN: true,
    EINorSSN: '26-4839175',
    BusinessNm: 'TEST ONLY - Verification Company',
    Errors: null,
  };
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const client = createTaxBanditsSandboxClient({ fetch: fetchImpl, getAccessToken: async () => 'sandbox-token' });
  const built = buildTaxBanditsBusinessCreatePayload(TEST_COMPANY, FILING_TENANT);
  assert.equal(built.ok, true);
  const result = await client.createBusiness(built.payload);
  assert.equal(result.ok, true);
  assert.equal(result.businessId, 'business-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${TAX_BANDITS_SANDBOX_BASE_URL}/v1.7.3/Business/Create`);
  assert.equal(calls[0].options.method, 'POST');
  assert.match(calls[0].options.body, /TEST ONLY - Verification Company/);
  assert.match(calls[0].options.body, /REGULAR941/);
});

test('sandbox client createBusiness surfaces a 400 Errors detail', async () => {
  const body = {
    StatusCode: 400,
    StatusName: 'BadRequest',
    StatusMessage: 'Validation error has occurred',
    Errors: [{ Id: 'F00-100029', Name: 'Business type is invalid', Message: 'Business type is invalid' }],
  };
  const fetchImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify(body),
    json: async () => body,
  });
  const client = createTaxBanditsSandboxClient({ fetch: fetchImpl, getAccessToken: async () => 'sandbox-token' });
  const result = await client.createBusiness({ BusinessNm: 'TEST ONLY - Verification Company' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'taxbandits_rejected');
  assert.equal(result.statusCode, 400);
  assert.equal(result.detail, 'Business type is invalid');
  assert.match(result.rawBody, /Business type is invalid/);
});

test('sandbox client createBusiness fails a 200 without a BusinessId', async () => {
  const body = {
    StatusCode: 200,
    StatusName: 'Ok',
    StatusMessage: 'Successful API call',
    Errors: null,
  };
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  });
  const client = createTaxBanditsSandboxClient({ fetch: fetchImpl, getAccessToken: async () => 'sandbox-token' });
  const result = await client.createBusiness({ BusinessNm: 'TEST ONLY - Verification Company' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'taxbandits_missing_business_id');
  assert.equal(result.statusCode, 200);
});

test('filing loader reuses a stored BusinessId and never calls createBusiness', async () => {
  const { query, calls } = makeFilingQuery({
    companyRow: { ...COMPANY_ROW, taxbandits_business_id: 'business-stored' },
  });
  const fake = makeTaxBanditsClient();
  const loader = makeFilingLoader({ query, client: fake.client });
  const result = await loader.loadFiling(SUBMIT_ARGS);
  assert.equal(result.ok, true);
  assert.equal(result.filing.status, 'submitted');
  assert.equal(result.filing.sandboxSubmissionId, 'sub-1');
  assert.equal(result.filing.totalTax, 462.15);
  assert.equal(fake.calls.create.length, 0);
  assert.equal(fake.calls.submit.length, 1);
  assert.equal(fake.calls.submit[0].payload.Form941Records[0].ReturnHeader.Business.BusinessId, 'business-stored');
  const form941 = fake.calls.submit[0].payload.Form941Records[0].ReturnData.Form941;
  assert.equal(fake.calls.submit[0].payload.Form941Records[0].ReturnData.IRSPaymentType, 'EFTPS');
  assert.deepEqual(fake.calls.submit[0].payload.Form941Records[0].ReturnData.DepositScheduleType, { DepositorType: 'MINTAXLIABILITY' });
  assert.ok(!('IRSPayment' in form941));
  assert.ok(!calls.some((call) => call.sql.includes('SET taxbandits_business_id')));
});

test('filing loader marks the filing failed on a duplicate-EIN Business/Create rejection', async () => {
  const { query, calls } = makeFilingQuery();
  const fake = makeTaxBanditsClient({
    createResult: {
      ok: false,
      error: 'taxbandits_rejected',
      statusCode: 400,
      detail: 'A business with this EIN already exists',
      rawBody: '{"StatusCode":400}',
    },
  });
  const loader = makeFilingLoader({ query, client: fake.client });
  const result = await loader.loadFiling(SUBMIT_ARGS);
  assertFilingError(result, 503, 'A business with this EIN already exists');
  assert.equal(isTaxBanditsDuplicateBusiness(result.error), true);
  assert.equal(fake.calls.create.length, 1);
  assert.equal(fake.calls.submit.length, 0);
  assert.ok(calls.some((call) => call.sql.includes("SET status = 'failed'")));
});
