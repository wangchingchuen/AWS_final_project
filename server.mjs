
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { chat, ChatError, identifier, openSession, registerRoom, updatePartner } from './chat/session.mjs'
import { gemmaReply, sweetestLines, workersCredentials } from './chat/workers-ai.mjs'
import { memoryAlbum } from './chat/memories.mjs'
import { dailyCap, unlocks, unlocked } from './chat/bond.mjs'
import { openaiCredentials, partnerSpeech } from './chat/voice.mjs'
import { cognitoAuth } from './chat/cognito.mjs'
import { roomStore } from './chat/accounts.mjs'
import { scheduleApi, isSchedulePath } from './chat/schedule-api.mjs'

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/photo.js', ['photo.js', 'text/javascript; charset=utf-8']],
  ['/schedule.js', ['schedule.js', 'text/javascript; charset=utf-8']],
  ['/shares.js', ['shares.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/partner.jpg', ['partner.jpg', 'image/jpeg']]
])

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readBody(request, maxBytes = 8192) {
  let body = ''
  let bytes = 0
  for await (const chunk of request.setEncoding('utf8')) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > maxBytes) throw new ChatError(413, '請求內容太大。')
    body += chunk
  }
  try {
    const value = JSON.parse(body)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  throw new ChatError(400, '請提供 JSON 物件。')
}

