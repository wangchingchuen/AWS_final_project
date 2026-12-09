import { createHash, randomBytes } from 'node:crypto'
import { ChatError, identifier } from './session.mjs'
import { connectAccount } from './accounts.mjs'

export async function cognitoAuth(env, { fetchToken = fetch, verify } = {}) {
  const settings = [env.COGNITO_USER_POOL_ID, env.COGNITO_CLIENT_ID, env.COGNITO_DOMAIN, env.ONLYYOU_PUBLIC_ORIGIN]
  if (!settings.some(Boolean)) return null
  if (!settings.every(Boolean)) throw Error('請完整設定 Cognito User Pool、App Client、登入網域與網站網址。')
  const [pool, client, domain, publicOrigin] = settings
  const issuerDomain = new URL(domain)
  const site = new URL(publicOrigin)
  const local = site.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)
  if ((!local && site.protocol !== 'https:') || issuerDomain.protocol !== 'https:' ||
      issuerDomain.href !== issuerDomain.origin + '/' || site.href !== site.origin + '/') {
    throw Error('登入網域及公開網站須為 HTTPS origin；本機測試可用 localhost。')
  }
  if (!verify) {
    const { CognitoJwtVerifier } = await import('aws-jwt-verify')
    const verifier = CognitoJwtVerifier.create({ userPoolId: pool, clientId: client, tokenUse: 'access' })
    verify = token => verifier.verify(token)
  }
  const cookiePrefix = local ? 'onlyyou-' : '__Host-onlyyou-'
  const cookie = (key, value, age) => cookiePrefix + key + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + (local ? '' : '; Secure')
  const read = (req, key) => req.headers.cookie?.split(/;\s*/).find(s => s.startsWith(cookiePrefix + key + '='))?.slice((cookiePrefix + key + '=').length)
  const callback = site.origin + '/auth/callback'
  const tokenError = () => new ChatError(401, '登入已過期，請重新登入。')
  const redirect = (res, location) => {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    res.end()
  }
  return {
    origin: site.origin,
    async identity(req) {
      const token = read(req, 'access')
      if (!token) return null
      let claims
      try { claims = await verify(token) } catch { throw tokenError() }
      if (typeof claims.sub !== 'string' || !claims.sub) throw tokenError()
      return { sub: claims.sub, account: 'ACCOUNT#' + pool + '#' + claims.sub }
    },
    checkOrigin(req) {
      if (req.headers.origin !== site.origin) throw new ChatError(403, '請從 OnlyYou 網站操作。')
    },
    clear(res) { res.setHeader('Set-Cookie', cookie('access', '', 0)) },
    async handle(req, res, url, store) {
      if (req.headers.host !== site.host) throw new ChatError(400, '請使用設定的登入網址。')
      if (req.method === 'POST' && url.pathname === '/auth/login') {
        if (!req.headers.origin || ![site.origin, env.ONLYYOU_GUEST_ORIGIN].includes(req.headers.origin)) {
          throw new ChatError(403, '請從 OnlyYou 網站登入。')
        }
        let body = ''
        for await (const chunk of req.setEncoding('utf8')) {
          body += chunk
          if (body.length > 200) throw new ChatError(413, '登入請求過大。')
        }
        const guest = new URLSearchParams(body).get('guestId')
        const guestId = guest ? identifier(guest) : ''
        const state = randomBytes(24).toString('base64url')
        const verifier = randomBytes(32).toString('base64url')
        const target = new URL('/oauth2/authorize', domain)
        target.search = new URLSearchParams({
          response_type: 'code', client_id: client, redirect_uri: callback, scope: 'openid',
          state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url')
        })
        res.setHeader('Set-Cookie', cookie('flow', [state, verifier, guestId].join('.'), 600))
        return redirect(res, target.href)
      }
      if (req.method === 'GET' && url.pathname === '/auth/callback') {
        const [state, verifier, guestId] = (read(req, 'flow') ?? '').split('.')
        res.setHeader('Set-Cookie', cookie('flow', '', 0))
        if (!state || !verifier || state !== url.searchParams.get('state') || !url.searchParams.get('code')) {
          return redirect(res, '/?login=failed')
        }
        const response = await fetchToken(new URL('/oauth2/token', domain), {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client,
            code: url.searchParams.get('code'), redirect_uri: callback, code_verifier: verifier })
        })
        if (!response.ok) return redirect(res, '/?login=failed')
        const tokens = await response.json()
        let claims
        try { claims = await verify(tokens.access_token) } catch { return redirect(res, '/?login=failed') }
        const age = Math.min(86400, Math.floor(claims.exp - Date.now() / 1000))
        if (!claims.sub || !Number.isFinite(age) || age <= 0) return redirect(res, '/?login=failed')
        try { await connectAccount(store, 'ACCOUNT#' + pool + '#' + claims.sub, guestId) }
        catch (error) {
          if (error.status === 409) return redirect(res, '/?login=claimed')
          throw error
        }
        res.setHeader('Set-Cookie', [cookie('flow', '', 0), cookie('access', tokens.access_token, age)])
        return redirect(res, '/')
      }
      if (req.method === 'POST' && url.pathname === '/auth/logout') {
        this.checkOrigin(req)
        this.clear(res)
        const target = new URL('/logout', domain)
        target.search = new URLSearchParams({ client_id: client, logout_uri: site.origin + '/' })
        return redirect(res, target.href)
      }
      throw new ChatError(404, '找不到頁面。')
    }
  }
}
