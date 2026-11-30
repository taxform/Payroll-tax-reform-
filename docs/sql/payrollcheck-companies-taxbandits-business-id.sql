-- Slice 6 — TaxBandits sandbox filing: store the TaxBandits BusinessId for a
-- company so a 941 is filed against the same TaxBandits business record every
-- quarter (Business/Create once, then reuse the stored id).
--
-- Apply to PROD only after the PR merges. Same pattern as PR #154/#156:
-- read-only checks first, then dry-run this statement inside
-- BEGIN ... ROLLBACK before applying it for real.
-- This file is the migration only: it applies nothing by itself.

BEGIN;

ALTER TABLE payrollcheck.payroll_companies
  ADD COLUMN IF NOT EXISTS taxbandits_business_id text;

-- The id is the TaxBandits-generated GUID returned by Business/Create.
-- Nullable with no default: companies created before this migration have no
-- BusinessId until their first 941 filing creates one and stores it.

COMMIT;

-- Verify the column landed (fails loudly if it did not):
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'payrollcheck'
      AND table_name = 'payroll_companies'
      AND column_name = 'taxbandits_business_id'
      AND data_type = 'text'
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'payrollcheck.payroll_companies.taxbandits_business_id is missing or is not nullable text';
  END IF;
END $$;
