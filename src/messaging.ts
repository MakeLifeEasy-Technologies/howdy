import { errorResponse, jsonResponse, readJson } from './api-utils'
import {
  base64UrlToBytes,
  bytesToBase64Url,
  decryptKeyEscrow,
  encryptKeyEscrow,
} from './key-escrow'

type MessagingEnv = Pick<
  Env,
  'DB' | 'COMPANY_EMAIL_DOMAIN' | 'CHAT_ROOMS' | 'MESSAGE_KEY_ESCROW_SECRET'
>

interface UserRow {
  id: string
}

interface DeviceRow {
  id: string
  user_id: string
  identity_public_key: string
  signing_public_key: string
  revoked_at: number | null
  created_at: number
  last_seen_at: number
}

interface ConversationRow {
  id: string
  kind: 'direct' | 'group'
  created_at: number
  member_count: number
  last_message_id: string | null
  last_message_at: number | null
  peer_user_id: string | null
  peer_email: string | null
  peer_name: string | null
  peer_is_online: number
  peer_last_seen_at: number | null
}

interface MessageRow {
  id: string
  conversation_id: string
  sender_id: string
  sender_device_id: string
  client_message_id: string
  crypto_version: number
  crypto_suite: string
  ciphertext: string
  created_at: number
  envelope_ciphertext: string
}

interface KeyBackupRow {
  protocol_version: number
  identity_public_key: string
  salt: string
  iv: string
  ciphertext: string
  created_at: number
}

interface KeyEscrowRow {
  protocol_version: number
  identity_public_key: string
  salt: string
  iv: string
  ciphertext: string
  created_at: number
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CONVERSATION_ID_PATTERN = /^[a-zA-Z0-9_-]{16,64}$/
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const MAX_MESSAGE_BODY_BYTES = 1_100_000
const MAX_ACTIVE_DEVICES = 64
const MAX_KEY_BACKUP_BYTES = 16_384

function isBase64Url(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    BASE64URL_PATTERN.test(value)
  )
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function directConversationId(firstUserId: string, secondUserId: string): Promise<string> {
  const participants = [firstUserId, secondUserId].sort()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`howdy:direct:${participants[0]}:${participants[1]}`),
  )
  return bytesToHex(new Uint8Array(digest))
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

async function listConversations(
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT
      c.id,
      c.kind,
      c.created_at,
      (SELECT COUNT(*) FROM conversation_members members
        WHERE members.conversation_id = c.id AND members.left_at IS NULL) AS member_count,
      (SELECT messages.id FROM messages
        WHERE messages.conversation_id = c.id
        ORDER BY messages.created_at DESC, messages.id DESC LIMIT 1) AS last_message_id,
      (SELECT messages.created_at FROM messages
        WHERE messages.conversation_id = c.id
        ORDER BY messages.created_at DESC, messages.id DESC LIMIT 1) AS last_message_at,
      peer.user_id AS peer_user_id,
      peer_user.email AS peer_email,
      COALESCE(
        peer_profile.display_name,
        substr(peer_user.email, 1, instr(peer_user.email, '@') - 1)
      ) AS peer_name,
      CASE WHEN EXISTS (
        SELECT 1 FROM devices presence_device
        WHERE presence_device.user_id = peer.user_id
          AND presence_device.revoked_at IS NULL
          AND presence_device.last_seen_at >= ?
      ) THEN 1 ELSE 0 END AS peer_is_online,
      (SELECT MAX(presence_device.last_seen_at) FROM devices presence_device
        WHERE presence_device.user_id = peer.user_id
          AND presence_device.revoked_at IS NULL) AS peer_last_seen_at
    FROM conversations c
    JOIN conversation_members mine ON mine.conversation_id = c.id
    LEFT JOIN conversation_members peer
      ON peer.conversation_id = c.id
      AND peer.user_id != ?
      AND peer.left_at IS NULL
      AND c.kind = 'direct'
    LEFT JOIN users peer_user ON peer_user.id = peer.user_id
    LEFT JOIN user_profiles peer_profile ON peer_profile.user_id = peer.user_id
    WHERE mine.user_id = ? AND mine.left_at IS NULL
    ORDER BY COALESCE(last_message_at, c.created_at) DESC, c.id DESC
    LIMIT 100`,
  )
    .bind(Math.floor(Date.now() / 1000) - 90, userId, userId)
    .all<ConversationRow>()

  return jsonResponse({ conversations: result.results ?? [] })
}

async function createDirectConversation(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request)
  const suppliedEmail = body?.email
  if (typeof suppliedEmail !== 'string' || !EMAIL_PATTERN.test(suppliedEmail)) {
    return errorResponse('Enter a valid company email address.', 400)
  }

  const email = suppliedEmail.toLowerCase()
  const emailDomain = env.COMPANY_EMAIL_DOMAIN.toLowerCase().replace(/^@/, '')
  if (!email.endsWith(`@${emailDomain}`)) {
    return errorResponse(`Only @${emailDomain} accounts can use Howdy.`, 403)
  }

  const peer = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>()
  if (!peer || peer.id === userId) {
    return errorResponse('Could not start a conversation with that contact.', 404)
  }

  const blocked = await env.DB.prepare(
    `SELECT 1 FROM user_blocks
     WHERE (blocker_user_id = ? AND blocked_user_id = ?)
        OR (blocker_user_id = ? AND blocked_user_id = ?)
     LIMIT 1`,
  )
    .bind(userId, peer.id, peer.id, userId)
    .first()
  if (blocked) return errorResponse('Could not start a conversation with that contact.', 404)

  const conversationId = await directConversationId(userId, peer.id)
  const now = Math.floor(Date.now() / 1000)
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO conversations (id, kind, direct_key, created_by, created_at)
       VALUES (?, 'direct', ?, ?, ?)
       ON CONFLICT(direct_key) DO NOTHING`,
    ).bind(conversationId, conversationId, userId, now),
    env.DB.prepare(
      `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
       VALUES (?, ?, 'member', ?)
       ON CONFLICT(conversation_id, user_id) DO UPDATE SET left_at = NULL`,
    ).bind(conversationId, userId, now),
    env.DB.prepare(
      `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
       VALUES (?, ?, 'member', ?)
       ON CONFLICT(conversation_id, user_id) DO UPDATE SET left_at = NULL`,
    ).bind(conversationId, peer.id, now),
  ])

  return jsonResponse({ conversation: { id: conversationId, kind: 'direct' } }, 201)
}

