-- =============================================================================
-- 148_access_code_seed.sql — Sprint 10B: seed the default pilot access codes.
-- demo-seed: development databases only (api/v1/db/demo-seed.mjs).
-- -----------------------------------------------------------------------------
-- Inserts three pilot codes: one platform-global, one for demoville-a, one for
-- acme-water. Only their SHA-256 hashes are kept here; the codes themselves are
-- not written down in the repository. All three are revoked by 149 and 343.
--
-- Idempotent via ON CONFLICT (code_hash) DO NOTHING.
-- =============================================================================

BEGIN;

-- Platform-global code.
INSERT INTO iam.access_code (tenant_id, code_hash, name)
VALUES (
  NULL,
  '4f30a943a41f8b620e394c7f0349bda3afa09da42f59e90f120190ca85c2b62e',
  'Pilot — Platform Global Demo Code'
)
ON CONFLICT (code_hash) DO NOTHING;

-- demoville-a code.
INSERT INTO iam.access_code (tenant_id, code_hash, name)
SELECT t.id,
       '71a30c7288c61fe153b48faed273cf9a5ccf6a5320caf3142e4edc6ba44c7102',
       'Pilot — Demoville Water Authority'
  FROM iam.tenant t
 WHERE t.slug = 'demoville-a'
ON CONFLICT (code_hash) DO NOTHING;

-- acme-water code.
INSERT INTO iam.access_code (tenant_id, code_hash, name)
SELECT t.id,
       '3bc2208e99c54ff497147ecdcae5291d023a50ee649351be91964d2d35be2f56',
       'Pilot — Acme Water Services'
  FROM iam.tenant t
 WHERE t.slug = 'acme-water'
ON CONFLICT (code_hash) DO NOTHING;

COMMIT;
