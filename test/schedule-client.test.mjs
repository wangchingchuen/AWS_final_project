
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  createScheduleClient,
  prepareScheduleRequest,
  combineScheduleMessages
} from '../public/schedule.js'

// T1：建立新的排程請求
test('Client：建立排程時產生 Request ID', () => {
  const time = Date.now() + 60000
  const id = randomUUID()

  const result = prepareScheduleRequest(
    null,
    '晚安',
    time,
    () => id
  )

  assert.deepEqual(result, {
    requestId: id,
    text: '晚安',
    scheduledAt: time
  })
})

// T2：重送必須保留原始請求
test('Client：重送使用相同識別碼與原始內容', () => {
  const pending = {
    requestId: randomUUID(),
    text: '晚安',
    scheduledAt: Date.now() - 1000
  }

  const result = prepareScheduleRequest(
    pending,
    '不同訊息',
    Date.now() + 60000,
    randomUUID
  )

  assert.deepEqual(result, pending)
})

// T3：拒絕過期的新排程
test('Client：禁止建立新的過期排程', () => {
  assert.throws(() =>
    prepareScheduleRequest(
      null,
      '晚安',
      Date.now() - 1000,
      randomUUID
    ),
    /未來/
  )
})

// T4：雲端訊息去重
test('Client：重複同步不產生重複訊息', () => {
  const message = {
    scheduleId: randomUUID(),
    text: '晚安',
    createdAt: 2000
  }

  const result = combineScheduleMessages(
    [],
    [message, message]
  )

  assert.equal(result.length, 1)
  assert.equal(result[0].text, '晚安')
})

// T5：保留本機排程並依時間合併
test('Client：本機與後端排程依時間合併', () => {
  const result = combineScheduleMessages(
    [
      { text: '本機訊息', at: 3000 },
      { text: '舊訊息', at: 1000 }
    ],
    [{
      scheduleId: randomUUID(),
      text: '後端訊息',
      createdAt: 2000
    }]
  )

  assert.deepEqual(
    result.map(message => message.text),
    ['舊訊息', '後端訊息', '本機訊息']
  )
})

// T6：第一次同步不朗讀歷史訊息
test('Client：第一次同步只載入歷史訊息', async () => {
  const client = createScheduleClient({
    request: async path => {
      if (path === '/api/schedules') {
        return { jobs: [] }
      }

      return {
        messages: [{
          scheduleId: randomUUID(),
          text: '歷史訊息',
          createdAt: 1000
        }]
      }
    }
  })

  const result = await client.refresh()

  assert.equal(result.messages.length, 1)
  assert.equal(result.newMessages.length, 0)
})

// T7：只識別新收到的訊息
test('Client：新排程訊息只觸發一次朗讀候選', async () => {
  const messages = [{
    scheduleId: randomUUID(),
    text: '歷史訊息',
    createdAt: 1000
  }]

  const client = createScheduleClient({
    request: async path => {
      if (path === '/api/schedules') {
        return { jobs: [] }
      }

      return { messages: [...messages] }
    }
  })

  await client.refresh()

  messages.push({
    scheduleId: randomUUID(),
    text: '新訊息',
    createdAt: 2000
  })

  const second = await client.refresh()
  const third = await client.refresh()

  assert.equal(second.newMessages.length, 1)
  assert.equal(second.newMessages[0].text, '新訊息')
  assert.equal(third.newMessages.length, 0)
})

// T8：避免重複發送同步請求
test('Client：同時同步只執行一組 API 請求', async () => {
  let calls = 0

  const client = createScheduleClient({
    request: async path => {
      calls++

      return path === '/api/schedules'
        ? { jobs: [] }
        : { messages: [] }
    }
  })

  await Promise.all([
    client.refresh(),
    client.refresh(),
    client.refresh()
  ])

  assert.equal(calls, 2)
})

// T9：驗證建立與取消的 API
test('Client：正確呼叫建立與取消排程 API', async () => {
  const calls = []
  const id = randomUUID()

  const client = createScheduleClient({
    request: async (path, method, body) => {
      calls.push({ path, method, body })

      return { ok: true }
    }
  })

  const body = {
    requestId: id,
    text: '晚安',
    scheduledAt: Date.now() + 60000
  }

  await client.create(body)
  await client.cancel(id)

  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, '/api/schedules')
  assert.deepEqual(calls[0].body, body)

  assert.equal(calls[1].method, 'DELETE')
  assert.equal(
    calls[1].path,
    '/api/schedules/' + id
  )
})

// T10：網路錯誤後仍可正常重試
test('Client：網路失敗不會阻塞後續請求', async () => {
  let attempts = 0
  const bodies = []

  const client = createScheduleClient({
    request: async (path, method, body) => {
      attempts++
      bodies.push(body)

      if (attempts === 1) {
        throw Error('Network timeout')
      }

      return {
        job: {
          id: body.requestId
        }
      }
    }
  })

  const body = {
    requestId: randomUUID(),
    text: '重送測試',
    scheduledAt: Date.now() + 60000
  }

  await assert.rejects(
    () => client.create(body),
    /Network timeout/
  )

  const result = await client.create(body)

  assert.equal(result.job.id, body.requestId)
  assert.deepEqual(bodies[0], bodies[1])
})

// T11：同步失敗後可以重新同步
test('Client：同步失敗後可恢復正常', async () => {
  let failing = true

  const client = createScheduleClient({
    request: async path => {
      if (failing) {
        throw Error('Network error')
      }

      return path === '/api/schedules'
        ? { jobs: [] }
        : { messages: [] }
    }
  })

  await assert.rejects(
    () => client.refresh(),
    /Network error/
  )

  failing = false

  const result = await client.refresh()

  assert.equal(result.jobs.length, 0)
  assert.equal(result.messages.length, 0)
})

// T12：同步與建立請求依序執行
test('Client：同步與寫入不會互相覆蓋', async () => {
  const order = []

  const client = createScheduleClient({
    request: async (path, method) => {
      order.push(method + ' ' + path)

      if (method === 'POST') {
        return { job: {} }
      }

      return path === '/api/schedules'
        ? { jobs: [] }
        : { messages: [] }
    }
  })

  await Promise.all([
    client.refresh(),
    client.create({
      requestId: randomUUID()
    })
  ])

  assert.deepEqual(order, [
    'GET /api/schedules',
    'GET /api/scheduled-messages',
    'POST /api/schedules'
  ])
})
