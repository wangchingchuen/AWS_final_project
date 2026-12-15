import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { S3Client } from '@aws-sdk/client-s3'
import { SQSClient } from '@aws-sdk/client-sqs'
import sharp from 'sharp'
import { createApp } from '../server.mjs'
import { connectAccount } from '../chat/accounts.mjs'
import { awsCoupleJobs } from '../chat/couple-jobs-aws.mjs'
import { createCoupleJobs } from '../chat/couple-jobs.mjs'
import { createPortraitService } from '../chat/portrait.mjs'
import { jsonCall, testSocketPath } from './chat-checks.mjs'

const portraitImage = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#cc88aa' } }).png().toBuffer()
const generatedImage = await sharp({ create: { width: 1024, height: 768, channels: 3, background: '#e5aec1' } }).png().toBuffer()

test('合照工作可使用專用 DynamoDB 表，未指定時沿用聊天表，更新時保留 TTL', async t => {
  const room = randomUUID()
  const store = { read: async () => ({ portrait: { id: 'a'.repeat(64) } }) }
  const env = { ONLYYOU_COUPLE_BUCKET: 'test-photos', ONLYYOU_COUPLE_QUEUE_URL: 'https://queue.example' }
  const requests = []
  let item
  t.mock.method(DynamoDBClient.prototype, 'send', async ({ input }) => {
    requests.push(input.TableName)
    if (input.Item) item = input.Item
    return { Item: item }
  })
  // An existing S3 result allows the Worker to finish without running the model.
  t.mock.method(S3Client.prototype, 'send', async () => ({}))
  t.mock.method(SQSClient.prototype, 'send', async () => ({}))
  for (const [config, expected] of [
    [{ DYNAMODB_TABLE: 'Chat' }, 'Chat'],
    [{ DYNAMODB_TABLE: 'Chat', ONLYYOU_COUPLE_TABLE: 'Photos' }, 'Photos'],
    [{ ONLYYOU_COUPLE_TABLE: 'Photos' }, 'Photos']
  ]) {
    const jobs = awsCoupleJobs({ ...env, ...config })
    t.after(() => jobs.close())
    requests.length = 0
    const job = await jobs.submit(store, room, { style: 'chibi', userImage: portraitImage.toString('base64') })
    const expiresAt = String(Math.floor(job.createdAt / 1000) + 7 * 86400)
    assert.equal(item.expiresAt.N, expiresAt)
    assert.equal((await jobs.status(room, job.id)).status, 'queued')
    await jobs.process({ id: job.id, room }, 1)
    assert.equal(JSON.parse(item.payload.S).status, 'completed')
    assert.equal(item.expiresAt.N, expiresAt)
    assert.deepEqual([...new Set(requests)], [expected])
  }
})

test('訪客聊天室綁定帳號後，舊訪客不能再輪詢合照或下載結果', async t => {
  const room = randomUUID()
  const path = '/api/couple/jobs/' + randomUUID()
  const auth = {
    origin: 'https://onlyyou.example',
    identity: () => undefined,
    async handle(req, res, url, store) {
      await connectAccount(store, 'ACCOUNT#owner', room)
      res.end('{}')
    }
  }
  const status = t.mock.fn(async () => ({ status: 'completed', image: 'test' }))
  const app = await createApp({ ONLYYOU_DB_PATH: ':memory:' }, { auth, coupleJobs: { status } })
  const socketPath = testSocketPath()
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const call = jsonCall(socketPath)
  assert.equal((await call('GET', path, room)).status, 404)
  assert.equal((await call('POST', '/api/session', room, {})).status, 200)
  assert.equal((await call('GET', path, room)).status, 200)
  assert.equal((await call('POST', '/auth/claim', room)).status, 200)
  assert.equal((await call('GET', path, room)).status, 403)
  assert.equal(status.mock.callCount(), 1)
})

