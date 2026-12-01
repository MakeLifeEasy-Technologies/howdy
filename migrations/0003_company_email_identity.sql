ALTER TABLE users ADD COLUMN email TEXT;

CREATE UNIQUE INDEX users_email_unique_idx
  ON users(email)
  WHERE email IS NOT NULL;
