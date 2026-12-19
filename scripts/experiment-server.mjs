// Local-only N/S/A performance fixture. No AWS or Cloudflare requests are made.
import sharp from 'sharp'
import { createApp } from '../server.mjs'
import { createCoupleService, mockCoupleFetch } from '../chat/couple.mjs'
import { createCoupleJobs } from '../chat/couple-jobs.mjs'
import { createPortraitService } from '../chat/portrait.mjs'

const mode = process.argv[2]
if (!['N', 'S', 'A'].includes(mode)) throw Error('Usage: node scripts/experiment-server.mjs N|S|A')
const port = Number(process.env.EXPERIMENT_PORT || 8765)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid EXPERIMENT_PORT')

const partnerImage = await sharp({ create: { width: 256, height: 256, channels: 3, background: '#ae8294' } })
  .png().toBuffer()
const portraitFiles = new Map()
const portraits = createPortraitService({
  exists: id => portraitFiles.has(id),
  put: (id, image) => portraitFiles.set(id, image),
  read: id => portraitFiles.get(id)
}, async () => ({ bytes: partnerImage, type: 'image/png' }))
const credentials = { read: async () => ({ accountId: 'a'.repeat(32), token: 'local-test-only' }) }
const mock = mockCoupleFetch({ MOCK_COUPLE_DELAY_MS: '5000' })
const couples = mode === 'S' ? createCoupleService(portraits, credentials, mock) : undefined

const jobs = new Map()
const files = new Map()
const queue = []
let peakQueue = 0
let completed = 0
let failed = 0
const concurrency = process.env.MEMBER3_BURST === '1' ? 3 : 1
let working = 0
let peakWorking = 0
let coupleJobs
async function drain() {
  if (working >= concurrency || !queue.length) return
  working++
  peakWorking = Math.max(peakWorking, working)
  try {
    while (queue.length) {
      const message = queue.shift()
      try { await coupleJobs.process(message, 1); completed++ }
      catch (error) { failed++; console.error('local worker:', error.message) }
    }
  } finally { working-- }
}
if (mode === 'A') {
  coupleJobs = createCoupleJobs({
    jobs: {
      create: async job => { jobs.set(job.id, job) },
      read: async (room, id) => jobs.get(id)?.room === room ? jobs.get(id) : null,
      replace: async (job, version) => {
        if (jobs.get(job.id)?.version !== version) return false
        jobs.set(job.id, { ...job, version: version + 1 })
        return true
      }
    },
    objects: {
      putInput: async (id, bytes) => { files.set('input/' + id, bytes) },
      readInput: async id => files.get('input/' + id),
      deleteInput: async id => { files.delete('input/' + id) },
      existsResult: async id => files.has('result/' + id),
      putResult: async (id, bytes) => { files.set('result/' + id, bytes) },
      readResult: async id => files.get('result/' + id)
    },
    queue: { send: async message => {
      queue.push(message)
      peakQueue = Math.max(peakQueue, queue.length)
      setImmediate(drain)
    } },
    portraits, credentials, fetchModel: mock
  })
}

const app = await createApp({
  ONLYYOU_DB_PATH: ':memory:', ONLYYOU_CHAT_PROVIDER: 'mock', MOCK_CHAT_DELAY_MS: '2000',
  ONLYYOU_COUPLE_ENABLED: mode === 'N' ? '0' : '1', ONLYYOU_COUPLE_PROVIDER: 'mock'
}, mode === 'N' ? {} : { portraits, couples, coupleJobs })
app.listen(port, '127.0.0.1')
app.once('listening', () => console.log(JSON.stringify({ mode, port, pid: process.pid, ready: true })))
const interval = setInterval(() => {
  if (mode === 'A') console.log(JSON.stringify({ mode, queue: queue.length, peakQueue, peakWorking, completed, failed }))
}, 5000)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  clearInterval(interval)
  console.log(JSON.stringify({ mode, queue: queue.length, peakQueue, peakWorking, completed, failed, stopped: true }))
  app.close(() => process.exit(0))
})