async function createGroupConversation(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request)
  const suppliedIds = body?.userIds
  if (
    !Array.isArray(suppliedIds) ||
    suppliedIds.length < 1 ||
    suppliedIds.length > 31 ||
    suppliedIds.some((id) => typeof id !== 'string' || id.length < 1 || id.length > 128)
  ) {
    return errorResponse('Select between 1 and 31 other members for the group.', 400)
  }

  const memberIds = [userId, ...suppliedIds as string[]]
  if (new Set(memberIds).size !== memberIds.length) {
    return errorResponse('A group cannot contain duplicate members.', 400)
  }

  const existingUsers = await env.DB.prepare(
    `SELECT id FROM users WHERE id IN (${placeholders(memberIds.length)})`,
  )
    .bind(...memberIds)
    .all<UserRow>()
  if ((existingUsers.results ?? []).length !== memberIds.length) {
    return errorResponse('One or more group members could not be found.', 404)
  }

  const conversationId = crypto.randomUUID()
  const now = Math.floor(Date.now() / 1000)
  const statements = [
    env.DB.prepare(
      `INSERT INTO conversations (id, kind, direct_key, created_by, created_at)
       VALUES (?, 'group', NULL, ?, ?)`,
    ).bind(conversationId, userId, now),
    ...memberIds.map((memberId) =>
      env.DB.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?)`,
      ).bind(conversationId, memberId, memberId === userId ? 'owner' : 'member', now),
    ),
  ]
  await env.DB.batch(statements)

  return jsonResponse({ conversation: { id: conversationId, kind: 'group' } }, 201)
}

async function registerDevice(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request)
  const id = body?.id
  const identityPublicKey = body?.identityPublicKey
  const signingPublicKey = body?.signingPublicKey
  if (
    typeof id !== 'string' ||
    !UUID_PATTERN.test(id) ||
    !isBase64Url(identityPublicKey, 4096) ||
    identityPublicKey.length < 32 ||
    !isBase64Url(signingPublicKey, 4096) ||
    signingPublicKey.length < 32
  ) {
    return errorResponse('A device ID and valid public keys are required.', 400)
  }

  const existing = await env.DB.prepare(
    `SELECT id, user_id, identity_public_key, signing_public_key, revoked_at
     FROM devices WHERE id = ?`,
  )
    .bind(id)
    .first<Pick<DeviceRow, 'id' | 'user_id' | 'identity_public_key' | 'signing_public_key' | 'revoked_at'>>()
  if (existing) {
    if (
      existing.user_id !== userId ||
      existing.identity_public_key !== identityPublicKey ||
      existing.signing_public_key !== signingPublicKey
    ) {
      return errorResponse('That device ID is already registered.', 409)
    }
    if (existing.revoked_at !== null) {
      return errorResponse('This device was revoked. Set up a new device to continue.', 409)
    }
    await env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000), id)
      .run()
    return jsonResponse({ device: { id }, existing: true })
  }

  const [keyBackup, keyEscrow] = await Promise.all([
    env.DB.prepare('SELECT identity_public_key FROM user_key_backups WHERE user_id = ?')
      .bind(userId)
      .first<{ identity_public_key: string }>(),
    env.DB.prepare('SELECT identity_public_key FROM user_key_escrows WHERE user_id = ?')
      .bind(userId)
      .first<{ identity_public_key: string }>(),
  ])
  if (
    keyBackup?.identity_public_key !== identityPublicKey &&
    keyEscrow?.identity_public_key !== identityPublicKey
  ) {
    return errorResponse('Set up or restore this account’s encryption keys first.', 428)
  }

  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO devices
      (id, user_id, identity_public_key, signing_public_key, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, identityPublicKey, signingPublicKey, now, now)
    .run()

  return jsonResponse({ device: { id }, existing: false }, 201)
}

function formatKeyBackup(backup: KeyBackupRow) {
  return {
    protocolVersion: backup.protocol_version,
    identityPublicKey: backup.identity_public_key,
    salt: backup.salt,
    iv: backup.iv,
    ciphertext: backup.ciphertext,
    createdAt: backup.created_at,
  }
}

async function getKeyBackup(env: MessagingEnv, userId: string): Promise<Response> {
  const backup = await env.DB.prepare(
    `SELECT protocol_version, identity_public_key, salt, iv, ciphertext, created_at
     FROM user_key_backups WHERE user_id = ?`,
  )
    .bind(userId)
    .first<KeyBackupRow>()
  return jsonResponse({ backup: backup ? formatKeyBackup(backup) : null })
}

function bytesEqual(first: Uint8Array, second: Uint8Array): boolean {
  if (first.length !== second.length) return false
  let difference = 0
  for (let index = 0; index < first.length; index += 1) {
    difference |= first[index] ^ second[index]
  }
  return difference === 0
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

async function validateIdentityKeyPair(
  identityPublicKey: string,
  privateKeyBytes: Uint8Array,
): Promise<boolean> {
  try {
    const [publicKey, privateKey] = await Promise.all([
      crypto.subtle.importKey(
        'spki',
        toArrayBuffer(base64UrlToBytes(identityPublicKey)),
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['encrypt'],
      ),
      crypto.subtle.importKey(
        'pkcs8',
        toArrayBuffer(privateKeyBytes),
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['decrypt'],
      ),
    ])
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    const wrapped = await crypto.subtle.encrypt(
      { name: 'RSA-OAEP' },
      publicKey,
      toArrayBuffer(challenge),
    )
    const unwrapped = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, wrapped),
    )
    return bytesEqual(challenge, unwrapped)
  } catch {
    return false
  }
}

async function getKeyEscrow(env: MessagingEnv, userId: string): Promise<Response> {
  const escrow = await env.DB.prepare(
    `SELECT protocol_version, identity_public_key, salt, iv, ciphertext, created_at
     FROM user_key_escrows WHERE user_id = ?`,
  )
    .bind(userId)
    .first<KeyEscrowRow>()
  if (!escrow) return jsonResponse({ escrow: null })

  const identityPrivateKey = await decryptKeyEscrow(
    env.MESSAGE_KEY_ESCROW_SECRET,
    userId,
    {
      identityPublicKey: escrow.identity_public_key,
      salt: escrow.salt,
      iv: escrow.iv,
      ciphertext: escrow.ciphertext,
    },
  )
  return jsonResponse({
    escrow: {
      protocolVersion: escrow.protocol_version,
      identityPublicKey: escrow.identity_public_key,
      identityPrivateKey: bytesToBase64Url(identityPrivateKey),
      createdAt: escrow.created_at,
    },
  })
}

async function saveKeyEscrow(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request, MAX_KEY_BACKUP_BYTES)
  if (
    !body ||
    !isBase64Url(body.identityPublicKey, 4096) ||
    !isBase64Url(body.identityPrivateKey, 8192)
  ) {
    return errorResponse('The encrypted account-key setup is invalid.', 400)
  }

  const privateKeyBytes = base64UrlToBytes(body.identityPrivateKey)
  if (!(await validateIdentityKeyPair(body.identityPublicKey, privateKeyBytes))) {
    return errorResponse('The account encryption keys do not match.', 400)
  }

  const encrypted = await encryptKeyEscrow(
    env.MESSAGE_KEY_ESCROW_SECRET,
    userId,
    body.identityPublicKey,
    privateKeyBytes,
  )
  const createdAt = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO user_key_escrows
      (user_id, protocol_version, identity_public_key, salt, iv, ciphertext, created_at)
     VALUES (?, 1, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO NOTHING`,
  )
    .bind(
      userId,
      encrypted.identityPublicKey,
      encrypted.salt,
      encrypted.iv,
      encrypted.ciphertext,
      createdAt,
    )
    .run()

  const stored = await env.DB.prepare(
    `SELECT protocol_version, identity_public_key, salt, iv, ciphertext, created_at
     FROM user_key_escrows WHERE user_id = ?`,
  )
    .bind(userId)
    .first<KeyEscrowRow>()
  if (!stored || stored.identity_public_key !== body.identityPublicKey) {
    return errorResponse('An account encryption key already exists.', 409)
  }

  const storedPrivateKey = await decryptKeyEscrow(
    env.MESSAGE_KEY_ESCROW_SECRET,
    userId,
    {
      identityPublicKey: stored.identity_public_key,
      salt: stored.salt,
      iv: stored.iv,
      ciphertext: stored.ciphertext,
    },
  )
  if (!bytesEqual(storedPrivateKey, privateKeyBytes)) {
    return errorResponse('An account encryption key already exists.', 409)
  }

  return jsonResponse({ escrow: { identityPublicKey: stored.identity_public_key } }, 201)
}

