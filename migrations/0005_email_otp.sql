CREATE TABLE email_login_codes (
  email TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER,
  last_sent_at INTEGER NOT NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX email_login_codes_expiry_idx
  ON email_login_codes(expires_at);

CREATE TABLE email_otp_rate_limits (
  key_hash TEXT PRIMARY KEY NOT NULL,
  window_started_at INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);

CREATE INDEX email_otp_rate_limits_window_idx
  ON email_otp_rate_limits(window_started_at);
