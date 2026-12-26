-- =============================================================================
-- 671 farm-consent: the owner approved the agreement wording (v1) as final on 2026-12-26.
-- Only the customer-facing limits text changes, and only while it still says the wording
-- is a draft. Never sets state; built is untouched.
-- =============================================================================

UPDATE platform.capability
   SET limits_text = 'Covers the farm''s own records only, such as meter and probe readings; public satellite pictures do not need it. Only an account owner can agree; staff cannot agree for a farm. Withdrawing stops new use at once, but cannot pull records back out of regional totals or tested models already made.'
 WHERE id = 'farm-consent'
   AND limits_text LIKE '%The wording is a draft until the owner has reviewed it.%';