async function api(request, path, { store: database, delay, portraits, couples, coupleJobs, coupleProvider, generateReply, pickMemories, speech, auth, weekly, shares, scheduleStore, scheduleWorker }, response) {
  const header = request.headers['x-session-id']
  const method = request.method
  if (path === '/api/portraits/status' && method === 'GET') return { enabled: Boolean(portraits) }
  if (path === '/api/couple/status' && method === 'GET') return {
    enabled: Boolean(couples || coupleJobs), asyncEnabled: Boolean(coupleJobs),
    provider: coupleJobs || couples ? coupleProvider : 'disabled'
  }
  if (path === '/api/chat/status' && method === 'GET') return { provider: generateReply ? 'gemma' : 'mock' }
  if (path === '/api/voice/status' && method === 'GET') return { enabled: Boolean(speech) }
  if (path === '/api/bond' && method === 'GET') return { dailyCap, unlocks }
  if (path === '/api/account/status' && method === 'GET') {
    if (!auth) return { enabled: false, cloudSchedule: false }
    let identity
    try { identity = await auth.identity(request) }
    catch (error) {
      if (error.status !== 401) throw error
      auth.clear(response)
    }
    const room = identity && await database.read(identity.account, 'ROOM')
    return { enabled: true, origin: auth.origin, sub: identity?.sub ?? null,
      weeklyReport: Boolean(weekly), turnSharing: Boolean(shares), adoptedGuest: Boolean(room && room === header),
      cloudSchedule: Boolean(identity && room && scheduleStore && scheduleWorker) }
  }
  const identity = await auth?.identity(request)
  const viewer = request.headers['x-onlyyou-viewer']
  if ((viewer || identity) && viewer !== (identity?.sub ?? 'guest')) {
    throw new ChatError(401, '登入狀態已變更，請重新開啟聊天室。')
  }
  if (identity && method !== 'GET') auth.checkOrigin(request)
  const primary = identity && await database.read(identity.account, 'ROOM')
  if (identity && !primary) throw new ChatError(409, '請先連結聊天室。')
  const store = roomStore(database, identity?.account)
  const selected = new URL(request.url, 'http://localhost').searchParams.get('room')
  const accountRoom = primary && (selected === null ? primary : identifier(selected))
  const getRooms = async () => [primary, ...((await store.read(primary, 'SESSION'))?.rooms ?? [])]
  if (primary && path === '/api/rooms') {
    const rooms = await getRooms()
    if (method === 'GET') {
      return { primary, rooms: await Promise.all(rooms.map(async id => {
        const session = await store.read(id, 'SESSION')
        return { id, partner: session.partner, portrait: session.portrait, last: session.messages.at(-1)?.text }
      })) }
    }
    if (method === 'POST') {
      const { id, partner } = await readBody(request)
      const room = identifier(id)
      if (room === primary) throw new ChatError(409, '請使用新的聊天室識別碼。')
      if (rooms.length >= 30 && !rooms.includes(room)) throw new ChatError(409, '最多可建立 30 個聊天室。')
      await openSession(store, room, { partner })
      await registerRoom(store, primary, room)
      return { id: room }
    }
  }
  if (primary && accountRoom !== primary && !(await getRooms()).includes(accountRoom)) {
    throw new ChatError(404, '找不到聊天室。')
  }

  // Member 4: reuse existing identity, origin and room authorization.
  if (isSchedulePath(path)) {
    return scheduleApi({
      method, path, identity, accountRoom, store,
      scheduleStore, scheduleWorker,
      readBody: () => readBody(request)
    })
  }

  if (path === '/api/shares' || path.startsWith('/api/shares/')) {
    if (!identity) throw new ChatError(401, '請先登入分享對話。')
    if (!shares) throw new ChatError(503, '分享功能尚未啟用。')
    if (method === 'GET' && path === '/api/shares') return { links: await shares.list(identity.account) }
    if (method === 'POST' && path === '/api/shares/revoke') {
      const body = await readBody(request)
      await shares.revoke(identity.account, identifier(body.requestId), body.linkId)
      return { revoked: true }
    }
    const preview = method === 'GET' && path.startsWith('/api/shares/preview/')
    if (!preview && !(method === 'POST' && path === '/api/shares')) throw new ChatError(404, '找不到頁面。')
    const id = identifier(preview ? path.slice('/api/shares/preview/'.length) : (await readBody(request)).requestId)
    let turn = await store.read(accountRoom, 'TURN#' + id)
    if (preview && !turn) {
      for (const room of await getRooms()) {
        if (room === accountRoom) continue
        turn = await store.read(room, 'TURN#' + id)
        if (turn) break
      }
    }
    if (!turn) throw new ChatError(404, '找不到這一輪對話。')
    if (preview) return { text: turn.text, reply: turn.reply, link: await shares.current(identity.account, id) }
    return { link: await shares.create(identity.account, id, turn) }
  }
  if (path === '/api/reports/weekly' && method === 'POST') {
    if (!identity) throw new ChatError(401, '請先登入查看週報。')
    if (!weekly) throw new ChatError(503, '週報尚未啟用。')
    try { return await weekly.get(identity.account, accountRoom) }
    catch (error) {
      if (error instanceof ChatError) throw error
      console.error('weekly report:', error.name, error.message)
      throw new ChatError(503, '週報暫時無法產生，請稍後重試。')
    }
  }
  if (path === '/api/chat' && method === 'POST') {
    return chat(store, accountRoom || identifier(header ?? randomUUID()), await readBody(request), delay, generateReply)
  }
  const id = accountRoom || identifier(header)
  if (path === '/api/couple/jobs' && method === 'POST') {
    if (!coupleJobs) throw new ChatError(503, '合照背景工作尚未設定。')
    const body = await readBody(request, 2 * 1024 * 1024)
    try { return await coupleJobs.submit(store, id, body) }
    catch (error) {
      if (error instanceof ChatError) throw error
      console.error('couple job submission:', error.name, error.message)
      throw new ChatError(503, '合照工作暫時無法提交，請稍後再試。')
    }
  }
  if (path.startsWith('/api/couple/jobs/') && method === 'GET') {
    if (!coupleJobs) throw new ChatError(503, '合照背景工作尚未設定。')
    // A guest room may have been claimed since this job was submitted.
    if (!await store.read(id, 'SESSION')) throw new ChatError(404, '找不到聊天室。')
    try { return await coupleJobs.status(id, path.slice('/api/couple/jobs/'.length)) }
    catch (error) {
      if (error instanceof ChatError) throw error
      console.error('couple job status:', error.name, error.message)
      throw new ChatError(503, '合照工作進度暫時無法查詢，請稍後重試。')
    }
  }
  if (path === '/api/couple' && method === 'POST') {
    if (!couples) throw new ChatError(503, 'AI 合照服務尚未設定。')
    const body = await readBody(request, 2 * 1024 * 1024)
    try {
      const { bytes, type } = await couples.create(store, id, body)
      return { image: bytes.toString('base64'), type }
    } catch (error) {
      if (error instanceof ChatError) throw error
      console.error('couple generation:', error.name, error.message)
      throw new ChatError(503, 'AI 合照暫時無法生成，請稍後再試。')
    }
  }
  if (path === '/api/session/portrait' && method === 'POST') {
    if (!portraits) throw new ChatError(503, '肖像服務尚未設定。')
    const body = await readBody(request)
    try { return await portraits.create(store, id, body) }
    catch (error) {
      if (error instanceof ChatError) throw error
      console.error('portrait generation:', error.name)
      throw new ChatError(503, '肖像暫時無法生成或儲存，請稍後重試。')
    }
  }
  // Only the partner's saved replies are voiced, so the key cannot be used as a general speech service.
  if (path === '/api/voice' && method === 'POST') {
    if (!speech) throw new ChatError(503, '語音服務尚未設定。')
    const { text } = await readBody(request)
    const session = await store.read(id, 'SESSION')
    if (!session) throw new ChatError(404, '找不到會話。')
    if (typeof text !== 'string' || !session.messages.some(m => !m.mine && m.text === text)) {
      throw new ChatError(403, '只能朗讀伴侶的回覆。')
    }
    const audio = await speech({ ...session.partner, lover: unlocked(session, 'lover') }, text)
    return { audio: audio.toString('base64'), type: 'audio/mpeg' }
  }
  if (path === '/api/memories' && method === 'POST') return memoryAlbum(await store.read(id, 'SESSION'), pickMemories)
  if (path === '/api/session/portrait/upload' && method === 'POST') {
    if (!portraits) throw new ChatError(503, '肖像服務尚未設定。')
    const body = await readBody(request, 2200 * 1024)
    try { return await portraits.upload(store, id, body) }
    catch (error) {
      if (error instanceof ChatError) throw error
      console.error('portrait upload:', error.name)
      throw new ChatError(503, '照片暫時無法儲存，請稍後重試。')
    }
  }
  if (path === '/api/session' && method === 'POST') return openSession(store, id, await readBody(request))
  if (path === '/api/session/partner' && method === 'PUT') return updatePartner(store, id, await readBody(request))
  if (method === 'GET') {
    let key
    if (path === '/api/session') key = 'SESSION'
    else if (path.startsWith('/api/chat/')) key = 'TURN#' + identifier(path.slice('/api/chat/'.length))
    if (key) {
      const result = await store.read(id, key)
      if (result) return result
      throw new ChatError(404, '找不到會話或訊息。')
    }
  }
  throw new ChatError(404, '找不到頁面。')
}