async function resetEncryption(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request)
  if (body?.confirm !== true) {
    return errorResponse('Confirm the encryption reset to continue.', 400)
  }

  const resetAt = Math.floor(Date.now() / 1000)
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    ).bind(resetAt, userId),
    env.DB.prepare('DELETE FROM user_key_backups WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_key_escrows WHERE user_id = ?').bind(userId),
  ])
  return jsonResponse({ reset: true })
}

async function listDevices(env: MessagingEnv, userId: string): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT id, identity_public_key, signing_public_key, created_at, last_seen_at
     FROM devices WHERE user_id = ? AND revoked_at IS NULL
     ORDER BY created_at`,
  )
    .bind(userId)
    .all<Omit<DeviceRow, 'user_id'>>()

  return jsonResponse({ devices: result.results ?? [] })
}

async function listConversationDevices(
  env: MessagingEnv,
  userId: string,
  conversationId: string,
): Promise<Response> {
  const membership = await env.DB.prepare(
    `SELECT 1 FROM conversation_members
     WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
  )
    .bind(conversationId, userId)
    .first()
  if (!membership) return errorResponse('Conversation not found.', 404)

  const result = await env.DB.prepare(
    `SELECT d.id, d.user_id, d.identity_public_key, d.signing_public_key, d.revoked_at
     FROM devices d
     JOIN conversation_members members ON members.user_id = d.user_id
     WHERE members.conversation_id = ?
       AND members.left_at IS NULL
     ORDER BY d.user_id, d.created_at`,
  )
    .bind(conversationId)
    .all<Pick<DeviceRow, 'id' | 'user_id' | 'identity_public_key' | 'signing_public_key' | 'revoked_at'>>()

  return jsonResponse({ devices: result.results ?? [] })
}

