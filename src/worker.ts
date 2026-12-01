type WorkerEnv = Env & { ASSETS: Fetcher }

interface UserRow {
  id: string
}

const SESSION_COOKIE = '__Host-howdy_session'
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers)
  responseHeaders.set('content-type', 'application/json; charset=utf-8')
  responseHeaders.set('cache-control', 'no-store')
  return new Response(JSON.stringify(body), { status, headers: responseHeaders })
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status)
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (contentLength > 1024) return null

  const body = await request.text()
  if (body.length > 1024) return null

  try {
    const value: unknown = JSON.parse(body)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

function hasTwilioConfig(env: Env): boolean {
  return (
    typeof env.TWILIO_ACCOUNT_SID === 'string' &&
    env.TWILIO_ACCOUNT_SID.length > 0 &&
    typeof env.TWILIO_AUTH_TOKEN === 'string' &&
    env.TWILIO_AUTH_TOKEN.length > 0 &&
    typeof env.TWILIO_VERIFY_SERVICE_SID === 'string' &&
    env.TWILIO_VERIFY_SERVICE_SID.length > 0 &&
    typeof env.PHONE_INDEX_SECRET === 'string' &&
    env.PHONE_INDEX_SECRET.length >= 32
  )
}

function twilioAuthorization(env: Env): string {
  return `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`
}

async function callTwilio(
  env: Env,
  resource: 'Verifications' | 'VerificationCheck',
  values: Record<string, string>,
): Promise<{ ok: boolean; status: number; response: unknown }> {
  const endpoint = `https://verify.twilio.com/v2/Services/${env.TWILIO_VERIFY_SERVICE_SID}/${resource}`
  const body = new URLSearchParams(values)
  let response: Response

  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: twilioAuthorization(env),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
    })
  } catch {
    console.error('Twilio Verify request failed to reach the provider')
    return { ok: false, status: 502, response: null }
  }

  if (!response.ok) {
    console.error('Twilio Verify returned an unsuccessful response', { status: response.status })
    return { ok: false, status: response.status, response: null }
  }

  let result: unknown
  try {
    result = await response.json()
  } catch {
    console.error('Twilio Verify returned invalid JSON')
    return { ok: false, status: 502, response: null }
  }

  return { ok: true, status: response.status, response: result }
}

function getTwilioStatus(response: unknown): string | null {
  if (typeof response !== 'object' || response === null || !('status' in response)) return null
  return typeof response.status === 'string' ? response.status : null
}

async function hashPhone(phone: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(phone)),
  )
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function newSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const binary = String.fromCharCode(...bytes)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function hashToken(token: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
  )
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function getSessionToken(request: Request): string | null {
  const cookies = request.headers.get('cookie')?.split(';') ?? []
  const cookie = cookies.map((value) => value.trim()).find((value) => value.startsWith(`${SESSION_COOKIE}=`))
  return cookie?.slice(SESSION_COOKIE.length + 1) || null
}

function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; Secure; HttpOnly; SameSite=Lax`
}

function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`
}

async function startVerification(request: Request, env: WorkerEnv): Promise<Response> {
  if (!hasTwilioConfig(env)) {
    return errorResponse('Phone verification is not configured on this server yet.', 503)
  }

  const body = await readJson(request)
  const phone = body?.phone
  if (typeof phone !== 'string' || !PHONE_PATTERN.test(phone)) {
    return errorResponse('Enter a valid phone number in international format.', 400)
  }

  const result = await callTwilio(env, 'Verifications', { To: phone, Channel: 'sms' })
  if (!result.ok || getTwilioStatus(result.response) !== 'pending') {
    if (result.ok) console.error('Twilio Verify did not start a pending verification')
    const status = result.status === 429 ? 429 : 502
    return errorResponse(
      status === 429 ? 'Too many verification requests. Try again later.' : 'Unable to send a verification code right now.',
      status,
    )
  }

  return jsonResponse({ sent: true })
}

async function verifyCode(request: Request, env: WorkerEnv): Promise<Response> {
  if (!hasTwilioConfig(env)) {
    return errorResponse('Phone verification is not configured on this server yet.', 503)
  }

  const body = await readJson(request)
  const phone = body?.phone
  const code = body?.code
  if (
    typeof phone !== 'string' ||
    !PHONE_PATTERN.test(phone) ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  ) {
    return errorResponse('Enter the phone number and 6-digit code.', 400)
  }

  const result = await callTwilio(env, 'VerificationCheck', { To: phone, Code: code })
  if (!result.ok) {
    const status = result.status === 429 ? 429 : 502
    return errorResponse(
      status === 429 ? 'Too many attempts. Try again later.' : 'Unable to verify the code right now.',
      status,
    )
  }
  if (getTwilioStatus(result.response) !== 'approved') {
    return errorResponse('The verification code is incorrect or expired.', 401)
  }

  const phoneHash = await hashPhone(phone, env.PHONE_INDEX_SECRET)
  const userId = crypto.randomUUID()
  await env.DB.prepare(
    'INSERT INTO users (id, phone_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(phone_hash) DO NOTHING',
  )
    .bind(userId, phoneHash, Math.floor(Date.now() / 1000))
    .run()

  const user = await env.DB.prepare('SELECT id FROM users WHERE phone_hash = ?')
    .bind(phoneHash)
    .first<UserRow>()
  if (!user) {
    console.error('User record was not available after successful phone verification')
    return errorResponse('Unable to finish sign-in right now.', 500)
  }

  const token = newSessionToken()
  const tokenHash = await hashToken(token)
  const now = Math.floor(Date.now() / 1000)
  await env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  )
    .bind(tokenHash, user.id, now, now + SESSION_TTL_SECONDS)
    .run()

  return jsonResponse(
    { user: { id: user.id } },
    200,
    { 'set-cookie': sessionCookie(token) },
  )
}

async function getCurrentUser(request: Request, env: WorkerEnv): Promise<Response> {
  const token = getSessionToken(request)
  if (!token) return errorResponse('Sign-in required.', 401)

  const tokenHash = await hashToken(token)
  const now = Math.floor(Date.now() / 1000)
  const user = await env.DB.prepare(
    'SELECT users.id FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?',
  )
    .bind(tokenHash, now)
    .first<UserRow>()
  if (!user) return errorResponse('Sign-in required.', 401)

  return jsonResponse({ user })
}

async function logout(request: Request, env: WorkerEnv): Promise<Response> {
  const token = getSessionToken(request)
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(await hashToken(token))
      .run()
  }

  return jsonResponse({ signedOut: true }, 200, { 'set-cookie': clearedSessionCookie() })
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)

    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    if (!isSameOrigin(request)) return errorResponse('Request origin is not allowed.', 403)

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok' })
    }
    if (url.pathname === '/api/auth/start' && request.method === 'POST') {
      return startVerification(request, env)
    }
    if (url.pathname === '/api/auth/verify' && request.method === 'POST') {
      return verifyCode(request, env)
    }
    if (url.pathname === '/api/me' && request.method === 'GET') {
      return getCurrentUser(request, env)
    }
    if (url.pathname === '/api/logout' && request.method === 'POST') {
      return logout(request, env)
    }

    return errorResponse('Not found.', 404)
  },
}
