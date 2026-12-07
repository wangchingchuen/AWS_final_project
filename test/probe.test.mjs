import assert from 'node:assert/strict'
import test from 'node:test'
import { probe } from '../scripts/probe-chat.mjs'

// The first write is the baseline. The remaining writes occur after the fault marker.
function simulateProbe(writes, readStatus = 200) {
  const receipts = new Map()
  let nextWrite = 0
  return probe({
    count: writes.length, markAfter: 1, pause: 0,
    call(method, path, sessionId, body) {
      if (method === 'POST') {
        if (!writes[nextWrite++]) throw Error('HTTP 503')
        const turn = { requestId: body.requestId, text: body.message, reply: '測試回覆' }
        receipts.set('/api/chat/' + body.requestId, turn)
        return turn
      }
      if (readStatus !== 200) throw Object.assign(Error('HTTP ' + readStatus), { status: readStatus })
      return receipts.get(path)
    }
  })
}

test('停機後寫入全部失敗，即使舊訊息全部可讀仍判定失敗', async () => {
  const result = await simulateProbe([true, false, false])
  assert.equal(result.retentionPercent, 100)
  assert.equal(result.faultWindowErrorPercent, 100)
  assert.equal(result.baselineAcknowledgedTurns, 1)
  assert.equal(result.faultWindowAcknowledgedTurns, 0)
  assert.equal(result.passed, false)
})

test('停機前沒有已確認的寫入，無法驗收跨停機保存', async () => {
  const result = await simulateProbe([false, true, true])
  assert.equal(result.baselineAcknowledgedTurns, 0)
  assert.equal(result.faultWindowAcknowledgedTurns, 2)
  assert.equal(result.passed, false)
})

test('已確認的對話遺失或無法讀回，驗收失敗', async () => {
  for (const status of [404, 503]) {
    const result = await simulateProbe([true, true], status)
    assert.equal(result.verifiedTurns, 0)
    assert.equal(result.passed, false)
  }
})
