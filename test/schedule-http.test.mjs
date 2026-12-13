
import assert from 'node:assert/strict'
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign
} from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { createApp } from '../server.mjs'
import { cognitoAuth } from '../chat/cognito.mjs'

// Independent simulated Cognito environment.
const pool = 'us-east-1_Example'
const client = 'onlyyou-example'
const origin = 'https://onlyyou.example'
const domain =
  'https://onlyyou.auth.us-east-1.amazoncognito.com'

const partner = {
  name: '測試角色',
  bio: 'Member 4 排程測試',
  tone: '溫柔'
}

async function setup(t, enabled = true) {

  const dir = mkdtempSync(
    join(tmpdir(), 'onlyyou-schedule-http-')
  )

  let server

  t.after(async () => {
    if (server?.listening) {
      await new Promise(resolve => server.close(resolve))
    }

    rmSync(dir, {
      recursive: true,
      force: true
    })
  })

  const authEnv = {
    COGNITO_USER_POOL_ID: pool,
    COGNITO_CLIENT_ID: client,
    COGNITO_DOMAIN: domain,
    ONLYYOU_PUBLIC_ORIGIN: origin,
    ONLYYOU_GUEST_ORIGIN:
      'http://onlyyou.example:8000'
  }

  const verifier = CognitoJwtVerifier.create({
    userPoolId: pool,
    clientId: client,
    tokenUse: 'access'
  })

  const { privateKey, publicKey } =
    generateKeyPairSync('rsa', {
      modulusLength: 2048
    })

  verifier.cacheJwks({
    keys: [{
      ...publicKey.export({ format: 'jwk' }),
      kid: 'test',
      alg: 'RS256',
      use: 'sig'
    }]
  })

  function token(sub) {

    const encode = value =>
      Buffer.from(
        JSON.stringify(value)
      ).toString('base64url')

    const payload = {
      sub,
      iss:
        'https://cognito-idp.us-east-1.amazonaws.com/' +
        pool,
      token_use: 'access',
      exp: Math.floor(Date.now() / 1000) + 600,
      client_id: client,
      jti: randomUUID()
    }

    const unsigned =
      encode({
        alg: 'RS256',
        kid: 'test'
      }) +
      '.' +
      encode(payload)

    return unsigned + '.' +
      sign(
        'sha256',
        Buffer.from(unsigned),
        privateKey
      ).toString('base64url')
  }

  let challenge

  const auth = await cognitoAuth(authEnv, {

    verify: value => verifier.verify(value),

    fetchToken(url, options) {

      assert.equal(
        url.href,
        domain + '/oauth2/token'
      )

      assert.equal(
        createHash('sha256')
          .update(options.body.get('code_verifier'))
          .digest('base64url'),
        challenge
      )

      return Response.json({
        access_token:
          token(options.body.get('code'))
      })
    }
  })

  const appEnv = {
    ONLYYOU_DB_PATH: join(dir, 'chat.sqlite'),
    MOCK_CHAT_DELAY_MS: '0',

    ONLYYOU_SCHEDULE_ENABLED:
      enabled ? '1' : '0',

    ONLYYOU_SCHEDULE_DB_PATH:
      join(dir, 'schedule.sqlite')
  }

  async function start() {

    server = await createApp(appEnv, { auth })

    server.listen(0, '127.0.0.1')

    await once(server, 'listening')
  }

  await start()

  async function restart() {

    await new Promise(resolve =>
      server.close(resolve)
    )

    await start()
  }

  function call(method, path, headers = {}, data) {

    return new Promise((resolve, reject) => {

      const req = request({

        hostname: '127.0.0.1',
        port: server.address().port,

        method,
        path,
        agent: false,

        headers: {
          Host: 'onlyyou.example',
          ...headers
        }

      }, res => {

        let raw = ''

        res.setEncoding('utf8')
          .on('data', chunk => {
            raw += chunk
          })
          .on('end', () => {

            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: raw ? JSON.parse(raw) : null
            })
          })
      })

      req.on('error', reject)

      req.end(
        typeof data === 'string'
          ? data
          : JSON.stringify(data)
      )
    })
  }

  async function login(sub = randomUUID()) {

    const begin = await call(
      'POST',
      '/auth/login',
      { Origin: origin },
      ''
    )

    assert.equal(begin.status, 303)

    const target = new URL(
      begin.headers.location
    )

    challenge =
      target.searchParams.get('code_challenge')

    const flow =
      begin.headers['set-cookie'][0]
        .split(';')[0]

    const callback = await call(
      'GET',
      '/auth/callback?code=' + sub +
      '&state=' +
      target.searchParams.get('state'),
      { Cookie: flow }
    )

    assert.equal(
      callback.headers.location,
      '/'
    )

    const cookie =
      callback.headers['set-cookie'].find(c =>
        c.startsWith('__Host-onlyyou-access=')
      )

    assert.ok(cookie)

    return {
      sub,
      headers: {
        Cookie: cookie.split(';')[0],
        Origin: origin,
        'X-OnlyYou-Viewer': sub
      }
    }
  }

  async function createJob(
    headers,
    path = '/api/schedules',
    delay = 60000
  ) {

    const result = await call(
      'POST',
      path,
      headers,
      {
        text: '晚安，今天也辛苦了！',
        scheduledAt: Date.now() + delay
      }
    )

    assert.equal(result.status, 200)

    return result.body.job
  }

  return {
    call,
    login,
    createJob,
    restart
  }
}

