import assert from 'node:assert/strict'
import http from 'node:http'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { probe } from '../scripts/probe-chat.mjs'

export function testSocketPath() {
  return process.platform === 'win32' ? '\\\\.\\pipe\\onlyyou-' + randomUUID() : join(tmpdir(), randomUUID() + '.sock')
}

export function jsonCall(socketPath) {
  return function call(method, path, id, body) {
    return new Promise((resolve, reject) => {
      const headers = { 'Content-Type': 'application/json' }
      if (id) headers['X-Session-Id'] = id
      const req = http.request({ socketPath, method, path, headers, agent: false, signal: AbortSignal.timeout(10000) }, res => {
        let text = ''
        res.setEncoding('utf8').on('data', chunk => { text += chunk }).on('end', () => {
          resolve({ status: res.statusCode, body: JSON.parse(text) })
        })
      })
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  }
}

async function startApp(t, env) {
  const socketPath = testSocketPath()
  const child = fork(new URL('./app-process.mjs', import.meta.url), [socketPath], {
    env: { ...process.env, ...env, ONLYYOU_CHAT_PROVIDER: 'mock', MOCK_CHAT_DELAY_MS: '0' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  })
  const exited = once(child, 'exit')
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  t.after(stop)
  await Promise.race([once(child, 'message'), exited.then(() => { throw Error('App 未完成啟動') })])
  return { call: jsonCall(socketPath), stop }
}

export async function checkFailover(t, env) {
  const a = await startApp(t, env)
  const b = await startApp(t, env)
  const id = randomUUID()
  const partner = { name: '驗收角色', bio: '會話容錯測試', tone: '沉穩' }
  const open = await a.call('POST', '/api/session', id, { affinity: 22 })
  assert.equal(open.status, 200)
  // A client seed cannot start above the default affinity.
  assert.equal(open.body.affinity, 12)
  assert.equal((await b.call('PUT', '/api/session/partner', id, partner)).status, 200)
  assert.deepEqual((await a.call('GET', '/api/session', id)).body.partner, partner)
  assert.equal((await a.call('GET', '/api/session', randomUUID())).status, 404)
  assert.equal((await a.call('POST', '/api/chat', id, { message: ' ' })).status, 400)
  assert.equal((await a.call('POST', '/api/chat', id, { message: '字'.repeat(501) })).status, 400)
  assert.equal((await a.call('PUT', '/api/session/partner', id, { ...partner, tone: '無效' })).status, 400)
  const legacy = await a.call('POST', '/api/chat', null, { message: '舊版 API', tone: '俏皮' })
  assert.equal(legacy.status, 200)
  assert.match(legacy.body.reply, /收藏/)

  const turns = Array.from({ length: 5 }, (_, n) => ({ requestId: randomUUID(), message: '測試訊息 ' + n }))
  const acked = await Promise.all(turns.map((turn, i) => (i % 2 ? b : a).call('POST', '/api/chat', id, turn)))
  for (const ack of acked) assert.equal(ack.status, 200)
  assert.match(acked[0].body.reply, /聽到了/)
  const duel = { requestId: randomUUID(), message: '相同請求送到兩台' }
  const replayed = await Promise.all([a, b].map(app => app.call('POST', '/api/chat', id, duel)))
  for (const res of replayed) assert.equal(res.status, 200)
  turns.push(duel)
  await a.stop()
  assert.equal((await b.call('POST', '/api/chat', id, turns[0])).status, 200)
  assert.equal((await b.call('POST', '/api/chat', id, { ...turns[0], message: '其他' })).status, 409)
  const after = { requestId: randomUUID(), message: '停止 A 之後' }
  assert.equal((await b.call('POST', '/api/chat', id, after)).status, 200)
  turns.push(after)
  const history = (await b.call('GET', '/api/session', id)).body
  assert.equal(history.affinity, 12 + turns.length)
  assert.equal(history.messages.length, turns.length * 2)
  for (const turn of turns) {
    const receipt = await b.call('GET', '/api/chat/' + turn.requestId, id)
    assert.equal(receipt.status, 200)
    assert.equal(receipt.body.text, turn.message)
    assert.deepEqual(history.messages.filter(m => m.requestId === turn.requestId).map(m => m.text),
      [turn.message, receipt.body.reply])
  }
  assert.equal((await b.call('GET', '/api/chat/' + turns[0].requestId, randomUUID())).status, 404)
  t.diagnostic('A 停止前確認的 6 筆對話全部保留（12/12 則訊息）；B 也成功接續寫入 1 筆。')
  await b.stop()
  const restarted = await startApp(t, env)
  assert.deepEqual((await restarted.call('GET', '/api/session', id)).body, history)
  let postCount = 0
  const report = await probe({
    count: 4, markAfter: 1, pause: 0,
    async call(method, path, id, body) {
      if (method === 'POST' && ++postCount === 2) throw Error('測試用連線中斷')
      const res = await restarted.call(method, path, id, body)
      assert.equal(res.status, 200)
      return res.body
    }
  })
  assert.equal(report.acknowledgedTurns, 3)
  assert.equal(report.baselineAcknowledgedTurns, 1)
  assert.equal(report.faultWindowAcknowledgedTurns, 2)
  assert.equal(report.passed, true)
  assert.equal(report.retentionPercent, 100)
  assert.equal(report.faultWindowErrors, 1)
  assert.equal(report.faultWindowRequests, 3)
  assert.ok(Number.isFinite(report.observedRecoveryMs))
}
