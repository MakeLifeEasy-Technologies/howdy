import { verifyAccessIdentity } from './access-auth'
import { errorResponse, jsonResponse } from './api-utils'
import { handleMessagingRequest } from './messaging'

export { ConversationRoom } from './chat-room'

type WorkerEnv = Env

interface UserRow {
  id: string
  email: string
}

interface MailboxRow {
  address: string
}

type AuthenticatedUser =
  | { ok: true; user: UserRow }
  | { ok: false; response: Response }

async function findCurrentUser(request: Request, env: WorkerEnv): Promise<AuthenticatedUser> {
  const identity = await verifyAccessIdentity(request, env)
  if (!identity.ok) {
    return { ok: false, response: errorResponse(identity.error, identity.status) }
  }

  let mailbox: MailboxRow | null
  try {
    mailbox = await env.MAIL_DB.prepare(
      `SELECT company_mailboxes.address AS address
       FROM company_mailboxes
       JOIN users ON users.id = company_mailboxes.user_id
       WHERE lower(company_mailboxes.address) = ?
         AND users.is_active = 1
         AND users.email_verified_at IS NOT NULL
       LIMIT 1`,
    )
      .bind(identity.email)
      .first<MailboxRow>()
  } catch (error) {
    console.error('Employee mailbox lookup failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return {
      ok: false,
      response: errorResponse('The employee directory is temporarily unavailable.', 503),
    }
  }
  if (!mailbox) {
    return {
      ok: false,
      response: errorResponse('An active company mailbox is required to use Howdy.', 403),
    }
  }

  const email = mailbox.address.toLowerCase()
  let user = await env.DB.prepare('SELECT id, email FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>()
  if (!user) {
    await env.DB.prepare(
      `INSERT INTO users (id, phone_hash, email, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(email) DO NOTHING`,
    )
      .bind(
        crypto.randomUUID(),
        `access-${crypto.randomUUID()}`,
        email,
        Math.floor(Date.now() / 1000),
      )
      .run()

    user = await env.DB.prepare('SELECT id, email FROM users WHERE email = ?')
      .bind(email)
      .first<UserRow>()
  }
  if (!user) {
    console.error('Company identity was verified but its Howdy user record could not be loaded.')
    return {
      ok: false,
      response: errorResponse('Unable to finish signing in right now.', 500),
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)

    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    if (!isSameOrigin(request)) return errorResponse('Request origin is not allowed.', 403)

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok' })
    }
    if (url.pathname === '/api/me' && request.method === 'GET') {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response
      return jsonResponse({ user: auth.user })
    }
    if (url.pathname === '/api/logout' && request.method === 'GET') {
      return Response.redirect(new URL('/cdn-cgi/access/logout', request.url), 302)
    }
    if (url.pathname.startsWith('/api/conversations') || url.pathname.startsWith('/api/devices')) {
      const auth = await findCurrentUser(request, env)
      if (!auth.ok) return auth.response

      const response = await handleMessagingRequest(request, env, auth.user.id)
      if (response) return response
    }

    return errorResponse('Not found.', 404)
  },
}
