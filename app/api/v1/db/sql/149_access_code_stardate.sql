-- =============================================================================
-- 149_access_code_stardate.sql — replace the pilot demo access code.
-- demo-seed: development databases only (api/v1/db/demo-seed.mjs).
-- -----------------------------------------------------------------------------
-- The S10B seed (148) inserted three pilot codes. This migration:
--   1. Inserts a new platform-global pilot code (tenant_id NULL), stored only
--      as its SHA-256 hash; the code is not written down in the repository.
--   2. Revokes the three codes from 148 by setting revoked_at = now() on their
--      hashes (idempotent: only revokes if not already revoked).
-- 343_sign_in.sql later revokes every code.
--
-- Idempotent via ON CONFLICT (code_hash) DO NOTHING + WHERE revoked_at IS NULL.
-- =============================================================================

BEGIN;

-- Insert the new platform-global code.
INSERT INTO iam.access_code (tenant_id, code_hash, name)
VALUES (
  NULL,
  'f48780b7a643917dde9b25dc7c1b1e6187f57f8210d2f198e7ae2efa74247cee',
  'Pilot — Platform Global'
)
ON CONFLICT (code_hash) DO NOTHING;

-- Revoke the three legacy pilot codes (idempotent — only revoke if active).
UPDATE iam.access_code
   SET revoked_at = now()
 WHERE revoked_at IS NULL
   AND code_hash IN (
     '4f30a943a41f8b620e394c7f0349bda3afa09da42f59e90f120190ca85c2b62e',  -- 148 platform-global
     '71a30c7288c61fe153b48faed273cf9a5ccf6a5320caf3142e4edc6ba44c7102',  -- 148 demoville-a
     '3bc2208e99c54ff497147ecdcae5291d023a50ee649351be91964d2d35be2f56'   -- 148 acme-water
   );

COMMIT;
