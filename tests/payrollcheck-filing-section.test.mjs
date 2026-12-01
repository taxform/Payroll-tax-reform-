import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appHtmlPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'payrollcheck', 'app.html');
const appHtml = readFileSync(appHtmlPath, 'utf8');
const inlineScript = appHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

// Minimal DOM stub: just enough for app.html's inline script to run, plus the
// filing section. The filing section starts hidden, exactly as the markup
// declares it.
class FakeElement {
  constructor(tagName, id = '') {
    this.tagName = tagName;
    this.id = id;
    this.hidden = false;
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.placeholder = '';
    this.className = '';
    this.href = '';
    this.selected = false;
    this.onchange = null;
    this.children = [];
    this.listeners = {};
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  addEventListener(type, handler) {
    this.listeners[type] = handler;
  }
}

function buildDocument(created) {
  const byId = new Map();
  const ids = [
    'status-message', 'tenant-section', 'tenant-line', 'tenant-counts',
    'tenant-select', 'company-section', 'company-status', 'company-form',
    'company-legal-name', 'company-ein', 'company-address-line1',
    'company-address-line2', 'company-city', 'company-state',
    'company-postal-code', 'company-pay-schedule', 'company-contact-email',
    'company-contact-phone', 'company-business-type', 'company-signing-authority',
    'company-message', 'modules-section', 'modules-list', 'logout-button',
    'filing', 'filing-form', 'filing-form-type', 'filing-tax-year',
    'filing-quarter', 'filing-pin', 'filing-message', 'filing-result',
    'filing-refresh-status',
  ];
  for (const id of ids) {
    const tag = id.endsWith('-select') || id === 'company-pay-schedule' || id === 'filing-form-type' || id === 'filing-quarter' ? 'select'
      : id === 'company-form' || id === 'filing-form' ? 'form'
      : id.endsWith('-section') || id === 'filing' ? 'section'
      : id === 'modules-list' ? 'div'
      : id === 'logout-button' || id === 'filing-refresh-status' ? 'button'
      : 'input';
    byId.set(id, new FakeElement(tag, id));
  }
  for (const id of ['tenant-section', 'modules-section', 'company-section', 'filing']) {
    byId.get(id).hidden = true;
  }
  return {
    getElementById(id) { return byId.get(id) || null; },
    createElement(tagName) {
      const el = new FakeElement(tagName);
      created.push(el);
      return el;
    },
  };
}

const dashboardFixture = {
  selectedTenant: {
    tenantId: 'tenant-1',
    tenantType: 'business',
    role: 'owner',
    reportCount: 0,
  },
  totals: { reports: 0, tenants: 1 },
  tenants: [{
    tenantId: 'tenant-1',
    tenantType: 'business',
    role: 'owner',
    reportCount: 0,
  }],
  modules: [
    { id: 'filing', label: 'Filing', href: '#filing', status: 'available', slice: 6, note: 'File Forms 941, 940 and W-2 via the TaxBandits sandbox.' },
  ],
  company: {
    legalName: 'Acme Corp',
    einMasked: '****6789',
    isSetUp: true,
    paySchedule: 'biweekly',
  },
};

const companyFixture = {
  legalName: 'Acme Corp',
  einMasked: '****6789',
  address: {
    line1: '1 Main St',
    line2: '',
    city: 'Albany',
    state: 'NY',
    postalCode: '12201',
  },
  paySchedule: 'biweekly',
  contactEmail: 'owner@example.com',
  contactPhone: '5185550100',
  businessType: 'llc',
  signingAuthority: 'Jane Owner',
};

const queuedFiling = {
  filingId: 'filing-1',
  form: '941',
  taxYear: 2026,
  quarter: 3,
  status: 'queued',
  sandboxSubmissionId: null,
  createdAt: '2026-11-28T00:00:00.000Z',
};

const submittedFiling = {
  filingId: 'filing-1',
  form: '941',
  taxYear: 2026,
  quarter: 3,
  status: 'submitted',
  sandboxSubmissionId: 'SB-123',
  createdAt: '2026-11-28T00:00:00.000Z',
};

const refreshedFiling = {
  ...submittedFiling,
  status: 'accepted',
};

async function loadApp() {
  const created = [];
  const calls = [];
  const documentStub = buildDocument(created);
  const windowStub = {
    sessionStorage: {
      getItem: () => '',
      setItem: () => {},
      removeItem: () => {},
    },
    location: { href: '' },
  };
  const fetchStub = async (url, options) => {
    const body = options && options.body ? JSON.parse(options.body) : {};
    calls.push({ url, body });
    return {
      status: 200,
      json: async () => {
        if (url.includes('/api/dashboard')) return { ok: true, csrfToken: 'test-csrf', dashboard: dashboardFixture };
        if (url.includes('/api/company')) return { ok: true, company: companyFixture };
        if (url.includes('/api/filing')) {
          if (body.action === 'queue') return { ok: true, filings: [queuedFiling] };
          if (body.action === 'submit-filing') {
            if (body.form === '940') return { ok: false, error: 'unsupported_form' };
            return { ok: true, filing: submittedFiling };
          }
          if (body.action === 'refresh-status') return { ok: true, filing: refreshedFiling };
        }
        return { ok: false };
      },
    };
  };
  const run = new Function('document', 'window', 'fetch', inlineScript);
  run(documentStub, windowStub, fetchStub);
  // Let the dashboard fetch, render() and the filing prefill settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
  // The stub select has no options; give it the selected tenant's value, as
  // the browser would after render().
  documentStub.getElementById('tenant-select').value = 'tenant-1';
  return { document: documentStub, created, calls };
}

function filingCalls(calls) {
  return calls.filter((call) => call.url.includes('/api/filing'));
}

test('filing section is in the markup with the sandbox notice and the 941/940/W-2 form', () => {
  const start = appHtml.indexOf('id="filing"');
  assert.ok(start !== -1, 'app.html has a #filing section');
  const sectionHtml = appHtml.slice(start, appHtml.indexOf('</section>', start));
  assert.ok(sectionHtml.includes('TEST system only, nothing reaches the IRS.'), 'filing section shows the sandbox notice');
  assert.ok(sectionHtml.includes('IRS online signature PIN (10 digits)'), 'filing section labels the 10-digit IRS online signature PIN');
  assert.ok(sectionHtml.includes('You get this PIN from your IRS online account.'), 'filing section explains where the PIN comes from');
  for (const fieldId of ['filing-form', 'filing-form-type', 'filing-tax-year', 'filing-quarter', 'filing-pin', 'filing-message', 'filing-result', 'filing-refresh-status']) {
    assert.ok(sectionHtml.includes(`id="${fieldId}"`), `${fieldId} should be inside #filing`);
  }
  for (const form of ['941', '940', 'W-2']) {
    assert.ok(sectionHtml.includes(`value="${form}"`), `filing form offers ${form}`);
  }
  assert.match(appHtml, /<section[^>]*id="filing"[^>]*hidden>/, '#filing starts hidden');
});

test('filing section becomes visible and shows the latest filing with its status and submission ID', async () => {
  const { document } = await loadApp();
  assert.equal(document.getElementById('filing').hidden, false, 'render() must unhide #filing');
  const result = document.getElementById('filing-result').textContent;
  assert.match(result, /Form 941 2026 Q3/);
  assert.match(result, /status queued/);
});

test('submitting a 941 posts a submit-filing body with the quarter and the 10-digit IRS online signature PIN', async () => {
  const { document, calls } = await loadApp();
  document.getElementById('filing-form-type').value = '941';
  document.getElementById('filing-tax-year').value = '2026';
  document.getElementById('filing-quarter').value = '3';
  document.getElementById('filing-pin').value = '1234567890';
  const before = filingCalls(calls).length;
  document.getElementById('filing-form').listeners.submit({ preventDefault: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const submitted = filingCalls(calls).slice(before);
  assert.equal(submitted.length, 1, 'one filing call for the submit');
  assert.deepEqual(submitted[0].body, {
    action: 'submit-filing',
    tenantId: 'tenant-1',
    form: '941',
    taxYear: 2026,
    pin: '1234567890',
    quarter: 3,
  });
  assert.match(document.getElementById('filing-result').textContent, /status submitted/);
  assert.match(document.getElementById('filing-result').textContent, /submission SB-123/);
  assert.equal(document.getElementById('filing-pin').value, '', 'PIN is cleared after submit');
});

test('submitting a 940 posts a submit-filing body without a quarter and surfaces the server error', async () => {
  const { document, calls } = await loadApp();
  document.getElementById('filing-form-type').value = '940';
  document.getElementById('filing-tax-year').value = '2026';
  document.getElementById('filing-quarter').value = '3';
  document.getElementById('filing-pin').value = '1234567890';
  const before = filingCalls(calls).length;
  document.getElementById('filing-form').listeners.submit({ preventDefault: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const submitted = filingCalls(calls).slice(before);
  assert.equal(submitted.length, 1, 'one filing call for the submit');
  assert.equal(submitted[0].body.action, 'submit-filing');
  assert.equal(submitted[0].body.form, '940');
  assert.equal(submitted[0].body.taxYear, 2026);
  assert.equal('quarter' in submitted[0].body, false, 'quarter is only sent for Form 941');
  assert.match(document.getElementById('filing-message').textContent, /unsupported_form/);
});

test('a PIN that is not 10 digits does not submit the filing', async () => {
  const { document, calls } = await loadApp();
  document.getElementById('filing-form-type').value = '941';
  document.getElementById('filing-tax-year').value = '2026';
  document.getElementById('filing-quarter').value = '3';
  document.getElementById('filing-pin').value = '1234';
  const before = filingCalls(calls).length;
  document.getElementById('filing-form').listeners.submit({ preventDefault: () => {} });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(filingCalls(calls).length, before, 'no filing call for an invalid PIN');
  assert.equal(document.getElementById('filing-message').textContent, 'IRS online signature PIN must be 10 digits.');
});

test('refresh status posts refresh-status for the latest filing and shows the new status', async () => {
  const { document, calls } = await loadApp();
  const before = filingCalls(calls).length;
  document.getElementById('filing-refresh-status').listeners.click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const refreshed = filingCalls(calls).slice(before);
  assert.equal(refreshed.length, 1, 'one filing call for the refresh');
  assert.deepEqual(refreshed[0].body, { action: 'refresh-status', tenantId: 'tenant-1', filingId: 'filing-1' });
  assert.match(document.getElementById('filing-result').textContent, /status accepted/);
  assert.match(document.getElementById('filing-result').textContent, /submission SB-123/);
});
