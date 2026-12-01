import { createRemoteJWKSet, jwtVerify } from 'jose'

type AccessEnv = Pick<Env, 'ACCESS_ISSUER' | 'ACCESS_AUD' | 'COMPANY_EMAIL_DOMAIN'>

type AccessIdentityResult =
  | { ok: true; email: string }
  | { ok: false; status: 401 | 403 | 503; error: string }

const jwksByIssuer = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

export async function verifyAccessIdentity(
  request: Request,
  env: AccessEnv,
): Promise<AccessIdentityResult> {
  const issuer = env.ACCESS_ISSUER.replace(/\/+$/, '')
  const audience = env.ACCESS_AUD
  const emailDomain = env.COMPANY_EMAIL_DOMAIN.toLowerCase().replace(/^@/, '')

  if (!issuer || !audience || !emailDomain) {
    return {
      ok: false,
      status: 503,
      error: 'Company sign-in is not configured on this server.',
    }
  }

  const token = request.headers.get('cf-access-jwt-assertion')
  if (!token || token.length > 16_384) {
    return {
      ok: false,
      status: 401,
      error: 'Sign in with your company account to continue.',
    }
  }

  try {
    let jwks = jwksByIssuer.get(issuer)
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
      jwksByIssuer.set(issuer, jwks)
    }

    const { payload } = await jwtVerify(token, jwks, { issuer, audience })
    const email = payload.email
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) {
      return {
        ok: false,
        status: 403,
        error: 'Cloudflare Access did not provide a valid company email.',
      }
    }

    const normalizedEmail = email.toLowerCase()
    if (!normalizedEmail.endsWith(`@${emailDomain}`)) {
      return {
        ok: false,
        status: 403,
        error: `Only @${emailDomain} accounts can use Howdy.`,
      }
    }

    return { ok: true, email: normalizedEmail }
  } catch (error) {
    console.error('Cloudflare Access identity verification failed.', {
      reason: error instanceof Error ? error.name : 'unknown',
    })
    return {
      ok: false,
      status: 401,
      error: 'Your company sign-in has expired or could not be verified. Please sign in again.',
    }
  }
}