async function getActiveSenderDevice(
  env: MessagingEnv,
  userId: string,
  conversationId: string,
  deviceId: string,
): Promise<boolean> {
  const device = await env.DB.prepare(
    `SELECT 1 FROM devices d
     JOIN conversation_members members ON members.user_id = d.user_id
     WHERE d.id = ? AND d.user_id = ? AND d.revoked_at IS NULL
       AND members.conversation_id = ? AND members.left_at IS NULL`,
  )
    .bind(deviceId, userId, conversationId)
    .first()
  return device !== null
}

async function listMessages(
  request: Request,
  env: MessagingEnv,
  userId: string,
  conversationId: string,
): Promise<Response> {
  const membership = await env.DB.prepare(
    `SELECT 1 FROM conversation_members
     WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
  )
    .bind(conversationId, userId)
    .first()
  if (!membership) return errorResponse('Conversation not found.', 404)

  const deviceId = new URL(request.url).searchParams.get('deviceId')
  const device = deviceId
    ? await env.DB.prepare(
        `SELECT d.identity_public_key
         FROM devices d
         JOIN conversation_members members ON members.user_id = d.user_id
         WHERE d.id = ? AND d.user_id = ? AND d.revoked_at IS NULL
           AND members.conversation_id = ? AND members.left_at IS NULL`,
      )
        .bind(deviceId, userId, conversationId)
        .first<{ identity_public_key: string }>()
    : null
  if (!device) {
    return errorResponse('An active device in this conversation is required.', 403)
  }

  const limitValue = Number(new URL(request.url).searchParams.get('limit') ?? 50)
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 100) {
    return errorResponse('The message limit must be between 1 and 100.', 400)
  }

  const before = new URL(request.url).searchParams.get('before')
  if (before && !UUID_PATTERN.test(before)) {
    return errorResponse('The message cursor is invalid.', 400)
  }

  const result = await env.DB.prepare(
    `SELECT
      m.id,
      m.conversation_id,
      m.sender_id,
      m.sender_device_id,
      m.client_message_id,
      m.crypto_version,
      m.crypto_suite,
      m.ciphertext,
      m.created_at,
      (
        SELECT envelope.ciphertext
        FROM message_envelopes envelope
        JOIN devices recipient_device
          ON recipient_device.id = envelope.recipient_device_id
        WHERE envelope.message_id = m.id
          AND recipient_device.user_id = ?
          AND recipient_device.identity_public_key = ?
        ORDER BY recipient_device.revoked_at IS NULL DESC,
          recipient_device.created_at DESC,
          recipient_device.id
        LIMIT 1
      ) AS envelope_ciphertext
     FROM messages m
     WHERE m.conversation_id = ?
       AND EXISTS (
         SELECT 1
         FROM message_envelopes envelope
         JOIN devices recipient_device
           ON recipient_device.id = envelope.recipient_device_id
         WHERE envelope.message_id = m.id
           AND recipient_device.user_id = ?
           AND recipient_device.identity_public_key = ?
       )
       AND (? IS NULL OR (m.created_at, m.id) < (
         SELECT cursor.created_at, cursor.id FROM messages cursor
         WHERE cursor.id = ? AND cursor.conversation_id = ?
       ))
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT ?`,
  )
    .bind(
      userId,
      device.identity_public_key,
      conversationId,
      userId,
      device.identity_public_key,
      before,
      before,
      conversationId,
      limitValue,
    )
    .all<MessageRow>()

  const messages = (result.results ?? []).reverse().map((message) => ({
    id: message.id,
    senderId: message.sender_id,
    senderDeviceId: message.sender_device_id,
    clientMessageId: message.client_message_id,
    cryptoVersion: message.crypto_version,
    cryptoSuite: message.crypto_suite,
    ciphertext: message.ciphertext,
    envelope: message.envelope_ciphertext,
    createdAt: message.created_at,
  }))

  return jsonResponse({ messages })
}

async function listUnreadCounts(env: MessagingEnv, userId: string): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT message.conversation_id, COUNT(*) AS unread_count
     FROM messages message
     JOIN conversation_members mine
       ON mine.conversation_id = message.conversation_id
       AND mine.user_id = ?
       AND mine.left_at IS NULL
     WHERE message.sender_id != ?
       AND EXISTS (
         SELECT 1
         FROM message_envelopes envelope
         JOIN devices recipient_device
           ON recipient_device.id = envelope.recipient_device_id
         WHERE envelope.message_id = message.id
           AND recipient_device.user_id = ?
       )
       AND NOT EXISTS (
         SELECT 1
         FROM message_receipts receipt
         JOIN devices read_device ON read_device.id = receipt.device_id
         WHERE receipt.message_id = message.id
           AND read_device.user_id = ?
           AND receipt.read_at IS NOT NULL
       )
     GROUP BY message.conversation_id`,
  )
    .bind(userId, userId, userId, userId)
    .all<{ conversation_id: string; unread_count: number }>()

  return jsonResponse({
    unread: Object.fromEntries(
      (result.results ?? []).map(({ conversation_id, unread_count }) => [conversation_id, unread_count]),
    ),
  })
}