test('非同步合照先回工作 ID，Worker 完成後可查到可下載圖片，其他聊天室無法讀取', async t => {
  const records = new Map()
  const files = new Map()
  const messages = []
  const portraits = createPortraitService({
    exists: id => files.has('portrait/' + id),
    put: (id, value) => files.set('portrait/' + id, value),
    read: id => files.get('portrait/' + id)
  }, async () => ({ bytes: portraitImage, type: 'image/png' }))
  const jobs = {
    create: job => { records.set(job.id, job) },
    read: async (room, id) => records.get(id)?.room === room ? records.get(id) : null,
    replace: async (job, expected) => {
      if (records.get(job.id)?.version !== expected) return false
      records.set(job.id, { ...job, version: expected + 1 })
      return true
    }
  }
  const objects = {
    putInput: (id, bytes) => files.set('input/' + id, bytes),
    readInput: async id => files.get('input/' + id),
    deleteInput: id => files.delete('input/' + id),
    existsResult: async id => files.has('result/' + id),
    putResult: (id, bytes) => files.set('result/' + id, bytes),
    readResult: async id => files.get('result/' + id)
  }
  let inferenceCount = 0
  const coupleJobs = createCoupleJobs({ jobs, objects,
    queue: { send: message => messages.push(message) }, portraits,
    credentials: { read: () => ({ accountId: 'a'.repeat(32), token: 'test' }) },
    fetchModel: async () => { inferenceCount++; return Response.json({ result: { image: generatedImage.toString('base64') } }) }
  })
  const app = await createApp({ ONLYYOU_DB_PATH: ':memory:' }, { portraits, coupleJobs })
  const socketPath = testSocketPath()
  app.listen(socketPath)
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const room = randomUUID()
  const otherRoom = randomUUID()
  const call = (sessionId, method, path, data) => new Promise((resolve, reject) => {
    const req = request({ socketPath, method, path, agent: false,
      headers: { 'Content-Type': 'application/json', 'X-Session-Id': sessionId, 'X-OnlyYou-Viewer': 'guest' } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }))
    })
    req.on('error', reject).end(data === undefined ? undefined : JSON.stringify(data))
  })
  assert.equal((await call(room, 'GET', '/api/couple/status')).body.asyncEnabled, true)
  const input = { style: 'chibi', userImage: portraitImage.toString('base64') }
  assert.equal((await call(room, 'POST', '/api/couple/jobs', input)).status, 404)
  await call(room, 'POST', '/api/session', {})
  assert.equal((await call(room, 'POST', '/api/couple/jobs', input)).status, 409)
  await call(room, 'POST', '/api/session/portrait', { description: '短髮' })
  const submission = await call(room, 'POST', '/api/couple/jobs', input)
  assert.equal(submission.status, 200)
  assert.equal(submission.body.status, 'queued')
  assert.equal(inferenceCount, 0, 'submission must not run the model')
  assert.equal(messages.length, 1)
  assert.equal((await call(otherRoom, 'GET', '/api/couple/jobs/' + submission.body.id)).status, 404)
  assert.equal((await call(room, 'GET', '/api/couple/jobs/' + submission.body.id)).body.status, 'queued')
  await coupleJobs.process(messages[0], 1)
  const result = await call(room, 'GET', '/api/couple/jobs/' + submission.body.id)
  assert.equal(result.body.status, 'completed')
  assert.equal(result.body.type, 'image/webp')
  assert.equal((await sharp(Buffer.from(result.body.image, 'base64')).metadata()).format, 'webp')
  assert.equal(inferenceCount, 1)
  assert.equal(files.has('input/' + submission.body.id), false)
  await coupleJobs.process(messages[0], 2)
  assert.equal(inferenceCount, 1, 'replayed SQS messages must not regenerate a completed image')
  const previous = records.get(submission.body.id)
  records.set(submission.body.id, { ...previous, status: 'processing', leaseUntil: 0, version: previous.version + 1 })
  await coupleJobs.process(messages[0], 2)
  assert.equal(inferenceCount, 1, 'a saved S3 result must avoid duplicate Cloudflare inference after a status write failure')
  assert.equal((await call(room, 'GET', '/api/couple/jobs/' + submission.body.id)).body.status, 'completed')
})

test('三次 Worker 失敗後工作進度顯示失敗，供 SQS 移至 DLQ', async () => {
  let timestamp = 1000
  const room = randomUUID()
  const id = randomUUID()
  let job = { id, room, style: 'realistic', portraitId: 'a'.repeat(64), status: 'queued',
    attempt: 0, createdAt: timestamp, updatedAt: timestamp, version: 0 }
  const service = createCoupleJobs({
    jobs: {
      read: async () => job,
      replace: async (value, expected) => {
        if (job.version !== expected) return false
        job = { ...value, version: expected + 1 }
        return true
      }
    },
    objects: { existsResult: async () => false, readInput: async () => { throw Error('S3 unavailable') } },
    queue: {}, portraits: { read: async () => ({ bytes: portraitImage }) },
    credentials: { read: async () => ({ accountId: 'a'.repeat(32), token: 'test' }) },
    now: () => timestamp
  })
  for (let attempt = 1; attempt <= 3; attempt++) {
    await assert.rejects(service.process({ id, room }, attempt), /S3 unavailable/)
    timestamp += 121_000
  }
  assert.equal((await service.status(room, id)).status, 'failed')
  assert.equal(job.attempt, 3)
})
