CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 50),
  about TEXT NOT NULL DEFAULT '' CHECK (length(about) <= 160),
  updated_at INTEGER NOT NULL
);
