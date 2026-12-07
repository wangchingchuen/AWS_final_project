import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from '../server.mjs'
import { gemmaReply } from '../chat/workers-ai.mjs'
import { jsonCall, testSocketPath } from './chat-checks.mjs'

const accountId = 'a'.repeat(32)
const token = 'test-only'
const partner = { name: '阿晴', bio: '校園天文社的夥伴', tone: '俏皮' }

test('聊天 API 依角色和同一會話最近四輪生成，模型故障可用原識別碼重送', async t => {
  const prompts = []
  let output
  const server = await createApp({
    ONLYYOU_DB_PATH: ':memory:', CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token
  }, {
    fetchModel(url, options) {
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/v1/chat/completions')
      assert.equal(options.headers.Authorization, 'Bearer ' + token)
      const { model, messages } = JSON.parse(options.body)
      assert.equal(model, '@cf/google/gemma-4-26b-a4b-it')
      prompts.push(messages)
      return output ?? Response.json({ choices: [{ message: { content: '回覆' + prompts.length } }] })
    }
  })
  const socketPath = testSocketPath()
  server.listen(socketPath)
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const session = randomUUID()
  const send = jsonCall(socketPath)
  const call = (method, path, data, id = session) => send(method, path, id, data)
  assert.equal((await call('GET', '/api/chat/status')).body.provider, 'gemma')
  await call('POST', '/api/session', { partner })
  const first = { requestId: randomUUID(), message: '第1輪' }
  assert.equal((await call('POST', '/api/chat', first)).body.reply, '回覆1')
  assert.equal((await call('POST', '/api/chat', first)).body.reply, '回覆1')
  assert.equal((await call('POST', '/api/chat', { ...first, message: '其他文字' })).status, 409)
  assert.equal(prompts.length, 1)
  for (let n = 2; n <= 5; n++) {
    assert.equal((await call('POST', '/api/chat', { message: '第' + n + '輪' })).status, 200)
  }
  const before = (await call('GET', '/api/session')).body
  const pending = { requestId: randomUUID(), message: '第6輪' }
  output = new Response(null, { status: 429 })
  assert.equal((await call('POST', '/api/chat', pending)).status, 429)
  assert.deepEqual((await call('GET', '/api/session')).body, before)
  assert.equal((await call('GET', '/api/chat/' + pending.requestId)).status, 404)
  output = null
  const accepted = await call('POST', '/api/chat', pending)
  assert.equal(accepted.status, 200)
  assert.equal(accepted.body.session.affinity, before.affinity + 2)
  assert.equal((await call('GET', '/api/chat/' + pending.requestId)).body.reply, accepted.body.reply)
  const [system, ...context] = prompts.at(-1)
  assert.equal(system.role, 'system')
  for (const setting of [...Object.values(partner), '台灣繁體中文']) assert.ok(system.content.includes(setting))
  assert.deepEqual(context, [
    ...[2, 3, 4, 5].flatMap(n => [
      { role: 'user', content: '第' + n + '輪' }, { role: 'assistant', content: '回覆' + n }
    ]),
    { role: 'user', content: '第6輪' }
  ])
  await call('POST', '/api/chat', { message: '新的會話' }, randomUUID())
  assert.deepEqual(prompts.at(-1).slice(1), [{ role: 'user', content: '新的會話' }])
})

test('Gemma 空白回覆、無效 JSON 與逾時會回報錯誤', async () => {
  const credentials = { read: () => ({ accountId, token }) }
  for (const [fetchModel, status] of [
    [() => Response.json({ choices: [{ message: { content: '  ', reasoning_content: '內部推理' } }] }), 502],
    [() => new Response('invalid JSON'), 502],
    [() => { throw new DOMException('timeout', 'TimeoutError') }, 504]
  ]) {
    await assert.rejects(gemmaReply(credentials, partner, [], '哈囉', fetchModel), { status })
  }
})
