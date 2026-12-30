CREATE TABLE IF NOT EXISTS generation_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('Submitted', 'Generating', 'Validating', 'Publishing', 'Published', 'Failed')
  ),
  error TEXT,
  project_title TEXT,
  project_json TEXT,
  commit_sha TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS generation_requests_status_updated
  ON generation_requests (status, updated_at);

CREATE TABLE IF NOT EXISTS request_rate_limits (
  ip_digest TEXT NOT NULL,
  utc_day TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_digest, utc_day)
);

CREATE INDEX IF NOT EXISTS request_rate_limits_day
  ON request_rate_limits (utc_day);
