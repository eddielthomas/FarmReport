-- =============================================================================
-- 445_feat_assistant.sql: "Ask in plain words". The questions people asked about a
-- farm, and the answers they got.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- The code is in api/v1/farm/features/assistant/; notes in docs/features/assistant.md.
-- =============================================================================

-- One row per question. It is written before the model is called, so the daily limit
-- counts it, and completed when the answer arrives. The customer can read all of it.
CREATE TABLE IF NOT EXISTS farm.assistant_question (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  asked_by      UUID NULL,                               -- who asked; never sent to the model
  question      TEXT NOT NULL CHECK (length(question) BETWEEN 1 AND 500),
  -- asking: waiting for the model. answered. declined: the model would not answer.
  -- failed: no answer; `reason` says why (timeout, busy, unavailable, too_much, no_data).
  status        TEXT NOT NULL DEFAULT 'asking' CHECK (status IN ('asking', 'answered', 'declined', 'failed')),
  reason        TEXT NULL,
  answer        TEXT NULL,
  used          TEXT[] NOT NULL DEFAULT '{}',            -- the kinds of farm data that were looked up and found
  model         TEXT NULL,                               -- the model that wrote the answer
  tool_rounds   INTEGER NOT NULL DEFAULT 0,
  input_tokens  INTEGER NOT NULL DEFAULT 0,              -- for working out what a question costs
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at   TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS assistant_question_farm_idx ON farm.assistant_question (tenant_id, farm_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assistant_question_day_idx  ON farm.assistant_question (tenant_id, created_at DESC);

ALTER TABLE farm.assistant_question ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.assistant_question;
CREATE POLICY tenant_iso ON farm.assistant_question
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Ask a question about one farm in plain words. The answer is written from that farm''s own greenness readings, alerts, forecast, soil and land facts, and list of reports.',
  limits_text = 'Your question and the farm data needed to answer it are sent to Anthropic, whose Claude AI model writes the answer. That data includes zone names; the farm''s name, people''s names and email addresses are not sent. An AI-written answer can be wrong: check numbers against the farm''s own pages. It knows only what Report.Farm has stored for the farm. It does not say why something changed, and gives no advice on chemicals, rates or doses. Each account can ask a limited number of questions a day.'
 WHERE id = 'assistant' AND NOT built;
-- A database that already has the first wording gets the corrected one (zone names are
-- sent; the farm's name is not). Only that exact old wording is replaced.
UPDATE platform.capability SET limits_text = 'Your question and the farm data needed to answer it are sent to Anthropic, whose Claude AI model writes the answer. That data includes zone names; the farm''s name, people''s names and email addresses are not sent. An AI-written answer can be wrong: check numbers against the farm''s own pages. It knows only what Report.Farm has stored for the farm. It does not say why something changed, and gives no advice on chemicals, rates or doses. Each account can ask a limited number of questions a day.'
 WHERE id = 'assistant' AND limits_text = 'Your question and the farm data needed to answer it are sent to Anthropic, whose Claude AI model writes the answer. No names or email addresses of people are sent. An AI-written answer can be wrong: check numbers against the farm''s own pages. It knows only what Report.Farm has stored for the farm. It does not say why something changed, and gives no advice on chemicals, rates or doses. Each account can ask a limited number of questions a day.';
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('assistant', 'tests', 'Assistant unit and integration tests against a stand-in for the model service, 2026-12-18. No run against the real model yet.') ON CONFLICT DO NOTHING;
