import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from '../server.mjs'
import { jsonCall, testSocketPath } from './chat-checks.mjs'

async function start(t, env, options) {
  const server = await createApp({ ONLYYOU_DB_PATH: ':memory:', ONLYYOU_CHAT_PROVIDER: 'mock', MOCK_CHAT_DELAY_MS: '0', ...env }, options)
  const socketPath = testSocketPath()
  server.listen(socketPath)
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const session = randomUUID()
  const send = jsonCall(socketPath)
  return (method, path, data) => send(method, path, session, data)
}

test('沒有 OpenAI 金鑰時語音停用，前端改用瀏覽器朗讀', async t => {
  const call = await start(t, {})
  assert.equal((await call('GET', '/api/voice/status')).body.enabled, false)
  await call('POST', '/api/session', {})
  assert.equal((await call('POST', '/api/voice', { text: '你好' })).status, 503)
})

test('伴侶回覆以角色聲線與語氣產生語音，只朗讀已保存的回覆', async t => {
  const requests = []
  let output
  const call = await start(t, { OPENAI_API_KEY: 'sk-test' }, {
    fetchSpeech(url, options) {
      assert.equal(url, 'https://api.openai.com/v1/audio/speech')
      assert.equal(options.headers.Authorization, 'Bearer sk-test')
      requests.push(JSON.parse(options.body))
      return output ?? new Response(Buffer.from('mp3-bytes'))
    }
  })
  assert.equal((await call('GET', '/api/voice/status')).body.enabled, true)
  const partner = { name: '阿晴', bio: '校園天文社的夥伴', tone: '俏皮', voiceStyle: '二十歲女生，聲音甜甜的，有點撒嬌' }
  assert.equal((await call('POST', '/api/session', { partner })).body.partner.voiceStyle, partner.voiceStyle)
  assert.equal((await call('PUT', '/api/session/partner', { ...partner, voiceStyle: '長'.repeat(201) })).status, 400)
  const { reply } = (await call('POST', '/api/chat', { message: '今天好累' })).body

  assert.equal((await call('POST', '/api/voice', { text: '幫我唸任意文字' })).status, 403)
  assert.equal((await call('POST', '/api/voice', { text: '今天好累' })).status, 403)
  assert.equal(requests.length, 0)

  const spoken = await call('POST', '/api/voice', { text: reply })
  assert.equal(spoken.status, 200)
  assert.equal(spoken.body.type, 'audio/mpeg')
  assert.equal(Buffer.from(spoken.body.audio, 'base64').toString(), 'mp3-bytes')
  const [sent] = requests
  assert.equal(sent.model, 'gpt-4o-mini-tts')
  assert.equal(sent.voice, 'coral')
  assert.equal(sent.input, reply)
  for (const part of ['阿晴', '俏皮', '校園天文社的夥伴', '台灣', '語速偏快', '聲音細', partner.voiceStyle]) assert.ok(sent.instructions.includes(part))

  // The closest built-in voice follows the description; no description keeps the default male voice.
  for (const [voiceStyle, voice] of [['低沉有磁性的大叔', 'onyx'], ['清亮的陽光少年', 'echo'], ['成熟知性的姊姊', 'nova'], ['輕柔的女生', 'shimmer'], ['', 'ash']]) {
    await call('PUT', '/api/session/partner', { name: '沈曜', bio: '夜貓子', tone: '沉穩', voiceStyle })
    await call('POST', '/api/voice', { text: reply })
    assert.equal(requests.at(-1).voice, voice)
  }
  assert.ok(!requests.at(-1).instructions.includes('聲音細'))

  output = new Response(null, { status: 429 })
  assert.equal((await call('POST', '/api/voice', { text: reply })).status, 429)
  output = new Response(null, { status: 401 })
  assert.equal((await call('POST', '/api/voice', { text: reply })).status, 503)
})
