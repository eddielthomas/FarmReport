-- =============================================================================
-- 451_feat_partner-shelf__more.sql: move the partner shelf's tables out of schema farm.
-- -----------------------------------------------------------------------------
-- An earlier copy of 450 made farm.partner_offer and farm.partner_offer_click. Tables
-- in schema farm are customer data with a tenant column; these are the operator's and
-- have none, so they belong in schema platform beside the catalogue. Where that earlier
-- copy ran, this moves both tables, with whatever staff entered and the counts, and
-- their indexes and keys go with them. Where it did not, there is nothing to move and
-- this does nothing. Safe to run twice. Only this feature's own tables are touched.
-- =============================================================================

DO $$
BEGIN
  IF to_regclass('farm.partner_offer') IS NOT NULL AND to_regclass('platform.partner_offer') IS NULL THEN
    ALTER TABLE farm.partner_offer SET SCHEMA platform;
  END IF;
  IF to_regclass('farm.partner_offer_click') IS NOT NULL AND to_regclass('platform.partner_offer_click') IS NULL THEN
    ALTER TABLE farm.partner_offer_click SET SCHEMA platform;
  END IF;
  IF to_regclass('platform.partner_offer') IS NOT NULL THEN
    REVOKE ALL ON platform.partner_offer FROM farm_app;
  END IF;
  IF to_regclass('platform.partner_offer_click') IS NOT NULL THEN
    REVOKE ALL ON platform.partner_offer_click FROM farm_app;
  END IF;
END $$;