// T1: Feature Flag OFF
test('HTTP：功能關閉時維持原有服務', async t => {

  const { call, login } =
    await setup(t, false)

  const user = await login()

  const status = await call(
    'GET',
    '/api/account/status',
    user.headers
  )

  assert.equal(status.status, 200)
  assert.equal(status.body.cloudSchedule, false)

  const result = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  assert.equal(result.status, 503)

  assert.equal(
    (await call('GET', '/health')).status,
    200
  )
})

// T2: Feature Flag ON
test('HTTP：登入後正確啟用排程功能', async t => {

  const { call, login } = await setup(t)
  const user = await login()

  const result = await call(
    'GET',
    '/api/account/status',
    user.headers
  )

  assert.equal(result.status, 200)
  assert.equal(result.body.cloudSchedule, true)
})

// T3: Guest access
test('HTTP：訪客不能使用後端排程', async t => {

  const { call } = await setup(t)

  const result = await call(
    'GET',
    '/api/schedules'
  )

  assert.equal(result.status, 401)
})

// T4: Create and list
test('HTTP：登入使用者建立及查詢排程', async t => {

  const { call, login, createJob } =
    await setup(t)

  const user = await login()
  const job = await createJob(user.headers)

  const result = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  assert.equal(result.status, 200)
  assert.equal(result.body.jobs.length, 1)
  assert.equal(result.body.jobs[0].id, job.id)
  assert.equal(result.body.jobs[0].status, 'pending')
})

// T5: Cancel
test('HTTP：取消尚未執行的排程', async t => {

  const { call, login, createJob } =
    await setup(t)

  const user = await login()
  const job = await createJob(user.headers)

  const result = await call(
    'DELETE',
    '/api/schedules/' + job.id,
    user.headers
  )

  assert.equal(result.status, 200)
  assert.equal(result.body.cancelled, true)

  const list = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  assert.equal(
    list.body.jobs[0].status,
    'cancelled'
  )
})

// T6: Account isolation
test('HTTP：不同帳號的排程互相隔離', async t => {

  const { call, login, createJob } =
    await setup(t)

  const alice = await login()
  const bob = await login()

  const job = await createJob(alice.headers)

  const list = await call(
    'GET',
    '/api/schedules',
    bob.headers
  )

  assert.equal(list.status, 200)
  assert.equal(list.body.jobs.length, 0)

  const cancel = await call(
    'DELETE',
    '/api/schedules/' + job.id,
    bob.headers
  )

  assert.equal(cancel.status, 409)

  const forbidden = await call(
    'GET',
    '/api/schedules?room=' + job.roomId,
    bob.headers
  )

  assert.equal(forbidden.status, 404)
})

// T7: Room isolation
test('HTTP：同帳號不同聊天室排程隔離', async t => {

  const { call, login, createJob } =
    await setup(t)

  const user = await login()

  const second = randomUUID()

  const room = await call(
    'POST',
    '/api/rooms',
    user.headers,
    { id: second, partner }
  )

  assert.equal(room.status, 200)

  const jobA = await createJob(user.headers)

  const jobB = await createJob(
    user.headers,
    '/api/schedules?room=' + second
  )

  const resultA = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  const resultB = await call(
    'GET',
    '/api/schedules?room=' + second,
    user.headers
  )

  assert.equal(resultA.body.jobs.length, 1)
  assert.equal(resultB.body.jobs.length, 1)

  assert.equal(
    resultA.body.jobs[0].id,
    jobA.id
  )

  assert.equal(
    resultB.body.jobs[0].id,
    jobB.id
  )

  const cancel = await call(
    'DELETE',
    '/api/schedules/' + jobA.id +
      '?room=' + second,
    user.headers
  )

  assert.equal(cancel.status, 409)
})

