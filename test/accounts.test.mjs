import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { createApp } from '../server.mjs'
import { cognitoAuth } from '../chat/cognito.mjs'
import { testSocketPath } from './chat-checks.mjs'

test('登入回呼、同帳號跨裝置、保留訪客紀錄與帳號隔離', async t => {
  const pool = 'us-east-1_Example'
  const client = 'onlyyou-example'
  const origin = 'https://onlyyou.example'
  const domain = 'https://onlyyou.auth.us-east-1.amazoncognito.com'
  const guestOrigin = 'http://onlyyou.example:8000'
  const env = { COGNITO_USER_POOL_ID: pool, COGNITO_CLIENT_ID: client, COGNITO_DOMAIN: domain,
    ONLYYOU_PUBLIC_ORIGIN: origin, ONLYYOU_GUEST_ORIGIN: guestOrigin }
  const verifier = CognitoJwtVerifier.create({ userPoolId: pool, clientId: client, tokenUse: 'access' })
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  verifier.cacheJwks({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }] })
  function token(sub, clientId = client) {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const payload = { sub, iss: 'https://cognito-idp.us-east-1.amazonaws.com/' + pool, token_use: 'access',
      exp: Math.floor(Date.now() / 1000) + 600, client_id: clientId, jti: randomUUID() }
    const unsigned = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode(payload)
    return unsigned + '.' + sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')
  }
  let challenge
  const auth = await cognitoAuth(env, { verify: value => verifier.verify(value), fetchToken(url, options) {
    assert.equal(url.href, domain + '/oauth2/token')
    assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge)
    return Response.json({ access_token: token(options.body.get('code')) })
  } })
  const server = await createApp({ ONLYYOU_DB_PATH: ':memory:', MOCK_CHAT_DELAY_MS: '0' }, {
    auth, weekly: { get: async (account, room) => ({ room }) },
    shares: { current: async () => null, create: async (owner, id, turn) => ({ owner, id, text: turn.text }) }
  })
  const socketPath = testSocketPath()
  server.listen(socketPath)
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  function call(method, path, headers = {}, data) {
    return new Promise((resolve, reject) => {
      const req = request({ method, path, socketPath, agent: false, headers: { Host: 'onlyyou.example', ...headers } }, res => {
        let raw = ''
        res.setEncoding('utf8').on('data', chunk => { raw += chunk }).on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: raw ? JSON.parse(raw) : null }))
      })
      req.on('error', reject).end(typeof data === 'string' ? data : JSON.stringify(data))
    })
  }
  async function login(sub, guestId) {
    const begin = await call('POST', '/auth/login', { Origin: guestId ? guestOrigin : origin }, guestId ? 'guestId=' + guestId : '')
    assert.equal(begin.status, 303)
    const target = new URL(begin.headers.location)
    assert.equal(target.origin, domain)
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256')
    challenge = target.searchParams.get('code_challenge')
    const flow = begin.headers['set-cookie'][0].split(';')[0]
    return call('GET', '/auth/callback?code=' + sub + '&state=' + target.searchParams.get('state'), { Cookie: flow })
  }
  function device(sub, callback) {
    assert.equal(callback.headers.location, '/')
    const cookie = callback.headers['set-cookie'].find(c => c.startsWith('__Host-onlyyou-access='))
    assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/)
    return { Cookie: cookie.split(';')[0], Origin: origin, 'X-OnlyYou-Viewer': sub }
  }
  const guestId = randomUUID()
  const guest = { 'X-Session-Id': guestId }
  const alice = randomUUID(), bob = randomUUID(), first = randomUUID()
  const partner = { name: '阿晴', bio: '校園天文社', tone: '俏皮' }
  await call('POST', '/api/session', guest, { partner })
  await call('POST', '/api/chat', guest, { message: '訪客第一輪', requestId: first })
  const desktop = device(alice, await login(alice, guestId))
  assert.equal((await call('GET', '/api/account/status', { ...desktop, ...guest })).body.adoptedGuest, true)
  const old = (await call('GET', '/api/chat/' + first, desktop)).body
  assert.equal(old.text, '訪客第一輪')
  assert.equal((await call('POST', '/api/chat', desktop, { message: '電腦第二輪' })).status, 200)
  const mobile = device(alice, await login(alice, randomUUID()))
  assert.notEqual(mobile.Cookie, desktop.Cookie)
  const restored = (await call('GET', '/api/session', mobile)).body
  assert.deepEqual(restored.partner, partner)
  assert.equal(restored.affinity, 16)
  assert.equal(restored.messages.length, 4)
  assert.equal(restored.messages[2].text, '電腦第二輪')
  assert.equal((await call('POST', '/api/chat', mobile, { message: '接著聊' })).status, 200)
  assert.equal((await call('GET', '/api/session', desktop)).body.messages[4].text, '接著聊')
  assert.equal((await call('GET', '/api/session', guest)).status, 403)
  assert.equal((await call('GET', '/api/chat/' + first, guest)).status, 403)
  assert.equal((await call('POST', '/api/chat', guest, { message: '禁止寫入' })).status, 403)
  assert.equal((await login(bob, guestId)).headers.location, '/?login=claimed')
  const other = device(bob, await login(bob))
  assert.equal((await call('GET', '/api/shares', guest)).status, 401)
  assert.deepEqual((await call('GET', '/api/shares/preview/' + first, desktop)).body,
    { text: old.text, reply: old.reply, link: null })
  assert.equal((await call('GET', '/api/shares/preview/' + first, other)).status, 404)
  assert.equal((await call('POST', '/api/shares', other, { requestId: first })).status, 404)
  const share = await call('POST', '/api/shares', desktop, { requestId: first, text: '自訂文字' })
  assert.deepEqual(share.body.link, { owner: 'ACCOUNT#' + pool + '#' + alice, id: first, text: old.text })
  assert.equal((await call('POST', '/api/reports/weekly', guest, {})).status, 401)
  const ownWeekly = await call('POST', '/api/reports/weekly', desktop, {})
  assert.equal(ownWeekly.body.room, guestId)
  const bobWeekly = await call('POST', '/api/reports/weekly', { ...other, ...guest }, { room: guestId, sub: alice })
  assert.equal(bobWeekly.status, 200)
  assert.notEqual(bobWeekly.body.room, guestId)
  assert.equal((await call('POST', '/api/reports/weekly', { ...other, 'X-OnlyYou-Viewer': alice }, {})).status, 401)
  assert.equal((await call('GET', '/api/session', { ...other, ...guest })).body.messages.length, 0)
  assert.equal((await call('GET', '/api/chat/' + first, other)).status, 404)
  assert.equal((await call('GET', '/api/session', { ...other, 'X-OnlyYou-Viewer': alice })).status, 401)
  assert.equal((await call('POST', '/api/chat', { ...desktop, Origin: 'https://elsewhere.example' }, { message: '測試' })).status, 403)
  assert.equal((await call('POST', '/auth/login', { Origin: 'https://elsewhere.example' })).status, 403)
  assert.equal((await call('GET', '/auth/callback?code=unused&state=wrong')).headers.location, '/?login=failed')
  const wrongClient = { ...desktop, Cookie: '__Host-onlyyou-access=' + token(alice, 'another-client') }
  assert.equal((await call('GET', '/api/session', wrongClient)).status, 401)
  const second = randomUUID()
  const secondPartner = { name: '林澈', bio: '住在海邊的插畫家', tone: '沉穩' }
  const creation = { id: second, partner: secondPartner }
  const created = await Promise.all([call('POST', '/api/rooms', desktop, creation), call('POST', '/api/rooms', mobile, creation)])
  for (const result of created) assert.deepEqual(result.body, { id: second })
  const directory = await call('GET', '/api/rooms', mobile)
  assert.equal(directory.body.primary, guestId)
  assert.deepEqual(directory.body.rooms.map(room => room.partner), [partner, secondPartner])
  const scope = '?room=' + second
  assert.equal((await call('GET', '/api/session' + scope, other)).status, 404)
  assert.equal((await call('POST', '/api/session' + scope, other, { partner })).status, 404)
  assert.equal((await call('GET', '/api/session', { 'X-Session-Id': second })).status, 403)
  const secondTurn = randomUUID()
  assert.equal((await call('POST', '/api/chat' + scope, mobile,
    { message: '第二間聊天室', requestId: secondTurn })).status, 200)
  const secondSession = (await call('GET', '/api/session' + scope, desktop)).body
  assert.deepEqual(secondSession.partner, secondPartner)
  assert.deepEqual(secondSession.messages.filter(entry => entry.mine).map(entry => entry.text), ['第二間聊天室'])
  assert.equal((await call('GET', '/api/session', desktop)).body.messages.length, 6)
  assert.equal((await call('GET', '/api/shares/preview/' + secondTurn, desktop)).body.text, '第二間聊天室')
  assert.equal((await call('POST', '/api/reports/weekly' + scope, mobile, {})).body.room, second)
  const logout = await call('POST', '/auth/logout', desktop)
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/)
  assert.equal(new URL(logout.headers.location).pathname, '/logout')
})
