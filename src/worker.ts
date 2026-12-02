import { errorResponse, jsonResponse, readJson } from './api-utils'
import { handleMessagingRequest } from './messaging'

export { ConversationRoom } from './chat-room'

type WorkerEnv = Env & { OTP_SECRET: string }

interface UserRow {
  id: string
  email: string
}

interface MailboxRow {
  mailboxId: string
  address: string
}

interface SenderRow {
  mailboxId: string
  address: string
}

interface TeamChatMessageRow {
  id: string
  userId: string
  email: string
  text: string
  createdAt: number
}

interface ProfileRow {
  displayName: string
  about: string
  updatedAt: number
}

interface DirectoryProfileRow extends ProfileRow {
  userId: string
  email: string
  hasProfile: number
  hasDevice: number
}

type AuthenticatedUser =
  | { ok: true; user: UserRow }
  | { ok: false; response: Response }

const SESSION_COOKIE = 'howdy_session'
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
const OTP_TTL_SECONDS = 10 * 60
const OTP_ATTEMPT_LIMIT = 5
const OTP_RESEND_COOLDOWN_SECONDS = 60
const RATE_WINDOW_SECONDS = 15 * 60

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function hexToArrayBuffer(value: string): ArrayBuffer {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return new ArrayBuffer(0)
  const bytes = new Uint8Array(value.length / 2)
  for (let index = 0; index < value.length; index += 2) {
    bytes[index / 2] = Number.parseInt(value.slice(index, index + 2), 16)
  }
  return bytes.buffer
}

async function getOtpKey(env: WorkerEnv): Promise<CryptoKey> {
  if (!env.OTP_SECRET || env.OTP_SECRET.length < 32) {
    throw new Error('OTP_SECRET is missing or too short.')
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.OTP_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

async function hmacHex(key: CryptoKey, value: string): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))
  return bytesToHex(new Uint8Array(signature))
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return bytesToHex(new Uint8Array(digest))
}

function createOtp(): string {
  const random = new Uint32Array(1)
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000
  do {
    crypto.getRandomValues(random)
  } while (random[0] >= limit)
  return String(random[0] % 1_000_000).padStart(6, '0')
}

function getCookie(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie')
  if (!cookieHeader) return null

  for (const cookie of cookieHeader.split(';')) {
    const [key, ...valueParts] = cookie.trim().split('=')
    if (key === name) return valueParts.join('=') || null
  }
  return null
}

function isCompanyEmail(email: string, env: WorkerEnv): boolean {
  const domain = env.COMPANY_EMAIL_DOMAIN.toLowerCase().replace(/^@/, '')
  return (
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
    email.endsWith(`@${domain}`)
  )
}

async function consumeRateLimit(
  env: WorkerEnv,
  key: string,
  now: number,
  maximum: number,
): Promise<boolean> {
  const keyHash = await hmacHex(await getOtpKey(env), `rate:${key}`)
  const result = await env.DB.prepare(
    `INSERT INTO email_otp_rate_limits (key_hash, window_started_at, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT(key_hash) DO UPDATE SET
       window_started_at = CASE
         WHEN ? - email_otp_rate_limits.window_started_at >= ? THEN ?
         ELSE email_otp_rate_limits.window_started_at
       END,
       request_count = CASE
         WHEN ? - email_otp_rate_limits.window_started_at >= ? THEN 1
         ELSE email_otp_rate_limits.request_count + 1
       END
     RETURNING request_count`,
  )
    .bind(
      keyHash,
      now,
      now,
      RATE_WINDOW_SECONDS,
      now,
      now,
      RATE_WINDOW_SECONDS,
    )
    .first<{ request_count: number }>()

  return Boolean(result && result.request_count <= maximum)
}

async function findSenderMailbox(env: WorkerEnv): Promise<SenderRow> {
  const senderAddress = `info@${env.COMPANY_EMAIL_DOMAIN.toLowerCase().replace(/^@/, '')}`
  const sender = await env.MAIL_DB.prepare(
    `SELECT company_mailboxes.id AS mailboxId, company_mailboxes.address AS address
     FROM company_mailboxes
     JOIN users ON users.id = company_mailboxes.user_id
     WHERE lower(company_mailboxes.address) = ?
       AND users.is_active = 1
       AND users.email_verified_at IS NOT NULL
     LIMIT 1`,
  )
    .bind(senderAddress)
    .first<SenderRow>()

  if (!sender) throw new Error('The configured Howdy OTP sender mailbox is unavailable.')
  return sender
}

