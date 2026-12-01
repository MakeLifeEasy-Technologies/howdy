CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identity_public_key TEXT NOT NULL,
  signing_public_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE (id, user_id)
);

CREATE INDEX devices_user_active_idx
  ON devices(user_id, revoked_at);

CREATE TABLE device_key_packages (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  protocol_version INTEGER NOT NULL CHECK (protocol_version > 0),
  public_package TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER,
  claimed_by_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX device_key_packages_available_idx
  ON device_key_packages(device_id, claimed_at, expires_at);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
  direct_key TEXT UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  CHECK (
    (kind = 'direct' AND direct_key IS NOT NULL) OR
    (kind = 'group' AND direct_key IS NULL)
  )
);

CREATE TABLE conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  CHECK (left_at IS NULL OR left_at >= joined_at),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX conversation_members_user_idx
  ON conversation_members(user_id, conversation_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sender_device_id TEXT NOT NULL,
  client_message_id TEXT NOT NULL,
  crypto_version INTEGER NOT NULL CHECK (crypto_version > 0),
  crypto_suite TEXT NOT NULL,
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) BETWEEN 1 AND 131072),
  created_at INTEGER NOT NULL,
  UNIQUE (sender_id, client_message_id),
  FOREIGN KEY (conversation_id, sender_id)
    REFERENCES conversation_members(conversation_id, user_id),
  FOREIGN KEY (sender_device_id, sender_id)
    REFERENCES devices(id, user_id)
);

CREATE INDEX messages_conversation_order_idx
  ON messages(conversation_id, created_at, id);

CREATE TABLE message_envelopes (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  recipient_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL CHECK (length(ciphertext) BETWEEN 1 AND 16384),
  PRIMARY KEY (message_id, recipient_device_id)
);

CREATE TABLE message_receipts (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  delivered_at INTEGER,
  read_at INTEGER,
  CHECK (read_at IS NULL OR (delivered_at IS NOT NULL AND read_at >= delivered_at)),
  PRIMARY KEY (message_id, device_id)
);

CREATE TABLE encrypted_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  uploaded_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  r2_object_key TEXT NOT NULL UNIQUE,
  ciphertext_bytes INTEGER NOT NULL CHECK (ciphertext_bytes > 0),
  ciphertext_sha256 TEXT NOT NULL CHECK (length(ciphertext_sha256) = 64),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  FOREIGN KEY (conversation_id, uploaded_by_user_id)
    REFERENCES conversation_members(conversation_id, user_id),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (message_id IS NOT NULL OR expires_at IS NOT NULL)
);

CREATE INDEX encrypted_attachments_conversation_idx
  ON encrypted_attachments(conversation_id, created_at);

CREATE TABLE user_blocks (
  blocker_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  CHECK (blocker_user_id != blocked_user_id),
  PRIMARY KEY (blocker_user_id, blocked_user_id)
);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  sealed_subscription TEXT NOT NULL,
  encryption_key_version INTEGER NOT NULL CHECK (encryption_key_version > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX push_subscriptions_device_active_idx
  ON push_subscriptions(device_id, revoked_at);
