
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  scheduleApi,
  isSchedulePath
} from '../chat/schedule-api.mjs'

import { ScheduleStore } from '../chat/schedule-store.mjs'
import { ScheduleWorker } from '../chat/schedule-worker.mjs'
import { roomStore } from '../chat/accounts.mjs'

const NOW = 1797000000000
const DUE = NOW + 60000

// 建立獨立的測試環境
function setup(t) {

  const scheduleStore = new ScheduleStore()
  const scheduleWorker = new ScheduleWorker(scheduleStore)

  const roomA = randomUUID()
  const roomB = randomUUID()
  const roomC = randomUUID()

  const accountA = 'test-account-a'
  const accountB = 'test-account-b'

  // 模擬兩個帳號、三個聊天室
  const sessions = new Map([
    [roomA, {
      owner: accountA,
      messages: [],
      version: 1
    }],
    [roomB, {
      owner: accountA,
      messages: [],
      version: 1
    }],
    [roomC, {
      owner: accountB,
      messages: [],
      version: 1
    }]
  ])

  const database = {
    async read(id, kind) {
      if (kind === 'SESSION') {
        return sessions.get(id) ?? null
      }
      return null
    }
  }

  // 使用原有的帳號隔離機制
  const store = roomStore(database, accountA)

  const context = {
    identity: { account: accountA },
    accountRoom: roomA,
    store,
    scheduleStore,
    scheduleWorker,
    now: NOW
  }

  t.after(() => {
    scheduleWorker.stop()
    scheduleStore.close()
  })

  // 簡化 API 呼叫
  const call = (method, path, body, extra = {}) => {
    return scheduleApi({
      ...context,
      method,
      path,
      readBody: async () => body,
      ...extra
    })
  }

  const create = (extra = {}, body = {}) => {
    return call('POST', '/api/schedules', {
      text: '晚安，今天也辛苦了！',
      scheduledAt: DUE,
      ...body
    }, extra)
  }

  return {
    call,
    create,
    roomA,
    roomB,
    roomC,
    scheduleStore,
    scheduleWorker
  }
}

// T1：API 路徑識別
test('正確識別排程 API 路徑', () => {

  assert.equal(isSchedulePath('/api/schedules'), true)

  assert.equal(
    isSchedulePath('/api/schedules/' + randomUUID()),
    true
  )

  assert.equal(
    isSchedulePath('/api/scheduled-messages'),
    true
  )

  assert.equal(isSchedulePath('/api/chat'), false)
  assert.equal(isSchedulePath('/api/session'), false)
  assert.equal(isSchedulePath('/api/rooms'), false)
})

// T2：建立排程
test('API 建立合法排程', async t => {

  const { create, roomA } = setup(t)

  const { job } = await create()

  assert.equal(job.roomId, roomA)
  assert.equal(job.status, 'pending')
  assert.equal(job.scheduledAt, DUE)
  assert.ok(job.id)
})

// T3：查詢排程
test('API 查詢聊天室排程', async t => {

  const { call, create } = setup(t)

  const { job } = await create()

  const { jobs } = await call(
    'GET',
    '/api/schedules'
  )

  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].id, job.id)
})

// T4：取消排程
test('API 取消尚未傳送的排程', async t => {

  const { call, create } = setup(t)

  const { job } = await create()

  const result = await call(
    'DELETE',
    '/api/schedules/' + job.id
  )

  assert.equal(result.cancelled, true)

  const { jobs } = await call(
    'GET',
    '/api/schedules'
  )

  assert.equal(jobs[0].status, 'cancelled')
})

// T5：取得已傳送訊息
test('API 取得 Worker 已傳送訊息', async t => {

  const {
    call,
    create,
    scheduleWorker
  } = setup(t)

  const { job } = await create()

  assert.equal(scheduleWorker.runOnce(DUE), 1)

  const { messages } = await call(
    'GET',
    '/api/scheduled-messages'
  )

  assert.equal(messages.length, 1)
  assert.equal(messages[0].scheduleId, job.id)
  assert.equal(messages[0].text, job.text)
})

// T6：訪客限制
test('API 拒絕訪客使用雲端排程', async t => {

  const { call } = setup(t)

  await assert.rejects(
    () => call('GET', '/api/schedules', undefined, {
      identity: null
    }),
    { status: 401 }
  )
})

// T7：功能未啟用
test('排程服務未啟用時回傳 503', async t => {

  const { call } = setup(t)

  await assert.rejects(
    () => call('GET', '/api/schedules', undefined, {
      scheduleStore: null,
      scheduleWorker: null
    }),
    { status: 503 }
  )
})

// T8：不存在的聊天室
test('API 拒絕不存在的聊天室', async t => {

  const { call } = setup(t)

  await assert.rejects(
    () => call('GET', '/api/schedules', undefined, {
      accountRoom: randomUUID()
    }),
    { status: 404 }
  )
})

// T9：其他帳號的聊天室
test('API 拒絕存取其他帳號的聊天室', async t => {

  const { call, roomC } = setup(t)

  await assert.rejects(
    () => call('GET', '/api/schedules', undefined, {
      accountRoom: roomC
    }),
    { status: 403 }
  )
})

// T10：偽造 roomId
test('API 忽略前端偽造的 roomId', async t => {

  const {
    create,
    roomA,
    roomC
  } = setup(t)

  const { job } = await create({}, {
    roomId: roomC
  })

  assert.equal(job.roomId, roomA)
})

// T11：聊天室隔離
test('同帳號不同聊天室的排程互相隔離', async t => {

  const {
    call,
    create,
    roomB
  } = setup(t)

  const { job: jobA } = await create()

  const { job: jobB } = await create({
    accountRoom: roomB
  })

  const resultA = await call(
    'GET',
    '/api/schedules'
  )

  const resultB = await call(
    'GET',
    '/api/schedules',
    undefined,
    { accountRoom: roomB }
  )

  assert.equal(resultA.jobs.length, 1)
  assert.equal(resultB.jobs.length, 1)

  assert.equal(resultA.jobs[0].id, jobA.id)
  assert.equal(resultB.jobs[0].id, jobB.id)
})

// T12：跨聊天室取消
test('API 禁止跨聊天室取消排程', async t => {

  const {
    call,
    create,
    roomB
  } = setup(t)

  const { job } = await create()

  await assert.rejects(
    () => call(
      'DELETE',
      '/api/schedules/' + job.id,
      undefined,
      { accountRoom: roomB }
    ),
    { status: 409 }
  )

  const { jobs } = await call(
    'GET',
    '/api/schedules'
  )

  assert.equal(jobs[0].status, 'pending')
})

// T13：已傳送不可取消
test('API 禁止取消已傳送排程', async t => {

  const {
    call,
    create,
    scheduleWorker
  } = setup(t)

  const { job } = await create()

  scheduleWorker.runOnce(DUE)

  await assert.rejects(
    () => call(
      'DELETE',
      '/api/schedules/' + job.id
    ),
    { status: 409 }
  )
})

// T14：錯誤排程時間
test('API 拒絕過去的排程時間', async t => {

  const { create } = setup(t)

  await assert.rejects(
    () => create({}, {
      scheduledAt: NOW - 1000
    }),
    { status: 400 }
  )
})

// T15：不支援的 HTTP Method
test('API 拒絕不支援的 HTTP Method', async t => {

  const { call } = setup(t)

  await assert.rejects(
    () => call('PUT', '/api/schedules'),
    { status: 405 }
  )
})
