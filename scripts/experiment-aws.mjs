// Member 3 AWS experiment fixture. Real DynamoDB, S3 and SQS; mock AI output.
// Run only with the dedicated Member 3 table, bucket and queue.
import sharp from 'sharp'
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { createApp } from '../server.mjs'
import { createPortraitService } from '../chat/portrait.mjs'
import { createCoupleService, mockCoupleFetch } from '../chat/couple.mjs'
import { awsCoupleJobs } from '../chat/couple-jobs-aws.mjs'

const mode = process.argv[2]
if (!['N', 'S', 'A', 'worker'].includes(mode)) throw Error('Usage: node scripts/experiment-aws.mjs N|S|A|worker')
// Never inherit a production job table from the host.
const env = { ...process.env, ONLYYOU_COUPLE_TABLE: process.env.DYNAMODB_TABLE }
const expected = {
  DYNAMODB_TABLE: 'OnlyYouChatMember3Test',
  ONLYYOU_COUPLE_BUCKET: 'onlyyou-couple-637423242670-us-east-1',
  ONLYYOU_COUPLE_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/637423242670/onlyyou-couple-jobs-m3'
}
for (const [key, value] of Object.entries(expected)) {
  if (env[key] !== value) throw Error(`${key} 必須是組員 3 的隔離測試資源。`)
}
if (env.AWS_REGION !== 'us-east-1') throw Error('AWS_REGION 必須是 us-east-1。')
const port = Number(env.EXPERIMENT_PORT ?? 8765)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('EXPERIMENT_PORT 必須是 1024–65535。')

const s3 = new S3Client({ region: env.AWS_REGION })
const portraitKey = id => ({ Bucket: env.ONLYYOU_COUPLE_BUCKET, Key: `fixture/portraits/${id}.png` })
const testPortrait = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#ae8294' } })
  .png().toBuffer()
const portraits = createPortraitService({
  async exists(id) {
    try { await s3.send(new HeadObjectCommand(portraitKey(id))); return true }
    catch (error) {
      if (error.$metadata?.httpStatusCode === 404) return false
      throw error
    }
  },
  async put(id, image) {
    await s3.send(new PutObjectCommand({ ...portraitKey(id), Body: image.bytes,
      ContentType: image.type, ServerSideEncryption: 'AES256' }))
  },
  async read(id) {
    const out = await s3.send(new GetObjectCommand(portraitKey(id)))
    return { bytes: Buffer.from(await out.Body.transformToByteArray()), type: out.ContentType }
  }
}, async () => ({ bytes: testPortrait, type: 'image/png' }))
const credentials = { read: async () => ({ accountId: 'a'.repeat(32), token: 'mock-only' }) }
const mock = mockCoupleFetch(env)

function jobs() { return awsCoupleJobs(env, portraits, credentials, mock) }
function close(service) {
  service?.close()
  s3.destroy()
}

if (mode === 'worker') {
  const service = jobs()
  let stopping = false
  process.on('SIGTERM', () => { stopping = true })
  process.on('SIGINT', () => { stopping = true })
  console.log(JSON.stringify({ fixture: 'aws-mock', mode, ready: true, pid: process.pid }))
  try {
    while (!stopping) {
      const message = await service.queue.receive()
      if (!message) continue
      try {
        const job = JSON.parse(message.Body)
        const attempt = Number(message.Attributes?.ApproximateReceiveCount || 1)
        const started = Date.now()
        const result = await service.process(job, attempt)
        console.log(JSON.stringify({ pid: process.pid, id: job.id, attempt, started, ended: Date.now(), result }))
        if (result !== false) await service.queue.delete(message)
      } catch (error) {
        console.error('member3 worker:', error.name, error.message)
      }
    }
  } finally {
    close(service)
  }
} else {
  const coupleJobs = mode === 'A' ? jobs() : undefined
  const couples = mode === 'S' ? createCoupleService(portraits, credentials, mock) : undefined
  // Pass only test settings so a host's production Cloudflare configuration is never read.
  const appEnv = {
    AWS_REGION: env.AWS_REGION, DYNAMODB_TABLE: env.DYNAMODB_TABLE,
    ONLYYOU_CHAT_PROVIDER: 'mock', MOCK_CHAT_DELAY_MS: env.MOCK_CHAT_DELAY_MS ?? '2000',
    ONLYYOU_COUPLE_ENABLED: mode === 'N' ? '0' : '1', ONLYYOU_COUPLE_PROVIDER: 'mock'
  }
  const app = await createApp(appEnv,
  { portraits: mode === 'N' ? undefined : portraits, couples, coupleJobs })
  app.listen(port, '127.0.0.1')
  app.once('listening', () => console.log(JSON.stringify({ fixture: 'aws-mock', mode, port, ready: true, pid: process.pid })))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    app.close(() => { s3.destroy(); process.exit(0) })
  })
}
