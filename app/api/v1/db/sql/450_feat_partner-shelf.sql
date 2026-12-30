-- =============================================================================
-- 450_feat_partner-shelf.sql: offers from other companies, kept by staff, and how
-- often each link was opened.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- The list starts empty. No company is added here: there are no agreements yet.
--
-- Both tables belong to the operator, like the catalogue and platform.event (348):
-- one list for every customer, holding nothing about any customer, so they live in
-- schema platform and have no tenant column. Customer requests (role farm_app) get
-- no rights on them at all. The API reads the list and adds to the count on its own
-- connection (farm/features/partner-shelf/handlers.mjs). A database that ran an
-- earlier copy of this file, which put them in schema farm, is moved by 451.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.partner_offer (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  summary    TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 160),     -- one line
  url        TEXT NOT NULL CHECK (url ~ '^https://[^[:space:]]+$' AND length(url) <= 500),
  paid       BOOLEAN NOT NULL,                 -- no default: staff must say which it is
  -- Which farms it is for: { crops, alerts, drainage, states }, each a list. Every rule
  -- present must be met. Never empty, so an offer is always shown with a reason.
  rules      JSONB NOT NULL CHECK (jsonb_typeof(rules) = 'object' AND rules <> '{}'::jsonb),
  created_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The same offer added twice is one offer.
CREATE UNIQUE INDEX IF NOT EXISTS partner_offer_name_uniq ON platform.partner_offer (lower(name));

-- How many times a link was opened, by day. Not by whom: there is no column for that.
-- When an offer's link is changed its rows are deleted, so the count is always of the
-- link the offer has now.
CREATE TABLE IF NOT EXISTS platform.partner_offer_click (
  offer_id UUID NOT NULL REFERENCES platform.partner_offer(id) ON DELETE CASCADE,
  day      DATE NOT NULL,
  clicks   INTEGER NOT NULL CHECK (clicks > 0),
  PRIMARY KEY (offer_id, day)
);

-- Nothing gives customer requests rights on new platform tables today; this says so
-- outright, so a later blanket grant on the schema cannot open these by accident.
REVOKE ALL ON platform.partner_offer, platform.partner_offer_click FROM farm_app;

UPDATE platform.capability SET built = true,
  summary = 'Offers from other companies that match your crops, alerts, soil or state, each with the reason it is shown.',
  limits_text = 'Matched by simple rules, not by anyone looking at your farm: an offer is not advice, and we have not tried the products. Paid placements are labelled. Offers appear in the order our staff added them; being paid does not move one up. We tell the companies nothing about you; we only count how often each link is opened. Soil and state rules work for farms in the United States only.'
 WHERE id = 'partner-shelf' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('partner-shelf', 'tests', 'Partner shelf rule and API tests, 2026-12-18.') ON CONFLICT DO NOTHING;