export async function createApp(env = process.env, { portraits, couples, coupleJobs, fetchModel, fetchSpeech, auth, weekly, shares } = {}) {

  // Member 4: opt-in SQLite or DynamoDB scheduling.
  const scheduleEnabled = env.ONLYYOU_SCHEDULE_ENABLED === '1'
  const scheduleTable = env.ONLYYOU_SCHEDULE_TABLE?.trim()

  if (scheduleEnabled && env.DYNAMODB_TABLE) {
    if (!scheduleTable) {
      throw Error('DynamoDB 排程需要設定 ONLYYOU_SCHEDULE_TABLE。')
    }

    if (
      scheduleTable === env.DYNAMODB_TABLE ||
      scheduleTable === env.ONLYYOU_SHARE_TABLE
    ) {
      throw Error('排程必須使用獨立的 DynamoDB 資料表。')
    }
  }

  if (scheduleEnabled && scheduleTable && !env.DYNAMODB_TABLE) {
    throw Error('DynamoDB 排程需要設定 DYNAMODB_TABLE。')
  }

  if (env.DYNAMODB_ENDPOINT && !env.DYNAMODB_TABLE) throw Error('請設定 DYNAMODB_TABLE。')
  const delay = Number(env.MOCK_CHAT_DELAY_MS ?? 2000)
  if (!Number.isFinite(delay) || delay < 0) throw Error('MOCK_CHAT_DELAY_MS 必須為非負數。')
  const credentials = await workersCredentials(env)
  const coupleProvider = env.ONLYYOU_COUPLE_PROVIDER ?? 'cloudflare'
  if (!['cloudflare', 'mock'].includes(coupleProvider)) throw Error('ONLYYOU_COUPLE_PROVIDER 必須為 cloudflare 或 mock。')
  const coupleFetch = coupleProvider === 'mock'
    ? (await import('./chat/couple.mjs')).mockCoupleFetch(env) : fetchModel
  const provider = env.ONLYYOU_CHAT_PROVIDER ?? (credentials ? 'gemma' : 'mock')
  if (!['gemma', 'mock'].includes(provider)) throw Error('ONLYYOU_CHAT_PROVIDER 必須為 gemma 或 mock。')
  if (provider === 'gemma' && !credentials) throw Error('使用 Gemma 需要設定 Cloudflare 憑證。')
  const generateReply = provider === 'gemma'
    ? (partner, history, text) => gemmaReply(credentials, partner, history, text, fetchModel)
    : undefined
  const pickMemories = generateReply && ((partner, lines, count) => sweetestLines(credentials, partner, lines, count, fetchModel))
  const voiceKey = await openaiCredentials(env)
  const speech = voiceKey && ((partner, text) => partnerSpeech(voiceKey, partner, text, env, fetchSpeech))
  if (!portraits && env.ONLYYOU_PORTRAIT_BUCKET && credentials) {
    portraits = (await import('./chat/portrait-aws.mjs')).awsPortraits(env, credentials)
  }
  const coupleEnabled = env.ONLYYOU_COUPLE_ENABLED !== '0'
  if (!couples && coupleEnabled && portraits && credentials) {
    const { createCoupleService } = await import('./chat/couple.mjs')
    couples = createCoupleService(portraits, credentials, coupleFetch)
  }
  if (!coupleJobs && coupleEnabled && portraits && credentials && env.ONLYYOU_COUPLE_BUCKET && env.ONLYYOU_COUPLE_QUEUE_URL) {
    coupleJobs = (await import('./chat/couple-jobs-aws.mjs')).awsCoupleJobs(env, portraits, credentials, coupleFetch)
  }
  const store = env.DYNAMODB_TABLE
    ? await import('./chat/dynamo.mjs').then(m => m.dynamoStore(env.DYNAMODB_TABLE, m.dynamoClient(env)))
    : await import('./chat/sqlite.mjs').then(m => m.sqliteStore(env.ONLYYOU_DB_PATH))
  if (!weekly && env.ONLYYOU_WEEKLY_BUCKET) {
    if (!env.DYNAMODB_TABLE) throw Error('週報需要設定 DYNAMODB_TABLE。')
    weekly = (await import('./chat/weekly.mjs')).weeklyReports(env.ONLYYOU_WEEKLY_BUCKET, store)
  }
  if (!shares && (env.ONLYYOU_SHARE_TABLE || env.ONLYYOU_SHARE_URL)) {
    if (!env.ONLYYOU_SHARE_TABLE || !env.ONLYYOU_SHARE_URL) throw Error('請完整設定分享資料表與網址。')
    const { dynamoClient } = await import('./chat/dynamo.mjs')
    const { turnShares } = await import('./chat/shares.mjs')
    shares = turnShares(dynamoClient(env), env.ONLYYOU_SHARE_TABLE, env.ONLYYOU_SHARE_URL)
  }
  const services = { store, delay, portraits, couples, coupleJobs, coupleProvider, generateReply, pickMemories, speech, auth: auth ?? await cognitoAuth(env), weekly, shares }

  // Member 4: load scheduling only when explicitly enabled.
  let scheduleStore
  let scheduleWorker

  if (scheduleEnabled) {

    if (env.DYNAMODB_TABLE) {

      // AWS mode: EventBridge and Lambda execute scheduled jobs.
      const { DynamoScheduleStore } =
        await import('./chat/schedule-dynamo.mjs')

      const { dynamoClient } =
        await import('./chat/dynamo.mjs')

      scheduleStore = new DynamoScheduleStore(
        scheduleTable,
        dynamoClient(env)
      )

      services.scheduleStore = scheduleStore
      services.scheduleWorker = scheduleStore

      console.log(
        '[Schedule] DynamoDB scheduling enabled'
      )

    } else {

      // Local mode: SQLite and background worker.
      const { ScheduleStore } =
        await import('./chat/schedule-store.mjs')

      const { ScheduleWorker } =
        await import('./chat/schedule-worker.mjs')

      scheduleStore = new ScheduleStore(
        env.ONLYYOU_SCHEDULE_DB_PATH ??
        './onlyyou-schedule.sqlite'
      )

      try {
        scheduleWorker = new ScheduleWorker(
          scheduleStore,
          1000
        )
      } catch (error) {
        scheduleStore.close()
        throw error
      }

      services.scheduleStore = scheduleStore
      services.scheduleWorker = scheduleWorker

      console.log(
        '[Schedule] Backend scheduling enabled'
      )
    }
  }

  // Keep target connections open longer than the ALB's 60-second idle timeout.
  const server = createServer({ keepAliveTimeout: 70_000 }, (request, response) => serve(request, response, services).catch(error => {
    if (!(error instanceof ChatError)) console.error('chat storage:', error.name)
    send(response, error instanceof ChatError ? error.status : 503,
      { error: error instanceof ChatError ? error.message : '無法讀寫會話，請稍後重試。' })
  }))
  // Member 4: start Worker after HTTP server starts listening.
  server.once('listening', () => {
    scheduleWorker?.start()
  })

  // Release scheduling resources and original services.
  server.once('close', () => {
    scheduleWorker?.stop()
    scheduleStore?.close()

    store.close()
    portraits?.close?.()
    coupleJobs?.close?.()
    credentials?.close?.()
    voiceKey?.close?.()
    weekly?.close?.()
    shares?.close?.()
  })
  return server
}

