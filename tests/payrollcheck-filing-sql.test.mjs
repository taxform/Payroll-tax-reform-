// Slice 6 — TaxBandits sandbox filing (docs/payrollcheck-360-integration-plan.md).
// The filing migration must carry the same audit-action list as
// src/payrollcheck/payrollcheck-tenancy.mjs, or the filing actions are rejected
// by the prod access_audit check constraint (the Slice 5 tax-center 503).
// Follows tests/payrollcheck-tax-center-sql.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { AUDIT_ACTIONS } from '../src/payrollcheck/payrollcheck-tenancy.mjs';

const migration = readFileSync(new URL('../docs/sql/payrollcheck-filing-schema.sql', import.meta.url), 'utf8');
const filingSource = readFileSync(new URL('../src/payrollcheck/payrollcheck-filing.mjs', import.meta.url), 'utf8');
// The form_text follow-up migration. It is read only when present, so this
// test fails with a schema-mismatch assertion — not a load error — on a
// checkout that predates it.
const formTextMigrationPath = new URL('../docs/sql/payrollcheck-filing-form-text.sql', import.meta.url);
const formTextMigration = existsSync(formTextMigrationPath) ? readFileSync(formTextMigrationPath, 'utf8') : '';

const FILING_AUDIT_ACTIONS = [
  'view_report',
  'review_finding',
  'dashboard_read',
  'company_read',
  'company_write',
  'employee_read',
  'employee_write',
  'pay_run_read',
  'pay_run_write',
  'tax_center_read',
  'filing_read',
  'filing_write',
];

test('filing migration allows every audit action, including the filing actions', () => {
  for (const action of FILING_AUDIT_ACTIONS) {
    assert.ok(migration.includes(`'${action}'`), `the filing migration must allow ${action}`);
  }
});

test('filing migration action list matches AUDIT_ACTIONS exactly', () => {
  assert.equal(AUDIT_ACTIONS.length, 12);
  assert.ok(AUDIT_ACTIONS.includes('filing_read'));
  assert.ok(AUDIT_ACTIONS.includes('filing_write'));
  const match = migration.match(/check \(action in \(([^)]*)\)\)/);
  assert.ok(match, 'the filing migration must define the access_audit action check');
  const constraintActions = match[1].split(',').map((action) => action.trim().replaceAll("'", ''));
  assert.deepEqual(constraintActions, AUDIT_ACTIONS);
});

test('filing migration creates the tenant-scoped filings queue', () => {
  assert.match(migration, /create table if not exists payrollcheck\.tax_filings/);
  assert.ok(migration.includes("form in ('941', '940', 'W-2')"));
  assert.ok(migration.includes("status in ('queued', 'submitted', 'accepted', 'rejected', 'failed')"));
  assert.match(migration, /alter table payrollcheck\.tax_filings enable row level security/);
  assert.ok(migration.includes('app_tax_filings_select'));
  assert.ok(migration.includes('app_tax_filings_insert'));
  assert.ok(migration.includes('app_tax_filings_update'));
  assert.ok(migration.includes('grant select, insert, update on payrollcheck.tax_filings to payrollcheck_app'));
  assert.ok(migration.includes("is_business_owner_of(nullif(current_setting('payrollcheck.current_subject_id', true), ''), tenant_id)"));
  assert.doesNotMatch(migration, /app_payrollcheck_rw|current_tenant_id/);
});

test('filing migration adds the missing company contact fields', () => {
  for (const column of ['contact_email', 'contact_phone', 'business_type', 'signing_authority']) {
    assert.ok(migration.includes(column), `the filing migration must add ${column}`);
  }
});

test('filing migration never stores a credential or a signing PIN', () => {
  assert.doesNotMatch(migration, /client_secret|user_token|signing.?pin|8879/i);
});

test('filing code columns match the effective tax_filings schema (form_text, not form)', () => {
  // The Nov 28 prod failure: the code queries form_text, but the applied
  // migration created the column as form, so every tax_filings query
  // failed with Postgres 42703 and the filing endpoint returned 503.
  // The effective schema is the CREATE TABLE columns in the filing
  // migration plus the rename in the form_text migration.
  const columnsMatch = filingSource.match(/const FILING_ROW_COLUMNS = \[([\s\S]*?)\]\.join/);
  assert.ok(columnsMatch, 'FILING_ROW_COLUMNS list not found in payrollcheck-filing.mjs');
  const codeColumns = [...columnsMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(codeColumns.length > 0, 'FILING_ROW_COLUMNS must list at least one column');
  assert.ok(codeColumns.includes('form_text'), 'the filing code queries the form column as form_text');

  const createTableMatch = migration.match(/create table if not exists payrollcheck\.tax_filings \(([\s\S]*?)\n\);/);
  assert.ok(createTableMatch, 'the filing migration must create payrollcheck.tax_filings');
  const effectiveColumns = new Set();
  for (const line of createTableMatch[1].split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('constraint ')) continue;
    const name = /^[a-z_][a-z0-9_]*/.exec(trimmed)?.[0];
    if (name) effectiveColumns.add(name);
  }
  const renameMatch = formTextMigration.match(/alter table payrollcheck\.tax_filings rename column (\w+) to (\w+);/);
  assert.ok(renameMatch, 'the form_text migration must rename the form column');
  assert.equal(renameMatch[1], 'form');
  assert.equal(renameMatch[2], 'form_text');
  effectiveColumns.delete(renameMatch[1]);
  effectiveColumns.add(renameMatch[2]);

  assert.ok(effectiveColumns.has('form_text'), 'the effective tax_filings schema must define form_text');
  assert.ok(!effectiveColumns.has('form'), 'the effective tax_filings schema must not keep a bare form column');
  for (const column of codeColumns) {
    assert.ok(effectiveColumns.has(column), `the filing code queries ${column} but the effective tax_filings schema does not define it`);
  }

  // The rename must also re-point the three CHECK constraints that
  // referenced form at form_text.
  for (const constraint of ['tax_filings_form_check', 'tax_filings_quarter_required_for_941', 'tax_filings_quarter_only_for_941']) {
    assert.ok(formTextMigration.includes(`drop constraint if exists ${constraint}`), `the form_text migration must drop ${constraint}`);
    assert.ok(formTextMigration.includes(`add constraint ${constraint}`), `the form_text migration must re-add ${constraint}`);
  }
  assert.ok(formTextMigration.includes("form_text in ('941', '940', 'W-2')"));
  assert.ok(formTextMigration.includes("form_text <> '941' or quarter is not null"));
  assert.ok(formTextMigration.includes("form_text = '941' or quarter is null"));
});