// T8: Origin protection
test('HTTP：拒絕非法來源建立排程', async t => {

  const { call, login } = await setup(t)
  const user = await login()

  const result = await call(
    'POST',
    '/api/schedules',
    {
      ...user.headers,
      Origin: 'https://elsewhere.example'
    },
    {
      text: '不應成功建立',
      scheduledAt: Date.now() + 60000
    }
  )

  assert.equal(result.status, 403)
})

// T9: Viewer protection
test('HTTP：拒絕偽造登入身分', async t => {

  const { call, login } = await setup(t)
  const user = await login()

  const result = await call(
    'GET',
    '/api/schedules',
    {
      ...user.headers,
      'X-OnlyYou-Viewer': randomUUID()
    }
  )

  assert.equal(result.status, 401)
})

// T10: Background delivery
test('HTTP：背景 Worker 自動傳送排程訊息', async t => {

  const { call, login, createJob } =
    await setup(t)

  const user = await login()

  const job = await createJob(
    user.headers,
    '/api/schedules',
    500
  )

  let messages = []

  const deadline = Date.now() + 5000

  while (
    messages.length === 0 &&
    Date.now() < deadline
  ) {

    await sleep(100)

    const result = await call(
      'GET',
      '/api/scheduled-messages',
      user.headers
    )

    assert.equal(result.status, 200)

    messages = result.body.messages
  }

  assert.equal(messages.length, 1)
  assert.equal(messages[0].scheduleId, job.id)
  assert.equal(messages[0].text, job.text)

  const jobs = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  assert.equal(
    jobs.body.jobs[0].status,
    'delivered'
  )
})

// T11: Cross-device synchronization
test('HTTP：同帳號跨裝置同步排程', async t => {

  const { call, login, createJob } =
    await setup(t)

  const desktop = await login()

  const job =
    await createJob(desktop.headers)

  const mobile =
    await login(desktop.sub)

  const result = await call(
    'GET',
    '/api/schedules',
    mobile.headers
  )

  assert.equal(result.status, 200)
  assert.equal(result.body.jobs.length, 1)
  assert.equal(result.body.jobs[0].id, job.id)
})

// T12: Persistence after restart
test('HTTP：伺服器重啟後仍可取得排程', async t => {

  const {
    call,
    login,
    createJob,
    restart
  } = await setup(t)

  const user = await login()
  const job = await createJob(user.headers)

  await restart()

  const result = await call(
    'GET',
    '/api/schedules',
    user.headers
  )

  assert.equal(result.status, 200)
  assert.equal(result.body.jobs.length, 1)
  assert.equal(result.body.jobs[0].id, job.id)
})

// T13: Prevent unsafe distributed SQLite mode
test('HTTP：DynamoDB 排程必須設定獨立資料表', async () => {

  await assert.rejects(
    () => createApp({
      DYNAMODB_TABLE: 'example-table',
      ONLYYOU_SCHEDULE_ENABLED: '1'
    }),
    /ONLYYOU_SCHEDULE_TABLE/
  )
})


// T14: Prevent using the existing chat table

test('HTTP：禁止使用聊天資料表儲存排程', async () => {
  await assert.rejects(
    () => createApp({
      DYNAMODB_TABLE: 'example-chat',
      ONLYYOU_SCHEDULE_TABLE: 'example-chat',
      ONLYYOU_SCHEDULE_ENABLED: '1'
    }),
    /獨立的 DynamoDB 資料表/
  )
})

// T15: Prevent using the existing sharing table

test('HTTP：禁止使用分享資料表儲存排程', async () => {
  await assert.rejects(
    () => createApp({
      DYNAMODB_TABLE: 'example-chat',
      ONLYYOU_SHARE_TABLE: 'example-share',
      ONLYYOU_SCHEDULE_TABLE: 'example-share',
      ONLYYOU_SCHEDULE_ENABLED: '1'
    }),
    /獨立的 DynamoDB 資料表/
  )
})

// T16: Require a consistent DynamoDB configuration

test('HTTP：禁止混用本機聊天與 DynamoDB 排程設定', async () => {
  await assert.rejects(
    () => createApp({
      ONLYYOU_SCHEDULE_TABLE: 'example-schedule',
      ONLYYOU_SCHEDULE_ENABLED: '1'
    }),
    /DYNAMODB_TABLE/
  )
})
