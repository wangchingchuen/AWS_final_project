import assert from 'node:assert/strict'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { weeklyReports } from '../chat/weekly.mjs'

test('週報跨台北午夜、分頁與年度，快取以帳號、聊天室、日期及會話版本隔離', async () => {
  let now = Date.parse('2026-01-01T15:59:59Z')
  let revision = 1
  let queries = 0
  const objects = new Map()
  const store = {
    read: async room => ({ owner: room, version: revision }),
    async *turnTimes(room) {
      if (room === 'a') {
        // Two pages include the last millisecond before and the first millisecond inside the window.
        yield [Date.parse('2025-12-25T15:59:59.999Z'), Date.parse('2025-12-25T16:00:00Z')]
        yield [Date.parse('2026-01-01T14:00:00Z')]
      }
    }
  }
  const s3 = { async send({ input }) {
    if ('Body' in input) { objects.set(input.Key, input.Body); return {} }
    if (!objects.has(input.Key)) throw Object.assign(Error('missing'), { $metadata: { httpStatusCode: 404 } })
    return { Body: { transformToString: () => objects.get(input.Key) } }
  } }
  const athena = { async send(command) {
    const { input } = command
    if (input.QueryString) {
      queries++
      return { QueryExecutionId: /snapshot = '([^']+)'/.exec(input.QueryString)[1] }
    }
    if (command.constructor.name === 'GetQueryExecutionCommand') return { QueryExecution: { Status: { State: 'SUCCEEDED' } } }
    const counts = new Map()
    for (const [key, body] of objects) {
      if (!key.startsWith('input/' + input.QueryExecutionId + '/')) continue
      for (const day of gunzipSync(body).toString().trim().split('\n')) {
        assert.match(day, /^\d{4}-\d\d-\d\d$/)
        counts.set(day, (counts.get(day) || 0) + 1)
      }
    }
    const rows = [...counts].map(([day, n]) => ({ Data: [{ VarCharValue: day }, { VarCharValue: String(n) }] }))
    return { ResultSet: { Rows: [{ Data: [] }, ...rows] } }
  } }
  const weekly = weeklyReports('test', store, { s3, athena, now: () => now })
  const [a, again] = await Promise.all([weekly.get('a', 'a'), weekly.get('a', 'a')])
  assert.deepEqual(a.days.map(d => d.turns), [1, 0, 0, 0, 0, 0, 1])
  assert.equal(a.activeDays, 2)
  assert.deepEqual(a, again)
  assert.deepEqual(a, await weekly.get('a', 'a'))
  assert.equal(queries, 1)
  assert.equal((await weekly.get('b', 'b')).totalTurns, 0)
  await assert.rejects(weekly.get('a', 'b'), { status: 403 })
  revision++
  await weekly.get('a', 'a')
  now += 1000
  const tomorrow = await weekly.get('a', 'a')
  assert.equal(tomorrow.totalTurns, 1)
  assert.equal(tomorrow.days.at(-1).date, '2026-01-02')
  assert.equal(queries, 4)
})