async function findEmployeeMailbox(
  email: string,
  env: WorkerEnv,
): Promise<MailboxRow | null> {
  return env.MAIL_DB.prepare(
    `SELECT company_mailboxes.id AS mailboxId, company_mailboxes.address AS address
     FROM company_mailboxes
     JOIN users ON users.id = company_mailboxes.user_id
     WHERE lower(company_mailboxes.address) = ?
       AND users.is_active = 1
       AND users.email_verified_at IS NOT NULL
     LIMIT 1`,
  )
    .bind(email)
    .first<MailboxRow>()
}

async function sendLoginCode(
  email: string,
  code: string,
  sender: SenderRow,
  recipient: MailboxRow,
  env: WorkerEnv,
  now: number,
): Promise<void> {
  const uid = crypto.randomUUID()
  const subject = 'Your Howdy sign-in code'
  const body = `Your Howdy sign-in code is ${code}.\n\nIt expires in 10 minutes. If you did not request this code, you can ignore this message.`
  const sentAt = new Date(now * 1000).toISOString()

  await env.MAIL_DB.batch([
    env.MAIL_DB.prepare(
      'INSERT INTO sent_messages (id, mailbox_id, recipient, subject, body, sent_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(crypto.randomUUID(), sender.mailboxId, email, subject, body, sentAt),
    env.MAIL_DB.prepare(
      `INSERT INTO mailbox_messages
        (mailbox_id, id, folder, uid, message_id, from_address, to_address, subject, date,
         preview, body_text, is_read, is_starred, is_archived, is_trashed, labels, synced_at,
         reply_to_address, references_json)
       VALUES (?, ?, 'INBOX', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '[]', ?, ?, '[]')`,
    ).bind(
      recipient.mailboxId,
      crypto.randomUUID(),
      uid,
      `<${uid}@mail.makelifeeasy.co.in>`,
      sender.address,
      recipient.address,
      subject,
      sentAt,
      body.slice(0, 180),
      body,
      sentAt,
      sender.address,
    ),
  ])
}

async function requestLoginCode(request: Request, env: WorkerEnv): Promise<Response> {
  const payload = await readJson(request)
  if (!payload || typeof payload.email !== 'string') {
    return errorResponse('Enter a valid company email address.', 400)
  }

  const email = payload.email.trim().toLowerCase()
  if (!isCompanyEmail(email, env)) {
    return errorResponse(`Use your @${env.COMPANY_EMAIL_DOMAIN} company email address.`, 400)
  }

  const accepted = jsonResponse({
    message: 'If this is an active company mailbox, a code is available in MakeLifeEasy Mail.',
  })

  try {
    const now = Math.floor(Date.now() / 1000)
    const key = await getOtpKey(env)
    await env.DB.prepare('DELETE FROM email_otp_rate_limits WHERE window_started_at < ?')
      .bind(now - RATE_WINDOW_SECONDS)
      .run()

    const [emailAllowed, ipAllowed] = await Promise.all([
      consumeRateLimit(env, `email:${email}`, now, 3),
      consumeRateLimit(
        env,
        `ip:${request.headers.get('cf-connecting-ip') ?? 'unknown'}`,
        now,
        10,
      ),
    ])
    if (!emailAllowed || !ipAllowed) return accepted

    const previous = await env.DB.prepare(
      'SELECT last_sent_at, expires_at, consumed_at FROM email_login_codes WHERE email = ?',
    )
      .bind(email)
      .first<{ last_sent_at: number; expires_at: number; consumed_at: number | null }>()
    if (
      previous &&
      previous.consumed_at === null &&
      previous.expires_at > now &&
      now - previous.last_sent_at < OTP_RESEND_COOLDOWN_SECONDS
    ) {
      return accepted
    }

    const recipient = await findEmployeeMailbox(email, env)
    if (!recipient) return accepted
    const sender = await findSenderMailbox(env)
    const code = createOtp()
    const codeHash = await hmacHex(key, `otp:${email}:${code}`)

    await env.DB.prepare(
      `INSERT INTO email_login_codes (email, code_hash, created_at, expires_at, attempts, consumed_at, last_sent_at)
       VALUES (?, ?, ?, ?, 0, NULL, ?)
       ON CONFLICT(email) DO UPDATE SET
         code_hash = excluded.code_hash,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at,
         attempts = 0,
         consumed_at = NULL,
         last_sent_at = excluded.last_sent_at`,
    )
      .bind(email, codeHash, now, now + OTP_TTL_SECONDS, now)
      .run()

    try {
      await sendLoginCode(email, code, sender, recipient, env, now)
    } catch (error) {
      await env.DB.prepare('DELETE FROM email_login_codes WHERE email = ? AND code_hash = ?')
        .bind(email, codeHash)
        .run()
      throw error
    }

    return accepted
  } catch (error) {
    console.error('Email sign-in code delivery failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return errorResponse('Sign-in codes are temporarily unavailable. Please try again shortly.', 503)
  }
}

async function createOrFindUser(
  email: string,
  env: WorkerEnv,
): Promise<UserRow | null> {
  let user = await env.DB.prepare('SELECT id, email FROM users WHERE lower(email) = ? LIMIT 1')
    .bind(email)
    .first<UserRow>()
  if (!user) {
    await env.DB.prepare(
      `INSERT INTO users (id, phone_hash, email, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
      .bind(
        crypto.randomUUID(),
        `email-${crypto.randomUUID()}`,
        email,
        Math.floor(Date.now() / 1000),
      )
      .run()

    user = await env.DB.prepare('SELECT id, email FROM users WHERE lower(email) = ? LIMIT 1')
      .bind(email)
      .first<UserRow>()
  }
  return user
}

async function verifyLoginCode(request: Request, env: WorkerEnv): Promise<Response> {
  const payload = await readJson(request)
  if (
    !payload ||
    typeof payload.email !== 'string' ||
    typeof payload.code !== 'string'
  ) {
    return errorResponse('Enter your email address and six-digit code.', 400)
  }

  const email = payload.email.trim().toLowerCase()
  const code = payload.code.trim()
  if (!isCompanyEmail(email, env) || !/^\d{6}$/.test(code)) {
    return errorResponse('The sign-in code is invalid or has expired.', 401)
  }

  try {
    const recipient = await findEmployeeMailbox(email, env)
    if (!recipient) return errorResponse('The sign-in code is invalid or has expired.', 401)

    const now = Math.floor(Date.now() / 1000)
    const challenge = await env.DB.prepare(
      `UPDATE email_login_codes
       SET attempts = attempts + 1
       WHERE email = ? AND expires_at > ? AND consumed_at IS NULL AND attempts < ?
       RETURNING code_hash`,
    )
      .bind(email, now, OTP_ATTEMPT_LIMIT)
      .first<{ code_hash: string }>()
    if (!challenge) return errorResponse('The sign-in code is invalid or has expired.', 401)

    const key = await getOtpKey(env)
    const matches = await crypto.subtle.verify(
      'HMAC',
      key,
      hexToArrayBuffer(challenge.code_hash),
      new TextEncoder().encode(`otp:${email}:${code}`),
    )
    if (!matches) return errorResponse('The sign-in code is invalid or has expired.', 401)

    const consumed = await env.DB.prepare(
      `UPDATE email_login_codes
       SET consumed_at = ?
       WHERE email = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?
       RETURNING email`,
    )
      .bind(now, email, challenge.code_hash, now)
      .first<{ email: string }>()
    if (!consumed) return errorResponse('The sign-in code is invalid or has expired.', 401)

    const user = await createOrFindUser(email, env)
    if (!user) {
      console.error('Verified email sign-in could not create or load a Howdy user.')
      return errorResponse('Unable to finish signing in right now.', 500)
    }

    const sessionToken = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))
    const sessionExpiry = now + SESSION_TTL_SECONDS
    await env.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    )
      .bind(await sha256Hex(sessionToken), user.id, now, sessionExpiry)
      .run()

    return jsonResponse(
      { user },
      200,
      {
        'set-cookie': `${SESSION_COOKIE}=${sessionToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}`,
      },
    )
  } catch (error) {
    console.error('Email sign-in verification failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return errorResponse('Sign-in is temporarily unavailable. Please try again shortly.', 503)
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function findCurrentUser(request: Request, env: WorkerEnv): Promise<AuthenticatedUser> {
  const token = getCookie(request, SESSION_COOKIE)
  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
    return {
      ok: false,
      response: errorResponse('Sign in with your company email code to continue.', 401),
    }
  }

  let user: UserRow | null
  try {
    user = await env.DB.prepare(
      `SELECT users.id, users.email
       FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.email IS NOT NULL
       LIMIT 1`,
    )
      .bind(await sha256Hex(token), Math.floor(Date.now() / 1000))
      .first<UserRow>()
  } catch (error) {
    console.error('Howdy session lookup failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return {
      ok: false,
      response: errorResponse('The account service is temporarily unavailable.', 503),
    }
  }
  if (!user) {
    return {
      ok: false,
      response: errorResponse('Your sign-in has expired. Please sign in again.', 401),
    }
  }

  try {
    const mailbox = await findEmployeeMailbox(user.email.toLowerCase(), env)
    if (!mailbox) {
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
        .bind(await sha256Hex(token))
        .run()
      return {
        ok: false,
        response: errorResponse('An active company mailbox is required to use Howdy.', 403),
      }
    }
  } catch (error) {
    console.error('Employee mailbox lookup failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return {
      ok: false,
      response: errorResponse('The employee directory is temporarily unavailable.', 503),
    }
  }

  return { ok: true, user }
}

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return true

  try {
    return new URL(origin).origin === new URL(request.url).origin
  } catch {
    return false
  }
}

async function listTeamChatMessages(env: WorkerEnv): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT
      messages.id,
      messages.user_id AS userId,
      users.email,
      messages.body AS text,
      messages.created_at AS createdAt
     FROM team_chat_messages messages
     JOIN users ON users.id = messages.user_id
     ORDER BY messages.created_at DESC, messages.id DESC
     LIMIT 100`,
  ).all<TeamChatMessageRow>()

  return jsonResponse({ messages: (result.results ?? []).reverse() })
}

async function getUserProfile(env: WorkerEnv, userId: string): Promise<Response> {
  const profile = await env.DB.prepare(
    `SELECT display_name AS displayName, about, updated_at AS updatedAt
     FROM user_profiles WHERE user_id = ?`,
  )
    .bind(userId)
    .first<ProfileRow>()

  return jsonResponse({ profile })
}

async function saveUserProfile(
  request: Request,
  env: WorkerEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request)
  if (!body || typeof body.displayName !== 'string' || typeof body.about !== 'string') {
    return errorResponse('A display name and profile description are required.', 400)
  }

  const displayName = body.displayName.trim()
  const about = body.about.trim()
  if (Array.from(displayName).length < 1 || Array.from(displayName).length > 50) {
    return errorResponse('Your display name must be between 1 and 50 characters.', 400)
  }
  if (Array.from(about).length > 160) {
    return errorResponse('Your profile description must be 160 characters or fewer.', 400)
  }

  const updatedAt = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    `INSERT INTO user_profiles (user_id, display_name, about, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       display_name = excluded.display_name,
       about = excluded.about,
       updated_at = excluded.updated_at`,
  )
    .bind(userId, displayName, about, updatedAt)
    .run()

  return jsonResponse({ profile: { displayName, about, updatedAt } })
}

async function listUserProfiles(
  request: Request,
  env: WorkerEnv,
  userId: string,
): Promise<Response> {
  const query = new URL(request.url).searchParams.get('q')?.trim() ?? ''
  if (Array.from(query).length > 80) {
    return errorResponse('Search text must be 80 characters or fewer.', 400)
  }

  const activeEmployees = await env.MAIL_DB.prepare(
    `SELECT DISTINCT lower(company_mailboxes.address) AS email
     FROM company_mailboxes
     JOIN users ON users.id = company_mailboxes.user_id
     WHERE users.is_active = 1 AND users.email_verified_at IS NOT NULL`,
  ).all<{ email: string }>()
  const activeEmails = (activeEmployees.results ?? []).map(({ email }) => email)
  if (activeEmails.length === 0) return jsonResponse({ profiles: [] })

  const result = await env.DB.prepare(
    `SELECT
       users.id AS userId,
       lower(users.email) AS email,
       COALESCE(profiles.display_name, substr(users.email, 1, instr(users.email, '@') - 1))
         AS displayName,
       COALESCE(profiles.about, '') AS about,
       COALESCE(profiles.updated_at, 0) AS updatedAt,
       CASE WHEN profiles.user_id IS NULL THEN 0 ELSE 1 END AS hasProfile,
       CASE WHEN EXISTS (
         SELECT 1 FROM devices
         WHERE devices.user_id = users.id AND devices.revoked_at IS NULL
       ) THEN 1 ELSE 0 END AS hasDevice
     FROM users
     LEFT JOIN user_profiles profiles ON profiles.user_id = users.id
     WHERE users.email IS NOT NULL`,
  ).all<DirectoryProfileRow>()
  const accounts = new Map((result.results ?? []).map((profile) => [profile.email, profile]))
  const search = query.toLowerCase()
  const profiles = activeEmails
    .map((email) => {
      const account = accounts.get(email)
      return {
        userId: account?.userId ?? '',
        email,
        displayName: account?.displayName ?? email.slice(0, email.indexOf('@')),
        about: account?.about ?? '',
        updatedAt: account?.updatedAt ?? 0,
        hasProfile: account?.hasProfile === 1,
        hasDevice: account?.hasDevice === 1,
        isRegistered: Boolean(account),
      }
    })
    .filter((profile) =>
      profile.userId !== userId &&
      (
        !search ||
        profile.email.includes(search) ||
        profile.displayName.toLowerCase().includes(search) ||
        profile.about.toLowerCase().includes(search)
      ),
    )
    .sort((first, second) => first.displayName.localeCompare(second.displayName))
    .slice(0, 100)

  return jsonResponse({ profiles })
}

function connectToTeamChat(
  request: Request,
  env: WorkerEnv,
  user: UserRow,
): Promise<Response> {
  if (
    request.method !== 'GET' ||
    request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
  ) {
    return Promise.resolve(errorResponse('A WebSocket upgrade request is required.', 426))
  }

  const headers = new Headers(request.headers)
  headers.set('x-howdy-user-id', user.id)
  headers.set('x-howdy-user-email', user.email)
  return env.CHAT_ROOMS.getByName('company-team-chat').fetch(
    new Request(request, { headers }),
  )
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)

    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    if (!isSameOrigin(request)) return errorResponse('Request origin is not allowed.', 403)

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok' })
    }
    if (url.pathname === '/api/auth/request-code' && request.method === 'POST') {
      return requestLoginCode(request, env)
    }
    if (url.pathname === '/api/auth/verify-code' && request.method === 'POST') {
      return verifyLoginCode(request, env)
    }
    if (url.pathname === '/api/me' && request.method === 'GET') {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response
      return jsonResponse({ user: auth.user })
    }
    if (url.pathname === '/api/profile' || url.pathname === '/api/profiles') {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response
      if (url.pathname === '/api/profile' && request.method === 'GET') {
        return getUserProfile(env, auth.user.id)
      }
      if (url.pathname === '/api/profile' && request.method === 'PUT') {
        return saveUserProfile(request, env, auth.user.id)
      }
      if (url.pathname === '/api/profiles' && request.method === 'GET') {
        return listUserProfiles(request, env, auth.user.id)
      }
      return errorResponse('Method not allowed.', 405)
    }
    if (url.pathname === '/api/logout' && request.method === 'GET') {
      const token = getCookie(request, SESSION_COOKIE)
      if (token && /^[A-Za-z0-9_-]{40,50}$/.test(token)) {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
          .bind(await sha256Hex(token))
          .run()
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: new URL('/', request.url).toString(),
          'set-cookie': `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
        },
      })
    }
    if (
      url.pathname === '/api/chat/messages' ||
      url.pathname === '/api/chat/socket'
    ) {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response
      if (url.pathname === '/api/chat/messages' && request.method === 'GET') {
        return listTeamChatMessages(env)
      }
      if (url.pathname === '/api/chat/socket') {
        return connectToTeamChat(request, env, auth.user)
      }
    }
    if (
      url.pathname === '/api/key-backup' ||
      url.pathname === '/api/key-escrow' ||
      url.pathname === '/api/encryption/reset' ||
      url.pathname.startsWith('/api/conversations') ||
      url.pathname.startsWith('/api/devices')
    ) {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response

      const response = await handleMessagingRequest(request, env, auth.user.id)
      if (response) return response
    }

    return errorResponse('Not found.', 404)
  },
}
