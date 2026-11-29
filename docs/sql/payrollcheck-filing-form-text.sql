-- Slice 6 fix — rename payrollcheck.tax_filings.form to form_text
-- (docs/payrollcheck-360-integration-plan.md).
--
-- The filing code (src/payrollcheck/payrollcheck-filing.mjs) queries the
-- form column as form_text, but docs/sql/payrollcheck-filing-schema.sql
-- created it as form. Every tax_filings query therefore failed with
-- Postgres 42703 (column form_text does not exist) and the filing
-- endpoint returned 503 'unavailable'. This migration renames the column
-- in place and re-points the three CHECK constraints that reference form
-- at form_text. It touches no data (the table is empty in prod), stores
-- no credential or signing PIN, and leaves row level security and the
-- three payrollcheck_app policies untouched.
-- Apply to PROD only after this slice is merged, via a separate rollout step.

alter table payrollcheck.tax_filings rename column form to form_text;

alter table payrollcheck.tax_filings
  drop constraint if exists tax_filings_form_check,
  add constraint tax_filings_form_check check (form_text in ('941', '940', 'W-2'));

alter table payrollcheck.tax_filings
  drop constraint if exists tax_filings_quarter_required_for_941,
  add constraint tax_filings_quarter_required_for_941 check (form_text <> '941' or quarter is not null);

alter table payrollcheck.tax_filings
  drop constraint if exists tax_filings_quarter_only_for_941,
  add constraint tax_filings_quarter_only_for_941 check (form_text = '941' or quarter is null);
