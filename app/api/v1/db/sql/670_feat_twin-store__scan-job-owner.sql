-- =============================================================================
-- 670 twin-store: a satellite build (farm.twin_scan_job) is kept for the person who
-- started it, by the database too, not only by the handler's own `user_id = ...`.
-- withTenantConn (db/pool.mjs) puts the signed-in person in `app.actor_id` for the
-- transaction (their iam.user_profile id, or '' for a staff token with no person,
-- who then sees none). RESTRICTIVE: it is added to tenant_iso and supplier_scope, so
-- it can only take rows away. Deleting a customer or a farm still reaches every row
-- (those are foreign-key actions, which row security does not stop).
-- Also: the catalogue's words for two people changing one twin at once (below).
-- Additive and safe to re-run. Never sets state.
-- =============================================================================

DROP POLICY IF EXISTS scan_job_owner ON farm.twin_scan_job;
CREATE POLICY scan_job_owner ON farm.twin_scan_job AS RESTRICTIVE
  USING (user_id = (SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid))
  WITH CHECK (user_id = (SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid));

-- The catalogue's words said a second change at the same moment wins; since this change it is
-- refused with theirs and the person chooses (feature.mjs). Changed only while it still says that.
UPDATE platform.capability SET
  limits_text = 'Saved for your whole account: everyone in it sees the twins, and owners and managers change them. Readings, logs and dates are what people typed or what a satellite build copied in; nothing is connected to a device. When two people change the same twin at once, the second is told and chooses which version to keep.'
 WHERE id = 'twin-objects'
   AND limits_text = 'Saved for your whole account: everyone in it sees the twins, and owners and managers change them. Readings, logs and dates are what people typed or what a satellite build copied in; nothing is connected to a device. When two people change the same twin at once, the last change saved is kept.';
