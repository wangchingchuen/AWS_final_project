import { awsPortraits } from '../chat/portrait-aws.mjs'
import { awsCoupleJobs } from '../chat/couple-jobs-aws.mjs'
import { workersCredentials } from '../chat/workers-ai.mjs'
import { mockCoupleFetch } from '../chat/couple.mjs'

const env = process.env
if (!env.ONLYYOU_PORTRAIT_BUCKET) throw Error('請設定 ONLYYOU_PORTRAIT_BUCKET。')
const credentials = await workersCredentials(env)
if (!credentials) throw Error('請設定 Cloudflare 憑證。')
const portraits = awsPortraits(env, credentials)
const provider = env.ONLYYOU_COUPLE_PROVIDER ?? 'cloudflare'
if (!['cloudflare', 'mock'].includes(provider)) throw Error('ONLYYOU_COUPLE_PROVIDER 必須為 cloudflare 或 mock。')
const service = awsCoupleJobs(env, portraits, credentials, provider === 'mock' ? mockCoupleFetch(env) : fetch)
let stopping = false
process.on('SIGTERM', () => { stopping = true })
process.on('SIGINT', () => { stopping = true })

try {
  while (!stopping) {
    const message = await service.queue.receive()
    if (!message) continue
    try {
      const job = JSON.parse(message.Body)
      const attempt = Number(message.Attributes?.ApproximateReceiveCount || 1)
      const result = await service.process(job, attempt)
      if (result !== false) await service.queue.delete(message)
    } catch (error) {
      // Leave failed messages for SQS redrive to the DLQ after three receives.
      console.error('couple worker:', error.name, error.message)
    }
  }
} finally {
  service.close()
  portraits.close()
  credentials.close?.()
}