async function markConversationRead(
  env: MessagingEnv,
  userId: string,
  conversationId: string,
): Promise<Response> {
  const membership = await env.DB.prepare(
    `SELECT 1 FROM conversation_members
     WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
  )
    .bind(conversationId, userId)
    .first()
  if (!membership) return errorResponse('Conversation not found.', 404)

  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO message_receipts (message_id, device_id, delivered_at, read_at)
     SELECT DISTINCT message.id, recipient_device.id, ?, ?
     FROM messages message
     JOIN message_envelopes envelope ON envelope.message_id = message.id
     JOIN devices recipient_device ON recipient_device.id = envelope.recipient_device_id
     WHERE message.conversation_id = ?
       AND message.sender_id != ?
       AND recipient_device.user_id = ?
     ON CONFLICT(message_id, device_id) DO UPDATE SET
       delivered_at = COALESCE(message_receipts.delivered_at, excluded.delivered_at),
       read_at = excluded.read_at`,
  )
    .bind(now, now, conversationId, userId, userId)
    .run()

  return jsonResponse({ markedRead: true })
}

async function sendMessage(
  request: Request,
  env: MessagingEnv,
  userId: string,
  conversationId: string,
): Promise<Response> {
  const body = await readJson(request, MAX_MESSAGE_BODY_BYTES)
  if (!body) return errorResponse('Invalid or oversized message request.', 400)

  const senderDeviceId = body.senderDeviceId
  const clientMessageId = body.clientMessageId
  const cryptoVersion = body.cryptoVersion
  const cryptoSuite = body.cryptoSuite
  const ciphertext = body.ciphertext
  const envelopes = body.envelopes

  if (
    typeof senderDeviceId !== 'string' ||
    !UUID_PATTERN.test(senderDeviceId) ||
    typeof clientMessageId !== 'string' ||
    !UUID_PATTERN.test(clientMessageId) ||
    typeof cryptoVersion !== 'number' ||
    !Number.isInteger(cryptoVersion) ||
    cryptoVersion < 1 ||
    typeof cryptoSuite !== 'string' ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(cryptoSuite) ||
    !isBase64Url(ciphertext, 131072) ||
    !Array.isArray(envelopes) ||
    envelopes.length < 1 ||
    envelopes.length > MAX_ACTIVE_DEVICES
  ) {
    return errorResponse('The encrypted message payload is invalid.', 400)
  }

  if (!(await getActiveSenderDevice(env, userId, conversationId, senderDeviceId))) {
    return errorResponse('An active device in this conversation is required.', 403)
  }

  const recipients = new Map<string, string>()
  for (const envelope of envelopes) {
    if (
      typeof envelope !== 'object' ||
      envelope === null ||
      !('recipientDeviceId' in envelope) ||
      typeof envelope.recipientDeviceId !== 'string' ||
      !UUID_PATTERN.test(envelope.recipientDeviceId) ||
      !('ciphertext' in envelope) ||
      !isBase64Url(envelope.ciphertext, 16384) ||
      recipients.has(envelope.recipientDeviceId)
    ) {
      return errorResponse('The encrypted message envelopes are invalid.', 400)
    }
    recipients.set(envelope.recipientDeviceId, envelope.ciphertext)
  }

  const activeDevices = await env.DB.prepare(
    `SELECT d.id FROM devices d
     JOIN conversation_members members ON members.user_id = d.user_id
     WHERE members.conversation_id = ? AND members.left_at IS NULL
       AND d.revoked_at IS NULL`,
  )
    .bind(conversationId)
    .all<{ id: string }>()
  const expectedRecipients = (activeDevices.results ?? []).map(({ id }) => id)
  if (
    expectedRecipients.length === 0 ||
    expectedRecipients.length > MAX_ACTIVE_DEVICES ||
    expectedRecipients.length !== recipients.size ||
    expectedRecipients.some((id) => !recipients.has(id))
  ) {
    return errorResponse('Refresh the conversation devices before sending.', 409)
  }

  const previous = await env.DB.prepare(
    `SELECT id, conversation_id FROM messages
     WHERE sender_id = ? AND client_message_id = ?`,
  )
    .bind(userId, clientMessageId)
    .first<{ id: string; conversation_id: string }>()
  if (previous) {
    if (previous.conversation_id !== conversationId) {
      return errorResponse('The client message ID was already used.', 409)
    }
    await notifyConversation(env, conversationId, previous.id)
    return jsonResponse({ messageId: previous.id, duplicate: true })
  }

  const messageId = crypto.randomUUID()
  const createdAt = Math.floor(Date.now() / 1000)
  const statements = [
    env.DB.prepare(
      `INSERT INTO messages
        (id, conversation_id, sender_id, sender_device_id, client_message_id,
         crypto_version, crypto_suite, ciphertext, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      messageId,
      conversationId,
      userId,
      senderDeviceId,
      clientMessageId,
      cryptoVersion,
      cryptoSuite,
      ciphertext,
      createdAt,
    ),
    ...Array.from(recipients, ([recipientDeviceId, envelopeCiphertext]) =>
      env.DB.prepare(
        `INSERT INTO message_envelopes (message_id, recipient_device_id, ciphertext)
         VALUES (?, ?, ?)`,
      ).bind(messageId, recipientDeviceId, envelopeCiphertext),
    ),
  ]
  await env.DB.batch(statements)
  await notifyConversation(env, conversationId, messageId)

  return jsonResponse({ messageId, createdAt })
}

async function notifyConversation(
  env: MessagingEnv,
  conversationId: string,
  messageId: string,
): Promise<void> {
  try {
    await env.CHAT_ROOMS.getByName(conversationId).publishMessageAvailable(
      conversationId,
      messageId,
    )
  } catch (error) {
    console.error('Message persisted, but realtime notification failed.', {
      conversationId,
      messageId,
      error,
    })
  }
}

async function connectToConversation(
  request: Request,
  env: MessagingEnv,
  userId: string,
  conversationId: string,
): Promise<Response> {
  if (
    request.method !== 'GET' ||
    request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
  ) {
    return errorResponse('A WebSocket upgrade request is required.', 426)
  }

  const membership = await env.DB.prepare(
    `SELECT 1 FROM conversation_members
     WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
  )
    .bind(conversationId, userId)
    .first()
  if (!membership) return errorResponse('Conversation not found.', 404)

  return env.CHAT_ROOMS.getByName(conversationId).fetch(request)
}

export async function handleMessagingRequest(
  request: Request,
  env: MessagingEnv,
  userId: string,
): Promise<Response | null> {
  const url = new URL(request.url)

  if (url.pathname === '/api/key-backup' && request.method === 'GET') {
    return getKeyBackup(env, userId)
  }
  if (url.pathname === '/api/key-escrow' && request.method === 'GET') {
    return getKeyEscrow(env, userId)
  }
  if (url.pathname === '/api/key-escrow' && request.method === 'POST') {
    return saveKeyEscrow(request, env, userId)
  }
  if (url.pathname === '/api/encryption/reset' && request.method === 'POST') {
    return resetEncryption(request, env, userId)
  }
  if (url.pathname === '/api/conversations' && request.method === 'GET') {
    return listConversations(env, userId)
  }
  if (url.pathname === '/api/conversations/unread' && request.method === 'GET') {
    return listUnreadCounts(env, userId)
  }
  if (url.pathname === '/api/conversations/direct' && request.method === 'POST') {
    return createDirectConversation(request, env, userId)
  }
  if (url.pathname === '/api/conversations/group' && request.method === 'POST') {
    return createGroupConversation(request, env, userId)
  }
  if (url.pathname === '/api/devices' && request.method === 'GET') {
    return listDevices(env, userId)
  }
  if (url.pathname === '/api/devices' && request.method === 'POST') {
    return registerDevice(request, env, userId)
  }

  const segments = url.pathname.split('/').filter(Boolean)
  if (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'conversations' &&
    CONVERSATION_ID_PATTERN.test(segments[2])
  ) {
    const conversationId = segments[2]
    if (segments[3] === 'devices' && request.method === 'GET') {
      return listConversationDevices(env, userId, conversationId)
    }
    if (segments[3] === 'socket') {
      return connectToConversation(request, env, userId, conversationId)
    }
    if (segments[3] === 'messages' && request.method === 'GET') {
      return listMessages(request, env, userId, conversationId)
    }
    if (segments[3] === 'read' && request.method === 'POST') {
      return markConversationRead(env, userId, conversationId)
    }
    if (segments[3] === 'messages' && request.method === 'POST') {
      return sendMessage(request, env, userId, conversationId)
    }
  }

  return null
}
