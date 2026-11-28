CREATE TABLE operation_closure (
  site_id uuid NOT NULL REFERENCES site(id),
  actor uuid NOT NULL REFERENCES person(id),
  operation_id uuid NOT NULL,
  fingerprint text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (site_id,actor,operation_id)
);

GRANT SELECT, INSERT ON operation_closure TO orderflow_app;
