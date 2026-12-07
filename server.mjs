import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { chat, ChatError, identifier, openSession, updatePartner } from './chat/session.mjs'

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/partner.jpg', ['partner.jpg', 'image/jpeg']]
])

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk
    if (body.length > 8192) throw new ChatError(413, '請求內容太大。')
  }
  try {
    const value = JSON.parse(body)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  throw new ChatError(400, '請提供 JSON 物件。')
}

async function api(request, path, store, delay) {
  const header = request.headers['x-session-id']
  const method = request.method
  if (path === '/api/chat' && method === 'POST') {
    return chat(store, identifier(header ?? randomUUID()), await readBody(request), delay)
  }
  const id = identifier(header)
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

export async function createApp(env = process.env) {
  if (env.DYNAMODB_ENDPOINT && !env.DYNAMODB_TABLE) throw Error('請設定 DYNAMODB_TABLE。')
  const store = env.DYNAMODB_TABLE
    ? await import('./chat/dynamo.mjs').then(m => m.dynamoStore(env.DYNAMODB_TABLE, m.dynamoClient(env)))
    : await import('./chat/sqlite.mjs').then(m => m.sqliteStore(env.ONLYYOU_DB_PATH))
  const delay = Number(env.MOCK_CHAT_DELAY_MS ?? 2000)
  if (!Number.isFinite(delay) || delay < 0) throw Error('MOCK_CHAT_DELAY_MS 必須為非負數。')
  const server = createServer((request, response) => serve(request, response, store, delay).catch(error => {
    if (!(error instanceof ChatError)) console.error('chat storage:', error.name)
    send(response, error instanceof ChatError ? error.status : 503,
      { error: error instanceof ChatError ? error.message : '無法讀寫會話，請稍後重試。' })
  }))
  server.once('close', () => store.close())
  return server
}

async function serve(request, response, store, delay) {
  const path = request.url.split('?')[0]
  if (request.method === 'GET' && path === '/health') return send(response, 200, { status: 'ok' })
  if (path.startsWith('/api/')) {
    return send(response, 200, await api(request, path, store, delay))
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