async function serve(request, response, services) {
  const { portraits } = services
  const path = request.url.split('?')[0]
  if (path.startsWith('/auth/') && services.auth) {
    return services.auth.handle(request, response, new URL(request.url, services.auth.origin), services.store)
  }
  if (request.method === 'GET' && path === '/health') return send(response, 200, { status: 'ok' })
  const image = /^\/portraits\/([a-f0-9]{64})$/.exec(path)
  if (request.method === 'GET' && image && portraits) {
    const { bytes, type } = await portraits.read(image[1])
    response.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400, immutable' })
    return response.end(bytes)
  }
  if (path.startsWith('/api/')) {
    return send(response, 200, await api(request, path, services, response))
  }
  const file = request.method === 'GET' && files.get(path)
  if (file) {
    try {
      const data = await readFile(new URL('public/' + file[0], import.meta.url))
      response.writeHead(200, { 'Content-Type': file[1], 'X-Content-Type-Options': 'nosniff' })
      return response.end(data)
    } catch {
      return send(response, 404, { error: '找不到檔案' })
    }
  }
  send(response, 404, { error: '找不到頁面' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await createApp()
  server.listen(Number(process.env.PORT ?? 8000), process.env.HOST ?? '127.0.0.1', function () {
    console.log('OnlyYou · http://' + this.address().address + ':' + this.address().port)
  })
}
