-- =============================================================================
-- 674 structures: buildings for big farms. Buildings come from our own table now
-- (673), so farms up to 250,000 acres have their buildings read; ponds still ask USGS
-- and stay limited to 20,000 acres. Only the customer-facing limits text changes, and
-- only while it still names the old limit. Never sets state; built is untouched.
-- Notes: docs/features/structures.md
-- =============================================================================

UPDATE platform.capability
   SET limits_text = replace(limits_text, 'Farms over 20,000 acres, or spread more than about 20 miles across, are not looked up.',
         'Farms over 250,000 acres, or spread more than about 20 miles across, are not looked up; on farms over 20,000 acres, ponds are not looked up.')
 WHERE id = 'scan.structures'
   AND limits_text LIKE '%Farms over 20,000 acres, or spread more than about 20 miles across, are not looked up.%';
