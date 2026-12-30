-- =============================================================================
-- 348_events.sql: a record of what happened, for features to react to.
-- -----------------------------------------------------------------------------
-- The transactional outbox of decision D3. A row is written by the database in the
-- same transaction as the change it describes, so there is never one without the
-- other. platform/events.mjs hands each row to the features that asked for its type.
--
--   alert.created.v1          a new alert
--   alert.updated.v1          its status or severity changed
--   report.created.v1         a report was stored
--   ingest.scan.completed.v1  a scan finished and its readings are stored
--
-- Payloads carry ids and short facts, never whole records. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.event (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NULL,
  type       TEXT NOT NULL,
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Rows commit out of id order. A reader takes only rows whose transaction is older
  -- than every one still running, so it can never step over an uncommitted row.
  txid       BIGINT NOT NULL DEFAULT txid_current()
);
CREATE INDEX IF NOT EXISTS event_type_idx ON platform.event (type, id);
CREATE INDEX IF NOT EXISTS event_created_idx ON platform.event (created_at);

-- How far each subscriber has read.
CREATE TABLE IF NOT EXISTS platform.event_cursor (
  subscriber  TEXT PRIMARY KEY,
  last_id     BIGINT NOT NULL,
  failures    INTEGER NOT NULL DEFAULT 0,
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error  TEXT NULL
);
-- Customer requests can read neither table, and cannot write events by hand.
REVOKE ALL ON platform.event, platform.event_cursor FROM farm_app;
REVOKE ALL ON SEQUENCE platform.event_id_seq FROM farm_app;

CREATE OR REPLACE FUNCTION platform.emit(p_tenant UUID, p_farm UUID, p_type TEXT, p_payload JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  INSERT INTO platform.event (tenant_id, farm_id, type, payload) VALUES (p_tenant, p_farm, p_type, p_payload);
$$;
REVOKE ALL ON FUNCTION platform.emit(UUID, UUID, TEXT, JSONB) FROM PUBLIC;

CREATE OR REPLACE FUNCTION platform.on_alert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM platform.emit(NEW.tenant_id, NEW.farm_id, 'alert.created.v1',
      jsonb_build_object('alert_id', NEW.id, 'zone_id', NEW.zone_id, 'category', NEW.category, 'severity', NEW.severity, 'status', NEW.status));
  ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.severity IS DISTINCT FROM OLD.severity THEN
    PERFORM platform.emit(NEW.tenant_id, NEW.farm_id, 'alert.updated.v1',
      jsonb_build_object('alert_id', NEW.id, 'zone_id', NEW.zone_id, 'category', NEW.category, 'severity', NEW.severity,
                         'status', NEW.status, 'was', OLD.status, 'close_reason', NEW.close_reason));
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS alert_events ON farm.alert;
CREATE TRIGGER alert_events AFTER INSERT OR UPDATE ON farm.alert FOR EACH ROW EXECUTE FUNCTION platform.on_alert();

CREATE OR REPLACE FUNCTION platform.on_report() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
BEGIN
  PERFORM platform.emit(NEW.tenant_id, NEW.farm_id, 'report.created.v1',
    jsonb_build_object('report_id', NEW.id, 'kind', NEW.sections->>'kind', 'trigger', NEW.type));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS report_events ON farm.report;
CREATE TRIGGER report_events AFTER INSERT ON farm.report FOR EACH ROW EXECUTE FUNCTION platform.on_report();

CREATE OR REPLACE FUNCTION platform.on_scan() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
BEGIN
  IF NEW.status = 'complete' AND OLD.status IS DISTINCT FROM 'complete' THEN
    PERFORM platform.emit(NEW.tenant_id, NEW.farm_id, 'ingest.scan.completed.v1',
      jsonb_build_object('scan_id', NEW.id, 'scan', NEW.source, 'readings', COALESCE((NEW.result_summary->>'readings')::int, 0)));
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS scan_events ON farm.scan;
CREATE TRIGGER scan_events AFTER UPDATE ON farm.scan FOR EACH ROW EXECUTE FUNCTION platform.on_scan();
