import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/partner.jpg', ['partner.jpg', 'image/jpeg']]
])

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk
    if (body.length > 8192) return null
  }
  try { return JSON.parse(body) } catch { return null }
}

function mockReply(message, tone) {
  const busy = /累|忙|考|報告|壓力/.test(message)
  const miss = /想你|喜歡|愛你/.test(message)
  if (tone === '俏皮') return busy ? '辛苦啦！先休息五分鐘，我幫你的煩惱按暫停。' : '收到！這句我要偷偷收藏，等你下次來找我再拿出來。'
  if (tone === '沉穩') return busy ? '先把最急的一件事說給我聽。我們慢慢把它理清楚。' : '我聽到了。你願意的話，可以再多說一點。'
  if (busy) return '今天撐了很久吧。先坐下來喝口水，晚一點再想下一步，我陪你。'
  if (miss) return '其實我也在等你。能在今天聽見這句話，真好。'
  return '我在。聽你說話的時候，窗外的世界好像都安靜了一點。'
}

createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  if (request.method === 'GET' && path === '/health') return send(response, 200, { status: 'ok' })
  if (request.method === 'POST' && path === '/api/chat') {
    const body = await readBody(request)
    if (typeof body?.message !== 'string' || !body.message.trim() || body.message.length > 500) {
      return send(response, 400, { error: '請輸入 1 到 500 字的訊息。' })
    }
    const delay = Number(process.env.MOCK_CHAT_DELAY_MS)
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    return send(response, 200, { reply: mockReply(body.message, body.tone) })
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
}).listen(Number(process.env.PORT ?? 8000), process.env.HOST ?? '127.0.0.1', function () {
  console.log('OnlyYou · http://' + this.address().address + ':' + this.address().port)
})
